package com.example.orders;

import com.azure.messaging.servicebus.ServiceBusClientBuilder;
import com.azure.messaging.servicebus.ServiceBusSenderClient;
import com.azure.storage.blob.BlobContainerClient;
import com.azure.storage.blob.BlobServiceClientBuilder;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.web.client.RestClient;

@SpringBootApplication
public class OrdersApplication {
  static final String BUS = "spring.cloud.azure.servicebus.connection-string";

  public static void main(String[] args) {
    SpringApplication.run(OrdersApplication.class, args);
  }

  @Bean
  RestClient payments(RestClient.Builder builder, @Value("${PAYMENTS_BASE_URL}") String url) {
    return builder.clone().baseUrl(url).build();
  }

  @Bean
  RestClient crm(RestClient.Builder builder, @Value("${CRM_BASE_URL}") String url) {
    return builder.clone().baseUrl(url).build();
  }

  /** Missing while the instance "bus" is disabled, for example before its license is accepted. */
  @Bean
  @ConditionalOnProperty(BUS)
  ServiceBusSenderClient createdOrders(
      @Value("${" + BUS + "}") String connection, @Value("${orders.queue}") String queue) {
    return new ServiceBusClientBuilder()
        .connectionString(connection)
        .sender()
        .queueName(queue)
        .buildClient();
  }

  @Bean
  BlobContainerClient invoices(
      @Value("${spring.cloud.azure.storage.blob.connection-string}") String connection,
      @Value("${orders.invoices}") String container) {
    return new BlobServiceClientBuilder()
        .connectionString(connection)
        .buildClient()
        .getBlobContainerClient(container);
  }
}
