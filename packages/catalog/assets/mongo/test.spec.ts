import { MongoClient } from "mongodb";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

async function withClient(
  { outputs }: Started,
  use: (client: MongoClient) => Promise<void>,
): Promise<void> {
  const client = new MongoClient(outputs.url!, { serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    await use(client);
  } finally {
    await client.close();
  }
}

const read = (started: Started) =>
  withClient(started, async (client) => {
    const found = await client.db().collection("notes").findOne({ text: "kept" });
    expect(found).not.toBeNull();
  });

describeAsset(import.meta.url, {
  params: { password: "p@ss/w:rd$1", replicaSet: true },
  others: { single: { use: "mongo" } },
  async use(started) {
    await withClient(started, async (client) => {
      const notes = client.db().collection("notes");
      await notes.insertOne({ text: "first" });
      // Transactions only work in a replica set.
      await client.withSession((session) =>
        session.withTransaction(async () => {
          await notes.insertOne({ text: "kept" }, { session });
        }),
      );
    });
    await read(started);
    const answer = await started.exec(
      ["mongosh", "--quiet", "--eval", "config.get('enableTelemetry')"],
      {
        instance: "single",
      },
    );
    expect(answer.trim()).toBe("false");
  },
  persists: read,
});
