import { LamError } from "../errors/lam-error.js";
import type { ResolvedInstances } from "../resolve/lock.js";
import { withProviders } from "../resolve/requirements.js";
import type { ProjectFile } from "../schema/project-file.js";
import { suggestionHint } from "../util/suggest.js";

export interface Selection {
  /** Enabled instances to act on, in the order of lam.yaml. */
  instances: string[];
  /** Profile that narrowed the selection. */
  profile?: string;
  /** Whether specific instances were requested. Then nothing else may be cleaned up. */
  scoped: boolean;
}

const DEFAULT_PROFILE = "default";

/**
 * Running instances whose variables stay although a command is about others (specs/03 §5). Only a
 * profile the user named leaves them out.
 */
export function runningPeers(
  { assets, profiles }: ProjectFile,
  selected: readonly string[],
  running: ReadonlySet<string>,
  profile?: string,
  resolved?: ResolvedInstances,
): string[] {
  const named = profile === undefined ? undefined : profiles[profile];
  const members = named && [...expand(named, resolved)];
  return Object.keys(assets).filter(
    (name) =>
      assets[name]!.enabled &&
      running.has(name) &&
      !selected.includes(name) &&
      (members?.includes(name) ?? true),
  );
}

/** Instances with everything they require, directly or not. */
function expand(names: readonly string[], resolved?: ResolvedInstances): Set<string> {
  return withProviders(names, (name) => Object.values(resolved?.get(name)?.providers ?? {}));
}

/**
 * Decide which instances a command concerns (specs/03 §5). With `resolved`, the result includes
 * what the chosen instances require.
 */
export function selectInstances(
  project: ProjectFile,
  { targets = [], profile }: { targets?: readonly string[]; profile?: string | undefined } = {},
  resolved?: ResolvedInstances,
): Selection {
  const { assets, profiles } = project;
  if (profile !== undefined && !Object.hasOwn(profiles, profile)) {
    throw new LamError("LAM_E_SELECTION_INVALID", `there is no profile named \`${profile}\``, {
      hint: suggestionHint(profile, Object.keys(profiles), "profiles"),
    });
  }
  for (const target of targets) {
    if (!Object.hasOwn(assets, target)) {
      throw new LamError("LAM_E_SELECTION_INVALID", `there is no instance named \`${target}\``, {
        hint: suggestionHint(target, Object.keys(assets), "instances"),
      });
    }
    if (!assets[target]!.enabled) {
      throw new LamError("LAM_E_SELECTION_INVALID", `instance \`${target}\` is disabled`, {
        hint: `remove enabled: false from ${target} in lam.yaml`,
      });
    }
    if (profile !== undefined && !profiles[profile]!.includes(target)) {
      throw new LamError(
        "LAM_E_SELECTION_INVALID",
        `instance \`${target}\` is not in the profile \`${profile}\``,
        { hint: "leave out --profile, or add the instance to the profile" },
      );
    }
  }
  const implicit = targets.length === 0 && Object.hasOwn(profiles, DEFAULT_PROFILE);
  const applied = profile ?? (implicit ? DEFAULT_PROFILE : undefined);
  const wanted =
    targets.length > 0 ? targets : applied === undefined ? undefined : profiles[applied]!;
  const members =
    wanted &&
    expand(
      wanted.filter((name) => assets[name]!.enabled),
      resolved,
    );
  return {
    instances: Object.keys(assets).filter(
      (name) => assets[name]!.enabled && (members?.has(name) ?? true),
    ),
    ...(applied === undefined ? {} : { profile: applied }),
    scoped: targets.length > 0 || profile !== undefined,
  };
}
