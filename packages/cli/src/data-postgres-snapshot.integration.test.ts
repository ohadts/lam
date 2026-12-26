import { describeDocker } from "@lam/testkit";
import { expect, it } from "vitest";
import { statusOf } from "./docker-sandbox.test-support.js";
import { postgresProject, sql, volumesOf } from "./postgres.test-support.js";

describeDocker("snapshots of PostgreSQL", () => {
  it("AC-06.3: a snapshot covers databases, roles and what is in the way", async () => {
    const box = await postgresProject(18302, "app");
    await box.ok("up");
    await sql(
      box,
      "orders",
      "CREATE TABLE notes (text text); INSERT INTO notes VALUES ('kept'); CREATE ROLE reader; GRANT SELECT ON notes TO reader",
    );
    await sql(box, "orders_test", "CREATE TABLE checks AS SELECT 'second' AS text");
    await sql(box, "postgres", "CREATE TABLE extras AS SELECT 'third' AS text");
    await box.ok("snapshot", "db", "good");

    await sql(
      box,
      "orders",
      "CREATE TABLE later (id int); UPDATE notes SET text = 'changed'; REVOKE ALL ON notes FROM reader; DROP ROLE reader",
    );
    await sql(box, "postgres", "DROP TABLE extras");
    await sql(box, "postgres", "DROP DATABASE orders_test");
    expect((await box.lam(["restore", "db", "good"])).code).toBe(2);
    await box.ok("restore", "db", "good", "-y");

    expect(await sql(box, "orders", "SELECT text FROM notes")).toEqual(["kept"]);
    expect(await sql(box, "orders", "SELECT to_regclass('later') IS NULL")).toEqual(["t"]);
    expect(
      await sql(box, "orders", "SELECT has_table_privilege('reader', 'notes', 'SELECT')"),
    ).toEqual(["t"]);
    expect(await sql(box, "orders_test", "SELECT text FROM checks")).toEqual(["second"]);
    expect(await sql(box, "postgres", "SELECT text FROM extras")).toEqual(["third"]);
    expect(await volumesOf(box)).toHaveLength(1);
  });

  it("AC-06.14: a new major version gets the data through a snapshot", async () => {
    const box = await postgresProject(18302, "app");
    await box.ok("up");
    await sql(box, "orders", "CREATE TABLE notes AS SELECT 'kept' AS text");
    const before = await volumesOf(box);
    const { containerId } = (await statusOf(box))["db/main"]!;
    const old = await box.read("lam.yaml");
    const upgraded = old.replace("postgres@16", "postgres@17");
    await box.write("lam.yaml", upgraded);
    const { code, stderr } = await box.lam(["up"]);
    expect(code).toBe(7);
    expect(stderr).toContain("LAM_E_VOLUME_INCOMPATIBLE");
    expect(stderr).toContain("lamctl restore db before-upgrade");
    expect(await volumesOf(box)).toEqual(before);

    await box.write("lam.yaml", old);
    expect((await statusOf(box))["db/main"]!.containerId).toBe(containerId);
    await box.ok("snapshot", "db", "before-upgrade");
    await box.write("lam.yaml", upgraded);
    await box.ok("restore", "db", "before-upgrade", "-y");
    expect(await sql(box, "orders", "SELECT text FROM notes")).toEqual(["kept"]);
    expect((await sql(box, "orders", "SHOW server_version"))[0]).toMatch(/^17/);
  });
});
