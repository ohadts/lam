import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { afterAll, beforeAll, expect, it } from "vitest";
import { NestedDocker, buildNestedDocker } from "./dind.test-support.js";
import { CONTAINER_DNS, DOCKER_CONTROL, attempts, blockTraffic } from "./egress.test-support.js";
import { buildStandalone, removeStandalone } from "./docker-sandbox.test-support.js";
import { repo } from "./postgres.test-support.js";

/** Service Bus takes part once a person has accepted its license (ADR-157). */
const accepted = process.env.LAM_ACCEPT_EULA ?? "";
const hasBus = accepted.split(",").includes("azure-service-bus");

/** Stores a blob with the published key of Azurite, and reads it back. */
const BLOB_CLIENT = `const { createHmac } = require("crypto");
const [, endpoint] = /BlobEndpoint=([^;]+)/.exec(process.env.AZURE_STORAGE_CONNECTION_STRING);
const [, key] = /AccountKey=([^;]+)/.exec(process.env.AZURE_STORAGE_CONNECTION_STRING);
const url = new URL(endpoint + "/invoices/1.txt");
async function call(method, body) {
  const date = new Date().toUTCString();
  const extra = method === "PUT" ? { "x-ms-blob-type": "BlockBlob" } : {};
  const ms = { ...extra, "x-ms-date": date, "x-ms-version": "2021-12-02" };
  const names = Object.keys(ms).map((name) => name + ":" + ms[name] + "\\n").join("");
  const length = body ? String(body.length) : "";
  const type = body ? "text/plain" : "";
  const text = [method, "", "", length, "", type, "", "", "", "", "", "", ""].join("\\n").slice(0, -1);
  const signature = createHmac("sha256", Buffer.from(key, "base64"))
    .update(text + "\\n" + names + "/devstoreaccount1" + url.pathname).digest("base64");
  const headers = { ...ms, authorization: "SharedKey devstoreaccount1:" + signature };
  if (body) headers["content-type"] = type;
  return fetch(url, { method, headers, body });
}
call("PUT", "paid").then(async (put) => console.log(put.status, await (await call("GET")).text()));`;

describeDocker("a computer without a network", () => {
  let bundle: string;
  let machine: NestedDocker;

  beforeAll(async () => {
    [bundle] = await Promise.all([buildStandalone(), buildNestedDocker()]);
    machine = await NestedDocker.start("traffic", {
      store: "containerd",
      bundle,
      daemon: ["--dns", CONTAINER_DNS],
      env: { LAM_ACCEPT_EULA: accepted },
    });
    const yaml = await readFile(join(repo, "examples", "lam.yaml"), "utf8");
    await machine.write(
      "lam.yaml",
      hasBus
        ? yaml
        : yaml.replace("use: azure-service-bus", "use: azure-service-bus\n    enabled: false"),
    );
    await machine.copyIn(join(repo, "examples", "lam"), "/work/lam");
    await machine.write("blob.cjs", BLOB_CLIENT);
    await machine.root("chown -R dev /work");
    await machine.run("lamctl pull");
    await blockTraffic(machine);
  }, 600_000);

  afterAll(async () => {
    await machine?.remove();
    await removeStandalone(bundle);
  });

  /** What programs of the project do with their services, without any help from lamctl. */
  async function useServices(): Promise<void> {
    const sql =
      "create table if not exists proof (n int); insert into proof values (1); select count(*) > 0 from proof";
    // One after the other: lamctl run holds the lock of the project while it starts things.
    const fetchIt = (path: string, print: string) =>
      `lamctl run -- node -e 'fetch(${path}).then(async (r) => console.log(${print}))'`;
    for (const [script, expected] of [
      [`psql "$(lamctl outputs db url --show-secrets)" -qtAc "${sql}"`, "t"],
      [
        'url="$(lamctl outputs cache url --show-secrets)"; redis-cli -u "$url" set a 1; redis-cli -u "$url" get a',
        "OK\n1",
      ],
      ["lamctl run -- node blob.cjs", "201 paid"],
      [
        fetchIt('process.env.CRM_BASE_URL + "/customers/7"', "r.status, (await r.json()).tier"),
        "200 gold",
      ],
      [fetchIt('process.env.PAYMENTS_BASE_URL + "/unknown"', "r.status"), "404"],
    ] as const) {
      expect((await machine.run(script)).stdout.trim(), script).toBe(expected);
    }
  }

  it(
    "AC-09.2: neither lamctl nor Docker tries to reach anything",
    { timeout: 600_000 },
    async () => {
      // The instruments notice each of the three.
      await machine.run(`timeout 1 node -e 'require("net").connect(443, "192.0.2.1")' || true`);
      expect(await attempts(machine)).toMatchObject({
        lam: ["192.0.2.1 tcp 443"],
        docker: [],
        names: [],
      });
      await machine.run(`timeout 3 docker pull ${DOCKER_CONTROL}/nothing:1 || true`);
      const pulled = await attempts(machine, true);
      expect(pulled.docker).toEqual([`${DOCKER_CONTROL} tcp 443`]);
      expect(pulled.containers).toEqual([]);
      await machine.root(
        `docker network create probe; docker run --rm --network probe --pull never $(docker image ls -q busybox | head -1) sh -c 'wget -T 1 -q -O- http://192.0.2.1; timeout 2 nslookup probe.example.; true'; docker network rm probe`,
      );
      const contained = await attempts(machine);
      expect(contained.containers).toEqual([expect.stringMatching(/ 192\.0\.2\.1 tcp 80$/)]);
      expect(contained.names).toContain("probe.example");
      expect(contained).toMatchObject({ lam: [], docker: [] });

      const seen = { containers: new Set<string>(), names: new Set<string>() };
      for (const up of ["lamctl up --offline", "lamctl up"]) {
        await machine.run(up);
        await useServices();
        await machine.run("lamctl status; lamctl logs db --tail 5; lamctl down");
        const { lam, docker, containers, names } = await attempts(machine);
        expect({ lam, docker }, up).toEqual({ lam: [], docker: [] });
        // Which port matters, the addresses of containers change.
        for (const target of containers) seen.containers.add(target.replace(/^\S+ /, ""));
        for (const name of names) seen.names.add(name);
      }
      console.info(
        `containers tried to reach: ${[...seen.containers, ...seen.names].join(", ") || "nothing"}`,
      );
    },
  );

  it("AC-09.12: everything local works offline", { timeout: 600_000 }, async () => {
    const query = (sql: string) =>
      machine.run(`psql "$(lamctl outputs db url --show-secrets)" -qtAc "${sql}"`);
    await machine.run("lamctl up --offline");
    expect((await machine.run("lamctl env")).stdout).toContain("CRM_BASE_URL=http://127.0.0.1:");
    await query("create table kept (n int); insert into kept values (41)");
    await machine.run("lamctl snapshot db before --offline");
    await query("update kept set n = 0");
    await machine.run("lamctl restore db before --yes --offline");
    expect((await query("select n from kept")).stdout).toBe("41");
    await machine.run("lamctl reset db --yes --offline");
    expect((await query("select to_regclass('kept') is null")).stdout).toBe("t");
    await machine.run("lamctl seed db --force --yes --offline");
    await machine.run("lamctl mock replay payments-api --offline");
    const recording = await machine.run("lamctl mock record payments-api --offline", {
      reject: false,
    });
    expect(recording).toMatchObject({ exitCode: 6 });
    expect((await machine.run("lamctl doctor --offline")).stdout).not.toMatch(/^x /m);
    await machine.run("lamctl down --offline");
    expect(await attempts(machine)).toMatchObject({ lam: [], docker: [] });
  });

  it("AC-09.4: a missing image fails soon, although no DNS server answers", async () => {
    await machine.run(
      "mkdir -p /work/other; cd /work/other; printf 'lamVersion: 1\\nname: other\\nassets: { mail: { use: mailpit } }\\n' > lam.yaml",
    );
    for (const [flag, limit] of [
      ["--offline", 3],
      ["", 5],
    ] as const) {
      const result = await machine.run(`cd /work/other; time -p lamctl up ${flag}`, {
        reject: false,
      });
      expect(result.stderr).toContain("LAM_E_OFFLINE_REQUIRED");
      expect(result.stderr).toContain("mailpit");
      expect(result.stderr).toContain("lamctl pull while online");
      expect(result.exitCode).toBe(6);
      expect(Number(/^real (.*)$/m.exec(result.stderr)![1])).toBeLessThan(limit);
    }
  });
});
