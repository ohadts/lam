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

## A walk of five minutes

The times are those of a computer that has the images already. The first `lam up` downloads them.

1. **Start everything.** `lam up` waits until each service answers, then writes `src/main/resources/application-lam.yml`.

   ```sh
   lam up
   lam status          # what runs, on which ports
   lam outputs db      # how to reach the database; --show-secrets also shows its password
   ```

2. **Test the service.** The variables and the Spring profile come from `lam run`.

   ```sh
   lam run -- ./mvnw test
   ```

3. **Look at what happened.** The order is in the database next to the three from [`lam/db/init`](lam/db/init), and the
   payment provider was a recording.

   ```sh
   lam shell db                    # psql; try: select * from orders;
   lam mock requests payments-api  # what the service asked for
   ```

4. **Break something and go back.**

   ```sh
   lam snapshot --all good
   lam exec db -- psql -U app -d orders -c "delete from orders"
   lam restore --all good
   ```

5. **Unplug the network.** With `lam pull` done once, `lam up --offline` and the tests work without it, see below.

6. **Clean up.** `lam down` keeps the data, `lam down --volumes` deletes it after asking.

What to read next: [`lam.yaml`](lam.yaml) is short, and
[`lam/assets/legacy-crm.lam.yaml`](lam/assets) shows an asset of your own.

## Without a network

```sh
lam pull                        # images and everything else LAM needs
./mvnw dependency:go-offline    # what Maven needs; running the tests once does it too
lam up --offline
lam run -- ./mvnw -o test
```

`spring-minimal/` has the smallest useful `lam.yaml` for a Spring Boot service.
