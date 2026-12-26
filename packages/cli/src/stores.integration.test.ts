import { digestBytes } from "@lam/core";
import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { NestedDocker, STORES, type Store, buildNestedDocker } from "./dind.test-support.js";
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
const PROJECT = `lamVersion: 1
name: probe
assets:
  probe: { use: ./probe.lam.yaml }
  cache: { use: redis, with: { password: secret } }
`;
const stores = Object.keys(STORES) as Store[];
const other: Record<Store, Store> = { classic: "containerd", containerd: "classic" };

/** Real Linux engines with both kinds of image store (ADR-122). */
describeDocker("image stores", () => {
  let bundle: string;
  const machines = {} as Record<Store, NestedDocker>;
  const onBoth = (action: (machine: NestedDocker, store: Store) => Promise<unknown>) =>
    Promise.all(stores.map((store) => action(machines[store], store)));

  beforeAll(async () => {
    [bundle] = await Promise.all([buildStandalone(), buildNestedDocker()]);
    await Promise.all(
      stores.map(async (store) => {
        const machine = await NestedDocker.start(store, { store, bundle });
        machines[store] = machine;
        await machine.write("probe.lam.yaml", ASSET);
        await machine.write("lam.yaml", PROJECT);
        await machine.run("lamctl install");
      }),
    );
  }, 180_000);

  afterAll(async () => {
    await Promise.all(Object.values(machines).map((machine) => machine.remove()));
    await removeStandalone(bundle);
  });

  it("AC-03.25: .lam is private, and a container without privileges reads its files", async () => {
    await Promise.all(
      stores.map(async (store) => {
        await machines[store].run(`lamctl up`);
        const { stdout } = await machines[store].run(
          "stat -c %a .lam .lam/state.json .lam/compose.yaml",
        );
        expect(stdout.split("\n")).toEqual(["700", "600", "600"]);
        const logs = await machines[store].run(`lamctl logs probe`);
        expect(logs.stdout).toContain("readable by everyone");
        await machines[store].run(`lamctl down`);
      }),
    );
  });

  it("AC-03.21: exec gives the command a terminal when there is one", async () => {
    await machines.containerd.run(`lamctl up`);
    const terminal = await machines.containerd.run(
      `script -qec "node /lam/dist/cli.mjs exec probe -- tty" /dev/null </dev/null`,
    );
    expect(terminal.stdout).toContain("/dev/pts/");
    const pipe = await machines.containerd.run(`lamctl exec probe -- tty || true`);
    expect(pipe.stdout).toContain("not a tty");
    await machines.containerd.run(`lamctl down`);
  });

  it("AC-03.5: an up without changes takes less than a second on Linux", async () => {
    await machines.containerd.run(`lamctl up`);
    const { stdout, stderr } = await machines.containerd.run(`time -p lamctl up`);
    expect(stdout).toContain("already running");
    expect(Number(/^real (.*)$/m.exec(stderr)?.[1])).toBeLessThan(1);
    await machines.containerd.run(`lamctl down`);
  });

  it("AC-04.5: Ctrl-C reaches the program of lamctl run once, and its exit code counts", async () => {
    // Exits with 40 plus the number of signals it got.
    const program = `let count = 0; process.on("SIGINT", () => {
      if (++count === 1) setTimeout(() => process.exit(40 + count), 500); });
      require("fs").writeFileSync("ready", ""); setInterval(() => {}, 1000);`;
    await machines.containerd.run(`cat > program.cjs <<'END'\n${program}\nEND`);
    const command = "node /lam/dist/cli.mjs run -- node program.cjs";
    const ready = "until [ -e ready ]; do sleep 0.1; done";
    const setup = "rm -f ready";
    // A signal for lamctl alone, as from a process manager.
    const direct = await machines.containerd.run(
      `${setup}; ${command} & ${ready}; kill -INT $!; wait $!`,
      { reject: false },
    );
    expect(direct.exitCode, direct.stderr).toBe(41);
    // Ctrl-C in a terminal, which reaches both processes.
    const terminal = await machines.containerd.run(
      `${setup}; (${ready}; printf '\\003'; sleep 3) | script -qec "${command}" /dev/null`,
      { reject: false },
    );
    expect(terminal.exitCode, terminal.stdout).toBe(41);
    await machines.containerd.run(`lamctl down`);
  });

  /** Digest of the configuration of each locked image, from manifests that match the lock. */
  async function lockedConfigs(machine: NestedDocker): Promise<Map<string, string>> {
    const [lock, records] = await Promise.all([
      machine.run("cat lam.lock"),
      machine.run("for file in /home/lam/cache/images/*.json; do cat $file; echo; echo ---; done"),
    ]);
    const configs = new Map<string, string>();
    for (const text of records.stdout.split(/^---$/m).filter((part) => part.trim() !== "")) {
      const { ref, manifest } = JSON.parse(text) as { ref: string; manifest: string };
      if (!lock.stdout.includes(digestBytes(Buffer.from(manifest)))) continue;
      configs.set(ref, (JSON.parse(manifest) as { config: { digest: string } }).config.digest);
    }
    return configs;
  }

  /** Both containers run, and their images have the locked configuration, says Docker itself. */
  async function checkRunning(machine: NestedDocker, configs: Map<string, string>): Promise<void> {
    const status = await machine.run("lamctl status");
    expect(status.stdout, machine.name).toMatch(/probe\/main +running +healthy/);
    expect(status.stdout, machine.name).toMatch(/cache\/main +running +healthy/);
    const { stdout } = await machine.run(
      `for id in $(docker ps -q); do docker save $(docker inspect -f '{{.Image}}' $id) | tar -xO manifest.json; echo; done`,
    );
    const running = stdout
      .trim()
      .split(/\n+/)
      .map((line) => {
        const [{ Config }] = JSON.parse(line) as [{ Config: string }];
        return `sha256:${/[0-9a-f]{64}/.exec(Config)![0]}`;
      });
    const expected = [...configs].filter(([ref]) => /busybox|redis/.test(ref));
    expect(running.sort(), machine.name).toEqual(expected.map(([, config]) => config).sort());
  }

  /** A client that knows nothing about lamctl. */
  async function useCache(machine: NestedDocker): Promise<void> {
    const { stdout } = await machine.run(
      `url=$(lamctl outputs cache url --show-secrets); redis-cli --no-auth-warning -u $url set greeting hello; redis-cli --no-auth-warning -u $url get greeting`,
    );
    expect(stdout).toBe("OK\nhello");
  }

  /**
   * Only the images of this project, by their names. The containerd store shows the digest of an
   * image only after its other names are gone.
   */
  const removeImages = (machine: NestedDocker) =>
    machine.run(
      `for pass in 1 2; do docker image ls --digests --format '{{.Repository}}{{if eq .Tag "<none>"}}@{{.Digest}}{{else}}:{{.Tag}}{{end}}' | grep -E '^(lam[.]local/.*|busybox|redis)[:@]' | sort -u | while read name; do docker image rm "$name" || true; done; done; test -z "$(docker image ls -aq)"`,
    );

  it("AC-03.24, AC-09.5, AC-09.8: bundles and archives start offline on both stores", async () => {
    await onBoth(async (machine, store) => {
      await machine.run(
        "lamctl cache save; lamctl bundle -o /home/lam/project.tar; tar -cf /home/lam/archives.tar -C /home/lam/cache images",
      );
      await machine.root(
        `mv /home/lam/project.tar /${store}.tar; mv /home/lam/archives.tar /${store}-images.tar`,
      );
      const next = machines[other[store]];
      await Promise.all([
        machine.copyTo(next, `/${store}.tar`),
        machine.copyTo(next, `/${store}-images.tar`),
      ]);
    });
    const configs = await lockedConfigs(machines.classic);
    expect([...configs.keys()].sort()).toEqual(["busybox:1.37", expect.stringMatching(/^redis:7/)]);

    // Computers that never had a network, with the checkout and nothing else.
    const fresh = Promise.allSettled(
      stores.map(async (store) => {
        const machine = await NestedDocker.start(`fresh-${store}`, {
          store,
          bundle,
          offline: true,
        });
        onTestFinished(() => machine.remove());
        const files = ["lam.yaml", "lam.lock", "probe.lam.yaml"];
        for (const name of files) {
          await machine.write(name, (await machines[store].run(`cat ${name}`)).stdout + "\n");
        }
        await machines[store].copyTo(machine, `/${other[store]}.tar`);
        const missing = await machine.run("lamctl up --offline", { reject: false });
        expect(missing.exitCode, missing.stderr).toBe(6);
        await machine.run(`lamctl bundle load /${other[store]}.tar`);
        await machine.run("lamctl up --offline");
        await checkRunning(machine, configs);
        await useCache(machine);
      }),
    );

    const used = onBoth(async (machine, store) => {
      await execa("docker", ["network", "disconnect", "bridge", machine.name]);
      for (const archive of stores) {
        await removeImages(machine);
        const missing = await machine.run("lamctl up --offline", { reject: false });
        expect(missing.exitCode, `${store} without images`).toBe(6);
        await machine.run(`lamctl bundle load /${archive}.tar`);
        await machine.run("lamctl up --offline");
        await checkRunning(machine, configs);
        await useCache(machine);
        await machine.run("lamctl down --volumes --yes");
      }

      // Archives of single images, as in /home/lam/.lam/cache/images.
      await removeImages(machine);
      await machine.run(
        `rm -rf /home/lam/cache; mkdir -p /home/lam/cache; tar -xf /${other[store]}-images.tar -C /home/lam/cache; lamctl cache load --offline; lamctl up --offline`,
      );
      await checkRunning(machine, configs);
      await machine.run("lamctl down");

      // The right name on other content must not start.
      const name = (
        await machine.run(
          "docker image ls --format '{{.Repository}}:{{.Tag}}' | grep '^lam.local/busybox:'",
        )
      ).stdout;
      await machine.run(
        `docker create --name changed ${name} true; docker cp /etc/hostname changed:/changed; docker commit changed wrong; docker rm changed; docker tag wrong ${name}`,
      );
      const rejected = await machine.run("lamctl up --offline", { reject: false });
      expect(rejected.stderr).toContain("LAM_E_DIGEST_MISMATCH");
      expect(rejected.exitCode).toBe(3);
    });
    // Also when one of them fails, nothing may go on after the end of the test.
    for (const result of [...(await fresh), ...(await Promise.allSettled([used]))]) {
      if (result.status === "rejected") throw result.reason;
    }
  });
});
