import type { Dirent } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { SocketPortProbe } from "@lam/core";
import { DockerRuntime } from "@lam/runtime-docker";
import { StatusOutputSchema, rememberDigests } from "@lam/testkit";
import { execa } from "execa";
import { build } from "tsup";
import { onTestFinished } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

/** A static web server with a volume, small enough to start in a moment. */
export const WEB = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: web, version: 1.0.0 }
spec:
  parameters:
    text: { type: string, default: hello }
  services:
    main:
      image: busybox:1.37
      command:
        - sh
        - -c
        # Ends at once when asked to. Otherwise every stop would take ten seconds.
        - "trap 'exit 0' TERM; echo ready-to-serve; echo problem >&2; httpd -p 80 -h /www; while :; do sleep 0.1; done"
      files: [{ target: /www/index.html, template: "{{params.text}}" }]
      volumes: [{ name: data, path: /data }]
      ports: [{ name: http, container: 80, preferredHost: 18080 }]
      readiness: { http: { port: http, path: / }, interval: 200ms, timeout: 2s, retries: 50 }
  outputs: { url: "http://\${service.main.host}:\${service.main.ports.http}" }
  shell: { service: main, command: [no-such-client] }
  ui: { service: main, port: http, path: / }
`;

/** A project that runs on the Docker of this machine. Everything it creates is removed. */
export async function dockerProject(yaml: string): Promise<Sandbox> {
  // Files run at the same time and would pick the same free ports, so each worker has its own.
  const first = 21_000 + Number(process.env.VITEST_POOL_ID ?? 0) * 100;
  const range = `settings: { portRange: [${first}, ${first + 99}] }\n`;
  const box = await Sandbox.project(yaml + range);
  box.env = { ...(process.env as Record<string, string>), ...box.env };
  const sockets = new SocketPortProbe(() => Promise.resolve([]));
  const create = (signal?: AbortSignal) =>
    new DockerRuntime({
      env: box.env,
      platform: process.platform,
      imageCacheDir: join(box.root, "home", "cache", "images"),
      labels: { "dev.lam.test": "true" },
      signal,
    });
  box.services = {
    probe: {
      // Two tests at the same time must not both find the usual port of Redis free. Pins have
      // numbers of their own.
      isFree: (port, address, protocol) => {
        const isOwn = port >= first && port < first + 100;
        const isPinned = port >= 15_000 && port < 19_000 && port !== 18_080;
        return isOwn || isPinned ? sockets.isFree(port, address, protocol) : Promise.resolve(false);
      },
      excludedRanges: () => Promise.resolve([]),
    },
    runtime: ({ signal }) => {
      const runtime = create(signal);
      rememberDigests(runtime.images);
      return runtime;
    },
  };
  onTestFinished(async () => {
    const runtime = create();
    const all = await runtime.observe();
    const mine = ({ projectPath }: { projectPath?: string }) => projectPath?.startsWith(box.root);
    const ids = all.services.filter(mine).map(({ containerId }) => containerId);
    if (ids.length > 0) await runtime.remove(ids);
    await runtime.removeNetworks(all.networks.filter(mine).map(({ name }) => name));
    await runtime.removeVolumes(all.volumes.filter(mine).map(({ name }) => name));
  });
  return box;
}

export async function statusOf(box: Sandbox, cwd = box.dir) {
  const { stdout } = await box.lam(["status", "--json"], cwd);
  const { services } = StatusOutputSchema.parse(JSON.parse(stdout));
  return Object.fromEntries(services.map((service) => [service.service, service]));
}

/** Body of a page served on this machine. */
export async function page(port: number): Promise<string> {
  // Only marked as experimental until Node.js 21; it works in every version lamctl supports.
  // eslint-disable-next-line n/no-unsupported-features/node-builtins
  return (await fetch(`http://127.0.0.1:${port}/`)).text();
}

const packageDir = fileURLToPath(new URL("..", import.meta.url));

/** Everything but the conformance tests, as in tsup.config.ts. */
const isShipped = ({ name, parentPath }: { name: string; parentPath: string }) =>
  name !== "test.spec.ts" && basename(parentPath) !== "fixtures";

/** Bundle the program with all its dependencies, so that it runs anywhere with Node. */
export async function buildStandalone(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lam-bundle-"));
  const outDir = join(root, "dist");
  await build({
    config: false,
    silent: true,
    entry: { cli: join(packageDir, "src/cli.ts") },
    outDir,
    format: "esm",
    outExtension: () => ({ js: ".mjs" }),
    target: "node20",
    noExternal: [/.*/],
    banner: {
      js: 'import { createRequire as lamRequire } from "node:module"; const require = lamRequire(import.meta.url);',
    },
    esbuildOptions(options) {
      options.conditions = ["lam-source"];
    },
  });
  await copyFile(join(packageDir, "package.json"), join(root, "package.json"));
  const assets = join(packageDir, "../catalog/assets");
  await copyFolder(assets, join(outDir, "assets"), isShipped);
  await copyFile(join(assets, "../release-index.json"), join(outDir, "release-index.json"));
  return root;
}

export async function copyFolder(
  from: string,
  to: string,
  isWanted: (entry: Dirent) => boolean = () => true,
): Promise<void> {
  for (const entry of await readdir(from, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !isWanted(entry)) continue;
    const source = join(entry.parentPath, entry.name);
    const target = join(to, relative(from, source));
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
  }
}

export const removeStandalone = (dir: string) => rm(dir, { recursive: true, force: true });

export const cliOf = (bundle: string): string => join(bundle, "dist", "cli.mjs");

/** Run the bundled program in its own process, as a user would. */
export function lamProcess(bundle: string, box: Sandbox, ...args: string[]) {
  return execa(process.execPath, [cliOf(bundle), ...args], {
    cwd: box.dir,
    env: box.env,
    reject: false,
  });
}
