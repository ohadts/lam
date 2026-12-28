/** Location of a value inside a parsed file, e.g. ["assets", "db", "ports", "postgres"]. */
export type DataPath = readonly (string | number)[];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a nested value. Only looks at own properties, so `constructor` and the like are absent. */
export function getIn(data: unknown, path: DataPath): unknown {
  let current = data;
  for (const segment of path) {
    if (typeof current !== "object" || current === null) return undefined;
    if (Array.isArray(current) && typeof segment !== "number") return undefined;
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string | number, unknown>)[segment];
  }
  return current;
}

/** Keys of a nested mapping, or an empty list when there is no mapping at the path. */
export function keysIn(data: unknown, path: DataPath): string[] {
  const value = getIn(data, path);
  return isRecord(value) ? Object.keys(value) : [];
}

/** Set an own property, including names such as `__proto__` that plain assignment mishandles. */
export function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** Copy plain data. Unlike structuredClone, objects that YAML aliases share become separate. */
export function clonePlain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clonePlain);
  if (!isRecord(value)) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) setOwn(copy, key, clonePlain(child));
  return copy;
}

/** Render a path the way users write it: assets.db.ports[0].name */
export function formatPath(path: DataPath): string {
  return path
    .map((segment, index) =>
      typeof segment === "number" ? `[${segment}]` : index === 0 ? segment : `.${segment}`,
    )
    .join("");
}
