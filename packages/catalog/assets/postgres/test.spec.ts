import pg from "pg";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

async function query({ outputs }: Started, sql: string, database = outputs.database) {
  const client = new pg.Client({ connectionString: outputs.url, database });
  await client.connect();
  try {
    return (await client.query<Record<string, unknown>>(sql)).rows;
  } finally {
    await client.end();
  }
}

describeAsset(import.meta.url, {
  params: {
    user: "Shop-owner",
    password: "p@ss/w:rd #1",
    databases: ["app", "Reports"],
    extensions: ["pgcrypto", "uuid-ossp"],
  },
  files: {
    // Windows line endings, and an order that matters.
    "seed/1-schema.sql": "CREATE TABLE seeded (text text);\r\n",
    "seed/2-data.sql": "INSERT INTO seeded VALUES ('from the seed');\r\n",
  },
  seed: {
    sources: { sql: "./seed" },
    async loaded(started) {
      expect(await query(started, "SELECT text FROM seeded")).toEqual([{ text: "from the seed" }]);
    },
  },
  async use(started) {
    await query(started, "CREATE TABLE notes (text text); INSERT INTO notes VALUES ('kept')");
    expect(await query(started, "SELECT text FROM notes")).toEqual([{ text: "kept" }]);
    for (const database of ["app", "Reports"]) {
      const rows = await query(started, "SELECT extname FROM pg_extension", database);
      expect(rows.map(({ extname }) => extname)).toEqual(
        expect.arrayContaining(["pgcrypto", "uuid-ossp"]),
      );
    }
  },
  data: {
    async persists(started) {
      expect(await query(started, "SELECT text FROM notes")).toEqual([{ text: "kept" }]);
    },
    async destroy(started) {
      await query(started, "DROP TABLE notes; DELETE FROM seeded");
    },
  },
});
