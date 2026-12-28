import { ServiceBusClient } from "@azure/service-bus";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

/** Send a message and wait until it arrives. */
async function roundTrip(
  { outputs }: Started,
  text: string,
  { to, from }: { to: string; from: string | [topic: string, subscription: string] },
  properties: Record<string, string> = {},
): Promise<void> {
  const client = new ServiceBusClient(outputs.connectionString!);
  try {
    const receiver =
      typeof from === "string" ? client.createReceiver(from) : client.createReceiver(...from);
    await client.createSender(to).sendMessages({ body: text, applicationProperties: properties });
    const [message] = await receiver.receiveMessages(1, { maxWaitTimeInMs: 30_000 });
    expect(message?.body).toBe(text);
    await receiver.completeMessage(message!);
  } finally {
    await client.close();
  }
}

describeAsset(import.meta.url, {
  license: "azure-service-bus",
  params: {
    queues: ["orders.created", { name: "slow", lockDuration: "PT5M", maxDeliveryCount: 10 }],
    topics: [
      {
        name: "payments",
        subscriptions: [
          "all",
          { name: "large", rules: [{ name: "size", sql: "size = 'large'" }] },
          {
            name: "eu",
            rules: [{ name: "region", correlation: { Properties: { region: "eu" } } }],
          },
        ],
      },
    ],
  },
  readyWithinMs: 240_000,
  async use(started) {
    // AC-08.3: a queue, with the connection string for this machine.
    await roundTrip(started, "hello", { to: "orders.created", from: "orders.created" });
    await roundTrip(started, "later", { to: "slow", from: "slow" });
  },
  checks: {
    async "AC-08.3: a topic delivers to its subscriptions, and rules filter"(started) {
      const to = "payments";
      await roundTrip(started, "plain", { to, from: [to, "all"] });
      await roundTrip(started, "big", { to, from: [to, "large"] }, { size: "large" });
      await roundTrip(started, "european", { to, from: [to, "eu"] }, { region: "eu" });
    },
  },
  seed: { inapplicable: "queues and topics come from the parameters" },
  data: { inapplicable: "the emulator keeps nothing when it stops" },
});
