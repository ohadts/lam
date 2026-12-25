import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildStandalone, removeStandalone } from "./docker-sandbox.test-support.js";

/** Runs as an unprivileged user, who must be able to read the generated file. */
const ASSET = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: probe, version: 1.0.0 }
spec:
  services:
    main:
      image: busybox:1.37
      command: [su, -s, /bin/sh, nobody, -c, 'text=$(cat /etc/lam/message) && echo "$text" && trap "exit 0" TERM && while :; do sleep 0.1; done']
      files: [{ target: /etc/lam/message, template: "readable by everyone" }]
      readiness: { log: { pattern: "^readable by everyone$" }, interval: 200ms, retries: 30 }
  outputs: { host: "\${service.main.host}" }
`;
const DOCKERFILE = `FROM docker:28-dind
RUN apk add --no-cache nodejs util-linux-misc
`;
const TAG = "lam-test-dind:28";
const LABEL = "dev.lam.test=true";
const STORES = { classic: "false", containerd: "true" } as const;
type Store = keyof typeof STORES;
const stores = Object.keys(STORES) as Store[];
const other: Record<Store, Store> = { classic: "containerd", containerd: "classic" };

/**
 * Real Linux engines with both kinds of image store (ADR-122), inside containers, so that nobody's
 * own Docker settings change.
 */
describeDocker("image stores", () => {
  let root: string;
  let bundle: string;
  const nameOf = (store: Store) => `lam-test-${store}-${process.pid}`;
  const inside = (store: Store, script: string, options: { reject?: boolean } = {}) =>
    execa("docker", ["exec", "-w", "/work", nameOf(store), "sh", "-ec", script], {
      env: { MSYS_NO_PATHCONV: "1" },
      ...options,
    });
  const lam = "umask 077; export LAM_HOME=/home/lam; node /lam/dist/cli.mjs";

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "lam-stores-"));
    await mkdir(join(root, "image"));
    await writeFile(join(root, "image", "Dockerfile"), DOCKERFILE);
    [bundle] = await Promise.all([
      buildStandalone(),
      execa("docker", ["build", "-q", "--label", LABEL, "-t", TAG, join(root, "image")]),
    ]);
    await Promise.all(
      stores.map(async (store) => {
        const name = nameOf(store);
        await execa("docker", [
          ...["run", "--detach", "--rm", "--privileged", "--name", name, "--label", LABEL],
          ...["--env", "DOCKER_TLS_CERTDIR=", TAG],
          ...["--feature", `containerd-snapshotter=${STORES[store]}`],
        ]);
        await execa("docker", ["cp", bundle, `${name}:/lam`]);
        await execa(
          "docker",
          [
            "exec",
            name,
            "sh",
            "-ec",
            "mkdir -p /work; until docker info >/dev/null 2>&1; do sleep 0.3; done",
          ],
          { timeout: 60_000 },
        );
        await inside(
          store,
          `cat > probe.lam.yaml <<'END'\n${ASSET}END\n${lam} init --name probe; ${lam} install ./probe.lam.yaml`,
        );
      }),
    );
  }, 180_000);

  afterAll(async () => {
    await execa("docker", ["rm", "--force", "--volumes", ...stores.map(nameOf)], { reject: false });
    await removeStandalone(bundle);
    await removeStandalone(root);
  });

  it("AC-03.25: .lam is private, and a container without privileges reads its files", async () => {
    await Promise.all(
      stores.map(async (store) => {
        await inside(store, `${lam} up`);
        const { stdout } = await inside(store, "stat -c %a .lam .lam/state.json .lam/compose.yaml");
        expect(stdout.split("\n")).toEqual(["700", "600", "600"]);
        const logs = await inside(store, `${lam} logs probe`);
        expect(logs.stdout).toContain("readable by everyone");
        await inside(store, `${lam} down`);
      }),
    );
  });

  it("AC-03.21: exec gives the command a terminal when there is one", async () => {
    await inside("containerd", `${lam} up`);
    const terminal = await inside(
      "containerd",
      `export LAM_HOME=/home/lam; script -qec "node /lam/dist/cli.mjs exec probe -- tty" /dev/null </dev/null`,
    );
    expect(terminal.stdout).toContain("/dev/pts/");
    const pipe = await inside("containerd", `${lam} exec probe -- tty || true`);
    expect(pipe.stdout).toContain("not a tty");
    await inside("containerd", `${lam} down`);
  });

  it("AC-03.5: an up without changes takes less than a second on Linux", async () => {
    await inside("containerd", `${lam} up`);
    const { stdout, stderr } = await inside("containerd", `time -p sh -c '${lam} up'`);
    expect(stdout).toContain("already running");
    expect(Number(/^real (.*)$/m.exec(stderr)?.[1])).toBeLessThan(1);
    await inside("containerd", `${lam} down`);
  });

  it("AC-04.5: Ctrl-C reaches the program of lam run once, and its exit code counts", async () => {
    // Exits with 40 plus the number of signals it got.
    const program = `let count = 0; process.on("SIGINT", () => {
      if (++count === 1) setTimeout(() => process.exit(40 + count), 500); });
      require("fs").writeFileSync("ready", ""); setInterval(() => {}, 1000);`;
    await inside("containerd", `cat > program.cjs <<'END'\n${program}\nEND`);
    const command = "node /lam/dist/cli.mjs run -- node program.cjs";
    const ready = "until [ -e ready ]; do sleep 0.1; done";
    const setup = "export LAM_HOME=/home/lam; rm -f ready";
    // A signal for lam alone, as from a process manager.
    const direct = await inside(
      "containerd",
      `${setup}; ${command} & ${ready}; kill -INT $!; wait $!`,
      { reject: false },
    );
    expect(direct.exitCode, direct.stderr).toBe(41);
    // Ctrl-C in a terminal, which reaches both processes.
    const terminal = await inside(
      "containerd",
      `${setup}; (${ready}; printf '\\003'; sleep 3) | script -qec "${command}" /dev/null`,
      { reject: false },
    );
    expect(terminal.exitCode, terminal.stdout).toBe(41);
    await inside("containerd", `${lam} down`);
  });

  it("AC-03.24: a loaded image starts offline on both stores, from either store's archive", async () => {
    const tool = "LAM_HOME=/home/lam node /lam/dist/image-archive.mjs";
    const cache = "/home/lam/cache/images";
    const lock = JSON.parse(
      (
        await inside(
          "classic",
          `node -e '
        const text = require("fs").readFileSync("lam.lock", "utf8");
        const platform = "linux/" + (process.arch === "x64" ? "amd64" : process.arch);
        console.log(JSON.stringify(new RegExp(platform + "\\\\W+(sha256:\\\\w+)").exec(text)[1]))'`,
        )
      ).stdout,
    ) as string;
    await Promise.all(
      stores.map(async (store) => {
        await inside(store, `${tool} save ${cache} /own.tar busybox:1.37 ${lock}`);
        await execa("docker", ["cp", `${nameOf(store)}:/own.tar`, join(root, `${store}.tar`)]);
      }),
    );
    await Promise.all(
      stores.map(async (store) => {
        const name = nameOf(store);
        await execa("docker", ["cp", join(root, `${other[store]}.tar`), `${name}:/other.tar`]);
        await execa("docker", ["network", "disconnect", "bridge", name]);
        const clear = "docker image ls -q --no-trunc | sort -u | xargs -r docker rmi -f >/dev/null";
        for (const archive of ["own", "other"]) {
          await inside(store, clear);
          const missing = await inside(store, `${lam} up --offline`, { reject: false });
          expect(missing.exitCode, `${store} without the image`).toBe(6);
          await inside(store, `${tool} load ${cache} /${archive}.tar`);
          const { stdout } = await inside(store, `${lam} up --offline`);
          expect(stdout, `${store} with ${archive}.tar`).toMatch(/probe\/main +running +healthy/);
          await inside(store, `${lam} down`);
        }

        // The right name on other content must not start.
        const localName = `lam.local/busybox:${lock.replace("sha256:", "")}`;
        await inside(
          store,
          `docker create --name changed ${localName} true; docker cp /etc/hostname changed:/changed; docker commit changed wrong; docker rm changed; docker tag wrong ${localName}`,
        );
        const rejected = await inside(store, `${lam} up --offline`, { reject: false });
        expect(rejected.stderr).toContain("LAM_E_DIGEST_MISMATCH");
        expect(rejected.exitCode).toBe(3);
      }),
    );
  });
});
