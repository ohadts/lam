import { posix } from "node:path";
import * as hostPath from "node:path";
import { LamError } from "../errors/lam-error.js";
import { type AssetScopeData, assetScope, containerPorts } from "../interpolation/asset-scope.js";
import { type Evaluated, type Scope, evaluate, evaluateDeep } from "../interpolation/evaluate.js";
import { evaluateOutputs, outputsScope } from "../interpolation/outputs.js";
import type { ResolvedInstance, ResolvedInstances } from "../resolve/lock.js";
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
  const ports = await choosePorts(input);
  const build = (location: Location): Omit<Plan, "hash"> => {
    const built = selection.instances.map((name) => planInstance(input, name, ports, location));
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
        [...built, ...(peers ?? [])].map(({ source }) => source),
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
  const sources = names.map((name) => connect(input, name, ports, locationOf(input)).source);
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

/** How an instance is reached: its outputs and what its expressions can refer to. */
function connect(
  input: ConnectionInput,
  name: string,
  ports: Readonly<Record<string, number>>,
  location: Location,
): { outputs: PlannedInstance["outputs"]; internal: Scope; source: EnvSource } {
  const { project, settings } = input;
  const { asset, spec: instance, params } = resolvedInstance(input, name);
  const { spec } = asset.manifest;
  if (spec.requires.length > 0) {
    throw new LamError(
      "LAM_E_REFERENCE_UNKNOWN",
      `${name}: this version of lam does not support assets that require other assets yet`,
    );
  }

  const hostAddress = reachableAddress(settings.bindAddress);
  const seed: Record<string, string> = {};
  for (const [source, path] of Object.entries(instance.seed ?? {})) {
    assertInsideProject(path, `${name}: seed source ${source}`);
    seed[source] = location.join(location.dir, path);
  }
  const data = (view: "host" | "internal"): AssetScopeData => ({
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
              view === "host" ? ports[portKey(name, port.name)]! : port.container,
            ]),
          ),
        },
      ]),
    ),
    seed,
    instance: { name },
    project: { name: project.name, dir: location.dir },
    lam: { generatedDir: location.join(location.dir, ".lam", "generated", name) },
  });
  const host = assetScope(spec, data("host"));
  const internal = assetScope(spec, data("internal"));
  const outputs = {
    host: evaluateOutputs(spec.outputs, host),
    internal: evaluateOutputs(spec.outputs, internal),
  };
  return {
    outputs,
    internal: outputsScope(spec.outputs, internal),
    source: { name, spec, scope: outputsScope(spec.outputs, host), outputs: outputs.host },
  };
}

function planInstance(
  input: PlanInput,
  name: string,
  ports: Readonly<Record<string, number>>,
  location: Location,
): { planned: PlannedInstance; source: EnvSource } {
  const { asset, spec: instance, params, images } = resolvedInstance(input, name);
  const { spec, metadata } = asset.manifest;
  const { outputs, internal, source } = connect(input, name, ports, location);
  const hostAddress = reachableAddress(input.settings.bindAddress);
  const hostPortOf = (port: string): number => ports[portKey(name, port)]!;

  const services = startOrder(spec).map((service) =>
    planService({
      name,
      service,
      definition: spec.services[service]!,
      resolved: { asset, spec: instance, params, images },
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
      ...(spec.data.compatibility === undefined
        ? {}
        : { compatibility: evaluate(spec.data.compatibility, internal) }),
    },
    source,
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
  scope: Scope;
  platform: string;
  hostPortOf: (port: string) => number;
}): PlannedService {
  const { name, service, definition, resolved, scope, platform, hostPortOf } = input;
  const key = `${name}/${service}`;
  const image = resolved.images[service];
  const digest = image?.digests[platform];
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

  const base = {
    key,
    hostname: `${name}-${service}`,
    image: { ref: image.ref, digest, reference: `${image.ref.replace(/@.*$/, "")}@${digest}` },
    env: Object.fromEntries(
      Object.entries(definition.env).map(([variable, value]) => [
        variable,
        typeof value === "string" ? evaluate(value, scope) : { value, secret: false },
      ]),
    ),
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
      planFile(key, file, target(file.target), resolved, scope),
    ),
    mounts: definition.mounts.map((mount) => {
      const source = plain(evaluate(mount.source, scope), `${key}: a mount source`);
      assertInsideProject(source, `${key}: mount`);
      return { source: posix.normalize(source), target: target(mount.target) };
    }),
    ...(definition.readiness ? { readiness: planReadiness(definition.readiness, scope) } : {}),
    ...(definition.resources.memory === undefined ? {} : { memory: definition.resources.memory }),
    dependsOn: definition.dependsOn.map((dependency) => `${name}/${dependency}`),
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
  { asset }: ResolvedInstance,
  scope: Scope,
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
