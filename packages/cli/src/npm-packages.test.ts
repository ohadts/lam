import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PackageServer,
  TIMEOUT,
  entriesOf,
  forgetHome,
  lockOf,
  manifest,
} from "./registries.test-support.js";
import { Sandbox } from "./sandbox.test-support.js";

describe("npm packages", () => {
  const PACKAGE = "@acme/lam-asset-foo";

  it(
    "AC-10.4, AC-10.9: installs a scoped package by reference and by registry",
    TIMEOUT,
    async () => {
      const box = await Sandbox.project("assets: {}\n");
      const server = await PackageServer.start(box);
      await server.publish(PACKAGE, "1.0.0", { "asset.lam.yaml": manifest("foo", "1.0.0") });
      await server.publish(PACKAGE, "1.2.0", { "asset.lam.yaml": manifest("foo", "1.2.0") });
      await server.publish(PACKAGE, "2.0.0", { "asset.lam.yaml": manifest("foo", "2.0.0") });
      await box.ok("install", `npm:${PACKAGE}@^1`);
      expect(await entriesOf(box)).toMatchObject({
        foo: { source: "npm", npm: { package: PACKAGE, version: "1.2.0" } },
      });
      await box.ok("registry", "add", "acme", "@acme");
      await box.ok("install", "acme/foo", "--as", "other");
      expect(await lockOf(box)).toContain("version: 2.0.0");
      const missing = await box.lam(["install", "npm:@acme/lam-asset-bar"]);
      expect(missing.stderr).toContain("there is no npm package @acme/lam-asset-bar");
    },
  );

  it(
    "AC-10.10, AC-10.12: refuses a replaced package, and never runs its code",
    TIMEOUT,
    async () => {
      const box = await Sandbox.project("assets: {}\n");
      const server = await PackageServer.start(box);
      const files = {
        "asset.lam.yaml": manifest("foo", "1.0.0", { extra: "  generator: ./generate.mjs\n" }),
        "generate.mjs": "export default () => ({ files: [], env: {} });\n",
        "pwned.js": 'require("fs").writeFileSync("pwned", "")',
      };
      await server.publish(PACKAGE, "1.0.0", files);
      const refused = await box.lam(["install", `npm:${PACKAGE}`]);
      expect(refused.stderr).toContain("LAM_E_GENERATOR_UNTRUSTED");
      await box.ok("install", `npm:${PACKAGE}`, "--allow-generators");

      const changed = files["generate.mjs"].replace("env: {}", 'env: { A: "b" }');
      await server.publish(PACKAGE, "1.0.0", { ...files, "generate.mjs": changed });
      forgetHome(box);
      box.env.npm_config_cache = join(box.root, "npm-cache-2");
      expect((await box.lam(["install"])).stderr).toContain("LAM_E_LOCK_MISMATCH");
      expect((await box.lam(["update"])).stderr).toContain("LAM_E_GENERATOR_UNTRUSTED");
      await box.ok("update", "--allow-generators");
      const names = await readdir(box.root, { recursive: true });
      expect(names.filter((name) => /pwned$/.test(name))).toEqual([]);
    },
  );
});

describe("built-ins of earlier releases", () => {
  it("AC-10.15: come from the released package, and then from the cache", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: { main: { use: db } }\n");
    const server = await PackageServer.start(box, { isDefault: true });
    const extra = "  generator: ./generate.mjs\n";
    const old = {
      "asset.lam.yaml": manifest("db", "1.0.0", { extra }),
      "generate.mjs": 'export default () => ({ files: [], env: { FROM: "old" } });\n',
    };
    const inCatalog = async (files: Record<string, string>): Promise<void> => {
      for (const [path, text] of Object.entries(files)) {
        await box.write(`../catalog/db/${path}`, text);
      }
    };
    await inCatalog(old);
    box.services = {
      catalogDir: join(box.root, "catalog"),
      releaseIndex: { indexVersion: 1, assets: {} },
    };
    await box.ok("install");
    const lock = await lockOf(box);

    // A newer CLI, on a computer that never had the older one.
    const { files, manifest: identity } = (await entriesOf(box)).main!;
    const released = {
      manifest: identity.digest,
      files,
      package: { name: "lamctl", version: "1.0.0" },
    };
    box.services.releaseIndex = { indexVersion: 1, assets: { db: { "1.0.0": released } } };
    await inCatalog({
      "asset.lam.yaml": manifest("db", "2.0.0", { extra }),
      "generate.mjs": 'export default () => ({ files: [], env: { FROM: "new" } });\n',
    });
    await server.publish("lamctl", "1.0.0", {
      "pwned.js": 'require("fs").writeFileSync("pwned", "")',
      ...Object.fromEntries(
        Object.entries(old).map(([path, text]) => [`dist/assets/db/${path}`, text]),
      ),
    });
    forgetHome(box);
    expect(await box.lam(["up", "--offline"])).toMatchObject({ code: 6 });
    await box.ok("up");
    server.packages.clear();
    box.runtime.calls.length = 0;
    const plan = JSON.parse((await box.ok("plan", "--json")).stdout) as unknown;
    expect(JSON.stringify(plan)).toContain('"FROM":"old"');
    const offline = await box.ok("up", "--offline");
    expect(offline.stderr).toBe("");
    expect(await lockOf(box)).toBe(lock);
    const names = await readdir(box.root, { recursive: true });
    expect(names.filter((name) => /pwned$/.test(name))).toEqual([]);
  });
});
