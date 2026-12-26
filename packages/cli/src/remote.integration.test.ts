import { describeDocker } from "@lam/testkit";
import { afterAll, beforeAll, expect, it } from "vitest";
import { NestedDocker, buildNestedDocker } from "./dind.test-support.js";
import { buildStandalone, removeStandalone } from "./docker-sandbox.test-support.js";
import { CONTAINER_DNS, attempts, blockTraffic } from "./egress.test-support.js";

/** Serves an npm package and an API description, like the servers of a company. */
const SERVER = `const { readFileSync } = require("fs");
const { createHash } = require("crypto");
const base = "http://127.0.0.1:4873";
const name = "@acme/lam-asset-greeter";
const archive = readFileSync("/srv/package.tgz");
const integrity = "sha512-" + createHash("sha512").update(archive).digest("base64");
const about = { name, version: "1.0.0", dist: { tarball: base + "/package.tgz", integrity } };
const body = { name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": about } };
require("http").createServer((request, response) => {
  if (request.url === "/package.tgz") return response.end(archive);
  if (request.url === "/pets.yaml") return response.end(readFileSync("/srv/pets.yaml"));
  response.end(JSON.stringify(body));
}).listen(4873, "127.0.0.1");`;
const PETS = `openapi: 3.0.3
info: { title: Pets, version: 1.0.0 }
paths:
  /pets:
    get:
      responses:
        "200":
          description: All pets
          content:
            application/json:
              schema: { type: array, items: { type: string } }
              example: [Rex]
`;
const GENERATOR = `export default ({ params }) => ({
  files: [{ path: "generated.txt", content: "generated " + params.text }],
  env: {},
});
`;
/** A page from a folder of the asset, and one that its generator writes. */
const greeter = (name: string): Record<string, string> => ({
  "asset.lam.yaml": `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: 1.0.0 }
spec:
  generator: ./generate.mjs
  parameters: { text: { type: string, default: hello } }
  services:
    main:
      image: busybox:1.37
      command: [sh, -c, "trap 'exit 0' TERM; httpd -p 80 -h /www; while :; do sleep 0.1; done"]
      ports: [{ name: http, container: 80 }]
      files:
        - { target: /www/static, source: ./static }
        - { target: /www/generated.txt, generated: generated.txt }
      readiness: { http: { port: http, path: /generated.txt }, interval: 200ms, retries: 50 }
  outputs: { url: "http://\${service.main.host}:\${service.main.ports.http}" }
`,
  "generate.mjs": GENERATOR,
  "static/page.txt": `from ${name}\n`,
});
const TEAM_PROJECT = `lamVersion: 1
name: team
registries: { team: "git+file:///srv/team.git" }
assets:
  from-git: { use: team/greeter@^1 }
  from-npm: { use: "npm:@acme/lam-asset-greeter@^1" }
  pets: { use: openapi-mock, with: { spec: "http://127.0.0.1:4873/pets.yaml" } }
`;

describeDocker("assets of a team, without a network", () => {
  let bundle: string;
  let machine: NestedDocker;
  let fresh: NestedDocker;

  beforeAll(async () => {
    [bundle] = await Promise.all([buildStandalone(), buildNestedDocker()]);
    [machine, fresh] = await Promise.all([
      NestedDocker.start("remote", {
        store: "containerd",
        bundle,
        daemon: ["--dns", CONTAINER_DNS],
      }),
      NestedDocker.start("remote-fresh", { store: "classic", bundle, offline: true }),
    ]);
    await machine.root("mkdir /srv/build && chown -R dev /srv /work");
    const write = async (folder: string, files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files))
        await machine.write(`${folder}/${path}`, text);
    };
    await write("/srv/team/assets/greeter", greeter("greeter"));
    await write("/srv/build/package", {
      ...greeter("greeter"),
      "package.json": `{ "name": "@acme/lam-asset-greeter", "version": "1.0.0", "lam": { "manifest": "./asset.lam.yaml" } }`,
    });
    await write("/srv", { "server.cjs": SERVER, "pets.yaml": PETS });
    await write("/work", {
      "lam.yaml": TEAM_PROJECT,
      ".npmrc": "@acme:registry=http://127.0.0.1:4873\nregistry=http://127.0.0.1:9\n",
    });
    await machine.run(
      [
        "tar -czf /srv/package.tgz -C /srv/build package",
        "cd /srv/team; git init -q -b main; git add -A",
        "git -c user.name=Test -c user.email=test@example.com commit -qm first",
        "git tag greeter@1.0.0; git clone -q --bare /srv/team /srv/team.git",
        "nohup node /srv/server.cjs >/dev/null 2>&1 & sleep 1",
      ].join("\n"),
    );
    await machine.run(
      "lamctl install --allow-generators; lamctl pull; lamctl bundle -o /srv/project.tar",
    );
    // Nothing is left of where the assets came from.
    await machine.root(
      "pkill -f '[s]erver.cjs'; rm -rf /srv/team /srv/team.git /srv/build /srv/*.tgz",
    );
    await blockTraffic(machine);
  }, 600_000);

  afterAll(async () => {
    await Promise.all([machine?.remove(), fresh?.remove()]);
    await removeStandalone(bundle);
  });

  /** All three answer with what their sources contained. */
  async function useServices(target: NestedDocker): Promise<void> {
    const get = (name: string, output: string, path: string) =>
      target.run(`wget -qO- "$(lamctl outputs ${name} ${output})${path}"`);
    for (const name of ["from-git", "from-npm"]) {
      expect((await get(name, "url", "/generated.txt")).stdout).toBe("generated hello");
      expect((await get(name, "url", "/static/page.txt")).stdout).toBe("from greeter");
    }
    expect((await get("pets", "baseUrl", "/pets")).stdout).toBe('["Rex"]');
  }

  it("AC-10.11: Git, npm and URL sources work from the cache", { timeout: 300_000 }, async () => {
    const lock = (await machine.run("cat lam.lock")).stdout;
    expect(lock).toMatch(/source: git/);
    expect(lock).toMatch(/source: npm/);
    await machine.run("lamctl install --frozen-lockfile --offline");
    for (const up of ["lamctl up --offline", "lamctl up"]) {
      await machine.run(up);
      await useServices(machine);
      await machine.run("lamctl down");
    }
    expect(await attempts(machine)).toMatchObject({ lam: [], docker: [] });
    const sync = await machine.run("lamctl registry sync --offline", { reject: false });
    expect(sync).toMatchObject({ exitCode: 6 });
    expect((await machine.run("cat lam.lock")).stdout).toBe(lock);
  });

  it(
    "AC-10.11: a bundle carries them to a computer that has nothing",
    { timeout: 300_000 },
    async () => {
      for (const name of ["lam.yaml", "lam.lock"]) {
        await fresh.write(name, (await machine.run(`cat ${name}`)).stdout + "\n");
      }
      await machine.copyTo(fresh, "/srv/project.tar");
      const missing = await fresh.run("lamctl up --offline", { reject: false });
      expect(missing.exitCode, missing.stderr).toBe(6);
      await fresh.run("lamctl bundle load /srv/project.tar");
      // The approval of the sender does not count here.
      const refused = await fresh.run("lamctl up --offline", { reject: false });
      expect(refused.stderr).toContain("LAM_E_GENERATOR_UNTRUSTED");
      await fresh.run(
        "lamctl install --frozen-lockfile --offline --allow-generators; lamctl up --offline",
      );
      await useServices(fresh);
      expect((await fresh.run("cat lam.lock")).stdout).toBe(
        (await machine.run("cat lam.lock")).stdout,
      );
    },
  );
});
