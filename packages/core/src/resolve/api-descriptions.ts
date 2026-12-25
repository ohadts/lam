import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { isAbsolute, join, posix, relative } from "node:path";
import { parseDocument } from "yaml";
import { LamError } from "../errors/lam-error.js";
import type { NetworkGate } from "../net/gate.js";
import { STATE_DIR } from "../state/state-store.js";
import { writeFileAtomic } from "../util/atomic.js";
import { clonePlain, isRecord } from "../util/data.js";
import { digestBytes } from "../util/digest.js";
import { canonicalPath } from "../util/files.js";
import { relativePathProblem } from "../util/paths.js";

/** The main document in the folder a container gets. */
const MAIN = "openapi.json";
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const MAX_DOCUMENTS = 200;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** A document from the internet, as recorded in lam.lock. */
export interface LockedSpec {
  url: string;
  digest: string;
}

/** An API description with everything it refers to. */
export interface ApiDescription {
  /** Downloaded documents. */
  specs: LockedSpec[];
  /** JSON text by file name, with references between the files only. */
  render(options: { validateRequests: boolean }): Map<string, string>;
}

export interface LoadOptions {
  /** Documents that were locked before. Their content must not have changed. */
  known: readonly LockedSpec[];
  /** Download everything again and accept what changed. */
  refresh: boolean;
  /** Fail when a document is not locked. */
  frozen?: boolean;
}

export const isUrl = (source: string): boolean => /^[a-z][a-z0-9+.-]+:\/\//i.test(source);

/** A URL for messages: queries may contain credentials. */
const shown = (url: string): string => url.replace(/\?.*$/s, "?…");

/**
 * Reads OpenAPI descriptions from the project or the internet (specs/05, `openapi-mock`).
 * Downloads are kept in `.lam/cache/specs` by digest, so everything works offline afterwards.
 */
export class ApiDescriptions {
  readonly #projectDir: string;
  readonly #gate: NetworkGate;

  constructor({ projectDir, gate }: { projectDir: string; gate: NetworkGate }) {
    this.#projectDir = projectDir;
    this.#gate = gate;
  }

  async load(source: string, options: LoadOptions): Promise<ApiDescription> {
    const main = isUrl(source) ? checkedUrl(source, source) : projectPath(source, source);
    const nameOf = (id: string): string =>
      id === main ? MAIN : `ref-${createHash("sha256").update(id).digest("hex").slice(0, 12)}.json`;
    const documents = new Map<string, unknown>();
    const specs: LockedSpec[] = [];
    const queue = new Set([main]);
    // A set also visits what is added on the way.
    for (const id of queue) {
      if (queue.size > MAX_DOCUMENTS) {
        throw invalid(source, `it refers to more than ${MAX_DOCUMENTS} documents`);
      }
      let bytes: Buffer;
      if (isUrl(id)) {
        bytes = await this.#remote(id, options);
        specs.push({ url: id, digest: digestBytes(bytes) });
      } else bytes = await this.#local(id);
      const data = parse(id, bytes);
      try {
        const relocate = (reference: string): string => {
          const [target = "", fragment] = reference.split(/#(.*)/s);
          if (target === "") return reference;
          const found = resolveReference(target, id);
          queue.add(found);
          return `${nameOf(found)}${fragment === undefined ? "" : `#${fragment}`}`;
        };
        documents.set(id, rewriteReferences(data, relocate));
      } catch (error) {
        if (error instanceof RangeError) throw invalid(id, "it is nested too deeply");
        throw error;
      }
    }
    const described = documents.get(main);
    if (!isRecord(described) || !("openapi" in described || "swagger" in described)) {
      throw invalid(main, "it is not an OpenAPI description: `openapi` is missing");
    }
    return {
      specs,
      render: ({ validateRequests }) =>
        new Map(
          [...documents].map(([id, data]) => {
            const document = validateRequests ? data : withoutRequestChecks(data);
            return [nameOf(id), `${JSON.stringify(document, null, 2)}\n`];
          }),
        ),
    };
  }

  async #local(path: string): Promise<Buffer> {
    const absolute = join(this.#projectDir, path);
    try {
      const root = await canonicalPath(this.#projectDir);
      const inside = relative(root, await canonicalPath(absolute));
      if (inside.startsWith("..") || isAbsolute(inside)) {
        throw new LamError("LAM_E_PATH_ESCAPE", `${path} is a link out of the project`);
      }
      if ((await stat(absolute)).size > MAX_BYTES) throw invalid(path, "it is too large");
      return await readFile(absolute);
    } catch (error) {
      if (error instanceof LamError) throw error;
      throw new LamError("LAM_E_FILE_UNREADABLE", `the API description ${path} cannot be read`, {
        hint: "check the path, which is relative to lam.yaml",
        cause: error,
      });
    }
  }

  async #remote(url: string, { known, refresh, frozen }: LoadOptions): Promise<Buffer> {
    const locked = refresh ? undefined : known.find((spec) => spec.url === url);
    if (!locked && frozen) {
      throw new LamError("LAM_E_LOCK_MISMATCH", `${shown(url)} is not in lam.lock`);
    }
    if (locked) {
      const cached = await readFile(this.#cachePath(locked.digest)).catch(() => undefined);
      if (cached && digestBytes(cached) === locked.digest) return cached;
    }
    const bytes = await this.#gate.request(`download ${shown(url)}`, () => download(url));
    const digest = digestBytes(bytes);
    if (locked && digest !== locked.digest) {
      throw new LamError("LAM_E_DIGEST_MISMATCH", `${shown(url)} has changed since it was locked`, {
        hint: "review the change, then run lam update <instance> to accept it",
      });
    }
    await writeFileAtomic(this.#cachePath(digest), bytes);
    return bytes;
  }

  #cachePath(digest: string): string {
    const name = digest.slice("sha256:".length);
    return join(this.#projectDir, STATE_DIR, "cache", "specs", name);
  }
}

function invalid(id: string, reason: string): LamError {
  const name = isUrl(id) ? shown(id) : id;
  return new LamError(
    "LAM_E_SCHEMA_INVALID",
    `the API description ${name} cannot be used: ${reason}`,
  );
}

function checkedUrl(text: string, origin: string): string {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    throw invalid(origin, `it refers to ${shown(text)}, but only http and https are supported`);
  }
  if (url.username !== "" || url.password !== "") {
    // It would end up in lam.lock.
    throw invalid(origin.replace(/\/\/.*@/, "//"), "its address contains a user name or password");
  }
  url.hash = "";
  return url.href;
}

function projectPath(path: string, origin: string): string {
  const problem = relativePathProblem(path);
  if (problem) {
    throw new LamError("LAM_E_PATH_ESCAPE", `${origin}: path "${path}" ${problem}`, {
      hint: "use a path inside the project, such as ./api/openapi.yaml, or a URL",
    });
  }
  return posix.normalize(path);
}

/** Absolute URL or project path of what a document refers to. */
function resolveReference(target: string, base: string): string {
  if (isUrl(target)) return checkedUrl(target, base);
  if (isUrl(base)) return checkedUrl(new URL(target, base).href, base);
  let path = target;
  try {
    path = decodeURIComponent(target);
  } catch {
    // Then it is meant literally.
  }
  if (path.startsWith("/")) return projectPath(path, base);
  return projectPath(posix.join(posix.dirname(base), path), base);
}

function parse(id: string, bytes: Buffer): unknown {
  const text = bytes.toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    // YAML, or a mistake the YAML parser explains better.
  }
  try {
    const document = parseDocument(text, { logLevel: "silent", uniqueKeys: true });
    const [error] = document.errors;
    if (error) throw invalid(id, error.message.split("\n")[0]!);
    return clonePlain(document.toJS({ maxAliasCount: 1000 }));
  } catch (error) {
    if (error instanceof LamError) throw error;
    throw invalid(id, "it is neither JSON nor YAML");
  }
}

/** Copy a document, passing every reference to another document through `relocate`. */
function rewriteReferences(
  node: unknown,
  relocate: (reference: string) => string,
  parentKey?: string,
): unknown {
  if (Array.isArray(node)) return node.map((item) => rewriteReferences(item, relocate));
  if (!isRecord(node)) return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => {
      if (key === "$ref" && typeof value === "string") return [key, relocate(value)];
      if (key === "mapping" && parentKey === "discriminator" && isRecord(value)) {
        // Values are references or plain schema names.
        const mapping = Object.entries(value).map(([name, item]) => [
          name,
          typeof item === "string" && /[/#]|\.(json|ya?ml)$/.test(item) ? relocate(item) : item,
        ]);
        return [key, Object.fromEntries(mapping)];
      }
      return [key, rewriteReferences(value, relocate, key)];
    }),
  );
}

/** Prism always checks requests, so without that there must be nothing to check them against. */
function withoutRequestChecks(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutRequestChecks);
  if (!isRecord(node)) return node;
  const isOperation = (key: string, value: unknown): boolean =>
    METHODS.includes(key) && isRecord(value) && "responses" in value;
  const entries = Object.entries(node);
  const isPathItem = entries.some(([key, value]) => isOperation(key, value));
  const isRoot = "paths" in node && ("openapi" in node || "swagger" in node);
  return Object.fromEntries(
    entries
      .filter(([key]) => !(isPathItem && key === "parameters") && !(isRoot && key === "security"))
      .map(([key, value]) => {
        if (!isOperation(key, value)) return [key, withoutRequestChecks(value)];
        const operation = Object.entries(value as Record<string, unknown>).filter(
          ([field]) => !["parameters", "requestBody", "security"].includes(field),
        );
        return [key, withoutRequestChecks(Object.fromEntries(operation))];
      }),
  );
}

/** Only call this through the NetworkGate. */
function download(url: string, redirects = MAX_REDIRECTS): Promise<Buffer> {
  const failed = (reason: string, cause?: unknown): LamError =>
    new LamError("LAM_E_FETCH_FAILED", `cannot download ${shown(url)}: ${reason}`, { cause });
  return new Promise((resolve, reject) => {
    const get = url.startsWith("https:") ? httpsGet : httpGet;
    const options = {
      agent: false,
      headers: { accept: "application/json, application/yaml, */*" },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    };
    const call = get(url, options, (response) => {
      const { statusCode = 0, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location !== undefined) {
        response.resume();
        if (redirects === 0) return reject(failed("too many redirects"));
        try {
          const target = checkedUrl(new URL(headers.location, url).href, url);
          resolve(download(target, redirects - 1));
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
        if (size > MAX_BYTES) call.destroy(new Error("it is too large"));
        else chunks.push(chunk);
      });
      response.on("end", () => resolve(Buffer.concat(chunks)));
      response.on("error", (error) => reject(failed(error.message, error)));
    });
    call.on("error", (error) => reject(failed(error.message, error)));
  });
}
