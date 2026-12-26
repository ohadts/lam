import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LamError, type SnapshotEntry, type StateFile } from "@lam/core";
import { SnapshotsOutputSchema } from "@lam/testkit";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

interface Options {
  version?: string;
  volumes?: string[];
  requires?: string;
  env?: string;
  data?: string;
}

const asset = (
  name: string,
  { version = "1.0.0", volumes = ["data"], requires = "[]", env = "{}", data = "" }: Options = {},
) => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: ${version} }
spec:
  parameters:
    engine: { type: string, default: "16" }
    token: { type: string, default: hunter2secret, secret: true }
  requires: ${requires}
  services:
    main:
      image: example/${name}:1
      env: ${env}
      volumes: [${volumes.map((volume) => `{ name: ${volume}, path: /${volume} }`).join(", ")}]
      ports: [{ name: http, container: 80 }]
      readiness: { exec: [ready], interval: 10ms, timeout: 1s, retries: 2 }
  outputs: { url: "http://\${service.main.host}:\${service.main.ports.http}" }
  env: { common: { ${name.toUpperCase()}_URL: "\${outputs.url}" } }
  data:
    compatibility: "${name}-\${params.engine}"
${data}`;

const SEED = `    seed:
      accepts: { sql: { kind: directory, glob: "*.sql" }, extra: { kind: file } }
      run:
        - copyTo: { service: main, from: "\${seed.sql}", to: /tmp/sql }
        - { name: first script, exec: { service: main, command: [load, one] } }
        - { name: second script, exec: { service: main, command: [load, two] } }
        - copyTo: { service: main, from: "\${seed.extra}", to: /tmp/extra }
`;
const DUMP = `    snapshot:
      strategy: exec
      dump: { service: main, command: [dump], stdoutTo: dump.sql }
      restore: { service: main, command: [undump], stdinFrom: dump.sql }
`;
const DB = { data: SEED };
const APP = asset("app", {
  requires: "[{ as: db, asset: db }]",
  env: '{ DB: "${requires.db.outputs.url}" }',
});

/** Volume the instance uses now, by its logical name. */
const volumeOf = async (box: Sandbox, name = "db", volume = "data"): Promise<string> =>
  (await stateOf(box)).volumes[`${name}/${volume}`]!.name;

const stateOf = async (box: Sandbox): Promise<StateFile> =>
  JSON.parse(await box.read(".lam/state.json")) as StateFile;

const dataOf = async (box: Sandbox, name = "db", volume = "data") =>
  box.runtime.contents.get(await volumeOf(box, name, volume));

const setData = async (box: Sandbox, text: string, name = "db", volume = "data") =>
  box.runtime.contents.set(await volumeOf(box, name, volume), text);

const running = (box: Sandbox): string[] =>
  [...box.runtime.containers.values()]
    .filter(({ status }) => status === "running")
    .map(({ key }) => key.replace("/main", ""))
    .sort();

/**
 * A project with a catalog of its own. `load x` in a container adds "x;" to its data, `dump`
 * prints the data and `undump` replaces it.
 */
async function project(
  assets: string,
  catalog: Record<string, string> = {},
  { seeds = true } = {},
): Promise<Sandbox> {
  const box = await Sandbox.project(`assets: { ${assets} }\n`);
  await addToCatalog(box, { db: asset("db", DB), app: APP, ...catalog });
  if (seeds) await box.write("sql/1.sql", "one");
  box.services = { catalogDir: join(box.root, "catalog") };
  const volumesOf = (service: string) =>
    [...(box.runtime.prepared?.input.volumes ?? [])]
      .filter(([key]) => key.startsWith(`${service.split("/")[0]}/`))
      .map(([, { name }]) => name);
  box.runtime.onExec = (service, [program, text], input) => {
    const { contents } = box.runtime;
    const [volume] = volumesOf(service);
    if (program === "load") contents.set(volume!, `${contents.get(volume!) ?? ""}${text};`);
    if (program === "dump") return { stdout: contents.get(volume!) ?? "" };
    if (program === "undump") contents.set(volume!, input ?? "");
    return {};
  };
  return box;
}

async function addToCatalog(box: Sandbox, catalog: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(catalog)) {
    await box.write(join("..", "catalog", name, "asset.lam.yaml"), text);
  }
}

/** What a user gets who moves on to a newer release of the asset. */
async function upgradeAsset(box: Sandbox): Promise<void> {
  await addToCatalog(box, { db: asset("db", { ...DB, version: "2.0.0" }) });
  await rm(join(box.dir, "lam.lock"));
}

const setAssets = (box: Sandbox, assets: string) =>
  box.write("lam.yaml", `lamVersion: 1\nname: shop\nassets: { ${assets} }\n`);

const SEEDED = "db: { use: db, seed: { sql: ./sql } }";
const WITH_APP = `${SEEDED}, app: { use: app }`;

const answer = (box: Sandbox, reply: string) => {
  const questions: string[] = [];
  box.services.ask = (question) => {
    questions.push(question);
    return Promise.resolve(reply);
  };
  return questions;
};

const snapshotsOf = async (box: Sandbox) =>
  SnapshotsOutputSchema.parse(JSON.parse((await box.ok("snapshots", "--json")).stdout)).snapshots;

/** Commands run in containers since the last look, without probes. */
const takeCommands = (box: Sandbox): string[] =>
  box.runtime.calls
    .splice(0)
    .filter((call) => call.startsWith("exec ") && !call.endsWith(" ready"));

describe("seeding", () => {
  it("runs once for new data, without the steps of sources that are not given", async () => {
    const box = await project(SEEDED);
    const { stderr } = await box.ok("up");
    expect(stderr).toContain("seeding db");
    expect(await dataOf(box)).toBe("one;two;");
    expect([...box.runtime.copied.keys()]).toEqual(["/tmp/sql"]);
    expect((await stateOf(box)).instances.db).toMatchObject({ seed: { status: "complete" } });

    await box.ok("up");
    await box.ok("down");
    await box.ok("up");
    expect(await dataOf(box)).toBe("one;two;");
  });

  it("AC-06.5: gives scripts Unix line endings", async () => {
    const fixture = fileURLToPath(new URL("../fixtures/seed-crlf", import.meta.url));
    expect(await readFile(join(fixture, "1-schema.sql"), "utf8")).toContain("(\r\n");
    const box = await project(SEEDED, {}, { seeds: false });
    for (const name of ["1-schema.sql", "2-data.sql"]) {
      await box.write(`sql/${name}`, await readFile(join(fixture, name), "utf8"));
    }
    await box.ok("up");
    expect(box.runtime.copied.get("/tmp/sql")).toEqual({
      "1-schema.sql": "CREATE TABLE notes (\n  text text\n);\n",
      "2-data.sql": "INSERT INTO notes VALUES ('two\nlines');\n",
    });
    // Another checkout of the same files is the same seed.
    await box.write("sql/1-schema.sql", "CREATE TABLE notes (\n  text text\n);\n");
    expect((await box.ok("up")).stderr).not.toContain("changed");
  });

  it("AC-06.6: only tells that a seed file changed", async () => {
    const box = await project(SEEDED);
    await box.ok("up");
    await box.write("sql/2.sql", "two");
    takeCommands(box);
    const { stderr } = await box.ok("up");
    expect(stderr).toContain("the seed of db changed");
    expect(stderr).toContain("lamctl reset db");
    expect(takeCommands(box)).toEqual([]);
    expect(await dataOf(box)).toBe("one;two;");
  });

  it("AC-06.10: --no-seed leaves the seed for the next up", async () => {
    const box = await project(SEEDED);
    expect((await box.ok("up", "--no-seed")).stderr).toContain("db is not seeded yet");
    expect(await dataOf(box)).toBeUndefined();
    expect((await box.ok("up", "--no-seed")).stderr).toContain("db is not seeded yet");
    await box.ok("up");
    expect(await dataOf(box)).toBe("one;two;");
  });

  it("AC-06.10: seeds a volume that was replaced, although the state says it is done", async () => {
    const box = await project(SEEDED);
    await box.ok("up");
    const name = await volumeOf(box);
    box.runtime.volumes.delete(name);
    box.runtime.contents.delete(name);
    box.runtime.containers.clear();
    await box.ok("up");
    expect(await volumeOf(box)).toBe(name);
    expect(await dataOf(box)).toBe("one;two;");
  });

  it("AC-06.10: never repeats a seed that failed, until the user decides", async () => {
    const box = await project(WITH_APP);
    const { onExec } = box.runtime;
    const break2 = () => {
      box.runtime.onExec = (service, command, input) =>
        command[1] === "two"
          ? { exitCode: 3, stderr: "syntax error near hunter2secret" }
          : onExec(service, command, input);
    };
    break2();
    const failed = await box.lam(["up"]);
    expect(failed.code).toBe(8);
    expect(failed.stderr).toContain("LAM_E_SEED_FAILED: db: seed second script failed");
    expect(failed.stderr).toContain("syntax error near ••••");
    expect(running(box)).toEqual(["db"]);

    box.runtime.onExec = onExec;
    takeCommands(box);
    const again = await box.lam(["up"]);
    expect(again.code).toBe(8);
    expect(again.stderr).toContain("LAM_E_SEED_INCOMPLETE: db: its seed stopped at second script");
    for (const way of ["lamctl reset db", "--force", "--mark-seeded"]) {
      expect(again.stderr).toContain(way);
    }
    expect(takeCommands(box)).toEqual([]);

    await box.ok("seed", "db", "--mark-seeded");
    await box.ok("up");
    expect(await dataOf(box)).toBe("one;");
    expect(running(box)).toEqual(["app", "db"]);

    await box.ok("seed", "db", "--force");
    expect(await dataOf(box)).toBe("one;one;two;");
    break2();
    expect((await box.lam(["seed", "db", "--force"])).code).toBe(8);
    box.runtime.onExec = onExec;
    await box.ok("reset", "db", "-y");
    expect(await dataOf(box)).toBe("one;two;");
  });

  it("treats a seed as incomplete when lamctl is interrupted in the middle", async () => {
    const box = await project(SEEDED);
    const abort = new AbortController();
    const { onExec } = box.runtime;
    box.runtime.onExec = (service, command, input) => {
      if (command[1] === "two") abort.abort();
      return onExec(service, command, input);
    };
    box.runtime.copied.clear();
    await box.lam(["up"], box.dir, abort.signal);
    box.runtime.onExec = onExec;
    const { code, stderr } = await box.lam(["up"]);
    // Whether the last step counts as done depends on when the interruption was noticed.
    if (code !== 0) expect(stderr).toContain("LAM_E_SEED_INCOMPLETE");
    else expect((await stateOf(box)).instances.db!.seed!.status).toBe("complete");
  });

  it("AC-06.16: does not guess about data of unknown origin", async () => {
    const box = await project(SEEDED);
    const both = await box.lam(["seed", "--force", "--mark-seeded"]);
    expect(both).toMatchObject({ code: 2 });
    const missing = await box.lam(["seed", "db", "--mark-seeded"]);
    expect(missing.code).toBe(7);
    expect(missing.stderr).toContain("there is no data to mark as seeded");

    await box.ok("up");
    await rm(join(box.dir, ".lam"), { recursive: true });
    takeCommands(box);
    const { stderr } = await box.ok("up");
    expect(stderr).toContain("db has data, but it is not known whether its seed ran");
    expect(takeCommands(box)).toEqual([]);
    await box.ok("seed");
    expect(await dataOf(box)).toBe("one;two;");

    await box.ok("seed", "--mark-seeded");
    expect(takeCommands(box)).toEqual([]);
    const { seed, seedHash } = (await stateOf(box)).instances.db!;
    expect(seed).toMatchObject({
      status: "acknowledged",
      volumes: { data: [...box.runtime.volumes.values()][0]!.id },
    });
    expect(seedHash).toMatch(/^sha256:/);
    expect((await box.ok("up")).stderr).toBe("");
  });

  it("refuses seed content that is not there before anything starts", async () => {
    const box = await project(SEEDED, {}, { seeds: false });
    const missing = await box.lam(["up"]);
    expect(missing.code).toBe(3);
    expect(missing.stderr).toContain("db: seed sql: sql does not exist");
    await box.write("sql/readme.txt", "nothing");
    expect((await box.lam(["up"])).stderr).toContain("sql contains no *.sql");
    expect(running(box)).toEqual([]);
    expect(box.runtime.volumes.size).toBe(0);
  });

  it("names instances without a seed", async () => {
    const box = await project("db: { use: db }");
    expect((await box.ok("seed")).stdout).toContain("nothing to seed");
    const { code, stderr } = await box.lam(["seed", "db"]);
    expect(code).toBe(2);
    expect(stderr).toContain("db has no seed in lam.yaml");
  });
});

describe("lamctl reset", () => {
  it("AC-06.7: never deletes data without a confirmation", async () => {
    const box = await project(SEEDED);
    await box.ok("up");
    await setData(box, "mine");
    const { code, stderr } = await box.lam(["reset"]);
    expect(code).toBe(2);
    expect(stderr).toContain("LAM_E_CONFIRMATION_REQUIRED");
    expect(stderr).toContain("--yes");
    const questions = answer(box, "n");
    await box.ok("reset");
    expect(questions[0]).toContain(`delete db/data (${await volumeOf(box)})`);
    expect(await dataOf(box)).toBe("mine");
    expect(running(box)).toEqual(["db"]);

    answer(box, "y");
    await box.ok("reset");
    expect(await dataOf(box)).toBe("one;two;");
  });

  it("checks everything before it deletes anything", async () => {
    const box = await project(SEEDED);
    await box.ok("up");
    await setData(box, "mine");
    await rm(join(box.dir, "sql"), { recursive: true });
    expect((await box.lam(["reset", "-y"])).code).toBe(3);
    await setAssets(box, "db: { use: db, with: { nonsense: 1 } }");
    expect((await box.lam(["reset", "-y"])).code).toBe(3);
    expect(await dataOf(box)).toBe("mine");
    expect(running(box)).toEqual(["db"]);
  });

  it("AC-06.18: restarts only the consumers that were running, and keeps their data", async () => {
    const box = await project(`${WITH_APP}, idle: { use: app }, other: { use: solo }`, {
      solo: asset("solo"),
    });
    await box.write("lam.yaml", `${await box.read("lam.yaml")}env: { prefix: { idle: IDLE_ } }\n`);
    await box.ok("up");
    await box.ok("down", "idle");
    await setData(box, "orders", "app");
    const other = box.runtime.get("other/main").containerId;
    const questions = answer(box, "y");
    await box.ok("reset", "db");
    expect(questions[0]).toContain("restart app, which uses it and keeps its own data");
    expect(questions[0]).not.toContain("idle");
    expect(questions[0]).not.toContain("app/data");
    expect(running(box)).toEqual(["app", "db", "other"]);
    expect(await dataOf(box, "app")).toBe("orders");
    expect(await dataOf(box)).toBe("one;two;");
    expect(box.runtime.get("other/main").containerId).toBe(other);
  });

  it("AC-06.18: leaves consumers stopped when the seed fails, and says what to do", async () => {
    const box = await project(WITH_APP);
    await box.ok("up");
    await setData(box, "orders", "app");
    box.runtime.onExec = (_service, [program]) => ({ exitCode: program === "load" ? 1 : 0 });
    const { code, stderr } = await box.lam(["reset", "db", "-y"]);
    expect(code).toBe(8);
    expect(stderr).toContain("once db works again, run lamctl up app");
    expect(running(box)).toEqual(["db"]);
    expect(await dataOf(box, "app")).toBe("orders");
  });

  it("resets the private instances of its targets, but not what they share", async () => {
    const box = await project(`top: { use: top }, ${SEEDED}`, {
      top: asset("top", {
        requires: "[{ as: own, asset: store, autoInstall: true }, { as: db, asset: db }]",
      }),
      store: asset("store"),
    });
    await box.ok("up");
    for (const name of ["top", "top-own", "db"]) await setData(box, "old", name);
    await box.ok("reset", "top", "-y");
    expect(await dataOf(box, "top")).toBeUndefined();
    expect(await dataOf(box, "top-own")).toBeUndefined();
    expect(await dataOf(box, "db")).toBe("old");
  });

  describe("AC-06.11: an interruption", () => {
    const PAIR = { pair: asset("pair", { volumes: ["data", "logs"], data: SEED }) };
    const YAML = "db: { use: pair, seed: { sql: ./sql } }";
    const crash = new Error("the power went out");

    async function started() {
      const box = await project(YAML, PAIR);
      await box.ok("up");
      await setData(box, "mine");
      return box;
    }

    it("before anything was deleted keeps the data", async () => {
      const box = await started();
      box.runtime.onVolume = () => {
        throw crash;
      };
      expect((await box.lam(["reset", "-y"])).code).toBe(1);
      expect((await stateOf(box)).pendingOperation).toMatchObject({ kind: "reset" });
      box.runtime.onVolume = () => undefined;
      const { stderr } = await box.ok("up");
      expect(stderr).toContain("db: its data was not deleted");
      expect(stderr).toContain("the previous lamctl reset did not finish");
      expect(await dataOf(box)).toBe("mine");
      expect((await stateOf(box)).instances.db).toMatchObject({ seed: { status: "complete" } });
      expect((await box.ok("up")).stderr).toBe("");
    });

    it("between two volumes blocks the instance until a confirmed reset", async () => {
      const box = await started();
      let count = 0;
      box.runtime.onVolume = () => {
        if (++count === 2) throw crash;
      };
      expect((await box.lam(["reset", "-y"])).code).toBe(1);
      box.runtime.onVolume = () => undefined;
      const left = [...box.runtime.volumes.keys()];
      expect(left).toHaveLength(1);

      const { code, stderr } = await box.lam(["up"]);
      expect(code).toBe(7);
      expect(stderr).toContain("LAM_E_DATA_INCOMPLETE");
      expect(stderr).toContain(left[0]);
      expect(stderr).toContain("lamctl reset db");
      expect((await box.lam(["seed", "--mark-seeded"])).code).toBe(7);
      expect((await box.lam(["reset"])).code).toBe(2);
      expect([...box.runtime.volumes.keys()]).toEqual(left);
      expect(running(box)).toEqual([]);

      const questions = answer(box, "y");
      await box.ok("reset");
      expect(questions[0]).toContain(left[0]);
      expect(await dataOf(box)).toBe("one;two;");
    });

    it.each(["before", "after"])("%s the new volumes exist never claims a seed", async (when) => {
      const box = await started();
      box.runtime.onPrepare = () => {
        throw crash;
      };
      expect((await box.lam(["reset", "-y"])).code).toBe(1);
      box.runtime.onPrepare = () => undefined;
      expect((await stateOf(box)).pendingOperation).toMatchObject({ kind: "reset" });
      expect((await stateOf(box)).instances.db?.seed).toBeUndefined();
      if (when === "before") {
        box.runtime.volumes.clear();
        await box.ok("up");
      } else {
        // Volumes that nothing is known about are not seeded without being asked.
        expect((await box.ok("up")).stderr).toContain("it is not known whether its seed ran");
        expect(await dataOf(box)).toBeUndefined();
        await box.ok("reset", "-y");
      }
      expect(await dataOf(box)).toBe("one;two;");
      expect((await box.ok("up")).stderr).toBe("");
    });
  });
});

describe("snapshots", () => {
  it("AC-06.4: lists them with size and time", async () => {
    const box = await project(`${WITH_APP}, mail: { use: mail }`, {
      mail: asset("mail", { volumes: [] }),
    });
    expect((await box.ok("snapshots")).stdout).toContain("There are no snapshots");
    await box.ok("up");
    await setData(box, "mine");
    const { stderr } = await box.ok("snapshot", "--all", "monday");
    expect(stderr).toContain("skipped mail: it keeps no data");
    expect(running(box)).toEqual(["app", "db", "mail"]);
    await box.ok("snapshot", "db");

    const entries = await snapshotsOf(box);
    expect(entries.map(({ instance }) => instance).sort()).toEqual(["app", "db", "db"]);
    for (const { size, createdAt } of entries) {
      expect(size).toBeGreaterThan(0);
      expect(Date.now() - Date.parse(createdAt)).toBeLessThan(60_000);
    }
    expect(entries.at(-1)!.name).toMatch(/^\d{8}-\d{6}$/);
    expect((await box.ok("snapshots", "app")).stdout).toMatch(
      /^INSTANCE .*\napp +monday .*volume$/m,
    );
    expect((await box.lam(["snapshots", "nobody"])).code).toBe(2);
  });

  it("brings data and seed state back, into new volumes", async () => {
    const box = await project(WITH_APP);
    await box.ok("up");
    await setData(box, "mine");
    await box.ok("snapshot", "db", "good");
    await setData(box, "broken");
    const before = await volumeOf(box);
    expect((await box.lam(["restore", "db", "good"])).code).toBe(2);
    const questions = answer(box, "n");
    await box.ok("restore", "db", "good");
    expect(questions[0]).toContain(`delete db/data (${before})`);
    expect(questions[0]).toContain("restart app");
    expect(await dataOf(box)).toBe("broken");

    await box.ok("restore", "db", "good", "-y");
    expect(await dataOf(box)).toBe("mine");
    expect(await volumeOf(box)).not.toBe(before);
    expect(box.runtime.volumes.has(before)).toBe(false);
    expect(running(box)).toEqual(["app", "db"]);
    // Its seed counts as done, so nothing is seeded, now or later.
    expect((await box.ok("up")).stderr).toBe("");
    expect(await dataOf(box)).toBe("mine");
    await box.ok("restore", "db", "good", "-y");
    expect(await dataOf(box)).toBe("mine");
  });

  it("stops a consumer that left lam.yaml, and says so", async () => {
    const box = await project(WITH_APP);
    await box.ok("up");
    await box.ok("snapshot", "db", "good");
    await setAssets(box, SEEDED);
    for (const args of [
      ["restore", "db", "good"],
      ["reset", "db"],
    ]) {
      const { stderr } = await box.lam(args);
      expect(stderr).toContain("stop app, which uses it and is no longer in lam.yaml");
    }
    await box.ok("restore", "db", "good", "-y");
    expect(running(box)).toEqual(["db"]);
  });

  it("remembers that the saved data was not seeded", async () => {
    const box = await project(SEEDED);
    await box.ok("up", "--no-seed");
    await box.ok("snapshot", "db", "empty");
    await box.ok("up");
    await box.ok("restore", "db", "empty", "-y");
    expect(await dataOf(box)).toBe("");
    await box.ok("up");
    expect(await dataOf(box)).toBe("one;two;");
  });

  it("uses the tools of the asset when it has some", async () => {
    const box = await project("db: { use: db }", { db: asset("db", { data: DUMP }) });
    expect((await box.ok("snapshot", "db", "a")).stderr).toContain("it has no data yet");
    await box.ok("up");
    const { containerId } = box.runtime.get("db/main");
    await setData(box, "mine");
    await box.ok("snapshot", "db", "a");
    expect(box.runtime.get("db/main").containerId).toBe(containerId);
    await setData(box, "broken");
    box.runtime.calls.length = 0;
    const { onExec } = box.runtime;
    const published: unknown[] = [];
    box.runtime.onExec = (service, command, input) => {
      if (command[0] === "undump") {
        published.push(...box.runtime.prepared!.plan.instances[0]!.services[0]!.ports);
      }
      return onExec(service, command, input);
    };
    await box.ok("restore", "db", "a", "-y");
    // Nobody could connect while the data was incomplete.
    expect(published).toEqual([]);
    expect(await dataOf(box)).toBe("mine");
    // The container that loaded the dump is not the one that is left.
    expect(box.runtime.calls.filter((call) => call === "create db/main")).toHaveLength(2);
    await box.ok("down");
    const { code, stderr } = await box.lam(["snapshot", "db", "b"]);
    expect(code).toBe(8);
    expect(stderr).toContain("lamctl up db");
  });

  it("AC-06.8: refuses a snapshot of another major version of the asset", async () => {
    const box = await project("db: { use: db }");
    await box.ok("up");
    await setData(box, "mine");
    await box.ok("snapshot", "db", "old");
    await setData(box, "new");
    await upgradeAsset(box);
    const { code, stderr } = await box.lam(["restore", "db", "old", "-y"]);
    expect(code).toBe(7);
    expect(stderr).toContain("LAM_E_SNAPSHOT_INCOMPATIBLE");
    expect(stderr).toContain("--force");
    expect(await dataOf(box)).toBe("new");
    expect(running(box)).toEqual(["db"]);
  });

  it("AC-06.14: --force only overrides the major version of the asset", async () => {
    const box = await project("db: { use: db }");
    await box.ok("up");
    await setData(box, "mine");
    await box.ok("snapshot", "db", "old");
    await setData(box, "new");
    await upgradeAsset(box);
    await setAssets(box, 'db: { use: db, with: { engine: "17" } }');
    const engine = await box.lam(["restore", "db", "old", "-y", "--force"]);
    expect(engine.code).toBe(7);
    expect(engine.stderr).toContain("its data was written by db-16, and db runs db-17");
    expect(await dataOf(box)).toBe("new");
    await setAssets(box, "db: { use: db }");
    await box.ok("restore", "db", "old", "-y", "--force");
    expect(await dataOf(box)).toBe("mine");
  });

  it("AC-06.14: blocks an engine that cannot read the data, and explains the ways out", async () => {
    const box = await project("db: { use: db, seed: { sql: ./sql } }", {
      db: asset("db", { data: SEED + DUMP }),
    });
    await box.ok("up");
    await setData(box, "mine");
    const old = await volumeOf(box);
    const upgraded = 'db: { use: db, seed: { sql: ./sql }, with: { engine: "17" } }';
    await setAssets(box, upgraded);
    box.runtime.calls.length = 0;
    const { code, stderr } = await box.lam(["up"]);
    expect(code).toBe(7);
    expect(stderr).toContain("LAM_E_VOLUME_INCOMPATIBLE");
    expect(stderr).toContain("lamctl snapshot db before-upgrade");
    expect(stderr).toContain("lamctl restore db before-upgrade");
    expect(stderr).toContain("lamctl reset db");
    expect(box.runtime.calls.filter((call) => /^(create|stop|remove|rm)/.test(call))).toEqual([]);
    expect(box.runtime.contents.get(old)).toBe("mine");

    // The way the hint describes.
    await setAssets(box, SEEDED);
    await box.ok("up");
    await box.ok("snapshot", "db", "before-upgrade");
    await setAssets(box, upgraded);
    await box.ok("restore", "db", "before-upgrade", "-y");
    expect(await dataOf(box)).toBe("mine");
    expect([...box.runtime.volumes.values()]).toMatchObject([{ compatibility: "db-17" }]);
    await box.ok("up");

    // And the other one, back to 16.
    await setAssets(box, SEEDED);
    expect((await box.lam(["up"])).code).toBe(7);
    expect((await box.lam(["reset", "db"])).code).toBe(2);
    await box.ok("reset", "db", "-y");
    expect(await dataOf(box)).toBe("one;two;");
  });

  it("AC-06.12: reports what failed and publishes nothing incomplete", async () => {
    const box = await project("a: { use: db }, b: { use: db }");
    await box.write("lam.yaml", `${await box.read("lam.yaml")}env: { prefix: { b: B_ } }\n`);
    await box.ok("up");
    const broken = await volumeOf(box, "a");
    box.runtime.onVolume = (_action, name) => {
      if (name === broken) throw new LamError("LAM_E_SNAPSHOT_FAILED", "the disk is full");
    };
    const { code, stdout } = await box.lam(["snapshot", "--all", "x", "--json"]);
    expect(code).toBe(8);
    expect(JSON.parse(stdout)).toMatchObject({
      error: {
        message: "a: the disk is full",
        details: { snapshots: [{ instance: "b", name: "x" }], failed: [{ instance: "a" }] },
      },
    });
    expect((await snapshotsOf(box)).map(({ instance }) => instance)).toEqual(["b"]);
    expect(await readdir(join(box.dir, ".lam", "snapshots", "a"))).toEqual([]);
    expect((await readdir(join(box.dir, ".lam", "snapshots", "b"))).sort()).toEqual([
      "index.json",
      "x.tar.gz",
    ]);
    expect(running(box)).toEqual(["a", "b"]);

    box.runtime.onVolume = () => undefined;
    const taken = await box.lam(["snapshot", "b", "X"]);
    expect(taken.code).toBe(7);
    expect(taken.stderr).toContain("b already has a snapshot named x");
    for (const name of ["../x", "con", "a b"]) {
      expect((await box.lam(["snapshot", "b", name])).code).toBe(2);
    }
  });

  it("AC-06.12: stops everything that shares the volumes before copying them", async () => {
    const pair = asset("pair", { volumes: ["data", "logs"] });
    const box = await project("db: { use: pair }", { pair });
    await box.ok("up");
    await setData(box, "1");
    await setData(box, "1", "db", "logs");
    const seen: string[][] = [];
    box.runtime.onVolume = () => seen.push(running(box));
    await box.ok("snapshot", "db", "x");
    expect(seen).toEqual([[], []]);
    await setData(box, "2");
    await setData(box, "2", "db", "logs");
    await box.ok("restore", "--all", "x", "-y");
    expect([await dataOf(box), await dataOf(box, "db", "logs")]).toEqual(["1", "1"]);
  });

  describe("AC-06.13:", () => {
    async function saved() {
      const box = await project(WITH_APP);
      await box.ok("up");
      await setData(box, "mine");
      await box.ok("snapshot", "db", "x");
      await setData(box, "live");
      const folder = join(box.dir, ".lam", "snapshots", "db");
      return { box, archive: join(folder, "x.tar.gz"), index: join(folder, "index.json") };
    }

    it("rejects damaged and incomplete snapshots before touching anything", async () => {
      const { box, archive, index } = await saved();
      const good = await readFile(archive);
      const text = await readFile(index, "utf8");
      const flipped = Buffer.from(good);
      flipped[good.length >> 1]! ^= 0xff;
      const edit = (change: (entry: SnapshotEntry) => void) => {
        const parsed = JSON.parse(text) as { snapshots: SnapshotEntry[] };
        change(parsed.snapshots[0]!);
        return JSON.stringify(parsed);
      };
      const cases: [Buffer | undefined, string][] = [
        [flipped, text],
        [good.subarray(0, good.length - 20), text],
        [undefined, text],
        [good, edit(({ files }) => files.push({ ...files[0]!, path: "logs.tar" }))],
        [good, edit(({ files }) => (files[0]!.path = "other.tar"))],
        [good, "{ damaged"],
      ];
      const { containerId } = box.runtime.get("db/main");
      for (const [content, entries] of cases) {
        if (content) await writeFile(archive, content);
        else await rm(archive);
        await writeFile(index, entries);
        const { code, stderr } = await box.lam(["restore", "db", "x", "-y", "--force"]);
        expect(stderr).toContain("LAM_E_SNAPSHOT_CORRUPT");
        expect(code).toBe(3);
        expect(await dataOf(box)).toBe("live");
        expect(box.runtime.get("db/main").containerId).toBe(containerId);
      }
      await writeFile(archive, good);
      await writeFile(index, text);
      await box.ok("restore", "db", "x", "-y");
      expect(await dataOf(box)).toBe("mine");
    });

    it.each(["copying", "starting"])("keeps the original data when %s fails", async (when) => {
      const { box } = await saved();
      const original = await volumeOf(box);
      const seed = (await stateOf(box)).instances.db!.seed;
      const { onExec } = box.runtime;
      if (when === "copying") {
        box.runtime.onVolume = (action) => {
          if (action === "import") throw new LamError("LAM_E_SNAPSHOT_FAILED", "no space left");
        };
      } else box.runtime.onExec = () => ({ exitCode: 1 });
      const { code, stderr } = await box.lam(["restore", "db", "x", "-y"]);
      expect(code).toBe(8);
      expect(stderr).toContain("its original data is unchanged");
      expect(stderr).toContain("run lamctl up db to go on with the original data");
      expect(running(box)).toEqual([]);
      expect([...box.runtime.volumes.keys()].filter((name) => name.includes("-db-"))).toEqual([
        original,
      ]);

      box.runtime.onVolume = () => undefined;
      box.runtime.onExec = onExec;
      await box.ok("up");
      expect(await volumeOf(box)).toBe(original);
      expect(await dataOf(box)).toBe("live");
      const { instances } = await stateOf(box);
      expect(instances.db!.seed).toEqual(seed);
      expect(running(box)).toEqual(["app", "db"]);
    });

    it("goes back to the original data after an interruption", async () => {
      const { box } = await saved();
      const original = await volumeOf(box);
      const abort = new AbortController();
      const { onStart } = box.runtime;
      box.runtime.onStart = ({ key }) => {
        if (key === "db/main") abort.abort();
      };
      const { code } = await box.lam(["restore", "db", "x", "-y"], box.dir, abort.signal);
      expect(code).toBe(130);
      box.runtime.onStart = onStart;
      const interrupted = await volumeOf(box);
      expect(interrupted).not.toBe(original);
      const { stderr } = await box.ok("up");
      expect(stderr).toContain("the restore of db did not finish; going back to the original data");
      expect(stderr).toContain(`docker volume rm ${interrupted}`);
      expect(await volumeOf(box)).toBe(original);
      expect(await dataOf(box)).toBe("live");
      expect(box.runtime.prepared!.input.volumes.get("db/data")!.name).toBe(original);
      // The next one cleans up.
      await box.ok("restore", "db", "x", "-y");
      expect(await dataOf(box)).toBe("mine");
      expect((await box.ok("up")).stderr).toBe("");
    });
  });

  it("explains wrong arguments", async () => {
    const box = await project("db: { use: db }");
    for (const args of [
      ["snapshot"],
      ["snapshot", "db", "x", "--all"],
      ["restore", "db"],
      ["restore", "--all"],
      ["restore", "db", "x"],
      ["restore", "--all", "x"],
      ["snapshots", "db", "--all"],
    ]) {
      expect(await box.lam(args), args.join(" ")).toMatchObject({ code: 2 });
    }
  });
});

describe("lamctl uninstall", () => {
  it("AC-06.15: keeps data and snapshots, and deletes both with --purge once confirmed", async () => {
    const box = await project("db: { use: db }, other: { use: solo }", { solo: asset("solo") });
    await box.ok("up");
    await box.ok("snapshot", "--all", "x");
    const volume = await volumeOf(box);
    const yaml = await box.read("lam.yaml");

    expect((await box.lam(["uninstall", "db", "--purge"])).code).toBe(2);
    const questions = answer(box, "n");
    await box.ok("uninstall", "db", "--purge");
    expect(questions[0]).toContain(volume);
    expect(questions[0]).toContain("snapshots of db: x");
    expect(questions[0]).not.toContain("other");
    expect(await box.read("lam.yaml")).toBe(yaml);
    expect(running(box)).toEqual(["db", "other"]);

    await box.ok("uninstall", "db");
    expect(box.runtime.volumes.has(volume)).toBe(true);
    expect((await snapshotsOf(box)).map(({ instance }) => instance).sort()).toEqual([
      "db",
      "other",
    ]);

    await box.write("lam.yaml", yaml);
    await box.ok("up");
    answer(box, "y");
    await box.ok("uninstall", "db", "--purge");
    expect(box.runtime.volumes.has(volume)).toBe(false);
    expect((await snapshotsOf(box)).map(({ instance }) => instance)).toEqual(["other"]);
    expect(await dataOf(box, "other")).toBeUndefined();
    expect([...box.runtime.volumes.values()].map(({ key }) => key)).toEqual(["other/data"]);
  });
});
