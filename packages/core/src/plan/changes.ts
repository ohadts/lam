import type { ProjectFile } from "../schema/project-file.js";
import type { StateFile } from "../schema/machine-files.js";
import { type Plan, type PlannedService, SERVICE_PARTS, type ServicePart } from "./plan.js";

export interface ServiceChange {
  service: string;
  /** `start`: the container exists but does not run. */
  action: "create" | "recreate" | "remove" | "start" | "unchanged";
  /** Parts that differ, or why the service goes away. Never contains values. */
  reasons: string[];
}

export interface VolumeChange {
  volume: string;
  /** `retain`: the data stays although nothing uses it any more. */
  action: "create" | "unchanged" | "retain";
}

export interface PlanChanges {
  services: ServiceChange[];
  volumes: VolumeChange[];
  /** Instances that look renamed. Their data is not carried over. */
  renames: { from: string; to: string }[];
}

interface Applied {
  services: Readonly<
    Record<
      string,
      Pick<StateFile["services"][string], "fingerprint" | "parts" | "asset" | "dependsOn">
    >
  >;
  volumes: Readonly<Record<string, unknown>>;
}

/** What the state file records about the services of a plan once it is applied. */
export function serviceRecords(plan: Plan): StateFile["services"] {
  return Object.fromEntries(
    plan.instances.flatMap(({ asset, services }) =>
      services.map(({ key, fingerprint, parts, dependsOn }) => [
        key,
        { fingerprint, parts, asset: asset.name, dependsOn },
      ]),
    ),
  );
}

/**
 * Compare a plan with what was applied before (specs/01 §10). Works on recorded state only: the
 * runtime adds what it observes. `scoped` plans leave all other instances alone.
 */
export function compareWithApplied(
  plan: Plan,
  applied: Applied,
  { project, scoped }: { project: ProjectFile; scoped: boolean },
): PlanChanges {
  const planned = new Map(
    plan.instances.flatMap(({ services }) => services.map((service) => [service.key, service])),
  );
  const services: ServiceChange[] = [...planned].map(([key, service]) => {
    const record = applied.services[key];
    if (!record) return { service: key, action: "create", reasons: [] };
    if (record.fingerprint === service.fingerprint) {
      return { service: key, action: "unchanged", reasons: [] };
    }
    return { service: key, action: "recreate", reasons: changedParts(record.parts, service) };
  });

  const selected = new Set(plan.instances.map(({ name }) => name));
  for (const key of Object.keys(applied.services)) {
    if (planned.has(key)) continue;
    const reason = removalReason(instanceOf(key), selected, project, scoped);
    if (reason) services.push({ service: key, action: "remove", reasons: [reason] });
  }

  const wantedVolumes = new Set(
    [...planned.values()].flatMap((service) => service.volumes.map(({ key }) => key)),
  );
  const volumes: VolumeChange[] = [...wantedVolumes].map((volume) => ({
    volume,
    action: applied.volumes[volume] ? "unchanged" : "create",
  }));
  for (const volume of Object.keys(applied.volumes)) {
    if (wantedVolumes.has(volume)) continue;
    if (removalReason(instanceOf(volume), selected, project, scoped)) {
      volumes.push({ volume, action: "retain" });
    }
  }
  return {
    services: services.sort((a, b) => compareText(a.service, b.service)),
    volumes: volumes.sort((a, b) => compareText(a.volume, b.volume)),
    renames: findRenames(plan, applied, services, project),
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function instanceOf(key: string): string {
  return key.slice(0, key.indexOf("/"));
}

function changedParts(
  before: Partial<Record<ServicePart, string>> | undefined,
  service: PlannedService,
): string[] {
  const changed = SERVICE_PARTS.filter((part) => before?.[part] !== service.parts[part]);
  return before ? changed : ["configuration"];
}

/** Why something that is not in the plan has to go, or undefined when it may stay. */
function removalReason(
  instance: string,
  selected: ReadonlySet<string>,
  project: ProjectFile,
  scoped: boolean,
): string | undefined {
  if (selected.has(instance)) return "no longer part of the asset";
  if (scoped) return undefined;
  const declared = Object.hasOwn(project.assets, instance) ? project.assets[instance] : undefined;
  if (!declared) return "no longer in lam.yaml";
  return declared.enabled ? undefined : "disabled in lam.yaml";
}

/** An undeclared instance and a new one of the same asset, when the pairing is unambiguous. */
function findRenames(
  plan: Plan,
  applied: Applied,
  services: readonly ServiceChange[],
  project: ProjectFile,
): PlanChanges["renames"] {
  const instancesWith = (action: ServiceChange["action"]): Set<string> =>
    new Set(
      services.filter((item) => item.action === action).map((item) => instanceOf(item.service)),
    );
  const removed = new Map<string, string[]>();
  for (const name of instancesWith("remove")) {
    if (Object.hasOwn(project.assets, name)) continue;
    const key = Object.keys(applied.services).find((service) => instanceOf(service) === name);
    const asset = key === undefined ? undefined : applied.services[key]!.asset;
    if (asset !== undefined) removed.set(asset, [...(removed.get(asset) ?? []), name]);
  }
  const known = new Set(Object.keys(applied.services).map(instanceOf));
  const created = plan.instances.filter(({ name }) => !known.has(name));
  return [...removed].flatMap(([asset, names]) => {
    const candidates = created.filter((instance) => instance.asset.name === asset);
    return names.length === 1 && candidates.length === 1
      ? [{ from: names[0]!, to: candidates[0]!.name }]
      : [];
  });
}
