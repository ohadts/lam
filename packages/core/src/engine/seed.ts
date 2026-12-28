import { LamError } from "../errors/lam-error.js";
import type { Plan, PlannedInstance } from "../plan/plan.js";
import { DiskTree } from "../resolve/file-tree.js";
import type { StateFile } from "../schema/machine-files.js";
import { digestBytes, digestData } from "../util/digest.js";
import type { VolumeBinding } from "./reconcile.js";
import type { Observation } from "./runtime.js";

/** The content the project provides for an instance. */
export type SeedContent = { hash: string } | { problem: LamError };

const matches = (name: string, glob: string): boolean => {
  const pattern = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  return new RegExp(`^${pattern}$`).test(name);
};

/** Read and hash the seed files of every instance. Line endings do not count (specs/06 §2). */
export async function readSeeds(plan: Plan): Promise<Map<string, SeedContent>> {
  const tree = new DiskTree(plan.project.dir, { normalizeText: true });
  const read = async (path: string): Promise<[string, string][]> => {
    if ((await tree.kind(path)) !== "directory")
      return [[path, digestBytes(await tree.read(path))]];
    const files: [string, string][] = [];
    for (const name of await tree.list(path)) files.push(...(await read(`${path}/${name}`)));
    return files;
  };
  const contentOf = async ({ name, seed }: PlannedInstance): Promise<SeedContent> => {
    const content: unknown[] = [];
    try {
      for (const { name: source, path, kind, glob } of seed!.sources) {
        const fail = (what: string): never => {
          throw new LamError("LAM_E_FILE_UNREADABLE", `${name}: seed ${source}: ${path} ${what}`, {
            hint: `correct assets.${name}.seed.${source} in lam.yaml`,
          });
        };
        const found = await tree.kind(path);
        if (found === undefined) fail("does not exist");
        if (found !== kind) fail(`is not a ${kind}`);
        if (kind === "directory") {
          const names = await tree.list(path);
          if (!names.some((file) => matches(file, glob ?? "*"))) {
            fail(`contains no ${glob ?? "files"}`);
          }
        }
        // Where the files are does not matter, only what they are called inside the source.
        const files = await read(path);
        content.push([source, files.map(([file, digest]) => [file.slice(path.length), digest])]);
      }
    } catch (error) {
      if (error instanceof LamError) return { problem: error };
      throw error;
    }
    return { hash: digestData(content) };
  };
  const seeded = plan.instances.filter(({ seed }) => seed);
  return new Map(
    await Promise.all(
      seeded.map(async (instance) => [instance.name, await contentOf(instance)] as const),
    ),
  );
}

/** Logical names of the volumes of an instance. */
export function volumeNames({ services }: Pick<PlannedInstance, "services">): string[] {
  return [...new Set(services.flatMap(({ volumes }) => volumes.map(({ name }) => name)))];
}

type Bindings = ReadonlyMap<string, Pick<VolumeBinding, "name">>;

/**
 * What identifies the data of an instance: its volumes, or its containers when it has none.
 * Containers that will be replaced do not count.
 */
export function dataIdentity(
  instance: PlannedInstance,
  observed: Observation,
  volumes: Bindings,
  replaced: ReadonlySet<string> = new Set(),
): Record<string, string | undefined> {
  const names = volumeNames(instance);
  if (names.length === 0) {
    return Object.fromEntries(
      instance.services.map(({ key }) => [
        key.slice(instance.name.length + 1),
        replaced.has(key)
          ? undefined
          : observed.services.find((service) => service.key === key)?.containerId,
      ]),
    );
  }
  return Object.fromEntries(
    names.map((name) => {
      const bound = volumes.get(`${instance.name}/${name}`)?.name;
      return [name, observed.volumes.find((volume) => volume.name === bound)?.id];
    }),
  );
}

export type SeedStatus =
  /** The data is new, or was left without its seed on purpose. */
  | "pending"
  | "complete"
  /** Seeded, but the files of the project are different now. */
  | "changed"
  | "incomplete"
  /** There is data, and nothing tells where it came from. */
  | "unknown";

/** Compare the data of an instance with what is recorded about its seed (specs/04 §7). */
export function seedStatus(
  identity: Readonly<Record<string, string | undefined>>,
  record: StateFile["instances"][string] | undefined,
  hash: string | undefined,
): SeedStatus {
  const parts = Object.entries(identity);
  if (parts.every(([, id]) => id === undefined)) return "pending";
  const { seed, seedHash } = record ?? {};
  const known =
    seed !== undefined &&
    Object.keys(seed.volumes).length === parts.length &&
    parts.every(([name, id]) => id !== undefined && seed.volumes[name] === id);
  if (!known) return "unknown";
  if (seed.status === "pending" || seed.status === "incomplete") return seed.status;
  return hash === undefined || hash === seedHash ? "complete" : "changed";
}

/** Fields of an instance's state that describe its seed. */
export function seedFields({
  seed,
  seededAt,
  seedHash,
}: StateFile["instances"][string]): Record<string, unknown> {
  return {
    ...(seed ? { seed } : {}),
    ...(seededAt === undefined ? {} : { seededAt }),
    ...(seedHash === undefined ? {} : { seedHash }),
  };
}

/** Replace everything the state says about the seed of an instance. */
export function setSeedFields(
  state: StateFile,
  name: string,
  fields: Record<string, unknown>,
): void {
  const record = { ...state.instances[name] };
  delete record.seed;
  delete record.seededAt;
  delete record.seedHash;
  state.instances[name] = { ...record, ...fields };
}

/** Take the current data as seeded, without running anything (specs/04 §7). */
export function acknowledgeSeed(
  state: StateFile,
  name: string,
  identity: Readonly<Record<string, string | undefined>>,
  hash: string,
): void {
  const missing = Object.keys(identity).filter((part) => identity[part] === undefined);
  if (missing.length > 0) {
    throw new LamError(
      "LAM_E_DATA_INCOMPLETE",
      `${name}: there is no data to mark as seeded (missing: ${missing.join(", ")})`,
      { hint: `run lamctl up ${name}, which creates and seeds it` },
    );
  }
  setSeedFields(state, name, {
    seed: { status: "acknowledged", volumes: { ...identity } },
    seededAt: new Date().toISOString(),
    seedHash: hash,
  });
}

export const seedRecovery = (name: string): string =>
  `run lamctl reset ${name} to start over, lamctl seed ${name} --force to run it again on the data as it is, or lamctl seed ${name} --mark-seeded to keep the data`;
