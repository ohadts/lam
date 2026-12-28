import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { LamError } from "../errors/lam-error.js";
import type { GatedRequest, NetworkGate } from "./gate.js";
import { cancellableLookup } from "./lookup.js";

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 60_000;

export interface DownloadOptions {
  /** The address for messages, without credentials. */
  name: string;
  maxBytes: number;
  /** Returns the address of a redirect in its usual form, or throws when it is not allowed. */
  check: (url: string) => string;
}

/** Get a document by HTTP. */
export function download(
  gate: NetworkGate,
  url: string,
  options: DownloadOptions,
): Promise<Buffer> {
  return gate.request(
    `download ${options.name}`,
    (request) => fetchFrom(url, options, request),
    url,
  );
}

function fetchFrom(
  url: string,
  options: DownloadOptions,
  request: GatedRequest,
  redirects = MAX_REDIRECTS,
): Promise<Buffer> {
  const { name, maxBytes, check } = options;
  const failed = (reason: string, cause?: unknown): LamError =>
    new LamError("LAM_E_FETCH_FAILED", `cannot download ${name}: ${reason}`, { cause });
  return new Promise((resolve, reject) => {
    const get = url.startsWith("https:") ? httpsGet : httpGet;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const settings = {
      lookup: cancellableLookup(signal),
      agent: false,
      headers: { accept: "application/json, application/yaml, */*" },
      signal,
    };
    const call = get(url, settings, (response) => {
      request.progress();
      const { statusCode = 0, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location !== undefined) {
        response.resume();
        if (redirects === 0) return reject(failed("too many redirects"));
        try {
          const target = check(new URL(headers.location, url).href);
          resolve(fetchFrom(target, options, request, redirects - 1));
        } catch (error) {
          reject(error instanceof Error ? error : failed(String(error)));
        }
        return;
      }
      if (statusCode !== 200) {
        response.resume();
        return reject(failed(`the server answered with status ${statusCode}`));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) call.destroy(new Error("it is too large"));
        else chunks.push(chunk);
      });
      response.on("end", () => resolve(Buffer.concat(chunks)));
      response.on("error", (error) => reject(failed(error.message, error)));
    });
    call.on("error", (error) => reject(failed(error.message, error)));
  });
}
