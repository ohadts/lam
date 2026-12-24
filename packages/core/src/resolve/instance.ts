import { evaluate, dataScope } from "../interpolation/evaluate.js";
import type { Issue } from "../issues.js";
import { LamError } from "../errors/lam-error.js";
import { isSecretParameter, validateParameters } from "../params/parameters.js";
import { type Selector, parseAssetRef } from "../refs/asset-ref.js";
import type { AssetManifest } from "../schema/asset-manifest.js";
import type { InstanceSpec, ProjectFile } from "../schema/project-file.js";

/**
 * Apply the version shortcut: `use: postgres@16` means `with: { version: "16" }` for a built-in
 * (specs/03 §3). Returns the instance with that parameter filled in.
 */
export function applyVersionShortcut(
  name: string,
  instance: InstanceSpec,
  manifest: AssetManifest,
  isBuiltin: boolean,
): { instance: InstanceSpec; issues: Issue[] } {
  const ref = parseAssetRef(instance.use);
  const selector = ref.kind === "named" ? ref.selector : undefined;
  if (!isBuiltin || !selector || selector.type === "manifest") return { instance, issues: [] };
  const fail = (message: string, hint: string): { instance: InstanceSpec; issues: Issue[] } => ({
    instance,
    issues: [
      {
        code: "LAM_E_PARAM_INVALID",
        severity: "error",
        message,
        hint,
        path: ["assets", name, "use"],
      },
    ],
  });
  const { versionParam } = manifest.spec;
  if (versionParam === undefined) {
    return fail(
      `built-in asset ${manifest.metadata.name} has no selectable version`,
      `use \`${manifest.metadata.name}\` without @${selector.value}`,
    );
  }
  const value = parameterFromSelector(selector, manifest, versionParam);
  const given = instance.with[versionParam];
  if (given !== undefined && given !== value) {
    return fail(
      `version ${selector.value} contradicts the parameter \`${versionParam}\``,
      `remove either @${selector.value} or with.${versionParam}`,
    );
  }
  return {
    instance: { ...instance, with: { ...instance.with, [versionParam]: value } },
    issues: [],
  };
}

function parameterFromSelector(
  { value }: Selector,
  { spec }: AssetManifest,
  versionParam: string,
): string | number {
  const type = spec.parameters[versionParam]?.type;
  return type === "integer" || type === "number" ? Number(value) : value;
}

/** Parameters of a validated instance, with defaults. */
export function instanceParameters(
  instance: InstanceSpec,
  manifest: AssetManifest,
): Record<string, unknown> {
  const { values, issues } = validateParameters(manifest.spec.parameters, instance.with);
  if (values) return values;
  const [issue] = issues;
  throw new LamError(issue!.code, issue!.message, issue!.hint ? { hint: issue!.hint } : {});
}

/** Image reference of every service. Images may depend on parameters only. */
export function imageReferences(
  manifest: AssetManifest,
  params: Record<string, unknown>,
): Record<string, string> {
  const { spec, metadata } = manifest;
  const scope = dataScope({ params }, (path) => isSecretParameter(spec.parameters, path.slice(1)));
  return Object.fromEntries(
    Object.entries(spec.services).map(([service, { image }]) => {
      const { value, secret } = evaluate(image, scope);
      if (secret || typeof value !== "string") {
        // The reference is committed in lam.lock.
        throw new LamError(
          "LAM_E_PARAM_INVALID",
          `the image of ${metadata.name}/${service} ${secret ? "depends on a secret parameter" : "is not text"}`,
          { hint: "correct the manifest" },
        );
      }
      return [service, value];
    }),
  );
}

/** Registries that a reference may resolve to: part of what its lock entry depends on. */
export function registryInput(project: ProjectFile, use: string): string | undefined {
  const ref = parseAssetRef(use);
  return ref.kind === "named" && ref.registry !== undefined
    ? project.registries[ref.registry]
    : undefined;
}
