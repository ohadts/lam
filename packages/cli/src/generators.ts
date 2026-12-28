import {
  type GlobalConfig,
  type ResolvedInstances,
  generatorIdentity,
  isApproved,
  lamHome,
  updateGlobalConfig,
} from "@lam/core";
import type { Context, Project } from "./context.js";

type Approvals = GlobalConfig["generatorApprovals"];

/**
 * What `--allow-generators` adds to the approvals of this user, for the given instances. Built-in
 * assets need none. Nothing is stored yet.
 */
export async function newApprovals(
  { dir }: Pick<Project, "dir">,
  instances: ResolvedInstances,
  names: readonly string[],
  known: Approvals,
): Promise<Approvals> {
  const added: Approvals = [];
  for (const name of names) {
    const { asset, spec } = instances.get(name)!;
    if (!asset.manifest.spec.generator || asset.source === "builtin") continue;
    const identity = await generatorIdentity(asset, { projectDir: dir, ref: spec.use });
    if (isApproved([...known, ...added], identity)) continue;
    added.push({ ...identity, approvedAt: new Date().toISOString() });
  }
  return added;
}

/** Remember approvals for this user on this machine. They never travel with the project. */
export async function saveApprovals(
  { env, reporter }: Context,
  approvals: Approvals,
): Promise<void> {
  if (approvals.length === 0) return;
  await updateGlobalConfig(lamHome(env), "generatorApprovals", approvals);
  for (const { source } of approvals) reporter.notice(`approved the generator of ${source}`);
}
