import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { onTestFinished } from "vitest";
import {
  type GitClient,
  type ImageMetadataSource,
  LamError,
  type LockFile,
  type LockInput,
  ManifestCache,
  MemoryTree,
  NetworkGate,
  type NpmClient,
  type PlanInput,
  type PortProbe,
  Resolver,
  type ResolverOptions,
  createPlan,
  digestBytes,
  issuesToError,
  lockProject,
  parseProjectFile,
  selectInstances,
  writeTar,
} from "./index.js";

/** Helpers for core's own tests. Core cannot use @lam/testkit (ADR-102). */

export async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "lam-test-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export async function writeFiles(
  dir: string,
  files: Record<string, string | Uint8Array>,
): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

export interface ManifestOptions {
  name?: string;
  version?: string;
  image?: string;
  /** YAML placed at the end of `spec`, indented by two spaces. */
  extra?: string;
  /** YAML placed inside the only service, indented by six spaces. */
  service?: string;
}

/** A small database-like manifest with a secret, one port and one volume. */
export function manifestText({
  name = "db",
  version = "1.0.0",
  image = `example/${name}:\${params.version}`,
  service = "",
  extra = "",
}: ManifestOptions = {}): string {
  return `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: ${version} }
spec:
  versionParam: version
  platforms: [linux/amd64, linux/arm64]
  parameters:
    version: { type: string, default: "16" }
    password: { type: string, default: pw, secret: true }
    names: { type: array, items: { type: string }, default: [app] }
  services:
    main:
      image: "${image}"
      env: { PASSWORD: "\${params.password}" }
      ports: [{ name: sql, container: 5432, preferredHost: 5432 }]
      volumes: [{ name: data, path: /data }]
      readiness: { tcp: { port: sql } }
${service}
  outputs:
    host: "\${service.main.host}"
    port: "\${service.main.ports.sql}"
    url: "sql://\${params.password | urlencode}@\${outputs.host}:\${outputs.port}"
  env:
    common: { DATABASE_URL: "\${outputs.url}", DB_PORT: "\${outputs.port}" }
${extra}
`;
}

/** Digests that depend only on the reference, plus `salt` to imitate a moved tag. */
export class FixtureImages implements ImageMetadataSource {
  readonly calls: string[] = [];
  salt = "";
  platforms = ["linux/amd64", "linux/arm64"];

  resolve(ref: string): Promise<Record<string, string>> {
    this.calls.push(ref);
    return Promise.resolve(
      Object.fromEntries(
        this.platforms.map((platform) => [platform, digestBytes(ref + platform + this.salt)]),
      ),
    );
  }
}

export function fakeProbe(
  busy: readonly number[] = [],
  excluded: readonly (readonly [number, number])[] = [],
): PortProbe {
  return {
    isFree: (port) => Promise.resolve(!busy.includes(port)),
    excludedRanges: () => Promise.resolve(excluded),
  };
}

/** A project with its own catalog and LAM_HOME in a temporary folder. */
export class Workspace {
  readonly dir: string;
  readonly catalogDir: string;
  readonly home: string;
  readonly images = new FixtureImages();
  gate = new NetworkGate({ offline: false });
  resolverOptions: Partial<ResolverOptions> = {};
  platform = "linux/amd64";

  private constructor(root: string) {
    this.dir = join(root, "project");
    this.catalogDir = join(root, "catalog");
    this.home = join(root, "home");
  }

  static async create(
    catalog: Record<string, string | Uint8Array> = { "db/asset.lam.yaml": manifestText() },
  ): Promise<Workspace> {
    const workspace = new Workspace(await tempDir());
    await mkdir(workspace.dir, { recursive: true });
    await writeFiles(workspace.catalogDir, catalog);
    return workspace;
  }

  get cache(): ManifestCache {
    return new ManifestCache(join(this.home, "cache"));
  }

  resolver(): Resolver {
    const { dir: projectDir, catalogDir, cache, gate } = this;
    return new Resolver({ projectDir, catalogDir, cache, gate, ...this.resolverOptions });
  }

  input(yaml: string, previous?: LockFile): LockInput {
    const { doc, model, issues } = parseProjectFile(`lamVersion: 1\nname: shop\n${yaml}`);
    if (!model) throw issuesToError(issues, "lam.yaml");
    const { images, gate, platform } = this;
    return { doc, project: model, previous, resolver: this.resolver(), images, gate, platform };
  }

  /** Lock and plan a project in one go. */
  async plan(
    yaml: string,
    options: Partial<PlanInput> & { targets?: string[]; profile?: string } = {},
  ) {
    const input = this.input(yaml);
    const { instances } = await lockProject(input);
    const { targets, profile, ...overrides } = options;
    const selection = selectInstances(input.project, { ...(targets ? { targets } : {}), profile });
    const result = await createPlan({
      project: input.project,
      projectDir: this.dir,
      projectId: "shop-123456",
      instances,
      selection,
      settings: { bindAddress: "127.0.0.1", portRange: [20000, 29999] },
      platform: this.platform,
      hostEnv: {},
      probe: fakeProbe(),
      ...overrides,
    });
    return { ...result, project: input.project };
  }
}

type FileContents = Record<string, string>;

const hashOf = (value: unknown): string =>
  createHash("sha1").update(JSON.stringify(value)).digest("hex");

/** Repositories in memory: files by ref, such as HEAD or refs/tags/x@1.0.0. */
export class FakeGit implements GitClient {
  readonly synced: string[] = [];
  readonly #commits = new Map<string, FileContents>();
  readonly #copies = new Map<string, Map<string, string>>();

  constructor(readonly repositories: Record<string, Record<string, FileContents>>) {}

  sync(url: string): Promise<void> {
    this.synced.push(url);
    const repository = this.repositories[url];
    if (!repository) {
      return Promise.reject(new LamError("LAM_E_FETCH_FAILED", `cannot fetch ${url}`));
    }
    const refs = new Map<string, string>();
    for (const [ref, files] of Object.entries(repository)) {
      refs.set(ref, hashOf(files));
      this.#commits.set(`${url} ${hashOf(files)}`, { ...files });
    }
    this.#copies.set(url, refs);
    return Promise.resolve();
  }

  refs(url: string) {
    return Promise.resolve(this.#copies.get(url));
  }

  commit(url: string, hash: string) {
    const found = [...this.#commits.keys()].find((key) => key.startsWith(`${url} ${hash}`));
    return Promise.resolve(found?.slice(url.length + 1));
  }

  tree(url: string, commit: string) {
    const files = Object.entries(this.#commits.get(`${url} ${commit}`) ?? {});
    return new MemoryTree(new Map(files.map(([path, text]) => [path, Buffer.from(text)])));
  }
}

/** Published packages in memory: files by name and version. */
export class FakeNpm implements NpmClient {
  readonly packed: string[] = [];

  constructor(readonly packages: Record<string, Record<string, FileContents>>) {}

  registryOf() {
    return Promise.resolve(undefined);
  }

  view(name: string) {
    const versions = Object.keys(this.packages[name] ?? {});
    return Promise.resolve(versions.length === 0 ? undefined : { versions });
  }

  async pack(name: string, version: string) {
    const files = this.packages[name]?.[version];
    if (!files) throw new LamError("LAM_E_FETCH_FAILED", `there is no ${name}@${version}`);
    this.packed.push(`${name}@${version}`);
    const path = join(await tempDir(), "package.tar");
    await writeTar(
      path,
      Object.entries(files).map(([file, text]) => ({ name: file, content: Buffer.from(text) })),
    );
    return gzipSync(await readFile(path));
  }

  search(scope: string) {
    const names = Object.keys(this.packages).filter((name) => name.startsWith(`${scope}/`));
    return Promise.resolve(names.map((name) => ({ name, version: "1.0.0" })));
  }
}
