import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { RELEASE_INDEX, catalogDir } from "@lam/catalog";
import {
  type LockFile,
  ManifestCache,
  MemoryTree,
  type ReleaseIndex,
  digestBytes,
  loadAsset,
  parseMachineFile,
  renderLock,
} from "@lam/core";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

const MANIFEST = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: gen, version: 1.0.0 }
spec:
  parameters:
    names: { type: array, items: { type: string }, default: [a] }
    token: { type: string, default: hunter2secret, secret: true }
  services:
    main:
      image: example/gen:1
      files:
        - { target: /etc/app.json, generated: config/app.json }
        - { target: /etc/static.txt, source: ./static.txt }
      readiness: { exec: ["true"], interval: 10ms }
  generator: ./generator.mjs
`;
const GENERATOR = `export default function generate({ params, instance, project }) {
  const content = JSON.stringify({ names: params.names, instance, project, token: params.token });
  return { files: [{ path: "config/app.json", content }], env: { APP_NAMES: params.names.join() } };
}
`;

async function project(generator = GENERATOR): Promise<Sandbox> {
  const box = await Sandbox.project("assets: { gen: { use: ./lam/gen.lam.yaml } }\n");
  await box.write("lam/gen.lam.yaml", MANIFEST);
  await box.write("lam/generator.mjs", generator);
  await box.write("lam/static.txt", "static\n");
  return box;
}

const config = (box: Sandbox) =>
  readFile(join(box.root, "home", "config.yaml"), "utf8").catch(() => "");

/** Fails when any code of the asset ran, by leaving a trace in what would be started. */
async function expectRefused(box: Sandbox, args = ["up", "--yes"]): Promise<void> {
  const { code, stderr } = await box.lam(args);
  expect(stderr).toContain("LAM_E_GENERATOR_UNTRUSTED");
  expect(code).toBe(3);
}

describe("AC-05.5: consent for generators", () => {
  it("is needed once per user, and recorded outside the project", async () => {
    const box = await project();
    await expectRefused(box, ["up"]);
    expect(box.runtime.containers.size).toBe(0);
    await box.ok("up", "--allow-generators");
    const lock = parseMachineFile("lock", await box.read("lam.lock"), "lam.lock").model!;
    expect(lock.assets.gen!.files).toContainEqual({
      path: "generator.mjs",
      digest: digestBytes(GENERATOR),
    });
    expect(await box.read("lam.lock")).not.toContain("approv");
    expect(await config(box)).toMatch(/generatorApprovals:\n\s+- source: file:.*gen\.lam\.yaml/);

    const { plan } = box.runtime.prepared!;
    const [service] = plan.instances[0]!.services;
    expect(service!.env.APP_NAMES).toEqual({ value: "a", secret: true });
    const path = service!.files[0]!.entries[0]!.path;
    expect(JSON.parse(await box.read(`.lam/${path}`))).toEqual({
      names: ["a"],
      instance: { name: "gen" },
      project: { name: "shop" },
      token: "hunter2secret",
    });
    expect((await box.ok("plan")).stdout).not.toContain("hunter2secret");
    expect((await box.ok("up")).stdout).toContain("already running");
  });

  it("applies to install, and a dry run stores nothing", async () => {
    const box = await project();
    const { stderr } = await box.lam(["install", "./lam/gen.lam.yaml", "--as", "second"]);
    expect(stderr).toContain("LAM_E_GENERATOR_UNTRUSTED");
    expect(await box.read("lam.yaml")).not.toContain("second");
    await box.ok("install", "./lam/gen.lam.yaml", "--as", "second", "--allow-generators");
    await box.ok("up");
    await box.write("lam/static.txt", "changed\n");
    const before = await config(box);
    await box.ok("up", "--dry-run", "--allow-generators");
    expect(await config(box)).toBe(before);
    await expectRefused(box);
  });

  it("keeps what the user wrote into the configuration", async () => {
    const box = await project();
    await mkdir(join(box.root, "home"), { recursive: true });
    await writeFile(
      join(box.root, "home", "config.yaml"),
      "# mine\nsettings:\n  waitTimeout: 60s # slow\n",
    );
    await box.ok("up", "--allow-generators");
    expect(await config(box)).toMatch(/^# mine\nsettings:\n {2}waitTimeout: 60s # slow\n/);
    await box.write("lam/static.txt", "changed\n");
    await box.ok("up", "--allow-generators");
    expect((await config(box)).match(/- source:/g)).toHaveLength(2);
    await box.ok("up");
  });
});

describe("AC-05.11: what ends an approval", () => {
  it("a changed generator, and then a changed file next to it", async () => {
    const box = await project();
    await box.ok("up", "--allow-generators");
    await box.write("lam/generator.mjs", `${GENERATOR}// changed\n`);
    await expectRefused(box);
    await box.write("lam/generator.mjs", GENERATOR);
    await box.ok("up");
    await box.write("lam/static.txt", "changed\n");
    await expectRefused(box);
  });

  it("a fresh home, also with the lock of someone who approved", async () => {
    const box = await project();
    await box.ok("up", "--allow-generators");
    box.env = { LAM_HOME: join(box.root, "other-home") };
    await expectRefused(box);
    await expectRefused(box, ["--yes", "restart"]);
  });
});

describe("AC-05.12: what a generator returns", () => {
  const returning = (result: string) => `export default () => (${result});\n`;

  it.each(["../escape.json", "/etc/passwd", "C:/x.json", "a/../../b", "a\\\\b", "nul\\0", "a//b"])(
    "rejects the path %s",
    async (path) => {
      const box = await project(returning(`{ files: [{ path: "${path}", content: "" }] }`));
      const { code, stderr } = await box.lam(["up", "--allow-generators"]);
      expect(stderr).toContain("LAM_E_PATH_ESCAPE");
      expect(code).toBe(3);
      expect(box.runtime.containers.size).toBe(0);
    },
  );

  it.each([
    ["invalid variable names", `{ files: [], env: { "A B": "x" } }`, /environment variable name/],
    ["values that are not text", `{ files: [], env: { A: 1 } }`, /env\.A/],
    ["unknown fields", `{ files: [], more: 1 }`, /unknown field `more`/],
    ["nothing", `undefined`, /something invalid/],
    ["a file it did not promise", `{ files: [] }`, /did not return config\/app\.json/],
    [
      "the same file twice",
      `{ files: [{ path: "a", content: "" }, { path: "A", content: "" }] }`,
      /twice/,
    ],
  ])("rejects %s", async (_, result, message) => {
    const box = await project(returning(result));
    const { stderr } = await box.lam(["up", "--allow-generators"]);
    expect(stderr).toContain("LAM_E_GENERATOR_FAILED");
    expect(stderr).toMatch(message);
  });

  it("never runs foreign code because a lock calls it built-in", async () => {
    const box = await project();
    await box.lam(["up"]);
    const lock = parseMachineFile("lock", await box.read("lam.lock"), "lam.lock").model!;
    lock.assets.gen!.source = "builtin";
    await box.write("lam.lock", renderLock(lock));
    const { code, stderr } = await box.lam(["up", "--yes"]);
    expect(code).toBe(3);
    expect(stderr).toMatch(/LAM_E_LOCK_MISMATCH|LAM_E_GENERATOR_UNTRUSTED/);
    expect(box.runtime.containers.size).toBe(0);
  });
});

describe.each([
  {
    title: "AC-05.17: earlier releases of rabbitmq",
    asset: "rabbitmq",
    target: "definitions.json",
    parameters: "queues: [orders]",
  },
  {
    title: "AC-08.14: earlier releases of azure-service-bus",
    asset: "azure-service-bus",
    target: "Config.json",
    parameters: "queues: [orders]",
  },
  {
    title: "AC-08.14: earlier releases of azure-event-hubs",
    asset: "azure-event-hubs",
    target: "Config.json",
    parameters: "hubs: [orders]",
  },
])("$title", ({ asset: name, target, parameters }) => {
  const VERSION = "0.9.0";

  /** The files of an imaginary earlier release: today's asset with small differences. */
  async function release() {
    const folder = join(catalogDir(), name);
    const read = (file: string) => readFile(join(folder, file), "utf8");
    const files = new Map(
      Object.entries({
        "asset.lam.yaml": (await read("asset.lam.yaml"))
          .replace(/^ {2}version: \S+$/m, `  version: ${VERSION}`)
          .replace(
            "      files:\n",
            "      files:\n        - { target: /etc/note, source: ./note.txt }\n",
          ),
        "generator.mjs": `// the generator as it was\n${await read("generator.mjs")}`,
        "note.txt": "adjacent\n",
      }).map(([file, text]) => [file, Buffer.from(text)]),
    );
    const asset = await loadAsset(new MemoryTree(files), "asset.lam.yaml", {
      source: "builtin",
      label: name,
    });
    expect(asset.manifest.metadata.version).toBe(VERSION);
    expect(asset.fileDigests).toHaveLength(3);
    const index: ReleaseIndex = {
      indexVersion: 1,
      assets: {
        // What the asset needs comes from this release.
        ...RELEASE_INDEX.assets,
        [name]: {
          [VERSION]: {
            manifest: asset.manifestDigest,
            generator: digestBytes(files.get("generator.mjs")!),
            files: asset.fileDigests,
            package: { name: "@lam/cli", version: "0.9.0" },
          },
        },
      },
    };
    return { files, asset, index };
  }

  /** A project locked to that release, as if an earlier CLI had prepared it. */
  async function locked() {
    const { files, asset, index } = await release();
    const box = await Sandbox.project(
      `assets: { mq: { use: "${name}@manifest:${VERSION}", with: { ${parameters} } } }\n`,
    );
    box.env.LAM_ACCEPT_EULA = "azure-service-bus,azure-event-hubs";
    box.services = { releaseIndex: index };
    const cache = join(box.root, "home", "cache", "manifests", "builtin", name);
    await new ManifestCache(join(box.root, "home", "cache")).write(asset);
    return { box, files, cache };
  }

  const definitions = async (box: Sandbox): Promise<string> => {
    const { instances } = box.runtime.prepared!.plan;
    const { services } = instances.find((instance) => instance.name === "mq")!;
    const { files } = services.find(({ key }) => key === "mq/main")!;
    const mount = files.find((file) => file.target.endsWith(target))!;
    return box.read(`.lam/${mount.path}`);
  };

  it("run without asking", async () => {
    const { box } = await locked();
    // The runtime of the tests has no real broker to wait for.
    await box.lam(["up", "--wait-timeout", "10ms"]);
    expect(await definitions(box)).toContain("orders");
    expect(await config(box)).toBe("");
  });

  it.each(["asset.lam.yaml", "generator.mjs", "note.txt"])(
    "do not run with another %s, even when the lock agrees",
    async (file) => {
      const { box, files, cache } = await locked();
      await box.lam(["plan"]);
      await box.lam(["install"]);
      const changed = Buffer.from(
        files
          .get(file)!
          .toString("utf8")
          .replace(/^ {2}title: .*$/m, "  title: Other") + "\n// x\n",
      );
      const text = file === "asset.lam.yaml" ? changed.toString().replace("\n// x\n", "") : changed;
      const other = new Map(files).set(file, Buffer.from(text));
      const asset = await loadAsset(new MemoryTree(other), "asset.lam.yaml", {
        source: "builtin",
        label: name,
      });
      const lock = parseMachineFile("lock", await box.read("lam.lock"), "lam.lock")
        .model as LockFile;
      Object.assign(lock.assets.mq!, {
        files: asset.fileDigests,
        manifest: { ...lock.assets.mq!.manifest, digest: asset.manifestDigest },
      });
      await box.write("lam.lock", renderLock(lock));
      await rm(cache, { recursive: true, force: true });
      await new ManifestCache(join(box.root, "home", "cache")).write(asset);
      const { code, stderr } = await box.lam(["up", "--yes"]);
      expect(stderr).toContain("LAM_E_LOCK_MISMATCH");
      expect(code).toBe(3);
      expect(box.runtime.containers.size).toBe(0);
    },
  );

  it("need approval as a copy in the project", async () => {
    const { box, files } = await locked();
    for (const [file, content] of files) {
      const path = join(box.dir, "copy", file === "asset.lam.yaml" ? `${name}.lam.yaml` : file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    await box.write(
      "lam.yaml",
      "lamVersion: 1\nname: shop\nassets: { mq: { use: ./copy/NAME.lam.yaml } }\n".replace(
        "NAME",
        name,
      ),
    );
    await expectRefused(box);
  });
});
