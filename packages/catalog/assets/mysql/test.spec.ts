import mysql from "mysql2/promise";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

async function query({ outputs }: Started, ...statements: string[]): Promise<unknown> {
  const connection = await mysql.createConnection(outputs.url!);
  try {
    let result: unknown;
    for (const sql of statements) [result] = await connection.query(sql);
    return result;
  } finally {
    await connection.end();
  }
}

const read = async (started: Started) => {
  expect(await query(started, "SELECT text FROM reports.notes")).toEqual([{ text: "kept" }]);
};

describeAsset(import.meta.url, {
  params: { password: 'p@ss/w:rd $1 #"', databases: ["app", "reports"] },
  readyWithinMs: 120_000,
  files: {
    "seed/1-schema.sql": "CREATE TABLE seeded (text varchar(20));\r\n",
    "seed/2-data.sql": "INSERT INTO seeded VALUES ('from the seed');\r\n",
  },
  seed: {
    sources: { sql: "./seed" },
    async loaded(started) {
      expect(await query(started, "SELECT text FROM seeded")).toEqual([{ text: "from the seed" }]);
    },
  },
  async use(started) {
    // Both databases belong to the user.
    await query(
      started,
      "CREATE TABLE own (id int)",
      "CREATE TABLE reports.notes (text varchar(20))",
      "INSERT INTO reports.notes VALUES ('kept')",
    );
    await read(started);
  },
  data: {
    persists: read,
    async destroy(started) {
      await query(started, "DROP TABLE reports.notes", "DELETE FROM seeded");
    },
  },
});
