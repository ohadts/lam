import { LamError } from "../errors/lam-error.js";

/**
 * The only way to the outside world (specs/01 §3). Everything that leaves the machine runs
 * through `request`, which refuses when LAM is offline. Call it only on an actual cache miss.
 */
export class NetworkGate {
  readonly offline: boolean;
  readonly #hint: string;
  #requests = 0;

  constructor({ offline, hint }: { offline: boolean; hint?: string }) {
    this.offline = offline;
    this.#hint = hint ?? "go online and run lam install";
  }

  /** Number of external requests made so far. */
  get requests(): number {
    return this.#requests;
  }

  /** `what` completes the sentence "cannot … while offline". */
  async request<Result>(what: string, run: () => Promise<Result>): Promise<Result> {
    if (this.offline) {
      throw new LamError("LAM_E_OFFLINE_REQUIRED", `cannot ${what} while offline`, {
        hint: this.#hint,
      });
    }
    this.#requests++;
    return run();
  }
}
