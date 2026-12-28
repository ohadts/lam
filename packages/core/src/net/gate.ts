import type { Environment } from "../config/settings.js";
import { LamError } from "../errors/lam-error.js";
import { type Reachable, endpointOf } from "./reachability.js";

/** How long a request may make no progress until its host is tested, and after a failed test. */
const PATIENCE_MS = 1_000;
const GRACE_MS = 1_000;

export interface GateOptions {
  offline: boolean;
  /** What to do about a missing artifact. */
  hint?: string;
  /** Tests whether a host answers. Without it, requests simply take as long as they take. */
  reachable?: Reachable;
  /** For the proxy settings of the user. */
  env?: Environment;
}

/** What a request gets from the gate. */
export interface GatedRequest {
  /** Aborted when the network turns out to be unreachable. */
  signal: AbortSignal;
  /** Call this when data arrives. From then on the request may take as long as it needs. */
  progress: () => void;
}

/**
 * The only way to the outside world (specs/01 §3). Everything that leaves the machine runs
 * through `request`, which refuses when lamctl is offline. Call it only on an actual cache miss.
 */
export class NetworkGate {
  readonly offline: boolean;
  readonly #hint: string | undefined;
  readonly #reachable: Reachable | undefined;
  readonly #env: Environment;
  /** Answers by host and port, so that many images need one test. */
  readonly #tests = new Map<string, Promise<boolean>>();
  #requests = 0;

  constructor({ offline, hint, reachable, env = {} }: GateOptions) {
    this.offline = offline;
    this.#hint = hint;
    this.#reachable = reachable;
    this.#env = env;
  }

  /** Number of external requests made so far. */
  get requests(): number {
    return this.#requests;
  }

  #refuse(message: string, cause?: unknown): LamError {
    const hint = this.#hint === undefined ? {} : { hint: this.#hint };
    return new LamError("LAM_E_OFFLINE_REQUIRED", message, { ...hint, cause });
  }

  /**
   * `what` completes the sentence "cannot … while offline". `target` is the URL or the image
   * reference that is asked for. The host is only contacted by lamctl itself when the request fails
   * or does not get anywhere, which tells a missing network from other problems (specs/03 §6).
   */
  async request<Result>(
    what: string,
    run: (request: GatedRequest) => Promise<Result>,
    target?: string,
  ): Promise<Result> {
    if (this.offline) throw this.#refuse(`cannot ${what} while offline`);
    this.#requests++;
    const abort = new AbortController();
    const { signal } = abort;
    const reachable = this.#reachable;
    if (target === undefined || !reachable) return run({ signal, progress: () => undefined });

    const { host, port } = endpointOf(target, this.#env);
    const answers = (): Promise<boolean> => {
      const key = `${host}:${port}`;
      const known = this.#tests.get(key) ?? reachable(host, port);
      this.#tests.set(key, known);
      return known;
    };
    const unreachable = (cause?: unknown) =>
      this.#refuse(`cannot ${what}: ${host} cannot be reached`, cause);
    let waiting = true;
    let timer: NodeJS.Timeout | undefined;
    const stuck = new Promise<never>((_resolve, reject) => {
      const test = async (): Promise<void> => {
        if (!waiting || (await answers())) return;
        // Docker may use a proxy lamctl does not know about, so give it another moment.
        timer = setTimeout(() => {
          if (!waiting) return;
          reject(unreachable());
          abort.abort();
        }, GRACE_MS);
      };
      timer = setTimeout(() => void test(), PATIENCE_MS);
    });
    const stopWaiting = (): void => {
      waiting = false;
      clearTimeout(timer);
    };
    const work = run({ signal, progress: stopWaiting });
    try {
      return await Promise.race([work, stuck]);
    } catch (error) {
      const failed = error instanceof LamError && error.code === "LAM_E_FETCH_FAILED";
      if (failed && !(await answers())) throw unreachable(error);
      throw error;
    } finally {
      stopWaiting();
    }
  }
}
