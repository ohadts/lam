import { posix } from "node:path";
import * as hostPath from "node:path";
import { LamError } from "../errors/lam-error.js";
import {
  type AssetScopeData,
  assetScope,
  containerPorts,
  isOmittedMount,
  mocksDirOf,
} from "../interpolation/asset-scope.js";
import { type Evaluated, type Scope, evaluate, evaluateDeep } from "../interpolation/evaluate.js";
import { isSecretParameter } from "../params/parameters.js";
import {
  type GeneratorResult,
  generatorIdentity,
  isApproved,
  runGenerator,
} from "../resolve/generator.js";
import type { GlobalConfig } from "../schema/machine-files.js";
import { evaluateOutputs, outputsScope } from "../interpolation/outputs.js";
import { referencesIn, stringsIn } from "../interpolation/references.js";
import type { ResolvedInstance, ResolvedInstances } from "../resolve/lock.js";
import { variantFor } from "../resolve/platform.js";
import type { AssetSpec, ServiceDefinition } from "../schema/asset-manifest.js";
import { parseDuration } from "../schema/common.js";
import type { EnvFormat, ProjectFile } from "../schema/project-file.js";
import { renderTemplate } from "../template/render.js";
import { digestBytes, digestData } from "../util/digest.js";
import { containerPathProblem, relativePathProblem } from "../util/paths.js";
import { type EnvSource, assembleEnv } from "./env.js";
import {
  type Plan,
  type PlannedEnv,
  type PlannedFile,
  type PlannedInstance,
  type PlannedMount,
  type PlannedReadiness,
  type PlannedService,
  SERVICE_PARTS,
  type ServicePart,
} from "./plan.js";
import type { PortProbe } from "./port-probe.js";
import { type PortRequest, allocatePorts, portKey } from "./ports.js";
import type { Selection } from "./selection.js";

export interface PlanInput {
  project: ProjectFile;
  projectDir: string;
  projectId: string;
  /** Assets of at least every selected instance. */
  instances: ResolvedInstances;
  selection: Selection;
  /** Ports from the state file. */
  allocatedPorts?: Readonly<Record<string, number>>;
  settings: { bindAddress: string; portRange: readonly [number, number] };
  /** See `PortAllocationInput`. Left out when nothing is known about running containers. */
  heldPorts?: ReadonlySet<number>;
  /** Platform containers run on. */
  platform: string;
  /** Variables of the host, for `${env.NAME}` in lam.yaml. */
  hostEnv: Readonly<Record<string, string | undefined>>;
  probe: PortProbe;
  /** Running instances outside the selection. They only add variables (specs/03 §5). */
  peers?: ConnectedInstances;
  /** What the user approved. Generators of built-in assets need no approval. */
  generatorApprovals?: GlobalConfig["generatorApprovals"];
}

/** Instances and the host ports they are reached at, by `<instance>.<port>`. */
export interface ConnectedInstances {
  names: readonly string[];
  ports: Readonly<Record<string, number>>;
}

/** What connections depend on. */
export type ConnectionInput = Pick<
  PlanInput,
  "project" | "projectDir" | "projectId" | "instances" | "settings" | "hostEnv"
>;

export interface PlanResult {
  plan: Plan;
  /** What to store in the state file when the plan is applied. */
  statePatch: { ports: Record<string, number> };
}

/** Where a project lives. The hash uses a fixed place, so that it is the same everywhere. */
interface Location {
  id: string;
  dir: string;
  join: (...parts: string[]) => string;
}

const HASH_LOCATION: Location = {
  id: "project",
  dir: "/project",
  join: (...parts) => posix.join(...parts),
};

/** Turn a resolved project into a plan. Changes nothing; the port probe is the only outside input. */
export async function createPlan(input: PlanInput): Promise<PlanResult> {
  const { project, selection, settings, platform } = input;
  assertDistinctHostnames(input);
  const generated = await runGenerators(input);
  const ports = await choosePorts(input);
  const build = (location: Location): Omit<Plan, "hash"> => {
    const built = selection.instances.map((name) =>
      planInstance(input, name, ports, location, generated.get(name)),
    );
    const peers = input.peers?.names.map((name) =>
      connect(input, name, input.peers!.ports, location),
    );
    return {
      planVersion: 1,
      project: { id: location.id, name: project.name, dir: location.dir },
      platform,
      bindAddress: settings.bindAddress,
      ...(selection.profile === undefined ? {} : { profile: selection.profile }),
      instances: built.map(({ planned }) => planned),
      env: assembleEnv(
        project,
        [...built, ...(peers ?? [])].flatMap(({ source }) => source ?? []),
        input.hostEnv,
      ),
    };
  };
  const normalized = build(HASH_LOCATION);
  const actual = build(locationOf(input));
  // Fingerprints must not change when the project moves, except through what containers can see.
  actual.instances.forEach((instance, index) => {
    instance.services.forEach((service, position) => {
      const { parts, fingerprint } = normalized.instances[index]!.services[position]!;
      Object.assign(service, { parts, fingerprint });
    });
  });
  return {
    plan: { ...actual, hash: digestData(normalized) },
    statePatch: { ports },
  };
}

/** Outputs of an instance that already has its ports. */
export function instanceOutputs(
  input: ConnectionInput,
  name: string,
  ports: Readonly<Record<string, number>>,
): PlannedInstance["outputs"] {
  return connect(input, name, ports, locationOf(input)).outputs;
}

/** Variables of instances that already have their ports. `formats` adds to those of lam.yaml. */
export function applicationEnv(
  input: ConnectionInput,
  { names, ports }: ConnectedInstances,
  formats: readonly EnvFormat[] = [],
): PlannedEnv {
  const sources = names.flatMap(
    (name) => connect(input, name, ports, locationOf(input)).source ?? [],
  );
  return assembleEnv(input.project, sources, input.hostEnv, formats);
}

const locationOf = ({ projectId, projectDir }: ConnectionInput): Location => ({
  id: projectId,
  dir: projectDir,
  join: (...parts) => hostPath.join(...parts),
});

/** `a-b` with service `c` and `a` with service `b-c` would share a name in the network. */
function assertDistinctHostnames(input: PlanInput): void {
  const owners = new Map<string, string>();
  for (const name of input.selection.instances) {
    for (const service of Object.keys(resolvedInstance(input, name).asset.manifest.spec.services)) {
      const hostname = `${name}-${service}`;
      const other = owners.get(hostname);
      if (other !== undefined) {
        throw new LamError(
          "LAM_E_NAME_DUPLICATE",
          `${other} and ${name} would both have a container named ${hostname}`,
          { hint: "rename one of the two instances" },
        );
      }
      owners.set(hostname, name);
    }
  }
}

function resolvedInstance(input: Pick<PlanInput, "instances">, name: string): ResolvedInstance {
  const instance = input.instances.get(name);
  if (!instance) throw new LamError("LAM_E_INTERNAL", `instance ${name} was not resolved`);
  return instance;
}

async function choosePorts(input: PlanInput): Promise<Record<string, number>> {
  const { project, selection, settings, probe, allocatedPorts = {} } = input;
  const requests = selection.instances.flatMap((name): PortRequest[] => {
    const { asset, spec } = resolvedInstance(input, name);
    return Object.values(asset.manifest.spec.services).flatMap((service) =>
      service.ports.map((port) => ({ instance: name, port, pin: spec.ports[port.name] })),
    );
  });
  // Other instances may be running or start later, so their ports stay theirs.
  const reserved = new Set<number>();
  for (const [name, { ports }] of Object.entries(project.assets)) {
    if (selection.instances.includes(name)) continue;
    for (const port of Object.values(ports)) reserved.add(port);
    for (const [key, port] of Object.entries(allocatedPorts)) {
      if (key.startsWith(`${name}.`)) reserved.add(port);
    }
  }
  return allocatePorts({
    requests,
    allocated: allocatedPorts,
    reserved,
    range: settings.portRange,
    address: settings.bindAddress,
    probe,
    ...(input.heldPorts ? { held: input.heldPorts } : {}),
  });
}

/** Run the generators of the selected instances, after checking that all of them may run. */
async function runGenerators(input: PlanInput): Promise<Map<string, GeneratorResult>> {
  const { project, projectDir, selection, generatorApprovals = [] } = input;
  const own = selection.instances
    .map((name) => [name, resolvedInstance(input, name)] as const)
    .filter(([, { asset }]) => asset.manifest.spec.generator);
  for (const [name, { asset, spec }] of own) {
    // The resolver only calls an asset built-in after checking it against the installed release.
    if (asset.source === "builtin") continue;
    const identity = await generatorIdentity(asset, { projectDir, ref: spec.use });
    if (isApproved(generatorApprovals, identity)) continue;
    const files = asset.fileDigests.map(({ path }) => path).join(", ");
    throw new LamError(
      "LAM_E_GENERATOR_UNTRUSTED",
      `${name}: ${spec.use} wants to run the code in ${asset.manifest.spec.generator}, which you have not approved`,
      { hint: `review ${files}, then run the command again with --allow-generators` },
    );
  }
  return new Map(
    own.map(([name, { asset, params }]) => [
      name,
      runGenerator(asset, {
        params,
        instance: { name },
        project: { name: project.name },
        ports: containerPorts(asset.manifest.spec),
      }),
    ]),
  );
}

type View = "host" | "internal";

/** What the expressions of an instance can refer to, except for its own outputs. */
function viewOf(
  input: ConnectionInput,
  name: string,
  view: View,
  ports: Readonly<Record<string, number>>,
  location: Location,
): Scope {
  const { project, settings } = input;
  const { asset, spec: instance, params, providers } = resolvedInstance(input, name);
  const { spec } = asset.manifest;
  const hostAddress = reachableAddress(settings.bindAddress);
  const seed: Record<string, string> = {};
  for (const [source, path] of Object.entries(instance.seed ?? {})) {
    assertInsideProject(path, `${name}: seed source ${source}`);
    seed[source] = location.join(location.dir, path);
  }
  const data: AssetScopeData = {
    params,
    ports: containerPorts(spec),
    service: Object.fromEntries(
      Object.entries(spec.services).map(([service, definition]) => [
        service,
        {
          host: view === "host" ? hostAddress : `${name}-${service}`,
          ports: Object.fromEntries(
            definition.ports.map((port) => [
              port.name,
              view === "host"
                ? ports[portKey(name, port.name)]!
                : (port.internal ?? port.container),
            ]),
          ),
          hostPorts: Object.fromEntries(
            definition.ports.map((port) => [port.name, ports[portKey(name, port.name)]!]),
          ),
        },
      ]),
    ),
    seed,
    instance: { name },
    project: { name: project.name, dir: location.dir },
    lam: {
      generatedDir: location.join(location.dir, ".lam", "generated", name),
      mocksDir: mocksDirOf(name),
    },
  };
  return assetScope(spec, data, ([alias, kind, ...path]) => {
    const provider = providers[String(alias)];
    if (provider === undefined) return undefined;
    // Containers reach each other inside the network, so the view is always the internal one.
    const scope = viewOf(input, provider, "internal", ports, location);
    const { outputs } = resolvedInstance(input, provider).asset.manifest.spec;
    if (kind === "outputs") return outputsScope(outputs, scope).lookup(["outputs", ...path]);
    return kind === "service" ? scope.lookup(["service", ...path]) : undefined;
  });
}

/** How an instance is reached: its outputs and what its expressions can refer to. */
function connect(
  input: ConnectionInput,
  name: string,
  ports: Readonly<Record<string, number>>,
  location: Location,
): { outputs: PlannedInstance["outputs"]; internal: Scope; source: EnvSource | undefined } {
  const { asset, managedBy } = resolvedInstance(input, name);
  const { spec } = asset.manifest;
  const host = viewOf(input, name, "host", ports, location);
  const internal = viewOf(input, name, "internal", ports, location);
  const outputs = {
    host: evaluateOutputs(spec.outputs, host),
    internal: evaluateOutputs(spec.outputs, internal),
  };
  return {
    outputs,
    internal: outputsScope(spec.outputs, internal),
    // The application has no use for the private instances of others.
    source:
      managedBy === undefined
        ? { name, spec, scope: outputsScope(spec.outputs, host), outputs: outputs.host }
        : undefined,
  };
}

function planInstance(
  input: PlanInput,
  name: string,
  ports: Readonly<Record<string, number>>,
  location: Location,
  generated: GeneratorResult | undefined,
): { planned: PlannedInstance; source: EnvSource | undefined } {
  const resolved = resolvedInstance(input, name);
  const { asset, managedBy } = resolved;
  const { spec, metadata } = asset.manifest;
  const required = [...new Set(Object.values(resolved.providers))].flatMap((provider) =>
    Object.keys(resolvedInstance(input, provider).asset.manifest.spec.services).map(
      (service) => `${provider}/${service}`,
    ),
  );
  const { outputs, internal, source } = connect(input, name, ports, location);
  const hostAddress = reachableAddress(input.settings.bindAddress);
  const hostPortOf = (port: string): number => ports[portKey(name, port)]!;

  const services = startOrder(spec).map((service) =>
    planService({
      name,
      service,
      definition: spec.services[service]!,
      resolved,
      required,
      generated,
      scope: internal,
      platform: input.platform,
      hostPortOf,
    }),
  );
  const { shell, ui, hooks } = spec;
  return {
    planned: {
      name,
      asset: {
        name: metadata.name,
        version: metadata.version,
        source: asset.source,
        digest: asset.manifestDigest,
      },
      ...(managedBy === undefined ? {} : { managedBy }),
      services,
      outputs,
      ...(shell
        ? { shell: { service: shell.service, command: evaluateDeep(shell.command, internal) } }
        : {}),
      ...(ui
        ? {
            ui: {
              service: ui.service,
              url: `http://${hostAddress}:${hostPortOf(ui.port)}${plain(evaluate(ui.path, internal), `${name}: the UI path`)}`,
            },
          }
        : {}),
      hooks: {
        postStart: hooks.postStart.map((action) => evaluateDeep(action, internal)),
        preStop: hooks.preStop.map((action) => evaluateDeep(action, internal)),
      },
      secrets: Object.entries(resolved.params)
        .filter(
          ([param, value]) => value !== undefined && isSecretParameter(spec.parameters, [param]),
        )
        .map(([, value]) => ({ value, secret: true })),
      ...planSeed(resolved, internal),
      snapshot: planSnapshot(spec.data.snapshot, internal),
      ...(spec.data.compatibility === undefined
        ? {}
        : { compatibility: evaluate(spec.data.compatibility, internal) }),
    },
    source,
  };
}

/** The seed steps, without those for sources the project does not provide. */
function planSeed({ asset, spec }: ResolvedInstance, scope: Scope): Pick<PlannedInstance, "seed"> {
  const { seed } = asset.manifest.spec.data;
  const given = Object.entries(spec.seed ?? {});
  if (!seed || given.length === 0) return {};
  const isGiven = (step: unknown): boolean =>
    [...stringsIn(step)]
      .flatMap(([, text]) => referencesIn(text))
      .every(([root, source]) => root !== "seed" || given.some(([name]) => name === source));
  return {
    seed: {
      sources: given.map(([name, path]) => ({
        name,
        path: posix.normalize(path).replace(/\/$/, ""),
        ...seed.accepts[name]!,
      })),
      steps: seed.run.filter(isGiven).map((step) => evaluateDeep(step, scope)),
    },
  };
}

function planSnapshot(
  snapshot: AssetSpec["data"]["snapshot"],
  scope: Scope,
): PlannedInstance["snapshot"] {
  if (snapshot?.strategy !== "exec") return { strategy: "volume" };
  const { service, command, stdoutTo: file } = snapshot.dump!;
  const restore = snapshot.restore!;
  return {
    strategy: "exec",
    dump: { service, command: evaluateDeep(command, scope), file },
    restore: { service: restore.service, command: evaluateDeep(restore.command, scope), file },
  };
}

/** Where the host reaches a published port. Wildcard addresses cannot be connected to. */
function reachableAddress(bindAddress: string): string {
  if (bindAddress === "0.0.0.0" || bindAddress === "::") return "127.0.0.1";
  return bindAddress.includes(":") ? `[${bindAddress}]` : bindAddress;
}

/** Service names with dependencies first, otherwise in the order of the manifest. */
function startOrder(spec: AssetSpec): string[] {
  const order: string[] = [];
  const visit = (name: string): void => {
    if (order.includes(name)) return;
    spec.services[name]!.dependsOn.forEach(visit);
    order.push(name);
  };
  Object.keys(spec.services).forEach(visit);
  return order;
}

function planService(input: {
  name: string;
  service: string;
  definition: ServiceDefinition;
  resolved: ResolvedInstance;
  /** Services of the providers, which must be ready first. */
  required: readonly string[];
  generated: GeneratorResult | undefined;
  scope: Scope;
  platform: string;
  hostPortOf: (port: string) => number;
}): PlannedService {
  const { name, service, definition, resolved, required, generated, scope } = input;
  const { platform, hostPortOf } = input;
  const key = `${name}/${service}`;
  const image = resolved.images[service];
  const digest = image && variantFor(image.digests, platform)?.digest;
  if (!image || !digest) {
    throw new LamError(
      "LAM_E_PLATFORM_UNSUPPORTED",
      `${key}: no image is locked for ${platform}`,
      image ? { hint: `it supports ${Object.keys(image.digests).join(", ")}` } : {},
    );
  }
  const target = (template: string): string => {
    const path = plain(evaluate(template, scope), `${key}: a container path`);
    const problem = containerPathProblem(path);
    if (problem) throw new LamError("LAM_E_SCHEMA_INVALID", `${key}: path "${path}" ${problem}`);
    return path;
  };

  // Whatever the generator was given may be in what it returned.
  const { parameters } = resolved.asset.manifest.spec;
  const secret = Object.entries(resolved.params).some(
    ([param, value]) => value !== undefined && isSecretParameter(parameters, [param]),
  );
  const generatedEnv = Object.entries(generated?.env ?? {});
  for (const [variable] of generatedEnv) {
    if (!Object.hasOwn(definition.env, variable)) continue;
    throw new LamError(
      "LAM_E_ENV_COLLISION",
      `${key}: both the manifest and its generator set ${variable}`,
      { hint: "remove it from one of them" },
    );
  }

  const base = {
    key,
    hostname: `${name}-${service}`,
    image: { ref: image.ref, digest, reference: `${image.ref.replace(/@.*$/, "")}@${digest}` },
    env: Object.fromEntries([
      ...Object.entries(definition.env).map(([variable, value]): [string, Evaluated] => [
        variable,
        typeof value === "string" ? evaluate(value, scope) : { value, secret: false },
      ]),
      ...generatedEnv.map(([variable, value]): [string, Evaluated] => [
        variable,
        { value, secret },
      ]),
    ]),
    command: definition.command.map((argument) => evaluate(argument, scope)),
    ports: definition.ports.map((port) => ({
      name: port.name,
      container: port.container,
      host: hostPortOf(port.name),
      protocol: port.protocol,
    })),
    volumes: definition.volumes.map((volume) => ({
      key: `${name}/${volume.name}`,
      name: volume.name,
      target: target(volume.path),
    })),
    files: definition.files.map((file) =>
      planFile(key, file, target(file.target), resolved, scope, { result: generated, secret }),
    ),
    mounts: definition.mounts
      .filter((mount) => !isOmittedMount(mount.source, resolved.params))
      .map((mount) => {
        const source = plain(evaluate(mount.source, scope), `${key}: a mount source`);
        assertInsideProject(source, `${key}: mount`);
        return {
          source: posix.normalize(source),
          target: target(mount.target),
          ...(mount.create ? { create: true as const } : {}),
        };
      }),
    ...(definition.readiness ? { readiness: planReadiness(definition.readiness, scope) } : {}),
    ...(definition.resources.memory === undefined ? {} : { memory: definition.resources.memory }),
    dependsOn: [...definition.dependsOn.map((dependency) => `${name}/${dependency}`), ...required],
  };
  const values: Record<ServicePart, unknown> = {
    image: digest,
    env: base.env,
    command: base.command,
    ports: base.ports,
    volumes: base.volumes,
    files: base.files,
    mounts: base.mounts,
    resources: base.memory,
  };
  const parts = Object.fromEntries(
    SERVICE_PARTS.map((part) => [part, digestData(values[part])]),
  ) as Record<ServicePart, string>;
  return { ...base, parts, fingerprint: digestData(parts) };
}

function planFile(
  key: string,
  file: ServiceDefinition["files"][number],
  target: string,
  { asset, params, descriptions }: ResolvedInstance,
  scope: Scope,
  generated: { result: GeneratorResult | undefined; secret: boolean },
): PlannedMount {
  // The container path may not be a valid file name on the host, so only its end is used.
  const label = posix.basename(target).replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = `generated/${key}/${digestBytes(target).slice(7, 15)}-${label}`;
  if (file.template !== undefined) {
    let content: Evaluated;
    try {
      content = renderTemplate(file.template, scope);
    } catch (error) {
      if (!(error instanceof LamError)) throw error;
      throw new LamError(error.code, `${key}: template for ${target}: ${error.message}`, {
        hint: error.hint,
      });
    }
    return { target, path, directory: false, entries: [{ path, encoding: "utf8", content }] };
  }
  if (file.generated !== undefined) {
    const wanted = posix.normalize(file.generated);
    const found = generated.result?.files.find((item) => item.path === wanted);
    if (!found) {
      throw new LamError(
        "LAM_E_GENERATOR_FAILED",
        `${key}: the generator did not return ${wanted}, which ${target} needs`,
      );
    }
    const content = { value: found.content, secret: generated.secret };
    return { target, path, directory: false, entries: [{ path, encoding: "utf8", content }] };
  }
  if (file.openapi !== undefined) {
    const { document, validateRequests } = file.openapi;
    const description = descriptions?.get(document);
    if (!description) throw new LamError("LAM_E_INTERNAL", `${key}: ${document} was not resolved`);
    if (description instanceof LamError) throw description;
    const relaxed = validateRequests !== undefined && params[validateRequests] === false;
    const documents = description.render({ validateRequests: !relaxed });
    const entries = [...documents].map(([name, text]) =>
      copyOf(`${path}/${name}`, Buffer.from(text)),
    );
    return { target, path, directory: true, entries };
  }
  const source = posix.normalize(file.source!);
  const single = asset.files.get(source);
  if (single) return { target, path, directory: false, entries: [copyOf(path, single)] };
  const prefix = `${source.replace(/\/$/, "")}/`;
  const entries = [...asset.files]
    .filter(([name]) => prefix === "./" || name.startsWith(prefix))
    .map(([name, content]) =>
      copyOf(`${path}/${prefix === "./" ? name : name.slice(prefix.length)}`, content),
    );
  return { target, path, directory: true, entries };
}

function copyOf(path: string, content: Uint8Array): PlannedFile {
  const bytes = Buffer.from(content);
  const text = bytes.toString("utf8");
  const isText = !bytes.includes(0) && Buffer.from(text, "utf8").equals(bytes);
  return isText
    ? { path, encoding: "utf8", content: { value: text, secret: false } }
    : { path, encoding: "base64", content: { value: bytes.toString("base64"), secret: false } };
}

function planReadiness(
  readiness: NonNullable<ServiceDefinition["readiness"]>,
  scope: Scope,
): PlannedReadiness {
  const { exec, tcp, http, log, allOf, interval, timeout, retries, startPeriod } = readiness;
  const given = allOf ?? [{ exec, tcp, http, log }];
  return {
    probes: given.map((probe) => ({
      ...(probe.exec ? { exec: evaluateDeep(probe.exec, scope) } : {}),
      ...(probe.tcp ? { tcp: probe.tcp } : {}),
      ...(probe.http
        ? { http: { ...probe.http, path: plain(evaluate(probe.http.path, scope), "a probe path") } }
        : {}),
      ...(probe.log ? { log: probe.log } : {}),
    })),
    intervalMs: parseDuration(interval),
    timeoutMs: parseDuration(timeout),
    retries,
    startPeriodMs: parseDuration(startPeriod),
  };
}

/** Text that appears in plans, commands and labels, and therefore must not be secret. */
function plain({ value, secret }: Evaluated, what: string): string {
  if (!secret && typeof value === "string") return value;
  if (!secret && typeof value === "number") return String(value);
  throw new LamError(
    "LAM_E_PARAM_INVALID",
    secret ? `${what} must not depend on a secret parameter` : `${what} is not text`,
    { hint: "correct the manifest" },
  );
}

function assertInsideProject(path: string, what: string): void {
  const problem = relativePathProblem(path);
  if (!problem) return;
  throw new LamError("LAM_E_PATH_ESCAPE", `${what}: path "${path}" ${problem}`, {
    hint: "use a path inside the project, such as ./lam/data",
  });
}
