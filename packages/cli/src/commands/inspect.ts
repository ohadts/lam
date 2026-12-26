import {
  type AssetManifest,
  CORE_VERSION,
  type InstanceSpec,
  LamError,
  type LockFile,
  MASK,
  type Observation,
  type ParameterDefinition,
  type ResolvedAsset,
  applyVersionShortcut,
  compareWithApplied,
  createPlan,
  imageReferences,
  instanceOfKey,
  instanceParameters,
  isSecretParameter,
  lockProject,
  parseAssetRef,
  portKey,
  redact,
  secretOutputs,
  selectInstances,
} from "@lam/core";
import {
  type Context,
  type Project,
  createToolbox,
  findProjectDir,
  openProject,
  previewState,
  readLock,
  readProject,
  toProjectRef,
} from "../context.js";
import { table } from "../reporter.js";
import { readCliVersion } from "../version.js";

export async function list(context: Context): Promise<void> {
  const project = await openProject(context.cwd);
  const { resolver, runtime } = await createToolbox(context, project);
  const lock = await readLock(project.dir);
  const state = await previewState(context, project);
  // Without Docker the list is still useful.
  const observed = await runtime.observe(state.projectId).catch((error: unknown) => {
    context.reporter.detail(`cannot ask Docker: ${(error as Error).message}`);
    return undefined;
  });
  const instances = [];
  for (const [name, spec] of instancesOf(project, lock)) {
    const entry = lock?.assets[name]?.ref === spec.use ? lock.assets[name] : undefined;
    // Listing must also work when an asset is damaged or not available here.
    const asset = entry && (await resolver.locked(entry, { fetch: false }).catch(() => undefined));
    const ports = Object.values(asset?.manifest.spec.services ?? {}).flatMap((service) =>
      service.ports.map((port) => ({
        name: port.name,
        container: port.container,
        host: spec.ports[port.name] ?? state.ports[portKey(name, port.name)] ?? null,
        pinned: Object.hasOwn(spec.ports, port.name),
      })),
    );
    instances.push({
      name,
      ref: spec.use,
      managedBy: entry?.managedBy ?? null,
      asset: entry?.manifest.name ?? null,
      version: asset ? softwareVersion(name, spec, asset) : null,
      manifestVersion: entry?.manifest.version ?? null,
      source: entry?.source ?? null,
      enabled: spec.enabled,
      state: spec.enabled ? instanceStatus(name, observed) : "disabled",
      ports,
    });
  }
  const rows = instances.map((instance) => {
    const { name, ref, managedBy, asset, version, source, state: status, ports } = instance;
    return [
      managedBy === null ? name : `${name} (managed by ${managedBy})`,
      asset === null ? ref : version === null ? asset : `${asset}@${version}`,
      source ?? "not installed",
      status,
      ports.map((port) => `${port.name}:${port.host ?? "auto"}`).join(" ") || "-",
    ];
  });
  const { name, assets } = project.model;
  context.reporter.result(
    { project: { name, dir: project.dir }, instances },
    Object.keys(assets).length === 0
      ? "No assets yet. Add one with  lamctl install postgres"
      : table(["name", "asset", "source", "state", "ports"], rows),
  );
}

/** Declared instances, each followed by the private ones lamctl added for it. */
function instancesOf({ model }: Project, lock: LockFile | undefined): [string, InstanceSpec][] {
  const privateOf = (owner: string, enabled: boolean): [string, InstanceSpec][] =>
    Object.entries(lock?.assets ?? {})
      .filter(([, { managedBy }]) => managedBy === owner)
      .flatMap(([name, { ref }]) => [
        [name, { use: ref, with: {}, ports: {}, enabled }],
        ...privateOf(name, enabled),
      ]);
  return Object.entries(model.assets).flatMap(([name, spec]) => [
    [name, spec],
    ...privateOf(name, spec.enabled),
  ]);
}

function instanceStatus(name: string, observed: Observation | undefined): string {
  if (!observed) return "unknown";
  const own = observed.services.filter(({ key }) => instanceOfKey(key) === name);
  const running = own.filter(({ status }) => status === "running").length;
  if (running === 0) return "stopped";
  return running === own.length ? "running" : "partial";
}

/** The version of the software, for assets that let the user choose it. */
function softwareVersion(name: string, spec: InstanceSpec, asset: ResolvedAsset): string | null {
  const { manifest, source } = asset;
  const { versionParam, parameters } = manifest.spec;
  if (versionParam === undefined) return null;
  const { instance } = applyVersionShortcut(name, spec, manifest, source === "builtin");
  const value = instance.with[versionParam] ?? parameters[versionParam]?.default;
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

export async function search(context: Context, words: readonly string[]): Promise<void> {
  const dir = await findProjectDir(context.cwd);
  const project = dir === undefined ? undefined : await readProject(dir);
  const { resolver } = await createToolbox(context, project);
  const assets = await resolver.search(words.join(" "), (registry, { message }) =>
    context.reporter.warn(`the registry ${registry} is left out: ${message}`),
  );
  const rows = assets.map(({ name, registry, description, tags }) => [
    registry === "builtin" ? name : `${registry}/${name}`,
    registry,
    description ?? "",
    tags.join(", "),
  ]);
  context.reporter.result(
    { assets },
    rows.length === 0
      ? `No asset matches "${words.join(" ")}"`
      : table(["name", "source", "description", "tags"], rows),
  );
}

export async function info(
  context: Context,
  target: string,
  { showSecrets = false }: { showSecrets?: boolean },
): Promise<void> {
  const dir = await findProjectDir(context.cwd);
  const project = dir === undefined ? undefined : await readProject(dir);
  const { resolver } = await createToolbox(context, project);
  const declared = project && Object.hasOwn(project.model.assets, target);
  let spec: InstanceSpec;
  let asset: ResolvedAsset;
  if (project && declared) {
    spec = project.model.assets[target]!;
    const entry = (await readLock(project.dir))?.assets[target];
    const locked =
      entry?.ref === spec.use ? await resolver.locked(entry, { fetch: true }) : undefined;
    asset = locked ?? (await resolver.resolve(spec.use));
  } else {
    const use = await toProjectRef(target, context.cwd, dir ?? context.cwd);
    parseAssetRef(use);
    spec = { use, with: {}, ports: {}, enabled: true };
    asset = await resolver.resolve(use);
  }

  const { manifest, source } = asset;
  const applied = applyVersionShortcut(target, spec, manifest, source === "builtin");
  const [issue] = applied.issues;
  if (issue)
    throw new LamError(issue.code, issue.message, { ...(issue.hint ? { hint: issue.hint } : {}) });
  const params = parametersFor(applied.instance, manifest, Boolean(declared));
  const data = {
    instance: declared ? { name: target, enabled: spec.enabled } : null,
    ref: spec.use,
    source,
    ...describe(manifest, params, { showSecrets, showValues: Boolean(declared) }),
  };
  context.reporter.result(data, renderInfo(data));
}

/** Parameters with defaults. An asset that was not configured may lack required ones. */
function parametersFor(
  instance: InstanceSpec,
  manifest: AssetManifest,
  declared: boolean,
): Record<string, unknown> {
  try {
    return instanceParameters(instance, manifest);
  } catch (error) {
    const incomplete = error instanceof LamError && error.code === "LAM_E_PARAM_REQUIRED";
    if (declared || !incomplete) throw error;
    const { parameters } = manifest.spec;
    return Object.fromEntries(
      Object.entries(parameters).flatMap(([name, definition]) =>
        definition.default === undefined ? [] : [[name, definition.default]],
      ),
    );
  }
}

function describe(
  manifest: AssetManifest,
  params: Record<string, unknown>,
  { showSecrets, showValues }: { showSecrets: boolean; showValues: boolean },
) {
  const { metadata, spec } = manifest;
  const secrets = secretOutputs(spec, params);
  const parameter = (name: string, definition: ParameterDefinition) => {
    const secret = isSecretParameter(spec.parameters, [name]);
    const shown = (value: unknown): unknown =>
      value === undefined ? null : secret && !showSecrets ? MASK : value;
    return {
      name,
      type: definition.type,
      description: definition.description ?? null,
      required: definition.required ?? false,
      secret,
      default: shown(definition.default),
      ...(secret || definition.enum === undefined ? {} : { enum: definition.enum }),
      ...(showValues ? { value: shown(params[name]) } : {}),
    };
  };
  let images: Record<string, string> = {};
  try {
    images = imageReferences(manifest, params);
  } catch (error) {
    // The image may depend on a required parameter.
    if (!(error instanceof LamError)) throw error;
  }
  return {
    name: metadata.name,
    version: metadata.version,
    title: metadata.title ?? metadata.name,
    description: metadata.description ?? null,
    license: metadata.license ?? null,
    homepage: metadata.homepage ?? null,
    tags: metadata.tags,
    platforms: spec.platforms ?? null,
    parameters: Object.entries(spec.parameters).map(([name, item]) => parameter(name, item)),
    outputs: Object.entries(spec.outputs).map(([name, output]) => ({
      name,
      secret: secrets[name] ?? false,
      description: (typeof output === "object" ? output.description : undefined) ?? null,
    })),
    services: Object.entries(spec.services).map(([name, service]) => ({
      name,
      image: images[name] ?? service.image,
      ports: service.ports.map((port) => ({ name: port.name, container: port.container })),
      volumes: service.volumes.map((volume) => volume.name),
    })),
  };
}

type Description = ReturnType<typeof describe> & { ref: string; source: string };

function renderInfo(data: Description): string {
  const text = (value: unknown): string =>
    value === null || value === undefined
      ? "-"
      : typeof value === "string"
        ? value
        : JSON.stringify(value);
  const hasValues = data.parameters.some((item) => "value" in item);
  const sections = [
    `${data.title} (${data.name}, manifest ${data.version}, ${data.source})`,
    ...(data.description ? [data.description] : []),
    ...(data.license ? [`License: ${data.license}`] : []),
    ...(data.homepage ? [`Homepage: ${data.homepage}`] : []),
  ];
  const blocks = [sections.join("\n")];
  if (data.parameters.length > 0) {
    const header = ["parameter", "type", hasValues ? "value" : "default", "description"];
    const rows = data.parameters.map((item) => [
      item.name,
      item.enum ? item.enum.map(text).join(" | ") : [item.type].flat().join(" | "),
      item.required && !("value" in item)
        ? "(required)"
        : text("value" in item ? item.value : item.default),
      item.description ?? "",
    ]);
    blocks.push(table(header, rows));
  }
  if (data.outputs.length > 0) {
    const rows = data.outputs.map(({ name, secret, description }) => [
      name,
      secret ? "yes" : "no",
      description ?? "-",
    ]);
    blocks.push(table(["output", "secret", "description"], rows));
  }
  const services = data.services.map(({ name, image, ports, volumes }) => [
    name,
    image,
    ports.map((port) => `${port.name}:${port.container}`).join(" ") || "-",
    volumes.join(" ") || "-",
  ]);
  blocks.push(table(["service", "image", "ports", "volumes"], services));
  return blocks.join("\n\n");
}

/** Hidden: show what lamctl would run. Reads everything, writes nothing. */
export async function plan(context: Context, targets: readonly string[]): Promise<void> {
  const project: Project = await openProject(context.cwd);
  const { services, reporter, env, flags } = context;
  const { settings, resolver, gate, runtime, generatorApprovals } = await createToolbox(
    context,
    project,
    {
      forceOffline: true,
    },
  );
  const { model, doc, dir } = project;
  const {
    instances,
    notices,
    project: complete,
  } = await lockProject({
    doc,
    project: model,
    previous: await readLock(dir),
    resolver,
    images: runtime.images,
    gate,
    platform: services.platform,
  });
  const selection = selectInstances(complete, { targets, profile: flags.profile }, instances);
  const state = await previewState(context, project);
  const result = await createPlan({
    project: complete,
    projectDir: dir,
    projectId: state.projectId,
    instances,
    selection,
    generatorApprovals,
    allocatedPorts: state.ports,
    settings,
    platform: services.platform,
    hostEnv: env,
    probe: services.probe,
  });
  for (const notice of notices) reporter.notice(notice);
  for (const { variable, instances: missing } of result.plan.env.omitted) {
    reporter.notice(`${variable} is left out: it refers to ${missing.join(", ")}`);
  }
  const changes = compareWithApplied(result.plan, state, {
    project: complete,
    scoped: selection.scoped,
  });
  const rows = changes.services.map(({ service, action, reasons }) => [
    service,
    action,
    reasons.join(", "),
  ]);
  reporter.result(
    { plan: redact(result.plan), changes },
    rows.length === 0 ? "Nothing to run" : table(["service", "action", "reason"], rows),
  );
}

export async function version(context: Context): Promise<void> {
  const { runtime } = await createToolbox(context);
  const docker = await runtime.detect().catch(() => undefined);
  const data = {
    cli: readCliVersion(),
    core: CORE_VERSION,
    runtime: {
      id: runtime.id,
      version: docker?.version ?? null,
      platform: docker?.platform ?? null,
    },
  };
  context.reporter.result(
    data,
    table(
      ["component", "version"],
      [
        ["lamctl", data.cli],
        ["core", data.core],
        ["runtime", `${data.runtime.id} ${data.runtime.version ?? "(not running)"}`],
      ],
    ),
  );
}
