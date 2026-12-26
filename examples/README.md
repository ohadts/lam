# Orders service

A Spring Boot service with six dependencies, all from lamctl: PostgreSQL (`db`), Redis (`cache`), Azure
Service Bus (`bus`), Blob Storage (`storage`), a recorded payment provider (`payments-api`) and a stub
of an internal service (`legacy-crm`). It needs Docker, Node.js and JDK 17 or later.

```sh
lamctl up
lamctl run -- ./mvnw test          # Windows: lamctl run -- ./mvnw.cmd test
```

`lamctl up` asks you to accept the license of the Service Bus emulator, or stops with the command to do
so. To try the example without it, add `enabled: false` to `bus` in `lam.yaml`; the test that reads the
message is skipped then.

[`OrderFlowTest`](src/test/java/com/example/orders/OrderFlowTest.java) places one order with a new
correlation ID and looks at each dependency on its own. Nothing in the code or in
`application.yml` says where they are: `lamctl up` writes the profile `lam` to `application-lam.yml`, and
`lamctl run` activates it.

## A walk of five minutes

The times are those of a computer that has the images already. The first `lamctl up` downloads them.

1. **Start everything.** `lamctl up` waits until each service answers, then writes `src/main/resources/application-lam.yml`.

   ```sh
   lamctl up
   lamctl status          # what runs, on which ports
   lamctl outputs db      # how to reach the database; --show-secrets also shows its password
   ```

2. **Test the service.** The variables and the Spring profile come from `lamctl run`.

   ```sh
   lamctl run -- ./mvnw test
   ```

3. **Look at what happened.** The order is in the database next to the three from [`lam/db/init`](lam/db/init), and the
   payment provider was a recording.

   ```sh
   lamctl shell db                    # psql; try: select * from orders;
   lamctl mock requests payments-api  # what the service asked for
   ```

4. **Break something and go back.**

   ```sh
   lamctl snapshot --all good
   lamctl exec db -- psql -U app -d orders -c "delete from orders"
   lamctl restore --all good
   ```

5. **Unplug the network.** With `lamctl pull` done once, `lamctl up --offline` and the tests work without it, see below.

6. **Clean up.** `lamctl down` keeps the data, `lamctl down --volumes` deletes it after asking.

What to read next: [`lam.yaml`](lam.yaml) is short, and
[`lam/assets/legacy-crm.lam.yaml`](lam/assets) shows an asset of your own.

## Without a network

```sh
lamctl pull                        # images and everything else lamctl needs
./mvnw dependency:go-offline    # what Maven needs; running the tests once does it too
lamctl up --offline
lamctl run -- ./mvnw -o test
```

`spring-minimal/` has the smallest useful `lam.yaml` for a Spring Boot service.
