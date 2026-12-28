import {
  type LockResult,
  describeShortage,
  lamHome,
  licenseError,
  memoryShortages,
  missingLicenses,
  updateGlobalConfig,
} from "@lam/core";
import type { Context, Toolbox } from "./context.js";

/**
 * Make sure that the licenses of these instances were accepted, before anything is downloaded or
 * started. Asks in a terminal. `--yes` answers other questions, but never this one (ADR-013).
 */
export async function requireLicenses(
  { env, flags, services, reporter }: Context,
  { instances }: Pick<LockResult, "instances">,
  names: readonly string[],
  { acceptedEulas }: Pick<Toolbox, "acceptedEulas">,
): Promise<void> {
  const missing = missingLicenses(instances, names, acceptedEulas, env);
  if (missing.length === 0) return;
  if (!services.ask || flags.json) throw licenseError(missing);
  for (const license of missing) {
    const { id, url, text } = license;
    const question = `${license.instances.join(", ")} needs the license ${id}:\n  ${text}\n  ${url}\nDo you accept it? [y/N] `;
    if (!/^y(es)?$/i.test((await services.ask(question)).trim())) throw licenseError([license]);
    const entry = { id, url, acceptedAt: new Date().toISOString() };
    await updateGlobalConfig(lamHome(env), "acceptedEulas", [entry]);
    reporter.notice(`remembered that you accepted the license ${id}`);
  }
}

export function warnAboutMemory(
  { reporter }: Pick<Context, "reporter">,
  { instances }: Pick<LockResult, "instances">,
  names: Iterable<string>,
  memoryBytes: number,
): void {
  for (const shortage of memoryShortages(instances, names, memoryBytes)) {
    reporter.warn(describeShortage(shortage));
  }
}
