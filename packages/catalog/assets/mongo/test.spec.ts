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
  // One instance with both kinds of files, and one with a single kind.
  others: { single: { use: "mongo", seed: { json: "./seed/json" } } },
  files: {
    "seed/js/1.js": 'db.seeded.insertOne({ text: "from js" });\r\n',
    "seed/json/imported.json": '[{ "text": "from json" }]\r\n',
  },
  seed: {
    sources: { js: "./seed/js", json: "./seed/json" },
    async loaded(started) {
      await withClient(started, async (client) => {
        expect(await client.db().collection("seeded").findOne()).toMatchObject({ text: "from js" });
        const imported = await client.db().collection("imported").findOne();
        expect(imported).toMatchObject({ text: "from json" });
      });
      const count = await started.exec(
        [
          "sh",
          "-c",
          'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin "$MONGO_INITDB_DATABASE" --eval "db.imported.countDocuments()"',
        ],
        { instance: "single" },
      );
      expect(count.trim()).toBe("1");
    },
  },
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
  data: {
    persists: read,
    async destroy(started) {
      await withClient(started, async (client) => {
        await client.db().dropDatabase();
      });
    },
  },
});
