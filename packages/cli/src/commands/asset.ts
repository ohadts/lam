import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  type AssetManifest,
  DiskTree,
  LamError,
  NPM_PACKAGE,
  type Plan,
  Probe,
  type ResolvedAsset,
  YamlFile,
  applyVersionShortcut,
  createPlan,
  formatIssue,
  fromZodIssues,
  hasErrors,
  issuesToError,
  lamHome,
  loadAsset,
  loadAssetManifest,
  loadGlobalConfig,
  lockProject,
  parseAssetManifest,
  parseAssetRef,
  parseProjectFile,
  pathKind,
  probeOnce,
  setYamlValue,
  writeFileAtomic,
} from "@lam/core";
import { z } from "zod";
import {
  type Context,
  type Project,
  createToolbox,
  findProjectDir,
  readProject,
  requireValid,
  toProjectRef,
} from "../context.js";
import { table } from "../reporter.js";
import { prepareSession } from "../session.js";
import { restore, snapshot } from "./data.js";
import { down, up } from "./lifecycle.js";

const SUFFIX = ".lam.yaml";
const INSTANCE = "asset";

// --- lamctl asset new ---------------------------------------------------------------------------

const manifestTemplate = (name: string): string => `apiVersion: lam.dev/v1
kind: Asset
metadata:
  name: ${name}
  version: 0.1.0
  title: ${name}
  description: Describe in one sentence what this stands in for.
  tags: []

spec:
  # What a project can set under with:.
  parameters:
    greeting:
      type: string
      default: hello
      description: Text of the answer

  services:
    main:
      image: nginx:1.28-alpine
      ports:
        - { name: http, container: 80 }
      files:
        # Written from the parameters. Use source: ./folder for files next to this manifest.
        - target: /usr/share/nginx/html/index.html
          template: "\${params.greeting}\\n"
      # The asset counts as started when this succeeds.
      readiness:
        http: { port: http, path: / }

  # What applications need to connect.
  outputs:
    host: "\${service.main.host}"
    port: "\${service.main.ports.http}"
    url: "http://\${outputs.host}:\${outputs.port}"

  # Variables lamctl writes to .env.lam.
  env:
    common:
      ${name.toUpperCase().replaceAll("-", "_")}_URL: "\${outputs.url}"
`;

const readmeTemplate = (name: string, manifest: AssetManifest, file: string): string => {
  const { title = name, description } = manifest.metadata;
  const parameters = Object.entries(manifest.spec.parameters).map(
    ([key, item]) => `| \`${key}\` | ${(item.description ?? "").replaceAll("|", "\\|")} |`,
  );
  return `# ${title}

${description ?? "Describe what this stands in for."}

${parameters.length === 0 ? "It has no parameters." : `| Parameter | Meaning |\n|---|---|\n${parameters.join("\n")}`}

Check it with \`lamctl asset validate ${file}\` and \`lamctl asset test ${file}\`.
`;
};

const CHECKS_TEMPLATE = `# Used by lamctl asset test. Nothing here is required.

# Parameters of the asset during the test.
with: {}

# Run after the start, after a restart, and after a snapshot was restored. Each entry has a name
# and one of exec, http, tcp and log, as under readiness: in the manifest.
checks:
  []
  # - name: customers can be read
  #   http: { port: http, path: /customers/1, expectStatus: 200 }
  # - name: the data is there
  #   service: main
  #   exec: [sh, -c, "grep -q Ada /data/customers"]

# Commands that write data once before the checks, and that destroy it before a restore.
prepare: []
destroy: []
`;

/** Lets editors check and complete a manifest. */
export const SCHEMA_COMMENT = `# yaml-language-server: $schema=https://unpkg.com/${NPM_PACKAGE}@1/schema/asset.v1.json`;

/** Create a manifest with everything around it, in a project or in a registry repository. */
export async function assetNew(
  context: Context,
  name: string,
  { from }: { from?: string },
): Promise<void> {
  const { cwd, reporter } = context;
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new LamError("LAM_E_USAGE", `"${name}" is not a name for an asset`, {
      hint: "use lowercase letters, digits and hyphens",
    });
  }
  const isRegistry = (await pathKind(join(cwd, "registry.yaml"))) === "file";
  const projectDir = await findProjectDir(cwd);
  const root = isRegistry ? cwd : (projectDir ?? cwd);
  // In a registry every asset has a folder, elsewhere they share one (specs/04 §1).
  const folder = isRegistry ? join(root, "assets", name) : join(root, "lam", "assets");
  const stem = isRegistry ? "asset" : name;
  const path = join(folder, `${stem}${SUFFIX}`);
  const readme = join(folder, isRegistry ? "README.md" : `${name}.md`);
  const checks = join(folder, `${stem}.test.yaml`);

  let text = manifestTemplate(name);
  const files = new Map<string, Uint8Array>();
  if (from !== undefined) {
    const project = projectDir === undefined ? undefined : await readProject(projectDir);
    const { resolver } = await createToolbox(context, project);
    const source = await resolver.resolve(await toProjectRef(from, cwd, projectDir ?? cwd));
    text = copyManifest(source, name, isRegistry ? "" : `${name}/`, files);
  }
  if (!text.startsWith("# yaml-language-server:")) text = `${SCHEMA_COMMENT}\n${text}`;
  const { model } = requireValid(parseAssetManifest(text, path));

  const targets = [path, readme, checks, ...[...files.keys()].map((file) => join(folder, file))];
  for (const target of targets) {
    if ((await pathKind(target)) === undefined) continue;
    throw new LamError("LAM_E_USAGE", `${target} already exists`, {
      hint: "choose another name, or remove the file first",
    });
  }
  for (const [file, content] of files) {
    await mkdir(dirname(join(folder, file)), { recursive: true });
    await writeFile(join(folder, file), content);
  }
  await mkdir(folder, { recursive: true });
  const shown = `./${relative(cwd, path).replaceAll("\\", "/")}`;
  await writeFile(readme, readmeTemplate(name, model, shown));
  await writeFile(checks, CHECKS_TEMPLATE);
  await writeFileAtomic(path, text);
  reporter.success(`created ${shown}`);
  reporter.result(
    { name, manifest: path, files: targets },
    `Edit it, then run  lamctl asset validate ${shown}`,
  );
}

/** The manifest of another asset under a new name. Its files go into `folder`. */
function copyManifest(
  { manifest, manifestPath, files }: ResolvedAsset,
  name: string,
  folder: string,
  copied: Map<string, Uint8Array>,
): string {
  const text = Buffer.from(files.get(manifestPath)!).toString("utf8");
  let doc = new YamlFile(manifestPath, text.replaceAll("\r\n", "\n"));
  doc = setYamlValue(doc, ["metadata", "name"], name);
  doc = setYamlValue(doc, ["metadata", "version"], "0.1.0");
  for (const [path, content] of files) {
    if (path !== manifestPath) copied.set(`${folder}${path}`, content);
  }
  if (folder === "") return doc.text;
  const move = (path: string): string => `./${folder}${path.replace(/^\.\//, "")}`;
  const { generator, services } = manifest.spec;
  if (generator) doc = setYamlValue(doc, ["spec", "generator"], move(generator));
  for (const [service, { files: entries }] of Object.entries(services)) {
    for (const [index, { source }] of entries.entries()) {
      if (source === undefined) continue;
      doc = setYamlValue(
        doc,
        ["spec", "services", service, "files", index, "source"],
        move(source),
      );
    }
  }
  return doc.text;
}

// --- lamctl asset validate ----------------------------------------------------------------------

/** The manifest a user means: a file, or the folder of an asset. */
async function manifestPathOf(cwd: string, typed: string): Promise<string> {
  const path = resolve(cwd, typed);
  if ((await pathKind(path)) === "directory") return manifestPathOf(path, `asset${SUFFIX}`);
  if (!path.endsWith(SUFFIX)) {
    throw new LamError("LAM_E_USAGE", `${typed} is not a manifest`, {
      hint: `manifests have names that end with ${SUFFIX}`,
    });
  }
  return path;
}

const CheckFile = z.strictObject({
  with: z.record(z.string(), z.unknown()).default({}),
  checks: z
    .array(
      z
        .looseObject({ name: z.string().min(1), service: z.string().default("main") })
        .transform(({ name, service, ...probe }) => ({ name, service, probe }))
        .pipe(z.object({ name: z.string(), service: z.string(), probe: Probe })),
    )
    .default([]),
  prepare: z.array(z.array(z.string()).min(1)).default([]),
  destroy: z.array(z.array(z.string()).min(1)).default([]),
});
type CheckFile = z.output<typeof CheckFile>;

async function readChecks(manifestPath: string): Promise<CheckFile> {
  const path = `${manifestPath.slice(0, -SUFFIX.length)}.test.yaml`;
  if ((await pathKind(path)) !== "file") return CheckFile.parse({});
  const file = new YamlFile(path, await readFile(path, "utf8"));
  const syntax = file.syntaxIssues();
  if (hasErrors(syntax)) throw issuesToError(syntax, path);
  const result = CheckFile.safeParse(file.toData() ?? {});
  if (result.success) return result.data;
  const issues = fromZodIssues(result.error.issues).map((issue) => file.locate(issue));
  throw issuesToError(issues, path);
}

/** Check a manifest and plan it with its defaults. Reads only: no code of the asset runs. */
export async function assetValidate(context: Context, typed: string): Promise<void> {
  const { reporter, cwd } = context;
  const path = await manifestPathOf(cwd, typed);
  const { doc, model, issues } = await loadAssetManifest(path);
  if (!model) throw issuesToError(issues, doc.path);
  for (const issue of issues) reporter.warn(formatIssue(issue));
  const checks = await readChecks(path);
  const { plan, reason } = await planDefaults(context, path, model, checks.with);

  const { name, version } = model.metadata;
  reporter.success(`${typed} is valid (${name} ${version})`);
  if (reason !== undefined) reporter.notice(`the plan is not shown: ${reason}`);
  const instance = plan?.instances.find((item) => item.name === INSTANCE);
  const services = (instance?.services ?? []).map((service) => ({
    service: service.key.slice(INSTANCE.length + 1),
    image: service.image.ref,
    ports: service.ports.map(({ name: port, container }) => `${port}:${container}`),
    volumes: service.volumes.map(({ target }) => target),
    files: [
      ...service.files.flatMap(({ directory, target, entries }) =>
        directory ? entries.map(() => target) : [target],
      ),
      ...service.mounts.map(({ target }) => target),
    ],
    ready: (service.readiness?.probes ?? []).map((probe) => Object.keys(probe).join()),
  }));
  const outputs = Object.keys(model.spec.outputs);
  const steps = [...(instance?.hooks.postStart ?? []), ...(instance?.hooks.preStop ?? [])].length;
  const required = (plan?.instances ?? []).flatMap((item) =>
    item.name === INSTANCE ? [] : [`${item.name} (${item.asset.name})`],
  );
  const rows = services.map((item) => [
    item.service,
    item.image,
    item.ports.join(" ") || "-",
    [...new Set(item.volumes)].join(" ") || "-",
    [...new Set(item.files)].join(" ") || "-",
    item.ready.join(" ") || "-",
  ]);
  const facts = [
    `Outputs: ${outputs.join(", ") || "none"}`,
    ...(steps > 0 ? [`Hooks: ${steps} (they run in its containers or call its ports)`] : []),
    ...(required.length > 0 ? [`Also started: ${required.join(", ")}`] : []),
  ];
  reporter.result(
    {
      name,
      version,
      valid: true,
      warnings: issues.map((issue) => formatIssue(issue)),
      planned: instance !== undefined,
      reason: reason ?? null,
      services,
      outputs,
      requires: required,
    },
    instance === undefined
      ? facts.join("\n")
      : `${table(["service", "image", "ports", "data", "files", "ready"], rows)}\n${facts.join("\n")}`,
  );
}

/** The plan of a project with nothing but this asset, or why there is none. */
async function planDefaults(
  context: Context,
  path: string,
  manifest: AssetManifest,
  params: Record<string, unknown>,
): Promise<{ plan?: Plan; reason?: string }> {
  const dir = dirname(path);
  const use = `./${basename(path)}`;
  parseAssetRef(use);
  const project: Project = { dir, ...requireValid(projectWith(use, params)) };
  const { resolver, gate, settings } = await createToolbox(context, project);
  if (manifest.spec.generator) {
    // Loading it still checks that every file is there.
    await resolver.resolve(use);
    return { reason: `it depends on ${manifest.spec.generator}, and validating runs no code` };
  }
  const spec = { use, with: params, ports: {}, enabled: true };
  const [issue] = applyVersionShortcut(INSTANCE, spec, manifest, false).issues;
  if (issue) throw issuesToError([project.doc.locate(issue)], path);
  try {
    const { instances, project: complete } = await lockProject({
      doc: project.doc,
      project: project.model,
      previous: undefined,
      resolver,
      // Whether an image exists is found out by lamctl asset test.
      images: { resolve: () => Promise.resolve({ [context.services.platform]: NO_DIGEST }) },
      gate,
      platform: context.services.platform,
    });
    const { plan } = await createPlan({
      project: complete,
      projectDir: dir,
      projectId: "validate",
      instances,
      selection: { instances: Object.keys(complete.assets), scoped: false },
      settings,
      platform: context.services.platform,
      hostEnv: {},
      probe: {
        isFree: () => Promise.resolve(true),
        excludedRanges: () => Promise.resolve([]),
      },
    });
    return { plan };
  } catch (error) {
    const known = error instanceof LamError ? error : undefined;
    if (known?.code !== "LAM_E_PARAM_REQUIRED") throw error;
    const missing = Object.entries(manifest.spec.parameters).flatMap(([name, item]) =>
      item.required && item.default === undefined && params[name] === undefined ? [name] : [],
    );
    return {
      reason: `set ${missing.join(", ")} under with: in ${basename(path, SUFFIX)}.test.yaml`,
    };
  }
}

const NO_DIGEST = `sha256:${"0".repeat(64)}`;

const projectText = (use: string, params: Record<string, unknown>): string =>
  JSON.stringify(
    { lamVersion: 1, name: "asset-test", assets: { [INSTANCE]: { use, with: params } } },
    null,
    2,
  );
const projectWith = (use: string, params: Record<string, unknown>) =>
  parseProjectFile(projectText(use, params), "lam.yaml");

// --- lamctl asset test --------------------------------------------------------------------------

/** Start an asset the way a project would, check it and remove every trace of it. */
export async function assetTest(
  context: Context,
  typed: string,
  { allowGenerators = false }: { allowGenerators?: boolean },
): Promise<void> {
  const { reporter, env } = context;
  const path = await manifestPathOf(context.cwd, typed);
  const checks = await readChecks(path);
  const label = relative(context.cwd, path) || path;
  const asset = await loadAsset(
    new DiskTree(dirname(path), { normalizeText: true }),
    basename(path),
    {
      source: "file",
      label,
    },
  );
  const { name, version } = asset.manifest.metadata;

  const root = await realpath(await mkdtemp(join(tmpdir(), "lam-asset-test-")));
  const dir = join(root, "project");
  const steps: string[] = [];
  const done = (text: string): void => {
    steps.push(text);
    reporter.success(text);
  };
  /** Commands run as in a project of their own, which leaves nothing in the user's home. */
  const inside: Context = {
    ...context,
    cwd: dir,
    env: { ...env, LAM_HOME: join(root, "home") },
    flags: { ...context.flags, yes: true, json: false },
    reporter: reporter.nested(),
  };
  delete inside.flags.profile;
  try {
    for (const [file, content] of asset.files) {
      await mkdir(dirname(join(dir, "asset", file)), { recursive: true });
      await writeFile(join(dir, "asset", file), content);
    }
    const use = `./asset/${asset.manifestPath}`;
    await writeFile(join(dir, "lam.yaml"), projectText(use, checks.with));
    // What this user configured applies: licenses, where images are cached, team registries.
    const { settings } = await createToolbox(context);
    const global = await loadGlobalConfig(lamHome(env));
    await mkdir(join(root, "home"));
    await writeFile(
      join(root, "home", "config.yaml"),
      JSON.stringify({ ...global, cacheDir: settings.cacheDir }),
    );

    const start = async (): Promise<void> => {
      await up(inside, [], { allowGenerators });
      await runChecks(inside, checks);
    };
    await up(inside, [], { allowGenerators });
    for (const command of checks.prepare) await execIn(inside, command);
    await runChecks(inside, checks);
    done(`${name} ${version} starts and becomes ready`);

    const { plan } = await prepareSession(inside, await readProject(dir), { preview: true });
    const instance = plan.instances.find((item) => item.name === INSTANCE)!;
    const outputs = Object.keys(instance.outputs.host);
    const empty = outputs.filter((output) => instance.outputs.host[output]!.value === "");
    if (empty.length > 0) throw failed(`these outputs are empty: ${empty.join(", ")}`);
    done(`its ports answer and its ${outputs.length} outputs have values`);
    for (const { name: check } of checks.checks) done(check);

    const hasData = instance.services.some(({ volumes }) => volumes.length > 0);
    if (hasData) {
      await down(inside, [], {});
      await start();
      done("it works with the same data after a restart");
      await snapshot(inside, [INSTANCE, "test"], {});
      await up(inside, [], { allowGenerators });
      for (const command of checks.destroy) await execIn(inside, command);
      await restore(inside, [INSTANCE, "test"], {});
      await start();
      done("a snapshot can be taken and restored");
    }
    await down(inside, [], { volumes: true });
    const left = await leftovers(inside);
    if (left.length > 0)
      throw failed(`left behind after lamctl down --volumes: ${left.join(", ")}`);
    done("it is removed without a trace");
    reporter.result({ name, version, passed: true, steps }, "");
  } finally {
    await removeEverything(inside);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

const failed = (message: string): LamError =>
  new LamError("LAM_E_ASSET_TEST_FAILED", message, {
    hint: "run the command again with -v for details",
  });

async function runningAsset(context: Context) {
  const project = await readProject(context.cwd);
  const session = await prepareSession(context, project, { preview: true });
  const { services } = await session.runtime.observe(session.state.projectId);
  return { ...session, services };
}

/** Run a command in the main container. */
async function execIn(context: Context, command: readonly string[]): Promise<void> {
  const { runtime, services } = await runningAsset(context);
  const container = services.find(({ key }) => key === `${INSTANCE}/main`);
  if (!container)
    throw failed("the asset has no running service named main for prepare or destroy");
  const { exitCode, stderr } = await runtime.exec(container.containerId, command, {
    timeoutMs: 60_000,
  });
  if (exitCode === 0) return;
  throw failed(`${JSON.stringify(command)} ended with exit code ${exitCode}: ${stderr.trim()}`);
}

/** The checks of the test file, and that every TCP port accepts connections. */
async function runChecks(context: Context, { checks }: CheckFile): Promise<void> {
  const { runtime, plan, services } = await runningAsset(context);
  const planned = plan.instances.find(({ name }) => name === INSTANCE)!.services;
  const own = checks.map(({ name, service, probe }) => ({ name, service, probe }));
  const ports: CheckFile["checks"] = planned.flatMap(({ key, ports: published }) =>
    published
      .filter(({ protocol }) => protocol === "tcp")
      .map(({ name }) => ({
        name: `port ${name} accepts connections`,
        service: key.slice(INSTANCE.length + 1),
        probe: { tcp: { port: name } },
      })),
  );
  for (const { name, service: wanted, probe } of [...ports, ...own]) {
    const key = `${INSTANCE}/${wanted}`;
    const service = planned.find((item) => item.key === key);
    const container = services.find((item) => item.key === key);
    if (!service || !container) throw failed(`${name}: there is no service named ${wanted}`);
    const port = probe.tcp?.port ?? probe.http?.port;
    if (port !== undefined && !service.ports.some((item) => item.name === port)) {
      throw failed(`${name}: ${wanted} has no port named ${port}`);
    }
    const { exec, ...others } = probe;
    const readiness = {
      probes: [{ ...others, ...(exec ? { exec: { value: exec, secret: false } } : {}) }],
      intervalMs: 1000,
      timeoutMs: 30_000,
      retries: 1,
      startPeriodMs: 0,
    };
    const target = { runtime, container, bindAddress: plan.bindAddress, signal: context.signal };
    if (!(await probeOnce({ ...target, service: { ...service, readiness } }))) {
      throw failed(`the check "${name}" failed`);
    }
  }
}

/** What Docker has of the temporary project, found by its folder. */
async function resourcesOf(context: Context) {
  // Also after Ctrl-C, which has cancelled the runtime used so far.
  const { runtime } = await createToolbox({ ...context, signal: undefined });
  const all = await runtime.observe();
  const own = <Item extends { projectPath?: string }>(items: Item[]): Item[] =>
    items.filter(({ projectPath }) => projectPath === context.cwd);
  return {
    runtime,
    services: own(all.services),
    networks: own(all.networks),
    volumes: own(all.volumes),
  };
}

async function leftovers(context: Context): Promise<string[]> {
  const { services, networks, volumes } = await resourcesOf(context);
  return [
    ...services.map(({ containerName }) => containerName),
    ...[...networks, ...volumes].map(({ name }) => name),
  ];
}

/** Remove what a failed test left. Does nothing after a successful one. */
async function removeEverything(context: Context): Promise<void> {
  try {
    const { runtime, services, networks, volumes } = await resourcesOf(context);
    if (services.length > 0) await runtime.remove(services.map((item) => item.containerId));
    if (networks.length > 0) await runtime.removeNetworks(networks.map(({ name }) => name));
    if (volumes.length > 0) await runtime.removeVolumes(volumes.map(({ name }) => name));
  } catch (error) {
    // The reason for the failure matters more. Without Docker there is nothing to remove.
    context.reporter.warn(`the test could not clean up: ${(error as Error).message}`);
  }
}
