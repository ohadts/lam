import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import {
  type ImageMetadataSource,
  type LockFile,
  type LockInput,
  ManifestCache,
  NetworkGate,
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
