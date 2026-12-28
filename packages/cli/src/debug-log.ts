import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR, ensureStateDir, writeFileAtomic } from "@lam/core";
import { findProjectDir } from "./context.js";
import type { Reporter } from "./reporter.js";

const KEEP = 10;

/** Write what a `--debug` run did to `.lam/logs`, keeping the last ten files (specs/06 §4). */
export async function writeDebugLog(cwd: string, reporter: Reporter): Promise<void> {
  const project = await findProjectDir(cwd);
  if (project === undefined) return;
  await ensureStateDir(join(project, STATE_DIR));
  const dir = join(project, STATE_DIR, "logs");
  const name = `lam-${new Date().toISOString().replace(/[:.]/g, "-")}.log`;
  const lines = reporter.entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
  await writeFileAtomic(join(dir, name), lines, { mode: 0o600 });
  const logs = (await readdir(dir)).filter((file) => /^lam-.*\.log$/.test(file)).sort();
  for (const old of logs.slice(0, -KEEP)) await rm(join(dir, old), { force: true });
}
