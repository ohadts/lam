import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { expect, it } from "vitest";
import { copyFolder } from "./docker-sandbox.test-support.js";
import { SEED, postgresProject, repo, sql } from "./postgres.test-support.js";
import type { Sandbox } from "./sandbox.test-support.js";

const countOrders = async (box: Sandbox) =>
  Number((await sql(box, "orders", "SELECT count(*) FROM orders"))[0]);

describeDocker("the seed of PostgreSQL", () => {
  it("AC-06.1, AC-06.2: seeds once, and again after a reset", async () => {
    // examples/lam.yaml, reduced to its database.
    const box = await postgresProject(18301, "app", "postgres@16", SEED);
    await copyFolder(join(repo, "examples/lam/db"), join(box.dir, "lam/db"));
    await box.ok("up");
    expect(await countOrders(box)).toBe(3);
    await sql(box, "orders", "INSERT INTO orders (customer_id, total_cents) VALUES (7, 1)");
    await box.ok("up");
    expect(await countOrders(box)).toBe(4);
    await box.ok("down");
    await box.ok("up");
    expect(await countOrders(box)).toBe(4);

    await box.ok("reset", "db", "-y");
    expect(await countOrders(box)).toBe(3);
  });

  it("AC-06.17: a seed with an SQL error is not tried again", async () => {
    const box = await postgresProject(18301, "app", "postgres@16", SEED);
    await box.write(
      "lam/db/init/1.sql",
      "SELECT * FROM nowhere;\nCREATE TABLE after_error (id int);\n",
    );
    const first = await box.lam(["up"]);
    expect(first.code).toBe(8);
    expect(first.stderr).toContain("LAM_E_SEED_FAILED");
    expect(first.stderr).toContain('relation "nowhere" does not exist');
    const second = await box.lam(["up"]);
    expect(second.code).toBe(8);
    expect(second.stderr).toContain("LAM_E_SEED_INCOMPLETE");
    expect(await sql(box, "orders", "SELECT to_regclass('after_error') IS NULL")).toEqual(["t"]);
    await box.write("lam/db/init/1.sql", "CREATE TABLE after_error (id int);\n");
    await box.ok("reset", "db", "-y");
    expect(await sql(box, "orders", "SELECT to_regclass('after_error') IS NULL")).toEqual(["f"]);
  });
});
