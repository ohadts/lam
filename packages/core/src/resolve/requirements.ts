import { LamError } from "../errors/lam-error.js";
import { referencesIn } from "../interpolation/references.js";
import type { Issue } from "../issues.js";
import { interpolatedStrings } from "../manifest/references.js";
import { parseAssetRef } from "../refs/asset-ref.js";
import type { AssetManifest, AssetSpec } from "../schema/asset-manifest.js";
import { InstanceName } from "../schema/common.js";
import { type InstanceSpec, type ProjectFile, REQUIRES_KEY } from "../schema/project-file.js";
import type { DataPath } from "../util/data.js";
import { findCycles } from "../util/graph.js";
import type { ResolvedAsset } from "./asset.js";

type Requirement = AssetSpec["requires"][number];

export interface Requirements {
  /** lam.yaml with the private instances lamctl adds, each after the instance it belongs to. */
  project: ProjectFile;
  /** Instance behind each requirement, by consumer and alias. */
  providers: Map<string, Record<string, string>>;
  /** Owner of every private instance. */
  managedBy: Map<string, string>;
  issues: Issue[];
}

/**
 * Decide which instance satisfies each requirement (specs/03 §5): the one named in `_requires`,
 * else the only enabled instance of that asset, else a private one. `assets` holds the assets of
 * the declared instances and receives those of private ones, which `load` supplies. When `load`
 * has no asset yet, what depends on it is left out.
 */
export async function resolveRequirements(
  project: ProjectFile,
  assets: Map<string, ResolvedAsset>,
  load: (name: string, use: string) => Promise<ResolvedAsset | undefined>,
): Promise<Requirements> {
  const declared = project.assets;
  const expanded: Record<string, InstanceSpec> = {};
  const providers: Requirements["providers"] = new Map();
  const managedBy: Requirements["managedBy"] = new Map();
  const issues: Issue[] = [];

  const visit = async (
    name: string,
    spec: InstanceSpec,
    owner: string,
    ancestors: readonly string[],
  ): Promise<void> => {
    expanded[name] = spec;
    const manifest = assets.get(name)?.manifest;
    if (!manifest) return;
    const chosen: Record<string, string> = {};
    providers.set(name, chosen);
    for (const requirement of manifest.spec.requires) {
      const { as, asset } = requirement;
      const explicit = spec.with[REQUIRES_KEY]?.[as];
      const path: DataPath =
        explicit === undefined ? ["assets", owner] : ["assets", owner, "with", REQUIRES_KEY, as];
      const problem = (code: Issue["code"], message: string, hint: string): void => {
        // What a disabled instance needs only matters once it is enabled.
        if (spec.enabled) issues.push({ code, severity: "error", message, hint, path });
      };
      const unmet = (message: string, hint: string): void =>
        problem("LAM_E_REQUIREMENT_UNMET", `\`${name}\` requires ${asset}${message}`, hint);

      let provider = explicit;
      if (explicit !== undefined) {
        const target = assets.get(explicit);
        if (!target || !Object.hasOwn(declared, explicit)) continue;
        if (!provides(target.manifest, declared[explicit]!, requirement)) {
          const { name: other } = target.manifest.metadata;
          unmet(`, but \`${explicit}\` is ${other}`, `name an instance of ${asset} for ${as}`);
          continue;
        }
        if (!declared[explicit]!.enabled) {
          unmet(`, but \`${explicit}\` is disabled`, `enable ${explicit} or name another instance`);
        }
      } else {
        const matching = Object.keys(declared).filter((other) => {
          const target = assets.get(other);
          return (
            other !== name && target && provides(target.manifest, declared[other]!, requirement)
          );
        });
        const enabled = matching.filter((other) => declared[other]!.enabled);
        if (enabled.length > 1) {
          unmet(
            `, and ${enabled.join(", ")} could provide it`,
            `choose one with assets.${owner}.with._requires: { ${as}: ${enabled[0]} }`,
          );
          continue;
        }
        provider = enabled[0];
        if (provider === undefined && !requirement.autoInstall) {
          const [disabled] = matching;
          unmet(
            disabled === undefined ? "" : `, but \`${disabled}\` is disabled`,
            disabled === undefined ? `run lamctl install ${asset}` : `enable ${disabled}`,
          );
          continue;
        }
      }
      if (provider !== undefined) {
        chosen[as] = provider;
        for (const missing of missingReferences(manifest, as, assets.get(provider)!.manifest)) {
          unmet(
            ` with ${missing}, which \`${provider}\` does not have`,
            "use a version of the asset that offers it",
          );
        }
        continue;
      }

      const managed = `${name}-${as}`;
      const own = manifest.metadata.name;
      const type = asset.slice(asset.indexOf("/") + 1);
      if ([...ancestors, own].includes(type)) {
        problem(
          "LAM_E_DEPENDENCY_CYCLE",
          `assets require each other: ${[...ancestors, own, type].join(" → ")}`,
          "correct the requires of these assets",
        );
        continue;
      }
      if (Object.hasOwn(declared, managed)) {
        problem(
          "LAM_E_NAME_DUPLICATE",
          `\`${name}\` needs a private instance named \`${managed}\`, but that name is taken`,
          "rename one of the two instances",
        );
        continue;
      }
      if (!InstanceName.safeParse(managed).success) {
        problem(
          "LAM_E_NAME_INVALID",
          `\`${managed}\`, the private instance of \`${name}\`, is too long a name`,
          `give ${owner} a shorter name`,
        );
        continue;
      }
      chosen[as] = managed;
      managedBy.set(managed, name);
      const resolved = await load(managed, asset);
      if (resolved) assets.set(managed, resolved);
      await visit(managed, { use: asset, with: {}, ports: {}, enabled: spec.enabled }, owner, [
        ...ancestors,
        own,
      ]);
      if (!resolved) continue;
      for (const missing of missingReferences(manifest, as, resolved.manifest)) {
        unmet(` with ${missing}, which it does not have`, "correct the manifest");
      }
    }
  };
  for (const [name, spec] of Object.entries(declared)) await visit(name, spec, name, []);

  const graph = new Map([...providers].map(([name, chosen]) => [name, Object.values(chosen)]));
  for (const cycle of findCycles(graph)) {
    if (!cycle.every((name) => expanded[name]!.enabled)) continue;
    issues.push({
      code: "LAM_E_DEPENDENCY_CYCLE",
      severity: "error",
      message: `instances require each other: ${cycle.join(" → ")}`,
      path: ["assets", cycle.find((name) => Object.hasOwn(declared, name))!],
    });
  }
  return { project: { ...project, assets: expanded }, providers, managedBy, issues };
}

/** Whether an instance is of the required asset. A local copy of an asset counts as well. */
function provides(
  { metadata }: AssetManifest,
  { use }: InstanceSpec,
  { asset }: Requirement,
): boolean {
  const [name, registry] = asset.split("/").reverse();
  if (metadata.name !== name) return false;
  const ref = parseAssetRef(use);
  return registry === undefined || ref.kind !== "named" || ref.registry === registry;
}

/** What a consumer uses of a provider that the provider does not offer. */
function missingReferences(
  consumer: AssetManifest,
  alias: string,
  { spec }: AssetManifest,
): string[] {
  const missing = new Set<string>();
  for (const [, text] of interpolatedStrings(consumer.spec)) {
    for (const [root, name, kind, item, field, port] of referencesIn(text)) {
      if (root !== "requires" || name !== alias) continue;
      const key = String(item);
      if (kind === "outputs") {
        if (!Object.hasOwn(spec.outputs, key)) missing.add(`the output ${key}`);
        continue;
      }
      const service = Object.hasOwn(spec.services, key) ? spec.services[key] : undefined;
      if (!service) missing.add(`the service ${key}`);
      else if (field === "ports" && !service.ports.some((own) => own.name === port)) {
        missing.add(`the port ${port} of ${key}`);
      }
    }
  }
  return [...missing];
}

/** Names with everything they need, directly or not. */
export function withProviders(
  names: Iterable<string>,
  providersOf: (name: string) => readonly string[],
): Set<string> {
  const found = new Set(names);
  // A set also visits what is added on the way.
  for (const name of found) for (const provider of providersOf(name)) found.add(provider);
  return found;
}

/** Refuse to take a provider away from instances that stay. */
export function assertNotInUse(
  names: readonly string[],
  uses: Iterable<readonly [consumer: string, providers: readonly string[]]>,
  what: { verb: string; command: string },
): void {
  const leaving = new Set(names);
  const blocking = new Map<string, string[]>();
  for (const [consumer, providers] of uses) {
    if (leaving.has(consumer)) continue;
    for (const provider of new Set(providers)) {
      if (leaving.has(provider)) {
        blocking.set(provider, [...(blocking.get(provider) ?? []), consumer]);
      }
    }
  }
  if (blocking.size === 0) return;
  const consumers = [...new Set([...blocking.values()].flat())];
  throw new LamError(
    "LAM_E_PROVIDER_IN_USE",
    [...blocking]
      .map(([provider, users]) => `cannot ${what.verb} ${provider}: ${users.join(", ")} uses it`)
      .join("\n"),
    { hint: `include them: ${what.command} ${[...names, ...consumers].join(" ")}` },
  );
}
