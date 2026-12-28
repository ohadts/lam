package com.example.orders;

import com.azure.core.util.BinaryData;
import com.azure.messaging.servicebus.ServiceBusMessage;
import com.azure.messaging.servicebus.ServiceBusSenderClient;
import com.azure.storage.blob.BlobContainerClient;
import java.time.Duration;
import java.util.Map;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.json.JsonMapper;

@Service
class OrderService {
  record Customer(String id, String name, String tier) {}

  record Charge(String id, String status) {}

  private final RestClient crm;
  private final RestClient payments;
  private final JdbcClient database;
  private final StringRedisTemplate cache;
  private final ObjectProvider<ServiceBusSenderClient> createdOrders;
  private final BlobContainerClient invoices;
  private final JsonMapper json;
  private final Duration cacheTtl;

  OrderService(
      RestClient crm,
      RestClient payments,
      JdbcClient database,
      StringRedisTemplate cache,
      ObjectProvider<ServiceBusSenderClient> createdOrders,
      BlobContainerClient invoices,
      JsonMapper json,
      @Value("${orders.cache-ttl}") Duration cacheTtl) {
    this.crm = crm;
    this.payments = payments;
    this.database = database;
    this.cache = cache;
    this.createdOrders = createdOrders;
    this.invoices = invoices;
    this.json = json;
    this.cacheTtl = cacheTtl;
  }

  /** Uses each of the six dependencies once. */
  Order place(String correlationId, long customerId, long totalCents) {
    Customer customer =
        crm.get().uri("/customers/{id}", customerId).retrieve().body(Customer.class);
    Charge charge =
        payments
            .post()
            .uri("/v1/charges")
            .body(Map.of("amount", totalCents, "reference", correlationId))
            .retrieve()
            .body(Charge.class);
    long id =
        database
            .sql(
                """
                INSERT INTO orders (customer_id, status, total_cents, correlation_id)
                VALUES (?, 'PAID', ?, ?) RETURNING id
                """)
            .params(customerId, totalCents, correlationId)
            .query(Long.class)
            .single();
    Order order =
        new Order(
            id, correlationId, customerId, customer.name(), customer.tier(), totalCents,
            charge.id(), "PAID");
    String text = json.writeValueAsString(order);
    cache.opsForValue().set("order:" + correlationId, text, cacheTtl);
    invoices
        .getBlobClient(correlationId + ".txt")
        .upload(BinaryData.fromString("%s owes %d cents".formatted(order.customer(), totalCents)));
    createdOrders.ifAvailable(
        queue -> queue.sendMessage(new ServiceBusMessage(text).setCorrelationId(correlationId)));
    return order;
  }

  /** Refunds first, so that an order stays as it is when the payment provider refuses. */
  void cancel(String correlationId) {
    payments
        .post()
        .uri("/v1/refunds")
        .body(Map.of("reference", correlationId))
        .retrieve()
        .toBodilessEntity();
    database
        .sql("UPDATE orders SET status = 'CANCELLED' WHERE correlation_id = ?")
        .param(correlationId)
        .update();
    cache.delete("order:" + correlationId);
  }
}
