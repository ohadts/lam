import semver from "semver";
import type { AssetManifest, ParameterDefinition } from "../schema/asset-manifest.js";
import { MASK } from "../plan/plan.js";
import { isRecord } from "../util/data.js";
import { canonicalJson } from "../util/digest.js";
import type { LockEntry, ResolvedAsset } from "./asset.js";

/** What an update changes about an asset. The text is safe to print: values are quoted. */
export interface AssetChanges {
  /** Whether the newer one has a higher major version. */
  major: boolean;
  /** Parameters and outputs that are gone or mean something else (specs/04 §6). */
  interface: string[];
  /** Every difference between the manifests, one line each. */
  manifest: string[];
  /** Files next to the manifest that were added, removed or changed. */
  files: string[];
}

/** Compare a locked asset with a newer one. Without the old manifest only the files are known. */
export function compareAssets(
  entry: Pick<LockEntry, "files" | "manifest">,
  before: ResolvedAsset | undefined,
  after: ResolvedAsset,
): AssetChanges {
  const old = new Map(entry.files.map(({ path, digest }) => [path, digest]));
  const now = new Map(after.fileDigests.map(({ path, digest }) => [path, digest]));
  const files = [...new Set([...old.keys(), ...now.keys()])].sort().flatMap((path) => {
    if (old.get(path) === now.get(path)) return [];
    return [`${!old.has(path) ? "+" : !now.has(path) ? "-" : "~"} ${path}`];
  });
  const { version } = after.manifest.metadata;
  return {
    major: semver.major(version) > semver.major(entry.manifest.version),
    interface: before ? compareInterfaces(before.manifest, after.manifest) : [],
    manifest: before ? compareManifests(before.manifest, after.manifest) : [],
    files,
  };
}

const shown = (value: unknown): string => {
  const text = value === undefined ? "none" : (JSON.stringify(value) ?? "none");
  return text.length > 100 ? `${text.slice(0, 97)}...` : text;
};

function compareInterfaces(before: AssetManifest, after: AssetManifest): string[] {
  const lines: string[] = [];
  const newParameters = after.spec.parameters;
  for (const [name, old] of Object.entries(before.spec.parameters)) {
    const now = Object.hasOwn(newParameters, name) ? newParameters[name] : undefined;
    if (now) lines.push(...compareParameters(name, old, now));
    else lines.push(`parameter ${name} is gone`);
  }
  for (const [name, { required, default: value }] of Object.entries(newParameters)) {
    if (Object.hasOwn(before.spec.parameters, name)) continue;
    if (required && value === undefined) lines.push(`parameter ${name} is new and required`);
  }
  const valueOf = (output: AssetManifest["spec"]["outputs"][string]): unknown =>
    typeof output === "object" ? output.value : output;
  for (const [name, old] of Object.entries(before.spec.outputs)) {
    const now = Object.hasOwn(after.spec.outputs, name) ? after.spec.outputs[name] : undefined;
    if (now === undefined) lines.push(`output ${name} is gone`);
    else if (canonicalJson(valueOf(old)) !== canonicalJson(valueOf(now))) {
      lines.push(`output ${name}: ${shown(valueOf(old))} → ${shown(valueOf(now))}`);
    }
  }
  return lines;
}

function compareParameters(
  name: string,
  old: ParameterDefinition,
  now: ParameterDefinition,
): string[] {
  const secret = old.secret === true || now.secret === true;
  const fields = [
    "type",
    "default",
    "enum",
    "required",
    "minimum",
    "maximum",
    "pattern",
    "items",
    "properties",
  ] as const;
  return fields.flatMap((field) => {
    if (canonicalJson({ value: old[field] }) === canonicalJson({ value: now[field] })) return [];
    const value = (definition: ParameterDefinition): string =>
      secret && definition[field] !== undefined ? MASK : shown(definition[field]);
    return [`parameter ${name}, ${field}: ${value(old)} → ${value(now)}`];
  });
}

function compareManifests(before: AssetManifest, after: AssetManifest): string[] {
  const old = leaves(before);
  const now = leaves(after);
  return [...new Set([...old.keys(), ...now.keys()])].sort().flatMap((path) => {
    const [a, b] = [old.get(path), now.get(path)];
    if (a === b) return [];
    if (a === undefined) return [`+ ${path}: ${b}`];
    if (b === undefined) return [`- ${path}: ${a}`];
    return [`~ ${path}: ${a} → ${b}`];
  });
}

/** Every value of a manifest as text, by path. Defaults of secret parameters are masked. */
function leaves(manifest: AssetManifest): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (value: unknown, path: string, secret: boolean): void => {
    const children = Array.isArray(value)
      ? value.map((item, index) => [`${path}[${index}]`, item] as const)
      : isRecord(value)
        ? Object.entries(value).map(([key, item]) => {
            const name = /^[\w.-]+$/.test(key) ? key : JSON.stringify(key);
            return [path === "" ? name : `${path}.${name}`, item] as const;
          })
        : [];
    if (children.length === 0) {
      if (value !== undefined) found.set(path, secret ? MASK : shown(value));
      return;
    }
    const hides = isRecord(value) && value.secret === true;
    for (const [child, item] of children) {
      visit(item, child, secret || (hides && /\.(default|enum)$/.test(child)));
    }
  };
  visit(manifest, "", false);
  return found;
}
