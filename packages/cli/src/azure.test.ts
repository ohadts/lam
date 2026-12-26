import { join } from "node:path";
import { catalogDir } from "@lam/catalog";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

const LICENSES = "azure-service-bus,azure-event-hubs,azure-cosmos";

/** A project with one instance `it`, with fixed ports so that nothing has to run. */
async function project(
  asset: string,
  ports: Record<string, number>,
  parameters: Record<string, unknown> = {},
): Promise<Sandbox> {
  const instance = { use: asset, ports, with: parameters };
  const box = await Sandbox.project(`assets: { it: ${JSON.stringify(instance)} }\n`);
  // The runtime is a fake: no image of Microsoft is used.
  box.env.LAM_ACCEPT_EULA = LICENSES;
  return box;
}

const golden = (asset: string, file: string) => join(catalogDir(), asset, "fixtures", file);

/** The Config.json lamctl would mount. There is no real emulator to wait for. */
async function configOf(box: Sandbox): Promise<string> {
  await box.lam(["up", "--wait-timeout", "10ms"]);
  const instance = box.runtime.prepared!.plan.instances.find(({ name }) => name === "it")!;
  const { files } = instance.services.find(({ key }) => key === "it/main")!;
  const { path } = files.find(({ target }) => target.includes("ConfigFiles"))!;
  return box.read(`.lam/${path}`);
}

async function problemOf(asset: string, parameters: Record<string, unknown>): Promise<string> {
  const box = await project(asset, {}, parameters);
  const { code, stderr } = await box.lam(["up"]);
  expect(code).not.toBe(0);
  expect(box.runtime.containers.size).toBe(0);
  return stderr;
}

const SERVICE_BUS = {
  queues: [
    "orders.created",
    {
      name: "invoices",
      maxDeliveryCount: 10,
      lockDuration: "PT5M",
      timeToLive: "PT30M",
      deadLetterOnExpiration: true,
      requiresSession: true,
      duplicateDetection: true,
      forwardDeadLettersTo: "orders.created",
    },
  ],
  topics: [
    "audit",
    {
      name: "payments",
      subscriptions: [
        "orders-svc",
        {
          name: "large",
          rules: [
            { name: "size", sql: "size = 'large'", action: "SET checked = 1" },
            { name: "eu", correlation: { Label: "payment", Properties: { region: "eu" } } },
          ],
        },
      ],
    },
  ],
};

describe("AC-08.1: Config.json of the emulators", () => {
  it("has the queues, topics, subscriptions and rules of Service Bus", async () => {
    const box = await project("azure-service-bus", {}, SERVICE_BUS);
    await expect(await configOf(box)).toMatchFileSnapshot(
      golden("azure-service-bus", "Config.json"),
    );
  });

  it("has the hubs, partitions and consumer groups of Event Hubs", async () => {
    const hubs = [
      "audit",
      { name: "orders", partitions: 4, consumerGroups: ["billing", "shipping"] },
    ];
    const box = await project("azure-event-hubs", {}, { hubs });
    await expect(await configOf(box)).toMatchFileSnapshot(
      golden("azure-event-hubs", "Config.json"),
    );
  });

  it("is refused when the emulator would not accept it", async () => {
    const names = Array.from({ length: 51 }, (_, index) => `queue-${index}`);
    expect(await problemOf("azure-service-bus", { queues: names })).toMatch(/at most 50/);
    const twice = { queues: ["a"], topics: ["A"] };
    expect(await problemOf("azure-service-bus", twice)).toMatch(/used twice/);
    const rules = [{ name: "none" }];
    const topics = [{ name: "t", subscriptions: [{ name: "s", rules }] }];
    expect(await problemOf("azure-service-bus", { topics })).toMatch(/either sql or correlation/);
    expect(await problemOf("azure-event-hubs", { hubs: [] })).toMatch(/between 1 and 10/);
    const groups = Array.from({ length: 21 }, (_, index) => `group-${index}`);
    const hubs = [{ name: "a", consumerGroups: groups }];
    expect(await problemOf("azure-event-hubs", { hubs })).toMatch(/more than 20/);
  });
});

describe("AC-08.9: properties for Spring Cloud Azure", () => {
  it.each([
    ["azurite", { blob: 20100, queue: 20101, table: 20102 }, {}],
    ["azure-service-bus", { amqp: 20110, http: 20111 }, {}],
    ["azure-event-hubs", { amqp: 20120, kafka: 20121, http: 20122 }, {}],
    ["azure-cosmos", { gateway: 20130, explorer: 20131, health: 20132 }, { protocol: "https" }],
  ])("%s", async (asset, ports, parameters) => {
    const box = await project(asset, ports, parameters);
    await box.ok("install");
    const { stdout } = await box.ok("env", "--format", "spring-yaml");
    await expect(stdout).toMatchFileSnapshot(golden(asset, "spring.yml"));
  });
});

it("AC-08.4: a new queue replaces the emulator, but not SQL Server", async () => {
  const yaml = (queues: string) =>
    `lamVersion: 1\nname: shop\nassets: { bus: { use: azure-service-bus, with: { queues: [${queues}] } } }\n`;
  const box = await Sandbox.project();
  box.env.LAM_ACCEPT_EULA = LICENSES;
  await box.write("lam.yaml", yaml("orders"));
  const fingerprints = async () => {
    await box.lam(["up", "--wait-timeout", "10ms"]);
    const [bus] = box.runtime.prepared!.plan.instances;
    return Object.fromEntries(bus!.services.map(({ key, fingerprint }) => [key, fingerprint]));
  };
  const before = await fingerprints();
  await box.write("lam.yaml", yaml("orders, refunds"));
  const after = await fingerprints();
  expect(after["bus/sql"]).toBe(before["bus/sql"]);
  expect(after["bus/main"]).not.toBe(before["bus/main"]);
});
