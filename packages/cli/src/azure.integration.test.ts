import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker, isLicensed } from "@lam/testkit";
import { execa } from "execa";
import { expect, it } from "vitest";
import { copyFolder, dockerProject, statusOf } from "./docker-sandbox.test-support.js";
import { repo, sql } from "./postgres.test-support.js";
import type { Sandbox } from "./sandbox.test-support.js";

const YML = "src/main/resources/application-lam.yml";
const LONG = { timeout: 600_000 };

/** Skipped unless whoever runs the tests accepted the licenses. lamctl never does that by itself. */
const licensed = (...ids: string[]) => it.skipIf(!ids.every(isLicensed));

async function example(change: (yaml: string) => string): Promise<Sandbox> {
  const box = await dockerProject("");
  const settings = (await box.read("lam.yaml")).split("\n").find((line) => /^settings/.test(line))!;
  await copyFolder(join(repo, "examples", "lam"), join(box.dir, "lam"));
  const yaml = await readFile(join(repo, "examples", "lam.yaml"), "utf8");
  await box.write("lam.yaml", `${change(yaml)}\n${settings}\n`);
  return box;
}

/** The example starts with one command, writes its files, and leaves out what is not running. */
async function checkExample(box: Sandbox, instances: string[]): Promise<void> {
  const { stderr } = await box.ok("up");
  expect(stderr).toContain("seeding db");
  const status = await statusOf(box);
  const names = [...new Set(Object.keys(status).map((key) => key.split("/")[0]!))];
  expect(names.sort()).toEqual([...instances].sort());
  for (const [key, { state }] of Object.entries(status)) expect(state, key).toBe("running");

  const dotenv = await box.read(".env.lam");
  for (const name of [
    "SPRING_PROFILES_ACTIVE=lam",
    "PAYMENTS_BASE_URL=http://127.0.0.1:",
    "CRM_BASE_URL=http://127.0.0.1:",
    "AZURE_STORAGE_CONNECTION_STRING=",
  ]) {
    expect(dotenv).toContain(name);
  }
  const yml = await box.read(YML);
  expect(yml).toMatch(/datasource:[^]*jdbc:postgresql:/);
  expect(yml).toMatch(/storage:\n\s+blob:/);
  const has = instances.includes("bus");
  expect(dotenv.includes("AZURE_SERVICEBUS_CONNECTION_STRING=")).toBe(has);
  expect(yml.includes("servicebus:")).toBe(has);

  const tables = "select count(*) from information_schema.tables where table_schema = 'public'";
  const [count] = await sql(box, "orders", tables);
  expect(Number(count)).toBeGreaterThan(0);
  expect((await box.ok("up")).stderr).not.toContain("seeding");

  await box.ok("down");
  await box.ok("--profile", "minimal", "up");
  const small = await statusOf(box);
  const running = Object.keys(small).filter((key) => small[key]!.state === "running");
  expect(running.sort()).toEqual(["cache/main", "db/main"]);
  const reduced = await box.read(".env.lam");
  expect(reduced).toContain("SPRING_PROFILES_ACTIVE=lam");
  expect(reduced).not.toMatch(/PAYMENTS_BASE_URL|CRM_BASE_URL|AZURE_/);
  expect(await sql(box, "orders", tables)).toEqual([count]);
}

describeDocker("the example project", () => {
  const instances = ["db", "cache", "storage", "payments-api", "legacy-crm"];

  it("AC-08.13: comes up with one command, here without Service Bus", LONG, async () => {
    const box = await example((yaml) =>
      yaml
        .replace("postgres: 5432", "postgres: 15435")
        .replace("use: azure-service-bus", "use: azure-service-bus\n    enabled: false"),
    );
    await checkExample(box, instances);
  });

  licensed("azure-service-bus")(
    "AC-08.8, AC-08.13: comes up with one command, all six instances",
    LONG,
    async () => {
      const box = await example((yaml) => yaml.replace("postgres: 5432", "postgres: 15436"));
      await checkExample(box, [...instances, "bus"]);
    },
  );
});

describeDocker("Azure emulators", () => {
  licensed("azure-service-bus")(
    "AC-08.4: a new queue restarts the emulator only",
    LONG,
    async () => {
      const box = await dockerProject(
        "assets: { bus: { use: azure-service-bus, with: { queues: [orders] } } }\n",
      );
      await box.ok("up");
      const before = await statusOf(box);
      const yaml = await box.read("lam.yaml");
      await box.write("lam.yaml", yaml.replace("[orders]", "[orders, refunds]"));
      await box.ok("up");
      const after = await statusOf(box);
      expect(after["bus/sql"]!.containerId).toBe(before["bus/sql"]!.containerId);
      expect(after["bus/main"]!.containerId).not.toBe(before["bus/main"]!.containerId);
      const { ServiceBusClient } = await import("@azure/service-bus");
      const { stdout } = await box.ok("outputs", "bus", "connectionString");
      const client = new ServiceBusClient(stdout.trim());
      try {
        await client.createSender("refunds").sendMessages({ body: "back" });
        const messages = await client
          .createReceiver("refunds")
          .receiveMessages(1, { maxWaitTimeInMs: 30_000 });
        expect(messages.map(({ body }) => body as string)).toEqual(["back"]);
      } finally {
        await client.close();
      }
    },
  );

  licensed("azure-event-hubs")(
    "AC-08.5, AC-08.10: Event Hubs brings its own Azurite, or shares the one of the project",
    LONG,
    async () => {
      const box = await dockerProject("assets: { events: { use: azure-event-hubs } }\n");
      await box.ok("up");
      expect((await box.ok("list")).stdout).toMatch(/events-storage.*managed by events/);
      await box.ok("uninstall", "events", "--yes");
      expect(Object.keys(await statusOf(box))).toEqual([]);

      const shared = await dockerProject(
        "assets: { storage: { use: azurite }, events: { use: azure-event-hubs } }\nprofiles: { minimal: [events] }\n",
      );
      await shared.ok("--profile", "minimal", "up");
      expect(Object.keys(await statusOf(shared)).sort()).toEqual(["events/main", "storage/main"]);
    },
  );

  const hasJdk = spawnSync("java", ["-version"]).status === 0;
  it.skipIf(!isLicensed("azure-cosmos") || !hasJdk)(
    "AC-08.11: Java trusts the exported certificate of Cosmos DB @jdk",
    LONG,
    async () => {
      const box = await dockerProject(
        "assets: { cosmos: { use: azure-cosmos, with: { protocol: https } } }\n",
      );
      await box.ok("up");
      const output = async (name: string) =>
        (await box.ok("outputs", "cosmos", name)).stdout.trim();
      const source = join(box.dir, "Check.java");
      await writeFile(
        source,
        `import java.net.URL;
public class Check {
  public static void main(String[] args) throws Exception {
    var connection = (java.net.HttpURLConnection) new URL(args[0]).openConnection();
    System.out.println("status " + connection.getResponseCode());
  }
}
`,
      );
      const endpoint = await output("endpoint");
      const java = (...options: string[]) =>
        execa("java", [...options, source, endpoint], { reject: false });
      expect((await java()).stderr).toContain("SSLHandshakeException");

      const store = join(box.dir, "trust.p12");
      const secret = ["-storepass", "changeit"];
      const imported = ["-importcert", "-noprompt", "-alias", "cosmos", "-storetype", "PKCS12"];
      await execa("keytool", [
        ...imported,
        ...["-file", await output("cert"), "-keystore", store],
        ...secret,
      ]);
      const trusted = await java(
        `-Djavax.net.ssl.trustStore=${store}`,
        "-Djavax.net.ssl.trustStorePassword=changeit",
      );
      expect(trusted.stdout, trusted.stderr).toMatch(/^status \d+/);
    },
  );
});
