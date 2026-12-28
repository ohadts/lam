import { describeDocker } from "@lam/testkit";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { NestedDocker, buildNestedDocker } from "./dind.test-support.js";

const PROJECT = `lamVersion: 1
name: shop
assets:
  mq: { use: rabbitmq, with: { queues: [orders] } }
`;
/**
 * Turns the installed CLI into the next release: RabbitMQ gets version 1.1.0 with another generator,
 * and the index lists both. KEEP=no forgets the version that was released.
 */
const NEXT_RELEASE = `
const fs = require("fs");
const dist = "/usr/local/lib/node_modules/lamctl/dist/";
const sha = (data) => "sha256:" + require("crypto").createHash("sha256").update(data).digest("hex");
const folder = dist + "assets/rabbitmq/";
const manifest = fs.readFileSync(folder + "asset.lam.yaml", "utf8").replace("version: 1.0.0", "version: 1.1.0");
fs.writeFileSync(folder + "asset.lam.yaml", manifest);
fs.writeFileSync(folder + "generator.mjs", "throw new Error('the generator of the new release');");
const index = JSON.parse(fs.readFileSync(dist + "release-index.json", "utf8"));
const released = index.assets.rabbitmq["1.0.0"];
index.assets.rabbitmq["1.1.0"] = { ...released, generator: sha(fs.readFileSync(folder + "generator.mjs")) };
if (process.env.KEEP === "no") delete index.assets.rabbitmq["1.0.0"];
fs.writeFileSync(dist + "release-index.json", JSON.stringify(index));
`;

/** A project from the previous release, moved in a bundle to a computer with the next one. */
describeDocker("the next release of lamctl", () => {
  let old: NestedDocker;
  let next: NestedDocker;

  beforeAll(async () => {
    await buildNestedDocker();
    [old, next] = await Promise.all([
      NestedDocker.start("release-old", { store: "containerd" }),
      NestedDocker.start("release-next", { store: "containerd", offline: true }),
    ]);
    await old.install(inject("lamPackage"));
    await next.installFrom(old);
    await old.write("lam.yaml", PROJECT);
    await old.run("lamctl install; lamctl pull; lamctl bundle -o /home/lam/shop.tar");
    await old.root("mv /home/lam/shop.tar /shop.tar");
    await old.copyTo(next, "/shop.tar");
    for (const file of ["lam.yaml", "lam.lock"]) {
      await next.write(file, `${(await old.run(`cat ${file}`)).stdout}\n`);
    }
  }, 600_000);
  afterAll(() => Promise.all([old?.remove(), next?.remove()]));

  it("AC-12.15: refuses the bundle when it lost what was released", async () => {
    await next.root("cp -r /usr/local/lib/node_modules/lamctl/dist /dist");
    await next.root(`cat > /next.cjs`, { input: NEXT_RELEASE });
    await next.root("KEEP=no node /next.cjs");
    const { stderr, exitCode } = await next.run("lamctl bundle load /shop.tar", { reject: false });
    expect(stderr).toContain("built-in asset rabbitmq 1.0.0 was never released");
    expect(exitCode).toBe(3);
    await next.root(
      "rm -r /usr/local/lib/node_modules/lamctl/dist; mv /dist /usr/local/lib/node_modules/lamctl/dist",
    );
  });

  it("AC-12.15: runs what the project is locked to, with no question and no upgrade", async () => {
    await next.root("node /next.cjs");
    const lock = (await next.run("cat lam.lock")).stdout;
    expect(lock).toContain("1.0.0");
    // A home nobody has used: no approval, no cache.
    await next.run("rm -rf /home/lam/*");
    await next.run("lamctl bundle load /shop.tar");
    const up = await next.run("lamctl up --offline 2>&1");
    expect(up.stdout).not.toMatch(/generator|allow/i);
    const { stdout } = await next.run("lamctl exec mq -- rabbitmqctl list_queues --quiet name");
    expect(stdout).toContain("orders");
    expect((await next.run("cat lam.lock")).stdout).toBe(lock);
    expect((await next.run("lamctl list")).stdout).toContain("rabbitmq");
    // New projects get the new version, whose generator fails here.
    await next.run("lamctl down");
  });
});
