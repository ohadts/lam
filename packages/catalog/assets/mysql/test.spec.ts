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
  persists: read,
});
