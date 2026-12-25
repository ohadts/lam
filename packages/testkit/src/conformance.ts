import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type LockInput,
  ManifestCache,
  NetworkGate,
  type ObservedService,
  type Plan,
  type PlannedInstance,
  type PortProbe,
  Resolver,
  type Runtime,
  SocketPortProbe,
  type StateFile,
  StateFileSchema,
  applyPlan,
  bindVolumes,
  canonicalJson,
  createPlan,
  findDamagedFiles,
  issuesToError,
  loadAssetManifest,
  lockProject,
  parseProjectFile,
  reconcile,
  redact,
  selectInstances,
  stopServices,
} from "@lam/core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fixtureDigests } from "./cli-output.js";
import { describeDocker } from "./describe-docker.js";
import type {} from "./docker-global-setup.js";

const INSTANCE = "it";
const BIND_ADDRESS = "127.0.0.1";

/** What a conformance test can do with the running asset. */
export interface Started {
  /** Outputs as the application on this machine sees them. */
  outputs: Record<string, string>;
  /** Outputs as other containers see them. */
  internal: Record<string, string>;
  /** Run a command in the `main` container of an instance, and return what it printed. */
  exec(command: readonly string[], options?: { instance?: string }): Promise<string>;
}

export interface ConformanceOptions {
  /** `import.meta.url` of the test, which is in the folder of the asset. */
  url: string;
  /** Creates the runtime. Testkit does not depend on one. */
  runtime: (options: { imageCacheDir: string; labels: Record<string, string> }) => Runtime;
  /** Parameters for the steps that need Docker. The plan snapshot uses the defaults. */
  params?: Record<string, unknown>;
  /** More instances in the same project, as in lam.yaml. */
  others?: Record<string, unknown>;
  /** Files of the project, by relative path. */
  files?: Record<string, string>;
  /** How long the asset may take to become ready, without downloads. */
  readyWithinMs?: number;
  /** Step 4: write something with a real client and read it back. */
  use: (started: Started) => Promise<void>;
  /** Further tests by name, after step 4. */
  checks?: Record<string, (started: Started) => Promise<void>>;
  /** For assets that keep data: what `use` wrote is still there in new containers. */
  persists?: (started: Started) => Promise<void>;
}

/**
 * The conformance suite of a catalog asset (specs/05 §3). The same file runs in the unit project,
 * for the steps without Docker, and in the integration project, for the others.
 */
export function describeConformance(options: ConformanceOptions): void {
  const folder = dirname(fileURLToPath(options.url));
  const name = basename(folder);
  const suite = `${name} conformance`;
  if ((inject("dockerAvailable") as boolean | undefined) === undefined) {
    describe(suite, () => describeStatic(folder, name));
  } else {
    describeDocker(suite, () => describeRunning(folder, name, options));
  }
}

function describeStatic(folder: string, name: string): void {
  it("AC-05.1: step 1, the manifest is valid", async () => {
    const { issues, model } = await loadAssetManifest(join(folder, "asset.lam.yaml"));
    expect(issues).toEqual([]);
    expect(model?.metadata.name).toBe(name);
  });

  it("AC-05.1: step 2, the plan for the default parameters is stable", async () => {
    const plan = async () => {
      const project = await Project.create(dirname(folder), { [INSTANCE]: { use: name } });
      try {
        const resolve = (ref: string) => Promise.resolve(fixtureDigests([ref])[ref]!);
        const { plan } = await project.plan({ resolve }, "linux/amd64", {
          // Nothing depends on what happens to run on this machine.
          probe: { isFree: () => Promise.resolve(true), excludedRanges: () => Promise.resolve([]) },
        });
        const text = JSON.stringify(redact(plan), null, 2);
        return `${text
          .replaceAll(JSON.stringify(project.dir).slice(1, -1), "/project")
          .replaceAll(project.state.projectId, "conformance-000000")}\n`;
      } finally {
        await project.remove();
      }
    };
    const text = await plan();
    expect(await plan()).toBe(text);
    // Paths of the machine are written with its own separator.
    const portable = text.replace(/"\/project[^"]*"/g, (path) => path.replaceAll("\\\\", "/"));
    await expect(portable).toMatchFileSnapshot(join(folder, "fixtures", "plan.json"));
  });
}

function describeRunning(folder: string, name: string, options: ConformanceOptions): void {
  const {
    params = {},
    others = {},
    files = {},
    readyWithinMs = 60_000,
    use,
    checks = {},
    persists,
  } = options;
  let project: Project;
  let runtime: Runtime;
  let started: Started | undefined;

  beforeAll(async () => {
    project = await Project.create(
      dirname(folder),
      { [INSTANCE]: { use: name, with: params }, ...others },
      files,
    );
    runtime = options.runtime({
      imageCacheDir: join(project.root, "images"),
      labels: { "dev.lam.test": "true" },
    });
  });

  afterAll(async () => {
    // Also after a failure, and only what carries the ID of this project.
    const { services, networks, volumes } = await runtime.observe(project.state.projectId);
    if (services.length > 0) {
      await runtime.remove(services.map(({ containerId }) => containerId));
    }
    await runtime.removeNetworks(networks.map((network) => network.name));
    await runtime.removeVolumes(volumes.map((volume) => volume.name));
    await project.remove();
  });

  const running = (): Started => {
    if (!started) throw new Error("the asset did not start, see step 3");
    return started;
  };

  it("AC-05.2: step 3, it becomes healthy in time", { timeout: 600_000 }, async () => {
    started = await project.up(runtime, readyWithinMs);
  });

  it("AC-05.2: step 4, a real client can write and read", async () => {
    await use(running());
  });

  for (const [title, check] of Object.entries(checks)) {
    it(title, () => check(running()));
  }

  if (persists) {
    it("keeps its data when the containers are replaced", { timeout: 300_000 }, async () => {
      running();
      started = undefined;
      await project.down(runtime);
      started = await project.up(runtime, readyWithinMs);
      await persists(started);
    });
  }

  it("AC-05.2: step 7, teardown leaves nothing behind", async () => {
    await project.down(runtime);
    const { projectId } = project.state;
    const left = await runtime.observe(projectId);
    await runtime.removeNetworks(left.networks.map((network) => network.name));
    await runtime.removeVolumes(left.volumes.map((volume) => volume.name));
    expect(await runtime.observe(projectId)).toMatchObject({
      services: [],
      networks: [],
      volumes: [],
    });
  });
}

let count = 0;

/** A temporary project that goes through the same steps as `lam up` and `lam down`. */
class Project {
  readonly root: string;
  readonly dir: string;
  readonly state: StateFile;
  readonly #catalogDir: string;
  readonly #yaml: string;

  private constructor(root: string, catalogDir: string, yaml: string, id: string) {
    this.root = root;
    this.dir = join(root, "project");
    this.#catalogDir = catalogDir;
    this.#yaml = yaml;
    this.state = StateFileSchema.parse({ stateVersion: 1, projectId: id, projectPath: this.dir });
  }

  static async create(
    catalogDir: string,
    assets: Record<string, unknown>,
    files: Record<string, string> = {},
  ): Promise<Project> {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lam-conformance-")));
    // Other instances may be of the same asset, with the same variables.
    const env = { include: [INSTANCE] };
    // JSON is YAML too.
    const yaml = JSON.stringify({ lamVersion: 1, name: "conformance", assets, env });
    const id = `conformance-${process.pid}-${Date.now().toString(36)}-${count++}`;
    const project = new Project(root, catalogDir, yaml, id);
    for (const [path, content] of Object.entries({ "lam.yaml": yaml, ...files })) {
      await mkdir(dirname(join(project.dir, path)), { recursive: true });
      await writeFile(join(project.dir, path), content);
    }
    return project;
  }

  remove(): Promise<void> {
    return rm(this.root, { recursive: true, force: true, maxRetries: 5 });
  }

  async plan(
    images: LockInput["images"],
    platform: string,
    { probe, portRange = [20_000, 29_999] }: { probe: PortProbe; portRange?: [number, number] },
  ) {
    const { doc, model, issues } = parseProjectFile(this.#yaml);
    if (!model) throw issuesToError(issues, "lam.yaml");
    const gate = new NetworkGate({ offline: false });
    const resolver = new Resolver({
      projectDir: this.dir,
      catalogDir: this.#catalogDir,
      cache: new ManifestCache(join(this.root, "cache")),
      gate,
    });
    const { project, instances } = await lockProject({
      doc,
      project: model,
      previous: undefined,
      resolver,
      images,
      gate,
      platform,
    });
    const { plan, statePatch } = await createPlan({
      project,
      projectDir: this.dir,
      projectId: this.state.projectId,
      instances,
      selection: selectInstances(project, {}, instances),
      allocatedPorts: this.state.ports,
      settings: { bindAddress: BIND_ADDRESS, portRange },
      platform,
      hostEnv: {},
      probe,
    });
    return { project, plan, ports: statePatch.ports, gate };
  }

  async up(runtime: Runtime, waitTimeoutMs: number): Promise<Started> {
    const { platform } = await runtime.detect();
    const sockets = new SocketPortProbe(() => Promise.resolve([]));
    // Suites run at the same time. Usual ports and a shared range would make them collide.
    const first = 22_000 + 200 * Number(process.env.VITEST_POOL_ID ?? 0);
    const { project, plan, ports, gate } = await this.plan(runtime.images, platform, {
      portRange: [first, first + 199],
      probe: {
        isFree: async (port, ...rest) => port >= first && (await sockets.isFree(port, ...rest)),
        excludedRanges: () => Promise.resolve([]),
      },
    });
    const observed = await runtime.observe(this.state.projectId);
    const { state } = this;
    await applyPlan({
      runtime,
      gate,
      plan,
      changes: reconcile({
        plan,
        project,
        scoped: false,
        observed,
        state,
        damagedFiles: await findDamagedFiles(plan),
        recreate: false,
      }),
      observed,
      volumes: bindVolumes(plan, observed, state),
      state,
      save: () => Promise.resolve(),
      kind: "up",
      waitTimeoutMs,
      ports,
      emit: () => undefined,
    });
    const { services } = await runtime.observe(state.projectId);
    return describeStarted(runtime, plan, services);
  }

  async down(runtime: Runtime): Promise<void> {
    const { services } = await runtime.observe(this.state.projectId);
    await stopServices({
      runtime,
      projectDir: this.dir,
      bindAddress: BIND_ADDRESS,
      state: this.state,
      targets: services,
      all: services,
      emit: () => undefined,
    });
  }
}

function describeStarted(
  runtime: Runtime,
  plan: Plan,
  services: readonly ObservedService[],
): Started {
  const { outputs } = plan.instances.find(({ name }) => name === INSTANCE)!;
  const texts = (view: PlannedInstance["outputs"]["host"]) =>
    Object.fromEntries(
      Object.entries(view).map(([name, { value }]) => [
        name,
        typeof value === "string" ? value : canonicalJson(value),
      ]),
    );
  return {
    outputs: texts(outputs.host),
    internal: texts(outputs.internal),
    async exec(command, { instance = INSTANCE } = {}) {
      const container = services.find(({ key }) => key === `${instance}/main`)!;
      const { exitCode, stdout, stderr } = await runtime.exec(container.containerId, command);
      expect(exitCode, `${command.join(" ")}\n${stdout}\n${stderr}`).toBe(0);
      return stdout;
    },
  };
}
