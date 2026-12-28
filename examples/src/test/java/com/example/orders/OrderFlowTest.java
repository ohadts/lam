package com.example.orders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.azure.messaging.servicebus.ServiceBusClientBuilder;
import com.azure.messaging.servicebus.ServiceBusReceivedMessage;
import com.azure.storage.blob.BlobContainerClient;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.SpringBootTest.WebEnvironment;
import org.springframework.core.env.Environment;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpStatusCode;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.json.JsonMapper;

/**
 * Places one order and looks at every dependency on its own, so that a failure names the one that
 * is broken. The correlation ID is new each time: earlier runs do not matter.
 *
 * <p>Run it with {@code lamctl run -- ./mvnw test}.
 */
@SpringBootTest(webEnvironment = WebEnvironment.RANDOM_PORT)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class OrderFlowTest {
  private static final long CUSTOMER = 1001;
  private static final long TOTAL = 4990;

  private final String correlationId = UUID.randomUUID().toString();

  @Value("${local.server.port}")
  int port;

  @Autowired Environment environment;
  @Autowired JdbcClient database;
  @Autowired StringRedisTemplate cache;
  @Autowired BlobContainerClient invoices;
  @Autowired JsonMapper json;

  private RestClient service;
  private Order order;

  @BeforeAll
  void placeAnOrder() {
    service = RestClient.create("http://127.0.0.1:" + port);
    order =
        service
            .post()
            .uri("/orders")
            .body(
                Map.of(
                    "correlationId", correlationId, "customerId", CUSTOMER, "totalCents", TOTAL))
            .retrieve()
            .body(Order.class);
    System.out.println("correlation ID: " + correlationId);
  }

  @Test
  @DisplayName("configuration: everything comes from the profile lam and is on this computer")
  void configuration() {
    assertThat(environment.getActiveProfiles()).containsExactly("lam");
    String database = environment.getRequiredProperty("spring.datasource.url");
    assertThat(
            Stream.of(
                database.replaceFirst("^jdbc:", ""),
                "redis://" + environment.getRequiredProperty("spring.data.redis.host"),
                environment.getRequiredProperty("spring.cloud.azure.storage.blob.endpoint"),
                environment.getRequiredProperty("PAYMENTS_BASE_URL"),
                environment.getRequiredProperty("CRM_BASE_URL")))
        .allSatisfy(url -> assertThat(URI.create(url).getHost()).isIn("127.0.0.1", "localhost"));
  }

  @Test
  @DisplayName("db: the order is stored, next to the rows of the seed")
  void database() {
    Map<String, Object> row =
        database
            .sql("SELECT id, customer_id, status, total_cents FROM orders WHERE correlation_id = ?")
            .param(correlationId)
            .query()
            .singleRow();
    assertThat(row)
        .containsEntry("id", order.id())
        .containsEntry("customer_id", CUSTOMER)
        .containsEntry("status", "PAID")
        .containsEntry("total_cents", TOTAL);
    List<Long> seeded =
        database
            .sql("SELECT customer_id FROM orders WHERE correlation_id IS NULL ORDER BY customer_id")
            .query(Long.class)
            .list();
    assertThat(seeded).containsExactly(1001L, 1002L, 1003L);
  }

  @Test
  @DisplayName("cache: the order can be read from Redis")
  void cache() {
    String cached = cache.opsForValue().get("order:" + correlationId);
    assertThat(json.readValue(cached, Order.class)).isEqualTo(order);
  }

  @Test
  @DisplayName("bus: the queue delivers one message with the order")
  void message() {
    String connection = environment.getProperty(OrdersApplication.BUS);
    assumeTrue(connection != null, "the instance bus is not enabled");
    try (var receiver =
        new ServiceBusClientBuilder()
            .connectionString(connection)
            .receiver()
            .queueName(environment.getRequiredProperty("orders.queue"))
            .buildClient()) {
      Instant deadline = Instant.now().plusSeconds(60);
      while (Instant.now().isBefore(deadline)) {
        // Messages of earlier runs that nobody read are in front of this one.
        for (ServiceBusReceivedMessage message :
            receiver.receiveMessages(10, Duration.ofSeconds(5))) {
          receiver.complete(message);
          if (!correlationId.equals(message.getCorrelationId())) continue;
          assertThat(json.readValue(message.getBody().toString(), Order.class)).isEqualTo(order);
          return;
        }
      }
    }
    throw new AssertionError("no message for " + correlationId + " within a minute");
  }

  @Test
  @DisplayName("storage: the invoice is in the blob container")
  void invoice() {
    String invoice = invoices.getBlobClient(correlationId + ".txt").downloadContent().toString();
    assertThat(invoice).isEqualTo("Test Customer owes 4990 cents");
  }

  @Test
  @DisplayName("payments-api: the charge comes from the recorded answer")
  void payment() {
    assertThat(order.chargeId()).matches("ch_[A-Za-z0-9]{12}");
  }

  @Test
  @DisplayName("payments-api: a request without a recording fails, and changes nothing")
  void unmatchedPayment() {
    HttpStatusCode status =
        service
            .delete()
            .uri("/orders/{id}", correlationId)
            .exchange((request, response) -> response.getStatusCode());
    assertThat(status.value()).isEqualTo(502);
    String state =
        database
            .sql("SELECT status FROM orders WHERE correlation_id = ?")
            .param(correlationId)
            .query(String.class)
            .single();
    assertThat(state).isEqualTo("PAID");
  }

  @Test
  @DisplayName("legacy-crm: the customer comes from the stub")
  void customer() {
    assertThat(order.customer()).isEqualTo("Test Customer");
    assertThat(order.tier()).isEqualTo("gold");
  }
}
