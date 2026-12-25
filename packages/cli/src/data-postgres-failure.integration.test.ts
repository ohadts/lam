import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { expect, it } from "vitest";
import { copyFolder, statusOf } from "./docker-sandbox.test-support.js";
import { postgresProject, repo, sql, volumesOf } from "./postgres.test-support.js";

describeDocker("broken dumps of PostgreSQL", () => {
  it.each(["app", "Shop-owner"])(
    "AC-06.17: an SQL error in a dump or a failed dump changes nothing, as %s",
    async (user) => {
      const box = await postgresProject(18303, user, "./assets/pg/asset.lam.yaml");
      const source = join(repo, "packages/catalog/assets/postgres");
      await copyFolder(source, join(box.dir, "assets/pg"));
      const manifest = await box.read("assets/pg/asset.lam.yaml");
      const broken = manifest.replace(
        /^( *)set -o pipefail$/m,
        "$1set -o pipefail\n$1echo 'SELECT * FROM nowhere;'",
      );
      expect(broken).not.toBe(manifest);
      await box.write("assets/pg/asset.lam.yaml", broken);
      await box.ok("up");
      await sql(box, "orders", "CREATE TABLE notes AS SELECT 'mine' AS text");
      await box.ok("snapshot", "db", "broken");
      await sql(box, "orders", "UPDATE notes SET text = 'live'");
      const volumes = await volumesOf(box);

      const { code, stderr } = await box.lam(["restore", "db", "broken", "-y"]);
      expect(code).toBe(8);
      expect(stderr).toContain("LAM_E_SNAPSHOT_FAILED");
      expect(stderr).toContain('relation "nowhere" does not exist');
      expect(stderr).toContain("its original data is unchanged");
      expect((await statusOf(box))["db/main"]?.state).not.toBe("running");
      expect(await volumesOf(box)).toEqual(volumes);
      await box.ok("up");
      expect(await sql(box, "orders", "SELECT text FROM notes")).toEqual(["live"]);

      // pg_dump cannot connect to this one.
      await sql(box, "postgres", "ALTER DATABASE orders_test ALLOW_CONNECTIONS false");
      const failed = await box.lam(["snapshot", "db", "partial"]);
      expect(failed.code).toBe(8);
      expect(failed.stderr).toContain("orders_test");
      const { stdout } = await box.ok("snapshots", "--json");
      expect(stdout).toContain('"broken"');
      expect(stdout).not.toContain('"partial"');
    },
  );
});
