import { Kafka, logLevel } from "kafkajs";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

const clientOf = ({ outputs }: Started) =>
  new Kafka({
    clientId: "conformance",
    brokers: [outputs.bootstrapServers!],
    logLevel: logLevel.NOTHING,
    connectionTimeout: 5_000,
  });

/** Read a topic from its beginning until a message arrives. */
async function expectMessage(started: Started, text: string): Promise<void> {
  const consumer = clientOf(started).consumer({ groupId: `group-${Date.now()}` });
  try {
    await consumer.connect();
    await consumer.subscribe({ topics: ["orders"], fromBeginning: true });
    const seen: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => {
        reject(new Error(`"${text}" did not arrive, only: ${seen.join(", ")}`));
      }, 30_000);
      const eachMessage = ({ message }: { message: { value: Buffer | null } }) => {
        seen.push(String(message.value));
        if (seen.includes(text)) {
          clearTimeout(late);
          resolve();
        }
        return Promise.resolve();
      };
      consumer.run({ eachMessage }).catch(reject);
    });
  } finally {
    await consumer.disconnect();
  }
}

/** Kafka's own tools, in the container of another instance (AC-05.3). */
const inOtherContainer = (started: Started, script: string) =>
  started.exec(["sh", "-ec", `export KAFKA_HEAP_OPTS=-Xmx128m; cd /opt/kafka/bin; ${script}`], {
    instance: "other",
  });

describeAsset(import.meta.url, {
  params: { topics: [{ name: "orders", partitions: 3 }, { name: "audit.log" }] },
  others: { other: { use: "kafka" } },
  readyWithinMs: 120_000,
  async use(started) {
    const admin = clientOf(started).admin();
    await admin.connect();
    const { topics } = await admin.fetchTopicMetadata({ topics: ["orders", "audit.log"] });
    await admin.disconnect();
    expect(topics.map(({ name, partitions }) => [name, partitions.length]).sort()).toEqual([
      ["audit.log", 1],
      ["orders", 3],
    ]);

    const producer = clientOf(started).producer();
    await producer.connect();
    await producer.send({ topic: "orders", messages: [{ value: "from the host" }] });
    await producer.disconnect();
    await expectMessage(started, "from the host");
  },
  checks: {
    async "AC-05.3: this machine and another container read what the other wrote"(started) {
      const { bootstrapServers } = started.internal;
      expect(bootstrapServers).toBe("it-main:9092");
      await inOtherContainer(
        started,
        `echo "from a container" | ./kafka-console-producer.sh --bootstrap-server ${bootstrapServers} --topic orders`,
      );
      const seen = await inOtherContainer(
        started,
        `./kafka-console-consumer.sh --bootstrap-server ${bootstrapServers} --topic orders --from-beginning --max-messages 2 --timeout-ms 20000`,
      );
      expect(seen).toContain("from the host");
      await expectMessage(started, "from a container");
    },
  },
  seed: {
    inapplicable: "topics come from the parameters, and messages have no common file format",
  },
  data: {
    persists: (started) => expectMessage(started, "from a container"),
    async destroy(started) {
      const partitions = [0, 1, 2].map((partition) => ({ topic: "orders", partition, offset: -1 }));
      const records = JSON.stringify({ version: 1, partitions });
      await started.exec([
        "sh",
        "-ec",
        `export KAFKA_HEAP_OPTS=-Xmx128m; echo '${records}' > /tmp/records.json; /opt/kafka/bin/kafka-delete-records.sh --bootstrap-server ${started.internal.bootstrapServers} --offset-json-file /tmp/records.json`,
      ]);
    },
  },
});
