import { LamError } from "../errors/lam-error.js";
import type { SnapshotEntry, StateFile } from "../schema/machine-files.js";
import type { VolumeBinding } from "./reconcile.js";
import type { Observation } from "./runtime.js";
import { seedFields, setSeedFields } from "./seed.js";

/**
 * Point an instance to its restored volumes. The state remembers the original ones until
 * `finishRestore`, so that an interruption at any point leads back to them.
 */
export function beginRestore(
  state: StateFile,
  name: string,
  restored: {
    volumes: ReadonlyMap<string, VolumeBinding>;
    /** Result of `dataIdentity` for the new volumes. */
    identity: Readonly<Record<string, string | undefined>>;
    entry: SnapshotEntry;
    observed: Observation;
  },
): void {
  const { volumes, identity, entry, observed } = restored;
  const present = new Set(observed.volumes.map((volume) => volume.name));
  const originals: Record<string, string> = {};
  for (const [key, { name: volume, compatibility }] of volumes) {
    const known = state.volumes[key]?.name;
    const others = observed.volumes.filter((item) => item.key === key && item.name !== volume);
    const original = known !== undefined && present.has(known) ? known : others[0]?.name;
    if (original !== undefined) originals[key] = original;
    state.volumes[key] = { name: volume, compatibility };
  }
  const before = seedFields(state.instances[name] ?? {});
  const { seed } = entry;
  const { status, failedStep, seededAt, seedHash } = seed ?? {};
  setSeedFields(
    state,
    name,
    status === undefined
      ? {}
      : {
          seed: { status, volumes: identity, ...(failedStep === undefined ? {} : { failedStep }) },
          ...(seededAt === undefined ? {} : { seededAt }),
          ...(seedHash === undefined ? {} : { seedHash }),
        },
  );
  state.instances[name]!.restoring = { volumes: originals, seed: before };
}

/** The restored data works, so the originals are not needed any more. */
export function finishRestore(state: StateFile, name: string): void {
  delete state.instances[name]?.restoring;
}

/** Go back to the original data of every unfinished restore. Returns the instances concerned. */
export function rollBackRestores(state: StateFile): string[] {
  const names: string[] = [];
  for (const [name, { restoring }] of Object.entries(state.instances)) {
    if (!restoring) continue;
    names.push(name);
    for (const key of Object.keys(state.volumes)) {
      if (!key.startsWith(`${name}/`)) continue;
      const original = restoring.volumes[key];
      if (original === undefined) delete state.volumes[key];
      else state.volumes[key] = { name: original };
    }
    setSeedFields(state, name, restoring.seed);
    delete state.instances[name]!.restoring;
  }
  return names;
}

/**
 * Look at a deletion that was interrupted. Data that is only partly there must not be used.
 * Returns the instances of which nothing was deleted.
 */
export function checkDeletions(
  state: StateFile,
  observed: Observation,
  names: readonly string[],
): string[] {
  const present = new Set(observed.volumes.map(({ name }) => name));
  const untouched: string[] = [];
  for (const name of names) {
    const record = state.instances[name];
    const deleting = record?.deleting;
    if (!deleting) continue;
    const left = deleting.filter((volume) => present.has(volume));
    if (left.length > 0 && left.length < deleting.length) {
      throw new LamError(
        "LAM_E_DATA_INCOMPLETE",
        `${name}: only a part of its data was deleted before lamctl was interrupted; still there: ${left.join(", ")}`,
        { hint: `run lamctl reset ${name} to delete the rest and start with new data` },
      );
    }
    if (left.length > 0) untouched.push(name);
    delete record.deleting;
  }
  return untouched;
}
