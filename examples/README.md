# Orders service

A Spring Boot service with six dependencies, all from LAM: PostgreSQL (`db`), Redis (`cache`), Azure
Service Bus (`bus`), Blob Storage (`storage`), a recorded payment provider (`payments-api`) and a stub
of an internal service (`legacy-crm`). It needs Docker, Node.js and JDK 17 or later.

```sh
lam up
lam run -- ./mvnw test          # Windows: lam run -- ./mvnw.cmd test
```

`lam up` asks you to accept the license of the Service Bus emulator, or stops with the command to do
so. To try the example without it, add `enabled: false` to `bus` in `lam.yaml`; the test that reads the
message is skipped then.

[`OrderFlowTest`](src/test/java/com/example/orders/OrderFlowTest.java) places one order with a new
correlation ID and looks at each dependency on its own. Nothing in the code or in
`application.yml` says where they are: `lam up` writes the profile `lam` to `application-lam.yml`, and
`lam run` activates it.

## Without a network

```sh
lam pull                        # images and everything else LAM needs
./mvnw dependency:go-offline    # what Maven needs; running the tests once does it too
lam up --offline
lam run -- ./mvnw -o test
```

`spring-minimal/` has the smallest useful `lam.yaml` for a Spring Boot service.
