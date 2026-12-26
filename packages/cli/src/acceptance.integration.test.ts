import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { NestedDocker, buildNestedDocker } from "./dind.test-support.js";
import { CONTAINER_DNS, attempts, blockTraffic } from "./egress.test-support.js";
import { repo } from "./postgres.test-support.js";

/** Service Bus takes part once a person has accepted its license (ADR-157). */
const accepted = process.env.LAM_ACCEPT_EULA ?? "";
const hasBus = accepted.split(",").includes("azure-service-bus");
const env = hasBus ? `export LAM_ACCEPT_EULA=${accepted}; ` : "";
/** What a checkout of the example contains. */
const CHECKOUT = ["lam", "src", ".mvn", "mvnw", "pom.xml", ".gitignore"];
const TIMEOUT = { timeout: 600_000 };

/** The orders service in containers with a JDK, from the checkout to the disconnected second one. */
describeDocker("the example with its application", () => {
  /** Milliseconds it took to install LAM, and to download images. */
  let installing: number;
  let machine: NestedDocker;
  let fresh: NestedDocker;

  beforeAll(async () => {
    await buildNestedDocker({ java: true });
    const options = { java: true };
    [machine, fresh] = await Promise.all([
      NestedDocker.start("accept", {
        ...options,
        store: "containerd",
        daemon: ["--dns", CONTAINER_DNS],
      }),
      NestedDocker.start("accept-fresh", { ...options, store: "classic", offline: true }),
    ]);
    const start = Date.now();
    await machine.install(inject("lamPackage"));
    installing = Date.now() - start;
    await fresh.installFrom(machine);
    const yaml = await readFile(join(repo, "examples", "lam.yaml"), "utf8");
    const disabled = "use: azure-service-bus\n    enabled: false";
    for (const target of [machine, fresh]) {
      for (const path of CHECKOUT)
        await target.copyIn(join(repo, "examples", path), `/work/${path}`);
      await target.root("chown -R dev /work /home/dev; chmod +x /work/mvnw");
      await target.write(
        "lam.yaml",
        hasBus ? yaml : yaml.replace("use: azure-service-bus", disabled),
      );
    }
  }, 600_000);

  afterAll(async () => {
    await Promise.all([machine?.remove(), fresh?.remove()]);
  });

  /** Run the tests of the service and return the correlation ID of the order they placed. */
  async function testService(target: NestedDocker, flags = ""): Promise<string> {
    const { stdout, exitCode } = await target.run(`${env}lam run -- ./mvnw -B ${flags} test 2>&1`, {
      reject: false,
    });
    expect(exitCode, stdout.slice(-6000)).toBe(0);
    expect(stdout).toContain(`Tests run: 8, Failures: 0, Errors: 0, Skipped: ${hasBus ? 0 : 1}`);
    return /correlation ID: (\S+)/.exec(stdout)![1]!;
  }

  const orders = async (target: NestedDocker): Promise<string[]> => {
    const sql = "select coalesce(correlation_id, customer_id::text) from orders order by id";
    const url = '"$(lam outputs db url --show-secrets)"';
    return (await target.run(`psql ${url} -qtAc "${sql}"`)).stdout.trim().split("\n");
  };
  const SEED = ["1001", "1002", "1003"];

  it(
    "AC-10.13, AC-12.10: the service works, and its data can be reset and restored",
    TIMEOUT,
    async () => {
      // Downloads are timed on their own, with Maven's in the second.
      const timed = async <Result>(action: Promise<Result>) => {
        const start = Date.now();
        return { result: await action, seconds: Math.round((Date.now() - start) / 1000) };
      };
      const pull = await timed(machine.run(`${env}lam pull`));
      const up = await timed(machine.run(`${env}lam up`));
      const { result: id, ...tests } = await timed(testService(machine));
      const setup = Math.round(installing / 1000);
      const total = setup + pull.seconds + up.seconds + tests.seconds;
      console.info(
        `npm install: ${setup} s, downloads: ${pull.seconds} s, lam up: ${up.seconds} s, ` +
          `tests: ${tests.seconds} s, from clone to green: ${total} s`,
      );
      expect(up.seconds).toBeLessThan(300);
      expect(await orders(machine)).toEqual([...SEED, id]);

      // The cache of the example keeps nothing (`persistence`), the invoices are on disk.
      const invoices = "lam exec storage -- sh -c 'find /data/__blobstorage__ -type f | wc -l'";
      const stored = (await machine.run(invoices)).stdout.trim();
      expect(stored).not.toBe("0");
      const saved = await machine.run("lam snapshot --all baseline 2>&1");
      expect(saved.stdout).toMatch(/legacy-crm|payments-api/);
      await machine.run(
        `psql "$(lam outputs db url --show-secrets)" -qc "delete from orders where id < 3"`,
      );
      await machine.run(`${env}lam reset -y`);
      expect(await orders(machine)).toEqual(SEED);
      expect((await machine.run(invoices)).stdout.trim()).toBe("0");
      await machine.run(`${env}lam restore --all baseline -y`);
      // Neither lost nor seeded once more.
      expect(await orders(machine)).toEqual([...SEED, id]);
      expect((await machine.run(invoices)).stdout.trim()).toBe(stored);
      await machine.run(`${env}lam up`);
      expect(await orders(machine)).toEqual([...SEED, id]);
    },
  );

  it(
    "AC-11.8: with cached images, the first start of a checkout takes less than a minute",
    TIMEOUT,
    async () => {
      await machine.run("lam down; mkdir ~/first; cp -r lam lam.yaml ~/first");
      const { stderr } = await machine.run(`${env}cd ~/first; time -p lam up`);
      const seconds = Number(/^real (.*)$/m.exec(stderr)![1]);
      console.info(`first lam up with cached images: ${seconds} s`);
      expect(seconds).toBeLessThan(60);
      await machine.run(`cd ~/first; lam down --volumes -y; cd -; ${env}lam up`);
    },
  );

  it("AC-10.14, AC-12.10: it works disconnected, also on a second checkout", TIMEOUT, async () => {
    const before = await orders(machine);
    await machine.run(`${env}lam pull; lam bundle -o /home/lam/project.tar; lam down`);
    const committed = "cat lam.yaml lam.lock";
    const project = (await machine.run(committed)).stdout;
    // Where the service finds its surroundings has not been looked at yet: Maven is prepared.
    await blockTraffic(machine);
    await machine.run(`${env}lam up --offline`);
    const id = await testService(machine, "-o");
    expect(before).not.toContain(id);
    expect(await orders(machine)).toEqual([...before, id]);
    await machine.run("lam down");
    expect(await attempts(machine)).toMatchObject({ lam: [], docker: [] });
    expect((await machine.run(committed)).stdout).toBe(project);

    await fresh.write("lam.lock", (await machine.run("cat lam.lock")).stdout + "\n");
    await machine.root("mv /home/lam/project.tar /project.tar");
    await machine.copyTo(fresh, "/project.tar");
    await fresh.run("lam bundle load /project.tar");
    const generators = hasBus ? "lam install --frozen-lockfile --offline --allow-generators; " : "";
    await fresh.run(`${env}${generators}lam up --offline`);
    const other = await testService(fresh, "-o");
    expect(await orders(fresh)).toEqual([...SEED, other]);
    expect((await fresh.run(committed)).stdout).toBe(project);
    await fresh.run("lam down");
  });
});
