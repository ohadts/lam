import { chmod, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { parseMachineFile } from "../load.js";
import type { StateFile } from "../schema/machine-files.js";
import { retryTransient, writeFileAtomic } from "../util/atomic.js";
import { readTextIfExists } from "../util/files.js";

export const STATE_DIR = ".lam";

export type StateInspection =
  | { status: "missing" }
  | { status: "ok"; state: StateFile }
  /** `unsupported` was written by a newer lamctl. */
  | { status: "corrupt" | "unsupported" };

/** `.lam/state.json` of one project (specs/03 §4). */
export class StateStore {
  readonly dir: string;
  readonly path: string;

  constructor(projectDir: string) {
    this.dir = join(projectDir, STATE_DIR);
    this.path = join(this.dir, "state.json");
  }

  /** Read the state without changing anything on disk. */
  async inspect(): Promise<StateInspection> {
    const text = await readTextIfExists(this.path);
    if (text === undefined) return { status: "missing" };
    const { model, issues } = parseMachineFile("state", text, this.path);
    if (model) return { status: "ok", state: model };
    const newer = issues.some((issue) => issue.code === "LAM_E_VERSION_UNSUPPORTED");
    return { status: newer ? "unsupported" : "corrupt" };
  }

  /**
   * Read the state before changing it. A file lamctl cannot use is moved aside, so it is backed up
   * exactly once. Only call this while holding the project lock.
   */
  async recover(now = new Date()): Promise<{ state?: StateFile; notice?: string }> {
    const inspection = await this.inspect();
    if (inspection.status === "ok") return { state: inspection.state };
    if (inspection.status === "missing") return {};
    const backup = `${this.path}.bak-${now.toISOString().replace(/[:.]/g, "-")}`;
    await retryTransient(() => rename(this.path, backup));
    const reason =
      inspection.status === "corrupt" ? "was damaged" : "was written by a newer version of lamctl";
    return { notice: `state.json ${reason}; it was moved to ${backup} and lamctl starts fresh` };
  }

  async write(state: StateFile): Promise<void> {
    await ensureStateDir(this.dir);
    await writeFileAtomic(this.path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  }
}

/** Create `.lam/`, accessible to its owner only (specs/06 §6). Windows ignores the mode. */
export async function ensureStateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}
