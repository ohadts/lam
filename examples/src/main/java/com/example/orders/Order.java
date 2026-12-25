package com.example.orders;

/** An order as it is returned, cached and sent. */
public record Order(
    long id,
    String correlationId,
    long customerId,
    String customer,
    String tier,
    long totalCents,
    String chargeId,
    String status) {}
