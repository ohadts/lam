import {
  EventHubConsumerClient,
  EventHubProducerClient,
  earliestEventPosition,
} from "@azure/event-hubs";
import { Kafka, logLevel } from "kafkajs";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

/** Read a hub from its beginning until an event arrives. */
async function expectEvent({ outputs }: Started, group: string, text: string): Promise<void> {
  const client = new EventHubConsumerClient(group, outputs.connectionString!, "orders");
  try {
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => {
        reject(new Error(`"${text}" did not arrive`));
      }, 30_000);
      client.subscribe(
        {
          processEvents: (events) => {
            if (events.some(({ body }) => String(body) === text)) {
              clearTimeout(late);
              resolve();
            }
            return Promise.resolve();
          },
          processError: (error) => {
            clearTimeout(late);
            reject(error);
            return Promise.resolve();
          },
        },
        { startPosition: earliestEventPosition },
      );
    });
  } finally {
    await client.close();
  }
}

describeAsset(import.meta.url, {
  license: "azure-event-hubs",
  params: { hubs: [{ name: "orders", partitions: 2, consumerGroups: ["billing"] }, "audit"] },
  readyWithinMs: 180_000,
  async use(started) {
    // AC-08.5: the library of Azure, with the connection string for this machine.
    const producer = new EventHubProducerClient(started.outputs.connectionString!, "orders");
    try {
      expect(await producer.getPartitionIds()).toHaveLength(2);
      await producer.sendBatch([{ body: "created" }]);
    } finally {
      await producer.close();
    }
    await expectEvent(started, "$Default", "created");
    await expectEvent(started, "billing", "created");
  },
  checks: {
    async "AC-08.10: a Kafka client produces and consumes"({ outputs }) {
      const kafka = new Kafka({
        clientId: "conformance",
        brokers: [outputs.kafkaBootstrap!],
        logLevel: logLevel.NOTHING,
        ssl: false,
        sasl: {
          mechanism: "plain",
          username: "$ConnectionString",
          password: outputs.kafkaConnectionString!,
        },
      });
      const producer = kafka.producer();
      await producer.connect();
      await producer.send({ topic: "audit", messages: [{ value: "over kafka" }] });
      await producer.disconnect();
      const consumer = kafka.consumer({ groupId: "$Default" });
      try {
        await consumer.connect();
        await consumer.subscribe({ topics: ["audit"], fromBeginning: true });
        const seen = await new Promise<string>((resolve, reject) => {
          setTimeout(() => {
            reject(new Error("no message arrived"));
          }, 60_000).unref();
          consumer
            .run({
              eachMessage: ({ message }) => {
                resolve(String(message.value));
                return Promise.resolve();
              },
            })
            .catch(reject);
        });
        expect(seen).toBe("over kafka");
      } finally {
        await consumer.disconnect();
      }
    },
  },
  seed: { inapplicable: "hubs and consumer groups come from the parameters" },
  data: { inapplicable: "the emulator keeps nothing when it stops" },
});
