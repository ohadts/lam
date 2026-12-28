import amqp from "amqplib";
import { expect } from "vitest";
import { type Started, describeAsset, eventually } from "../../src/conformance.test-support.js";
import { httpJson } from "../../src/http.test-support.js";

async function withChannel(
  { outputs }: Started,
  use: (channel: amqp.ConfirmChannel) => Promise<void>,
): Promise<void> {
  const connection = await amqp.connect(outputs.amqpUrl!);
  try {
    await use(await connection.createConfirmChannel());
  } finally {
    await connection.close();
  }
}

const receive = (started: Started, queue: string, text: string) =>
  withChannel(started, async (channel) => {
    const message = await channel.get(queue, { noAck: true });
    expect(message && message.content.toString()).toBe(text);
  });

/** Topology as the management API reports it (AC-05.4). */
async function readTopology({ outputs }: Started, kind: string) {
  const { mgmtUrl, vhost, user, password } = outputs;
  const { status, body } = await httpJson(`${mgmtUrl}/api/${kind}/${encodeURIComponent(vhost!)}`, {
    authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
  });
  expect(status).toBe(200);
  return body as Record<string, unknown>[];
}

describeAsset(import.meta.url, {
  params: {
    password: "p@ss/w:rd",
    vhost: "/shop",
    queues: ["orders", { name: "audit", durable: false, arguments: { "x-max-length": 10 } }],
    exchanges: ["direct-one", { name: "events", type: "topic" }],
    bindings: [
      { source: "events", destination: "orders", routingKey: "order.*" },
      { source: "events", destination: "direct-one", destinationType: "exchange" },
    ],
  },
  readyWithinMs: 120_000,
  async use(started) {
    await withChannel(started, async (channel) => {
      for (const text of ["first", "kept"]) {
        channel.publish("events", "order.created", Buffer.from(text), { persistent: true });
      }
      await channel.waitForConfirms();
    });
    await receive(started, "orders", "first");
  },
  checks: {
    async "AC-05.4: queues, exchanges and bindings come from the parameters"(started) {
      await eventually(async () => {
        expect(await readTopology(started, "queues")).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "orders", durable: true }),
            expect.objectContaining({
              name: "audit",
              durable: false,
              arguments: { "x-max-length": 10 },
            }),
          ]),
        );
        expect(await readTopology(started, "exchanges")).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "direct-one", type: "direct" }),
            expect.objectContaining({ name: "events", type: "topic" }),
          ]),
        );
        expect(await readTopology(started, "bindings")).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              source: "events",
              destination: "orders",
              routing_key: "order.*",
            }),
            expect.objectContaining({ destination: "direct-one", destination_type: "exchange" }),
          ]),
        );
      });
    },
  },
  seed: { inapplicable: "queues, exchanges and bindings come from the parameters" },
  data: {
    persists: (started) =>
      withChannel(started, async (channel) => {
        const message = await channel.get("orders");
        expect(message && message.content.toString()).toBe("kept");
        // It goes back to the queue.
        if (message) channel.nack(message);
      }),
    destroy: (started) =>
      withChannel(started, async (channel) => {
        await channel.purgeQueue("orders");
      }),
  },
});
