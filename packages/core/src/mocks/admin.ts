import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { LamError } from "../errors/lam-error.js";
import { isRecord } from "../util/data.js";

const TIMEOUT_MS = 30_000;

export type RawStub = Record<string, unknown>;

/** A request as the journal of the mock server has it. Contains secrets. */
export interface RawRequest {
  url: string;
  method: string;
  headers: Record<string, string | string[]>;
  loggedDate: number;
  body: string;
  bodyAsBase64: string;
}

export interface JournalEntry {
  request: RawRequest;
  matched: boolean;
  status: number;
  stub: RawStub;
}

/** What lamctl needs from the mock server. Replaced in tests. */
export interface HttpMockAdmin {
  /** Whether it records now, without having stopped yet. */
  isRecording(): Promise<boolean>;
  startRecording(options: { target: string; captureHeaders: readonly string[] }): Promise<void>;
  /** End the recording and return what was recorded, the last request first. */
  stopRecording(): Promise<RawStub[]>;
  /**
   * Forget everything that is not in the files of the project: the proxy, recorded stubs and the
   * journal. Reads the files again.
   */
  clear(): Promise<void>;
  /** Identifiers of the stubs it answers with. */
  stubIds(): Promise<string[]>;
  /** The latest requests first. `sinceMs` counts back from now. */
  journal(options: { sinceMs?: number | undefined }): Promise<JournalEntry[]>;
  /** The stubs closest to a request, best first. */
  nearest(request: RawRequest): Promise<RawStub[]>;
  /** Whether a request in the journal satisfies a request pattern. */
  satisfies(request: RawRequest, pattern: Record<string, unknown>): Promise<boolean>;
}

/** Client for the admin API of WireMock 3. */
export class WireMockAdmin implements HttpMockAdmin {
  readonly #base: string;
  readonly #signal: AbortSignal | undefined;

  constructor(base: string, signal?: AbortSignal) {
    this.#base = base;
    this.#signal = signal;
  }

  async #call(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const { status, text } = await this.#send(method, path, body);
    if (status !== 200) throw failed(`it answered ${method} ${path} with status ${status}`);
    const data: unknown = text.trim() === "" ? {} : JSON.parse(text);
    if (!isRecord(data)) throw failed("it answered in an unknown format");
    return data;
  }

  #send(method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = this.#signal ? AbortSignal.any([this.#signal, timeout]) : timeout;
    const headers = { "content-type": "application/json" };
    return new Promise((resolve, reject) => {
      const fail = (error: Error): void =>
        reject(this.#signal?.aborted ? error : failed(error.message, error));
      const call = request(
        `${this.#base}/__admin/${path}`,
        { method, headers, agent: false, signal },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("error", fail);
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      call.on("error", fail);
      call.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  async isRecording(): Promise<boolean> {
    return (await this.#call("GET", "recordings/status")).status === "Recording";
  }

  async startRecording(options: {
    target: string;
    captureHeaders: readonly string[];
  }): Promise<void> {
    // The type of a body tells how to look for secrets in it.
    const headers = [...options.captureHeaders, "Content-Type"];
    await this.#call("POST", "recordings/start", {
      targetBaseUrl: options.target,
      // Bodies stay in memory and stubs are not written, so nothing raw reaches a disk.
      persist: false,
      repeatsAsScenarios: false,
      captureHeaders: Object.fromEntries(headers.map((name) => [name, {}])),
    });
  }

  async stopRecording(): Promise<RawStub[]> {
    const { mappings } = await this.#call("POST", "recordings/stop");
    return listOf(mappings);
  }

  async clear(): Promise<void> {
    if (await this.isRecording()) await this.#call("POST", "recordings/stop");
    await this.#call("POST", "mappings/reset");
    await this.#call("DELETE", "requests");
    await this.#call("POST", "scenarios/reset");
  }

  async stubIds(): Promise<string[]> {
    return listOf((await this.#call("GET", "mappings")).mappings).map(({ id }) => String(id));
  }

  async journal({ sinceMs }: { sinceMs?: number | undefined }): Promise<JournalEntry[]> {
    let query = "";
    if (sinceMs !== undefined) {
      // The clock of the container may differ from the one of this machine.
      const { timestamp } = await this.#call("GET", "health");
      const now = Date.parse(String(timestamp));
      const since = new Date((Number.isNaN(now) ? Date.now() : now) - sinceMs);
      query = `?since=${encodeURIComponent(since.toISOString())}`;
    }
    const { requests } = await this.#call("GET", `requests${query}`);
    return listOf(requests).map((entry) => ({
      request: entry.request as RawRequest,
      matched: entry.wasMatched === true,
      status: Number((entry.response as RawStub | undefined)?.status ?? 0),
      stub: (entry.stubMapping ?? {}) as RawStub,
    }));
  }

  async nearest(raw: RawRequest): Promise<RawStub[]> {
    const { nearMisses } = await this.#call("POST", "near-misses/request", raw);
    return listOf(nearMisses).map(({ stubMapping }) => stubMapping as RawStub);
  }

  async satisfies(raw: RawRequest, pattern: Record<string, unknown>): Promise<boolean> {
    const byUrl = ["url", "urlPath", "urlPattern", "urlPathPattern", "urlPathTemplate"];
    const { requests } = await this.#call("POST", "requests/find", {
      method: raw.method,
      ...(byUrl.some((key) => key in pattern) ? {} : { url: raw.url }),
      ...pattern,
    });
    return listOf(requests).some(
      ({ loggedDate, url, bodyAsBase64 }) =>
        loggedDate === raw.loggedDate && url === raw.url && bodyAsBase64 === raw.bodyAsBase64,
    );
  }
}

const listOf = (value: unknown): RawStub[] => (Array.isArray(value) ? (value as RawStub[]) : []);

function failed(reason: string, cause?: unknown): LamError {
  return new LamError("LAM_E_SERVICE_FAILED", `the mock server cannot be used: ${reason}`, {
    hint: "check lamctl status and lamctl logs",
    cause,
  });
}

/** Wait until the server answers with the given stubs, which it reads from shared folders. */
export async function waitForStubs(admin: HttpMockAdmin, ids: readonly string[]): Promise<boolean> {
  for (const delay of [100, 250, 500, 1000, 2000, 0]) {
    const present = new Set(await admin.stubIds());
    if (ids.every((id) => present.has(id))) return true;
    if (delay === 0) return false;
    await sleep(delay);
    // Shared folders of virtual machines may show new files a moment later.
    await admin.clear();
  }
  return false;
}
