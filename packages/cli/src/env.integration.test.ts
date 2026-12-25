import { readFile } from "node:fs/promises";
import { type Server, connect, createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { describeDocker } from "@lam/testkit";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { Client } from "pg";
import { parse } from "yaml";
import {
  buildStandalone,
  dockerProject,
  lamProcess,
  removeStandalone,
  statusOf,
} from "./docker-sandbox.test-support.js";

const EXAMPLE = fileURLToPath(
  new URL("../../../examples/spring-minimal/lam.yaml", import.meta.url),
);
const YML = "src/main/resources/application-lam.yml";
const PRINT = ["node", "-e", "console.log(process.env.DATABASE_URL); console.error('from child')"];

/** Name of the database behind a URL. */
async function databaseAt(url: string): Promise<string> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ name: string }>("select current_database() as name");
    return rows[0]!.name;
  } finally {
    await client.end();
  }
}

/** Answer of Redis to PING. */
function ping(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write("PING\r\n"));
    socket.once("error", reject);
    socket.once("data", (data) => {
      resolve(data.toString().trim());
      socket.destroy();
    });
  });
}

const occupy = (port: number): Promise<Server> =>
  new Promise((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });

describeDocker("the environment of an application", () => {
  let bundle: string;
  beforeAll(async () => {
    bundle = await buildStandalone();
  });
  afterAll(() => removeStandalone(bundle));

  it("AC-04.3, AC-04.9, AC-04.12: the example connects, also after its port changed", async () => {
    const box = await dockerProject("");
    await box.write("lam.yaml", await readFile(EXAMPLE, "utf8"));
    const up = await box.ok("up");
    expect(up.stdout).toContain(`Variables: .env.lam, ${YML}`);
    const status = await statusOf(box);
    const port = status["db/main"]!.ports[0]!.host;
    const cachePort = status["cache/main"]!.ports[0]!.host;

    const first = await lamProcess(bundle, box, "run", "--", ...PRINT);
    expect(first).toMatchObject({ exitCode: 0 });
    expect(first.stdout).toBe(`postgresql://app:p%40ss%20word@127.0.0.1:${port}/orders`);
    expect(first.stderr).toContain("from child");
    expect(await databaseAt(first.stdout)).toBe("orders");
    const spring = parse(await box.read(YML)) as {
      spring: { data: { redis: { port: number } } } & Record<string, unknown>;
    };
    expect(spring.spring.datasource).toEqual({
      url: `jdbc:postgresql://127.0.0.1:${port}/orders`,
      username: "app",
      password: "p@ss word",
    });
    expect(spring.spring.data.redis.port).toBe(cachePort);
    expect(await ping(cachePort)).toBe("+PONG");
    expect(await box.read(".env.lam")).toContain(
      `ORDERS_DB_URL=jdbc:postgresql://127.0.0.1:${port}/orders`,
    );

    // Another program takes the port while the database is down.
    await box.ok("down", "db");
    const thief = await occupy(port);
    onTestFinished(() => void thief.close());
    const second = await lamProcess(bundle, box, "run", "--", ...PRINT);
    expect(second.exitCode, second.stderr).toBe(0);
    expect(second.stdout).not.toBe(first.stdout);
    expect(await databaseAt(second.stdout)).toBe("orders");
    expect(await box.read(".env.lam")).toContain(second.stdout);
    const idle = await lamProcess(bundle, box, "run", "--no-up", "--", ...PRINT);
    expect(idle.stdout).toBe(second.stdout);
  });

  it("AC-04.15: scoped commands keep the database, its port and its variables", async () => {
    const box = await dockerProject("");
    await box.write("lam.yaml", await readFile(EXAMPLE, "utf8"));
    await box.ok("up");
    const files = () => Promise.all([box.read(".env.lam"), box.read(YML)]);
    const before = await files();
    const { "db/main": db } = await statusOf(box);
    for (const command of ["up", "restart"]) {
      await box.ok(command, "cache");
      expect(await files()).toEqual(before);
      const { "db/main": now } = await statusOf(box);
      expect(now).toMatchObject({ containerId: db!.containerId, ports: db!.ports });
    }
    await box.ok("down", "db");
    await box.ok("up", "cache");
    expect((await statusOf(box))["db/main"]?.state).not.toBe("running");
    expect(await box.read(".env.lam")).not.toContain("DATABASE_URL");
  });
});
