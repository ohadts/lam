import { describeDocker } from "@lam/testkit";
import { afterAll, beforeAll, expect, it } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import { NestedDocker, buildNestedDocker } from "./dind.test-support.js";
import { buildStandalone, removeStandalone } from "./docker-sandbox.test-support.js";

/**
 * Notes in its volume what lamctl did: every start of the container with a number of its own, the hook
 * with the number of the start it belongs to, and every run of the seed.
 */
const ASSET = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: diary, version: 1.0.0 }
spec:
  parameters:
    token: { type: string, secret: true, default: not-so-secret }
  services:
    main:
      image: busybox:1.37
      env: { TOKEN: "\${params.token}" }
      command:
        - sh
        - -c
        - "trap 'exit 0' TERM; head -c 9 /dev/urandom | base64 > /tmp/start; cat /tmp/start >> /data/starts; sleep 2; touch /tmp/ready; while :; do sleep 0.1; done"
      volumes: [{ name: data, path: /data }]
      readiness: { exec: [test, -e, /tmp/ready], interval: 200ms, timeout: 2s, retries: 50 }
  outputs: { name: "\${instance.name}" }
  hooks:
    postStart:
      - { name: note, exec: { service: main, command: [sh, -c, "cat /tmp/start >> /data/hooks"] } }
  data:
    compatibility: diary-1
    seed:
      accepts: { rows: { kind: file } }
      run:
        - copyTo: { service: main, from: "\${seed.rows}", to: /tmp/rows }
        - { name: load, exec: { service: main, command: [sh, -c, "cat /tmp/rows >> /data/rows; sleep 4"] } }
`;
const PROJECT = `lamVersion: 1
name: shop
assets:
  notes: { use: ./diary.lam.yaml, seed: { rows: ./rows.txt } }
env: { outputs: [{ format: dotenv, path: .env.lam }] }
`;
const TIMEOUT = { timeout: 300_000 };

describeDocker("a computer that stops in the middle", () => {
  let bundle: string;
  let machine: NestedDocker;

  beforeAll(async () => {
    [bundle] = await Promise.all([buildStandalone(), buildNestedDocker()]);
    machine = await NestedDocker.start("recovery", { bundle, store: "containerd" });
    await machine.write("diary.lam.yaml", ASSET);
    await machine.write("rows.txt", "one\n");
    await machine.write("lam.yaml", PROJECT);
    await machine.run("lamctl install; lamctl pull");
  }, 300_000);
  afterAll(async () => {
    await machine?.remove();
    await removeStandalone(bundle);
  });

  const CONTAINER = "$(docker ps -q --filter label=dev.lam.instance=notes | head -n 1)";
  const inside = (script: string) => `docker exec ${CONTAINER} sh -c '${script}'`;
  const file = async (name: string) =>
    (await machine.run(inside(`cat /data/${name} 2>/dev/null || true`))).stdout
      .split("\n")
      .filter(Boolean);

  /** Start a command, wait until \`reached\` succeeds, and cut the power. */
  async function interrupt(command: string, reached: string): Promise<void> {
    await machine.run(`nohup ${command} > /tmp/interrupted.log 2>&1 &`);
    for (let tries = 0; ; tries++) {
      if ((await machine.run(reached, { reject: false })).exitCode === 0) break;
      if (tries === 200) {
        throw new Error(`${reached}\n${(await machine.run("cat /tmp/interrupted.log")).stdout}`);
      }
      await delay(50);
    }
    await machine.restart();
  }

  /** No lock, and no copy of the data under a temporary name. */
  async function expectNoRemains(): Promise<void> {
    const { stdout } = await machine.run(
      "find . /home/lam -name '*.tmp' -o -name lock.pid -o -name '*.lock'",
    );
    expect(stdout.split("\n").filter((line) => line !== "./lam.lock" && line !== "")).toEqual([]);
  }

  /** Every start got its hook once, and nothing is left of the interrupted command. */
  async function expectClean(): Promise<void> {
    const hooks = await file("hooks");
    expect(new Set(hooks).size).toBe(hooks.length);
    expect(hooks.at(-1)).toBe((await file("starts")).at(-1));
    await expectNoRemains();
    const { stdout: volumes } = await machine.root(
      "docker volume ls -q --filter label=dev.lam.project",
    );
    expect(volumes.split("\n")).toHaveLength(1);
    const { stdout: helpers } = await machine.root("docker ps -aq --filter label=dev.lam.helper");
    expect(helpers).toBe("");
  }

  it("AC-12.12: an interrupted install changes nothing or everything", TIMEOUT, async () => {
    const before = (await machine.run("cat lam.yaml lam.lock")).stdout;
    for (const seconds of ["0.15", "0.25", "0.35", "0.5", "0.8"]) {
      const kill = "timeout -s KILL";
      await machine.run(`${kill} ${seconds} lamctl install ./diary.lam.yaml --as more`, {
        reject: false,
      });
      await machine.run("lamctl list --json; lamctl install");
      if ((await machine.run("lamctl list")).stdout.includes("more"))
        await machine.run("lamctl uninstall more -y");
      // The formatting of the list may stay as the edit left it.
      expect((await machine.run("cat lam.yaml lam.lock")).stdout.replaceAll(/\s/g, "")).toBe(
        before.replaceAll(/\s/g, ""),
      );
    }
  });

  it("AC-12.12: an up that stopped before the seed goes on", TIMEOUT, async () => {
    await interrupt("lamctl up", `test -n "${CONTAINER}"`);
    await machine.run("lamctl up");
    expect(await file("rows")).toEqual(["one"]);
    await expectClean();
  });

  it("AC-12.12: a seed that stopped halfway is never repeated by itself", TIMEOUT, async () => {
    await machine.run("lamctl down --volumes -y");
    await interrupt("lamctl up", inside("test -s /data/rows"));
    const { stderr, exitCode } = await machine.run("lamctl up", { reject: false });
    expect(stderr).toContain("LAM_E_SEED_INCOMPLETE");
    expect(exitCode).not.toBe(0);
    await machine.run("lamctl reset notes -y");
    expect(await file("rows")).toEqual(["one"]);
    await expectClean();
  });

  it("AC-12.12: a reset that stopped ends with new data, seeded once", TIMEOUT, async () => {
    await machine.run(inside("echo mine >> /data/rows"));
    await interrupt("lamctl reset notes -y", `test -z "${CONTAINER}"`);
    const { exitCode } = await machine.run("lamctl up", { reject: false });
    if (exitCode !== 0) await machine.run("lamctl reset notes -y");
    const rows = await file("rows");
    // Stopped before anything was deleted, or after.
    expect([["one"], ["one", "mine"]]).toContainEqual(rows);
    await machine.run("lamctl reset notes -y");
    expect(await file("rows")).toEqual(["one"]);
    await expectClean();
  });

  it("AC-12.12: a restore that stopped keeps the data of before", TIMEOUT, async () => {
    await machine.run(inside("echo saved >> /data/rows"));
    await machine.run("lamctl snapshot notes good");
    await machine.run(inside("echo live >> /data/rows"));
    const volumes = "docker volume ls -q --filter label=dev.lam.project | wc -l";
    await interrupt("lamctl restore notes good -y", `test "$(${volumes})" -gt 1`);
    const { stderr } = await machine.run("lamctl up");
    expect(await file("rows"), stderr).toEqual(["one", "saved", "live"]);
    await expectNoRemains();
    await machine.run("lamctl restore notes good -y");
    expect(await file("rows")).toEqual(["one", "saved"]);
    await machine.run("lamctl restart notes");
    expect(await file("rows")).toEqual(["one", "saved"]);
  });
});
