import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import {
  type LamError,
  SocketPortProbe,
  StateFileSchema,
  compareWithApplied,
  redact,
  selectInstances,
  serviceRecords,
} from "../index.js";
import { Workspace, fakeProbe, manifestText, writeFiles } from "../test-support.js";

const TWO = `assets:
  a: { use: db }
  b: { use: db }
`;
const PREFIX = "env: { prefix: { b: B_ } }\n";
const hostPorts = (plan: {
  instances: { name: string; services: { ports: { host: number }[] }[] }[];
}) =>
  Object.fromEntries(plan.instances.map((item) => [item.name, item.services[0]!.ports[0]!.host]));

describe("ports", () => {
  it("AC-02.5: two databases get distinct ports, in the range when the usual one is taken", async () => {
    const space = await Workspace.create();
    const free = await space.plan(TWO + PREFIX);
    expect(hostPorts(free.plan)).toEqual({ a: 5432, b: 20000 });
    const settings = { bindAddress: "127.0.0.1", portRange: [30000, 30010] } as const;
    const probe = fakeProbe([5432, 30000], [[30001, 30003]]);
    const busy = await space.plan(TWO + PREFIX, { probe, settings });
    expect(hostPorts(busy.plan)).toEqual({ a: 30004, b: 30005 });
    const full = space.plan(TWO + PREFIX, {
      probe,
      settings: { ...settings, portRange: [30000, 30004] },
    });
    await expect(full).rejects.toMatchObject({ code: "LAM_E_PORT_IN_USE" });
  });

  it("AC-02.7: planning again with the same state gives the same ports", async () => {
    const space = await Workspace.create();
    const first = await space.plan(TWO + PREFIX, { probe: fakeProbe([5432]) });
    expect(first.statePatch.ports).toEqual({ "a.sql": 20000, "b.sql": 20001 });
    for (const probe of [fakeProbe(), fakeProbe([5432, 20000, 20001])]) {
      const again = await space.plan(TWO + PREFIX, {
        probe,
        allocatedPorts: first.statePatch.ports,
      });
      expect(again.statePatch).toEqual(first.statePatch);
      expect(again.plan.hash).toBe(first.plan.hash);
    }
  });

  it("uses pins, reports conflicts, and keeps ports of other instances free", async () => {
    const space = await Workspace.create();
    const pinned = TWO.replace("b: { use: db }", "b: { use: db, ports: { sql: 5432 } }") + PREFIX;
    expect(hostPorts((await space.plan(pinned)).plan)).toEqual({ a: 20000, b: 5432 });
    expect(hostPorts((await space.plan(pinned, { targets: ["a"] })).plan)).toEqual({ a: 20000 });
    const probe = fakeProbe([5432]);
    await expect(space.plan(pinned, { probe })).rejects.toMatchObject({
      code: "LAM_E_PORT_IN_USE",
      exitCode: 7,
    });
    const owned = await space.plan(pinned, { probe, allocatedPorts: { "b.sql": 5432 } });
    expect(hostPorts(owned.plan)).toEqual({ a: 20000, b: 5432 });
    const both = pinned.replace("a: { use: db }", "a: { use: db, ports: { sql: 5432 } }");
    await expect(space.plan(both)).rejects.toThrow("also pinned for a.sql");
  });

  it("probes real sockets", async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    const probe = new SocketPortProbe();
    expect(await probe.isFree(port, "127.0.0.1", "tcp")).toBe(false);
    await new Promise((done) => server.close(done));
    expect(await probe.isFree(port, "127.0.0.1", "tcp")).toBe(true);

    // A free TCP port may be taken for UDP, so this needs a port of its own.
    const socket = createSocket("udp4");
    await new Promise<void>((done) => socket.bind(0, "127.0.0.1", done));
    const { port: udpPort } = socket.address();
    expect(await probe.isFree(udpPort, "127.0.0.1", "udp")).toBe(false);
    await new Promise<void>((done) => socket.close(done));
    expect(await probe.isFree(udpPort, "127.0.0.1", "udp")).toBe(true);
  });
});

describe("environment", () => {
  it("AC-02.6: colliding variables fail with a usable suggestion; a prefix solves it", async () => {
    const space = await Workspace.create();
    const error = await space.plan(TWO).catch((reason: unknown) => reason as LamError);
    expect(error).toMatchObject({
      code: "LAM_E_ENV_COLLISION",
      hint: "set env.prefix: { b: B_ } in lam.yaml",
    });
    const { plan } = await space.plan(TWO + PREFIX);
    expect(Object.keys(plan.env.formats.dotenv!)).toEqual([
      "DATABASE_URL",
      "DB_PORT",
      "B_DATABASE_URL",
      "B_DB_PORT",
    ]);
  });

  it("AC-02.6: compares names without case, before explicit variables override them", async () => {
    const space = await Workspace.create();
    const lower = "env: { prefix: { a: X_, b: x_ } }\n";
    await expect(space.plan(TWO + lower)).rejects.toMatchObject({ code: "LAM_E_ENV_COLLISION" });
    await expect(space.plan(`${TWO}env: { vars: { DATABASE_URL: x } }`)).rejects.toThrow("both");
    const vars = 'vars: { database_url: "p=${assets.b.outputs.port}", HOST: "${env.HOST}" }';
    const { plan } = await space.plan(`${TWO}env: { prefix: { b: B_ }, ${vars} }`, {
      hostEnv: { HOST: "me" },
    });
    const { dotenv } = plan.env.formats;
    expect(dotenv).not.toHaveProperty("DATABASE_URL");
    expect(dotenv!.database_url).toEqual({ value: "p=20000", secret: false });
    expect(dotenv!.HOST).toEqual({ value: "me", secret: true });
  });

  it("uses the host view for the application and the internal view for containers", async () => {
    const service = '      command: [run, "${outputs.host}:${outputs.port}"]';
    const space = await Workspace.create({ "db/asset.lam.yaml": manifestText({ service }) });
    const { plan } = await space.plan("assets: { a: { use: db } }", { probe: fakeProbe([5432]) });
    const [instance] = plan.instances;
    expect(instance!.services[0]!.command[1]!.value).toBe("a-main:5432");
    expect(redact(instance!.outputs)).toMatchObject({
      host: { host: "127.0.0.1", port: 20000 },
      internal: { host: "a-main", port: 5432 },
    });
  });
});

describe("AC-02.18: selection", () => {
  const yaml = `assets:
  a: { use: db }
  b: { use: db }
  off: { use: db, enabled: false, ports: { sql: 9999 } }
env: { vars: { FROM_B: "\${assets.b.outputs.port}" } }
profiles:
  default: [a, off]
  other: [b]
`;

  it.each([
    [{}, ["a"], "default", false],
    [{ profile: "other" }, ["b"], "other", true],
    [{ targets: ["b"] }, ["b"], undefined, true],
  ])("selects %j", async (options, names, profile, scoped) => {
    const space = await Workspace.create();
    const { plan, project, statePatch } = await space.plan(yaml, options);
    expect(plan.instances.map(({ name }) => name)).toEqual(names);
    expect(plan.profile).toBe(profile);
    expect(selectInstances(project, options).scoped).toBe(scoped);
    // Nothing is allocated for disabled or unselected instances, and nothing collides with them.
    expect(Object.keys(statePatch.ports)).toEqual(names.map((name) => `${name}.sql`));
  });

  it("omits variables that refer to instances outside the selection", async () => {
    const space = await Workspace.create();
    const { plan } = await space.plan(yaml);
    expect(plan.env.omitted).toEqual([{ variable: "FROM_B", instances: ["b"] }]);
    expect(plan.env.formats.dotenv).not.toHaveProperty("FROM_B");
  });

  it.each([
    [{ targets: ["off"] }, /disabled/],
    [{ targets: ["c"] }, /no instance named/],
    [{ profile: "nope" }, /no profile named/],
    [{ profile: "other", targets: ["a"] }, /not in the profile/],
  ])("rejects %j", async (options, message) => {
    const space = await Workspace.create();
    const { project } = await space.plan(yaml);
    expect(() => selectInstances(project, options)).toThrow(message);
  });
});

it("AC-02.8: the hash does not depend on where the project is or on the platform's paths", async () => {
  const catalog = {
    "db/asset.lam.yaml": manifestText({
      service: `      files:
        - { target: /etc/db, source: ./config }
        - { target: /etc/dir, template: "\${project.dir} \${lam.generatedDir}" }`,
    }),
    "db/config/x.conf": "x\n",
  };
  const space = await Workspace.create(catalog);
  const yaml = "assets: { a: { use: db } }";
  const first = await space.plan(yaml, { projectDir: "/home/me/shop", projectId: "shop-1" });
  const second = await space.plan(yaml, { projectDir: "C:\\work\\shop", projectId: "shop-2" });
  expect(second.plan.hash).toBe(first.plan.hash);
  expect(second.plan.instances[0]!.services[0]!.fingerprint).toBe(
    first.plan.instances[0]!.services[0]!.fingerprint,
  );
  expect(JSON.stringify(first.plan)).toContain("/home/me/shop");
  // The same on every operating system. Changes only when the plan format does.
  expect(first.plan.hash).toMatchInlineSnapshot(
    `"sha256:d1c365069dd8cdcad3a898d995f4b74d8b89be35d1a993c46a026feeddd92ea4"`,
  );
  const changed = await space.plan("assets: { a: { use: db, with: { password: x } } }");
  expect(changed.plan.hash).not.toBe(first.plan.hash);
});

describe("AC-02.19: changes and secrets", () => {
  const before = `assets: { a: { use: db }, b: { use: other } }\n`;
  const catalog = {
    "db/asset.lam.yaml": manifestText(),
    "other/asset.lam.yaml": manifestText({ name: "other" }),
  };
  const ENV = "env: { prefix: { b: B_, c: C_ } }\n";
  const plain = (yaml: string) => yaml + (yaml.includes("b:") ? "env: { prefix: { b: B_ } }" : "");

  async function applied(space: Workspace) {
    const { plan } = await space.plan(plain(before));
    const volumes = { "a/data": { name: "v1" }, "b/data": { name: "v2" } };
    return StateFileSchema.parse({
      stateVersion: 1,
      projectId: "shop-1",
      projectPath: "/x",
      services: serviceRecords(plan),
      volumes,
    });
  }
  const compare = async (yaml: string, options: { targets?: string[] } = {}) => {
    const space = await Workspace.create(catalog);
    const state = await applied(space);
    const { plan, project } = await space.plan(yaml, options);
    return compareWithApplied(plan, state, { project, scoped: options.targets !== undefined });
  };

  it("reports create and unchanged", async () => {
    const space = await Workspace.create(catalog);
    const { plan, project } = await space.plan(plain(before));
    const empty = { services: {}, volumes: {} };
    expect(compareWithApplied(plan, empty, { project, scoped: false })).toEqual({
      services: ["a/main", "b/main"].map((service) => ({ service, action: "create", reasons: [] })),
      volumes: ["a/data", "b/data"].map((volume) => ({ volume, action: "create" })),
      renames: [],
    });
    const same = compareWithApplied(plan, await applied(space), { project, scoped: false });
    expect(same.services.map(({ action }) => action)).toEqual(["unchanged", "unchanged"]);
    expect(same.volumes.map(({ action }) => action)).toEqual(["unchanged", "unchanged"]);
  });

  it("reports recreate with the changed parts but not their values", async () => {
    const yaml = before.replace("a: { use: db }", "a: { use: db, with: { password: hunter2 } }");
    const changes = await compare(plain(yaml));
    expect(changes.services[0]).toEqual({
      service: "a/main",
      action: "recreate",
      reasons: ["env"],
    });
    expect(JSON.stringify(changes)).not.toContain("hunter2");
  });

  it("reports removal and retained data for undeclared and disabled instances", async () => {
    const gone = await compare("assets: { a: { use: db } }");
    expect(gone.services[1]).toEqual({
      service: "b/main",
      action: "remove",
      reasons: ["no longer in lam.yaml"],
    });
    expect(gone.volumes[1]).toEqual({ volume: "b/data", action: "retain" });
    const disabled = await compare("assets: { a: { use: db }, b: { use: other, enabled: false } }");
    expect(disabled.services[1]!.reasons).toEqual(["disabled in lam.yaml"]);
    const scoped = await compare("assets: { a: { use: db } }", { targets: ["a"] });
    expect(scoped.services).toHaveLength(1);
  });

  it("recognises a rename as removal plus creation, keeping the old data", async () => {
    const changes = await compare(
      `assets: { a: { use: db }, c: { use: other } }\n${ENV}`.replace("b: B_, ", ""),
    );
    expect(changes.renames).toEqual([{ from: "b", to: "c" }]);
    expect(changes.services.map(({ service, action }) => [service, action])).toEqual([
      ["a/main", "unchanged"],
      ["b/main", "remove"],
      ["c/main", "create"],
    ]);
    expect(changes.volumes).toEqual([
      { volume: "a/data", action: "unchanged" },
      { volume: "b/data", action: "retain" },
      { volume: "c/data", action: "create" },
    ]);
  });

  it("masks secrets everywhere, however they were transformed", async () => {
    const secret = "hunt&r/2";
    const service = `      command: ["\${params.password | base64}", "\${params.password | json}"]
      files: [{ target: /etc/pw, template: "x={{params.password}}" }]`;
    const extra =
      '  hooks: { postStart: [{ exec: { service: main, command: ["${outputs.url}"] } }] }';
    const space = await Workspace.create({
      "db/asset.lam.yaml": manifestText({ service, extra }),
    });
    const { plan } = await space.plan(
      `assets: { a: { use: db, with: { password: "${secret}" } } }
env: { vars: { COPY: "u=\${assets.a.outputs.url | upper}" } }`,
    );
    const text = JSON.stringify(redact(plan)).toLowerCase();
    expect(JSON.stringify(plan)).toContain(secret);
    for (const form of [
      secret,
      encodeURIComponent(secret),
      Buffer.from(secret).toString("base64"),
    ]) {
      expect(text).not.toContain(form.toLowerCase());
    }
    expect(text).toContain("••••");
    expect(redact(plan.instances[0]!.outputs.host)).toMatchObject({ port: 5432, url: "••••" });
  });

  it("refuses secrets in places that are shown", async () => {
    const service = '      mounts: [{ source: "${params.password}", target: /m }]';
    const space = await Workspace.create({ "db/asset.lam.yaml": manifestText({ service }) });
    await expect(space.plan("assets: { a: { use: db } }")).rejects.toThrow("secret parameter");
  });
});

describe("AC-02.20: files", () => {
  it("renders templates and copies folders byte for byte, relative to the manifest", async () => {
    const binary = new Uint8Array([0, 13, 10, 255, 254]);
    const service = `      files:
        - { target: /etc/list.txt, template: "{{#each params.names}}{{this}};{{/each}}" }
        - { target: "/etc/conf.d", source: ./config }
        - { target: /etc/one, source: ./config/deep/data.bin }`;
    const space = await Workspace.create();
    await writeFiles(space.dir, {
      "lam/x.lam.yaml": manifestText({ service, image: "example/x:1" }),
      "lam/config/a.conf": "k=v\r\n",
      "lam/config/deep/data.bin": binary,
    });
    const { plan } = await space.plan(
      "assets: { a: { use: ./lam/x.lam.yaml, with: { names: [p, q] } } }",
    );
    const [list, folder, one] = plan.instances[0]!.services[0]!.files;
    expect(list!.entries[0]!.content.value).toBe("p;q;");
    expect(list!.path).toMatch(/^generated\/a\/main\/[0-9a-f]{8}-list\.txt$/);
    expect(folder!.directory).toBe(true);
    expect(folder!.entries.map(({ path }) => path.slice(folder!.path.length))).toEqual([
      "/a.conf",
      "/deep/data.bin",
    ]);
    expect(folder!.entries[0]!.content.value).toBe("k=v\n");
    for (const entry of [folder!.entries[1]!, one!.entries[0]!]) {
      expect(entry.encoding).toBe("base64");
      expect(new Uint8Array(Buffer.from(entry.content.value as string, "base64"))).toEqual(binary);
    }
  });

  it("finds unresolved inputs when a manifest is validated, before any project uses it", async () => {
    const service = '      files: [{ target: /x, template: "a {{params.nmaes}}" }]';
    const space = await Workspace.create({ "db/asset.lam.yaml": manifestText({ service }) });
    await expect(space.plan("assets: { a: { use: db } }")).rejects.toMatchObject({
      code: "LAM_E_TEMPLATE_INVALID",
      message: expect.stringContaining("params.nmaes") as string,
    });
  });

  it("reports a missing file next to the manifest", async () => {
    const service = "      files: [{ target: /x, source: ./nothing }]";
    const space = await Workspace.create({ "db/asset.lam.yaml": manifestText({ service }) });
    await expect(space.plan("assets: { a: { use: db } }")).rejects.toThrow("missing");
  });
});

describe("ports and mounts of single assets", () => {
  it("tells a service its host port, and other containers the port meant for them", async () => {
    const manifest = manifestText({
      service: '      command: ["${service.main.hostPorts.sql}"]',
    }).replace("container: 5432,", "container: 9094, internal: 9092,");
    const space = await Workspace.create({ "db/asset.lam.yaml": manifest });
    const { plan } = await space.plan("assets: { a: { use: db, ports: { sql: 7000 } } }");
    const [instance] = plan.instances;
    expect(instance!.services[0]!.command[0]!.value).toBe(7000);
    expect(instance!.services[0]!.ports[0]).toMatchObject({ container: 9094, host: 7000 });
    expect(instance!.outputs.host.port!.value).toBe(7000);
    expect(instance!.outputs.internal.port!.value).toBe(9092);
  });

  it("leaves out a mount whose path was not given, and requires the path otherwise", async () => {
    const manifest = manifestText({
      service: '      mounts: [{ source: "${params.realm}", target: /data/realm.json }]',
    }).replace("    names:", "    realm: { type: string }\n    names:");
    const space = await Workspace.create({ "db/asset.lam.yaml": manifest });
    const mounts = async (given: string) =>
      (await space.plan(`assets: { a: { use: db, with: { ${given} } } }`)).plan.instances[0]!
        .services[0]!.mounts;
    expect(await mounts("")).toEqual([]);
    expect(await mounts("realm: ./config/realm.json")).toEqual([
      { source: "config/realm.json", target: "/data/realm.json" },
    ]);
    await expect(mounts("realm: ../realm.json")).rejects.toMatchObject({
      code: "LAM_E_PATH_ESCAPE",
    });
  });
});
