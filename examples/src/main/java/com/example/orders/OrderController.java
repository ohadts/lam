package com.example.orders;

import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClientResponseException;

@RestController
class OrderController {
  record NewOrder(String correlationId, long customerId, long totalCents) {}

  private final OrderService orders;

  OrderController(OrderService orders) {
    this.orders = orders;
  }

  @PostMapping("/orders")
  @ResponseStatus(HttpStatus.CREATED)
  Order place(@RequestBody NewOrder order) {
    return orders.place(order.correlationId(), order.customerId(), order.totalCents());
  }

  @DeleteMapping("/orders/{correlationId}")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  void cancel(@PathVariable String correlationId) {
    orders.cancel(correlationId);
  }

  /** A dependency said no. Its status helps to find out why. */
  @ExceptionHandler
  ProblemDetail refused(RestClientResponseException error) {
    return ProblemDetail.forStatusAndDetail(
        HttpStatus.BAD_GATEWAY, "a dependency answered " + error.getStatusCode().value());
  }
}
