import type { ProjectFile } from "../schema/project-file.js";
import type { StateFile } from "../schema/machine-files.js";
import { type PlanChanges, type ServiceChange, compareWithApplied } from "../plan/changes.js";
import type { Plan, PlannedService } from "../plan/plan.js";
import type { Observation, ObservedService, ObservedVolume } from "./runtime.js";
import { LamError } from "../errors/lam-error.js";

export interface ReconcileInput {
  plan: Plan;
  project: ProjectFile;
  scoped: boolean;
  observed: Observation;
  state: StateFile;
  /** Services whose generated files are missing or were changed by hand. */
  damagedFiles?: ReadonlySet<string>;
  /** `--recreate`, or the instances to replace in any case. */
  recreate?: boolean | ReadonlySet<string>;
}

export function plannedServices(plan: Plan): PlannedService[] {
  return plan.instances.flatMap(({ services }) => services);
}

export function servicesByKey(observed: Observation): Map<string, ObservedService> {
  return new Map(observed.services.map((service) => [service.key, service]));
}

/**
 * What has to happen so that the containers match the plan (specs/01 §10). Trusts what exists,
 * not what the state file says exists: the state only explains the difference.
 */
export function reconcile(input: ReconcileInput): PlanChanges {
  const { plan, project, scoped, observed, state, damagedFiles, recreate } = input;
  const running = servicesByKey(observed);
  const applied = {
    services: Object.fromEntries(
      observed.services.map(({ key, fingerprint, asset }) => {
        const record = state.services[key];
        const known = record !== undefined && record.fingerprint === fingerprint;
        return [
          key,
          {
            fingerprint: fingerprint ?? "",
            dependsOn: [],
            ...(asset === undefined ? {} : { asset }),
            ...(known && record.parts ? { parts: record.parts } : {}),
          },
        ];
      }),
    ),
    volumes: Object.fromEntries(observed.volumes.map(({ key, name }) => [key, { name }])),
  };
  const changes = compareWithApplied(plan, applied, { project, scoped });
  const planned = new Map(plannedServices(plan).map((service) => [service.key, service]));
  const services = changes.services.map((change): ServiceChange => {
    if (change.action !== "unchanged") return change;
    const { service: key } = change;
    const container = running.get(key)!;
    const service = planned.get(key)!;
    const reasons: string[] = [];
    if (recreate === true) reasons.push("--recreate");
    else if (recreate && recreate.has(instanceOfKey(key))) reasons.push("data");
    if (damagedFiles?.has(key)) reasons.push("generated files");
    const usesHostPaths = service.files.length + service.mounts.length > 0;
    if (usesHostPaths && container.projectPath !== plan.project.dir) reasons.push("moved");
    const wanted = service.ports.map(({ container: port, host }) => `${port}:${host}`);
    const actual = new Set(container.ports.map(({ container: port, host }) => `${port}:${host}`));
    // A stopped container has no bindings to compare.
    if (container.status === "running" && wanted.some((port) => !actual.has(port))) {
      reasons.push("ports");
    }
    if (container.status === "dead") reasons.push("dead");
    if (reasons.length > 0) return { service: key, action: "recreate", reasons };
    if (container.status === "running") return change;
    return { service: key, action: "start", reasons: [container.status] };
  });
  return { ...changes, services: withDependents(plan, services) };
}

/**
 * Replace running consumers together with their provider, so that they stop before it and start
 * after it (specs/03 §5).
 */
function withDependents(plan: Plan, changes: readonly ServiceChange[]): ServiceChange[] {
  const result = new Map(changes.map((change) => [change.service, change]));
  const services = plannedServices(plan);
  for (let found = true; found;) {
    found = false;
    for (const { key, dependsOn } of services) {
      if (result.get(key)?.action !== "unchanged") continue;
      const provider = dependsOn.find(
        (other) =>
          instanceOfKey(other) !== instanceOfKey(key) && result.get(other)?.action === "recreate",
      );
      if (provider === undefined) continue;
      const reasons = [`uses ${instanceOfKey(provider)}`];
      result.set(key, { service: key, action: "recreate", reasons });
      found = true;
    }
  }
  return [...result.values()];
}

const instanceOfKey = (key: string): string => key.slice(0, key.indexOf("/"));

export interface VolumeBinding {
  name: string;
  exists: boolean;
  compatibility: string;
}

/**
 * Runtime volumes for a plan. Refuses to give existing data to an engine that cannot read it,
 * except for instances whose data is about to be replaced.
 */
export function bindVolumes(
  plan: Plan,
  observed: Observation,
  state: StateFile,
  isReplaced: (instance: string) => boolean = () => false,
): Map<string, VolumeBinding> {
  const byName = new Map(observed.volumes.map((volume) => [volume.name, volume]));
  const byKey = new Map<string, ObservedVolume[]>();
  for (const volume of observed.volumes) {
    byKey.set(volume.key, [...(byKey.get(volume.key) ?? []), volume]);
  }
  const bindings = new Map<string, VolumeBinding>();
  for (const instance of plan.instances) {
    for (const service of instance.services) {
      for (const { key } of service.volumes) {
        const compatibility =
          (instance.compatibility?.value as string | undefined) ?? service.image.digest;
        const record = state.volumes[key];
        const candidates = byKey.get(key) ?? [];
        const current = record && byName.get(record.name);
        const existing = current ?? candidates[0];
        if (!current && candidates.length > 1) {
          throw new LamError(
            "LAM_E_IDENTITY_AMBIGUOUS",
            `several volumes could hold the data of ${key}: ${candidates.map(({ name }) => name).join(", ")}`,
          );
        }
        const stored = existing && (record?.compatibility ?? existing.compatibility);
        const fits = stored === undefined || stored === compatibility;
        if (!fits && !isReplaced(instance.name)) {
          const change = "undo the version change and run lamctl up";
          const keep =
            instance.snapshot.strategy === "exec"
              ? `to move the data, ${change}, then lamctl snapshot ${instance.name} before-upgrade; change the version again and run lamctl restore ${instance.name} before-upgrade`
              : `to keep the data, ${change}`;
          throw new LamError(
            "LAM_E_VOLUME_INCOMPATIBLE",
            `the data in ${existing!.name} was written by ${stored}, and ${key} now needs ${compatibility}`,
            {
              hint: `${keep}. To discard it, run lamctl reset ${instance.name}`,
            },
          );
        }
        bindings.set(key, {
          name: existing?.name ?? `lam-${plan.project.id}-${key.replace("/", "-")}`,
          exists: existing !== undefined,
          compatibility,
        });
      }
    }
  }
  return bindings;
}
