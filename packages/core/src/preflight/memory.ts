import type { ResolvedInstances } from "../resolve/lock.js";

const UNITS = { Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3 };
/** Docker Desktop reports a little less than what its settings say. */
const TOLERANCE = 0.9;

/** Bytes of a size as manifests write it, such as 256Mi. */
export function memoryBytes(size: string): number {
  return Number(size.slice(0, -2)) * UNITS[size.slice(-2) as keyof typeof UNITS];
}

export interface MemoryShortage {
  instance: string;
  needed: string;
  availableBytes: number;
}

/** Instances whose asset wants Docker to have more memory. An unknown amount (0) is enough. */
export function memoryShortages(
  instances: ResolvedInstances,
  names: Iterable<string>,
  availableBytes: number,
): MemoryShortage[] {
  if (availableBytes === 0) return [];
  return [...names].flatMap((instance) => {
    const needed = instances.get(instance)?.asset.manifest.spec.dockerMemory;
    if (needed === undefined || availableBytes >= memoryBytes(needed) * TOLERANCE) return [];
    return [{ instance, needed, availableBytes }];
  });
}

/**
 * Memory the services of some instances are expected to use together. Services without
 * `resources.memory` do not count, so this is a lower limit.
 */
export function expectedMemory(instances: ResolvedInstances, names: Iterable<string>): number {
  return [...names].reduce((sum, name) => {
    const services = instances.get(name)?.asset.manifest.spec.services ?? {};
    const sizes = Object.values(services).map(({ resources }) => resources?.memory);
    return sizes.reduce((all, size) => all + (size === undefined ? 0 : memoryBytes(size)), sum);
  }, 0);
}

export function describeShortage({ instance, needed, availableBytes }: MemoryShortage): string {
  const gigabytes = (availableBytes / UNITS.Gi).toFixed(1);
  return `${instance} needs Docker to have ${needed.replace("Gi", " GiB").replace("Mi", " MiB")} of memory, but it has ${gigabytes} GiB; it may fail to start`;
}
