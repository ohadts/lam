import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { type LockFile, parseMachineFile, writeTar } from "@lam/core";
import { onTestFinished } from "vitest";
import { git } from "./run/git.test-support.js";
import type { Sandbox } from "./sandbox.test-support.js";

/** For tests that start git or npm many times. */
export const TIMEOUT = { timeout: 60_000 };

export interface AssetOptions {
  params?: string;
  outputs?: string;
  extra?: string;
  image?: string;
}

export const manifest = (
  name: string,
  version: string,
  { params = "", outputs = "", extra = "", image = `example/${name}:1` }: AssetOptions = {},
): string => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: ${version}, description: The ${name} of the team }
spec:
  parameters: {${params}}
${extra}  services:
    main: { image: "${image}", readiness: { exec: ["true"], interval: 10ms } }
  outputs: {${outputs}}
`;

/** A repository of a team, which is a working copy and a bare clone people install from. */
export class TeamRepository {
  readonly url: string;

  private constructor(
    private readonly box: Sandbox,
    readonly name: string,
  ) {
    this.url = pathToFileURL(join(box.root, `${name}.git`)).href;
  }

  static async create(box: Sandbox, name = "team"): Promise<TeamRepository> {
    const repository = new TeamRepository(box, name);
    await box.write(`../${name}/registry.yaml`, `name: Team\ndescription: Assets of ${name}\n`);
    git(box.root, "init", "--quiet", "--bare", "--initial-branch=main", `${name}.git`);
    // Work in the background would keep Windows from moving the folder.
    git(join(box.root, `${name}.git`), "config", "receive.autogc", "false");
    git(box.root, "init", "--quiet", "--initial-branch=main", name);
    repository.git("remote", "add", "origin", repository.url);
    repository.publish();
    return repository;
  }

  git(...args: string[]): string {
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
    const settings = ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", "-c", "gc.auto=0"];
    return git(join(this.box.root, this.name), ...identity, ...settings, ...args);
  }

  /** Commit everything, move a tag to it and push. */
  publish(tag?: string): void {
    this.git("add", "-A");
    this.git("commit", "--quiet", "--allow-empty", "-m", tag ?? "change");
    if (tag !== undefined) this.git("tag", "--force", tag);
    this.git("push", "--quiet", "--force", "--tags", "origin", "main");
  }

  async write(path: string, text: string): Promise<void> {
    await this.box.write(`../${this.name}/${path}`, text);
  }

  /** Release a version of an asset. */
  async release(name: string, version: string, options: AssetOptions = {}): Promise<void> {
    await this.write(`assets/${name}/asset.lam.yaml`, manifest(name, version, options));
    this.publish(`${name}@${version}`);
  }
}

/** Another computer: the same project, without anything in LAM_HOME. */
export function forgetHome(box: Sandbox, name = "fresh"): void {
  box.env = { ...box.env, LAM_HOME: join(box.root, name) };
}

export const lockOf = (box: Sandbox): Promise<string> => box.read("lam.lock");

export async function entriesOf(box: Sandbox): Promise<LockFile["assets"]> {
  return parseMachineFile("lock", await lockOf(box), "lam.lock").model!.assets;
}

/** Packages in memory, served as a registry for the real npm. */
export class PackageServer {
  readonly packages = new Map<string, Map<string, Buffer>>();
  url = "";

  constructor(private readonly box: Sandbox) {}

  /** Serves the scope @acme only, or everything with `isDefault`. */
  static async start(box: Sandbox, { isDefault = false } = {}): Promise<PackageServer> {
    const self = new PackageServer(box);
    const server = createServer((request, response) => {
      const [name = "", file] = decodeURIComponent(request.url ?? "")
        .slice(1)
        .split("/-/");
      const versions = self.packages.get(name);
      if (!versions) return response.writeHead(404).end("{}");
      if (file !== undefined) return response.end(versions.get(file.replace(".tgz", "")));
      const entries = [...versions].map(([version, archive]) => [
        version,
        {
          name,
          version,
          dist: {
            tarball: `${self.url}/${name}/-/${version}.tgz`,
            integrity: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
          },
        },
      ]);
      const latest = [...versions.keys()].at(-1);
      const body = {
        name,
        "dist-tags": { latest },
        versions: Object.fromEntries(entries) as unknown,
      };
      response.setHeader("content-type", "application/json");
      return response.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => {
      server.closeAllConnections();
      server.close();
    });
    self.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    box.env = {
      PATH: process.env.PATH ?? process.env.Path ?? "",
      SystemRoot: process.env.SystemRoot,
      ComSpec: process.env.ComSpec,
      PATHEXT: process.env.PATHEXT,
      TEMP: process.env.TEMP,
      LAM_HOME: join(box.root, "home"),
      HOME: box.root,
      USERPROFILE: box.root,
      npm_config_cache: join(box.root, "npm-cache"),
    } as Record<string, string>;
    // As in a company: the scope has a registry of its own.
    await box.write(
      ".npmrc",
      isDefault
        ? `registry=${self.url}\n`
        : `@acme:registry=${self.url}\nregistry=http://127.0.0.1:9\n`,
    );
    return self;
  }

  async publish(name: string, version: string, files: Record<string, string>): Promise<void> {
    const scripts = { prepack: "node pwned.js", postinstall: "node pwned.js" };
    const description = { name, version, scripts, lam: { manifest: "./asset.lam.yaml" } };
    const all = { "package.json": JSON.stringify(description), ...files };
    const path = join(this.box.root, `${version}-${this.packages.size}-${Math.random()}.tar`);
    await writeTar(
      path,
      Object.entries(all).map(([file, text]) => ({
        name: `package/${file}`,
        content: Buffer.from(text),
      })),
    );
    const versions = this.packages.get(name) ?? new Map<string, Buffer>();
    this.packages.set(name, versions.set(version, gzipSync(await readFile(path))));
  }
}
