import { LamError } from "../errors/lam-error.js";
import { isRecord } from "../util/data.js";
import { digestData } from "../util/digest.js";
import { parseContainer } from "./json-text.js";
import { Redactor, unsafe } from "./redactor.js";

/** Request headers that are compared on replay. WireMock ignores all others. */
export const CAPTURED_HEADERS = ["Authorization", "X-Api-Key"];

/** Response headers that differ every time or belong to one connection (specs/06 §6). */
const VOLATILE = [
  "date",
  "age",
  "set-cookie",
  "set-cookie2",
  "x-request-id",
  "request-id",
  "x-amzn-requestid",
  "x-amzn-trace-id",
  "x-amz-request-id",
  "x-amz-id-2",
  "x-trace-id",
  "traceparent",
  "tracestate",
  "cf-ray",
  "server-timing",
  "x-response-time",
  "x-runtime",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "trailer",
  "content-length",
  // WireMock stores what it unpacked.
  "content-encoding",
];

/** Matches any value, but not a missing one. */
const PRESENT = { matches: "(?s).*" };
/** The same inside a JSON document. */
const ANY_JSON = "${json-unit.ignore}";
/** Longer bodies get their own file, so that mappings stay readable. */
const MAX_INLINE = 2048;
/** Hand-written stubs have priority 5 and win. WireMock takes the lowest number first. */
const BASE_PRIORITY = 100;

const EXTENSIONS: readonly [RegExp, string][] = [
  [/[/+]json$/, "json"],
  [/[/+]xml$/, "xml"],
  [/\/html$/, "html"],
  [/\/csv$/, "csv"],
  [/javascript$/, "js"],
  [/^image\/jpeg$/, "jpg"],
  [/^(image|audio|video|font)\/[a-z0-9]+$/, ""],
];

/** What `lam.yaml` says about recording. */
export interface RecordingRules {
  stripHeaders: readonly string[];
  redact: readonly string[];
  captureHeaders: readonly string[];
}

/** A stub as files: the mapping, and its body when that is separate. */
export interface Fixture {
  /** Name without extension, for example `get-v1-customers-3f2a81c0d4e5`. */
  name: string;
  /** For messages, such as `GET /v1/customers`. */
  title: string;
  mapping: string;
  body?: { file: string; content: Buffer };
}

type Json = Record<string, unknown>;

/**
 * Turn the stubs WireMock recorded into fixtures that can be committed. Throws
 * `LAM_E_RECORDING_UNSAFE` when a secret might remain. Nothing is written here.
 *
 * `raw` has the last request first, as WireMock returns it.
 */
export function sanitizeRecording(
  raw: readonly Json[],
  rules: RecordingRules,
): { fixtures: Fixture[]; warnings: string[] } {
  const redactor = new Redactor(rules.redact);
  const sanitize = (): (Stub & { position: number })[] =>
    raw.map((stub, index) => ({
      ...sanitizeStub(stub, redactor, rules),
      position: raw.length - index,
    }));
  // The first pass learns the secrets; the second also finds copies of them in earlier stubs.
  sanitize();
  const stubs = sanitize();

  const kept = new Map<string, (typeof stubs)[number]>();
  const warnings: string[] = [];
  for (const stub of stubs) {
    const same = kept.get(stub.name);
    if (!same) {
      kept.set(stub.name, stub);
      continue;
    }
    warnings.push(
      `the recorded requests ${stub.position} and ${same.position} (both ${stub.title}) cannot be told apart without their secrets; only the answer to request ${same.position} is kept`,
    );
  }
  const fixtures = [...kept.values()]
    .map((stub) => toFixture(stub, redactor))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return { fixtures, warnings };
}

interface Stub {
  name: string;
  title: string;
  request: Json;
  priority: number;
  response: { status: unknown; headers: Json; contentType: string; body: Buffer };
}

function sanitizeStub(stub: Json, redactor: Redactor, rules: RecordingRules): Stub {
  const { request, response } = stub;
  if (!isRecord(request) || !isRecord(response))
    throw unsafe("WireMock returned an unknown format");
  const method = String(request.method);
  const written = request.urlPath ?? request.url;
  if (typeof written !== "string") throw unsafe("WireMock returned a request without a path");
  const [path = "", query] = written.split(/\?(.*)/s);
  const title = `${method} ${path}`;
  try {
    if (redactor.text(path) !== path) throw unsafe("its path contains a secret");
    const { matcher, predicates } = sanitizeRequest(request, path, query, redactor, rules);
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60);
    return {
      name: `${slug}-${digestData(matcher).slice(7, 19)}`,
      title,
      request: matcher,
      // The stub that requires more goes first, whatever order the files are loaded in.
      priority: Math.max(10, BASE_PRIORITY - predicates),
      response: sanitizeResponse(response, redactor, rules),
    };
  } catch (error) {
    if (!(error instanceof LamError) || error.code !== "LAM_E_RECORDING_UNSAFE") throw error;
    // The path itself may be the problem.
    const safeTitle = redactor.text(title);
    throw new LamError(error.code, `${safeTitle} cannot be published: ${error.message}`, {
      hint: error.hint,
    });
  }
}

function sanitizeRequest(
  request: Json,
  path: string,
  query: string | undefined,
  redactor: Redactor,
  { captureHeaders }: RecordingRules,
): { matcher: Json; predicates: number } {
  const known = new Set(["method", "url", "urlPath", "headers", "queryParameters", "bodyPatterns"]);
  const unknown = Object.keys(request).find((key) => !known.has(key));
  if (unknown !== undefined) throw unsafe(`lamctl does not know the matcher ${unknown}`);

  const parameters = new Map<string, string[]>();
  for (const [name, value] of query === undefined ? [] : new URLSearchParams(query)) {
    parameters.set(name, [...(parameters.get(name) ?? []), value]);
  }
  const given = isRecord(request.queryParameters) ? request.queryParameters : {};
  for (const [name, pattern] of Object.entries(given)) parameters.set(name, valuesOf(pattern));

  const wanted = [...CAPTURED_HEADERS, ...captureHeaders].map((name) => name.toLowerCase());
  const headers: [string, string[]][] = [];
  let contentType = "";
  for (const [name, pattern] of Object.entries(isRecord(request.headers) ? request.headers : {})) {
    const values = valuesOf(pattern);
    if (name.toLowerCase() === "content-type") contentType = values[0] ?? "";
    if (wanted.includes(name.toLowerCase())) headers.push([name, values]);
  }

  const queryMatchers = matchers([...parameters], redactor, "query");
  const headerMatchers = matchers(headers, redactor, "field");
  const body = sanitizeRequestBody(request.bodyPatterns, contentType, redactor);
  return {
    matcher: {
      method: request.method,
      // Without parameters the whole address is compared, so that none may be added.
      ...(parameters.size === 0 ? { url: path } : { urlPath: path }),
      ...(queryMatchers ? { queryParameters: queryMatchers } : {}),
      ...(headerMatchers ? { headers: headerMatchers } : {}),
      ...body,
    },
    predicates: parameters.size + headers.length,
  };
}

/** The recorded values of a header or parameter. */
function valuesOf(pattern: unknown): string[] {
  if (isRecord(pattern)) {
    if (typeof pattern.equalTo === "string") return [pattern.equalTo];
    if (Array.isArray(pattern.hasExactly)) return pattern.hasExactly.flatMap(valuesOf);
  }
  throw unsafe("WireMock returned an unknown matcher");
}

function matchers(
  entries: readonly [string, string[]][],
  redactor: Redactor,
  place: "field" | "query",
): Json | undefined {
  if (entries.length === 0) return undefined;
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(
    sorted.map(([name, values]) => {
      const patterns = values.map((value) =>
        redactor.named(name, value, place) === value ? { equalTo: value } : PRESENT,
      );
      return [name, patterns.length === 1 ? patterns[0] : { hasExactly: patterns }];
    }),
  );
}

function sanitizeRequestBody(patterns: unknown, contentType: string, redactor: Redactor): Json {
  if (patterns === undefined) return {};
  const [pattern, ...others] = Array.isArray(patterns) ? (patterns as unknown[]) : [];
  if (!isRecord(pattern) || others.length > 0) throw unsafe("WireMock returned an unknown matcher");
  const text = pattern.equalTo ?? pattern.equalToJson ?? pattern.equalToXml;
  if (typeof text !== "string") {
    const type = contentType.split(";")[0] || "binary data";
    throw unsafe(`requests with ${type} cannot be compared without publishing them`);
  }
  if (parseContainer(text)) {
    const expected = redactor.jsonPattern(text, ANY_JSON);
    // Stricter than what WireMock records: another order or field is another request.
    const strict = { ignoreArrayOrder: false, ignoreExtraElements: false };
    return { bodyPatterns: [{ equalToJson: expected, ...strict }] };
  }
  const cleaned = redactor.body(text, contentType);
  if (cleaned === text) {
    return {
      bodyPatterns: [pattern.equalToXml === undefined ? { equalTo: text } : { equalToXml: text }],
    };
  }
  if (!contentType.startsWith("application/x-www-form-urlencoded")) {
    throw unsafe("its body contains a secret in a format lamctl cannot change");
  }
  const fields = new Map<string, string[]>();
  for (const [name, value] of new URLSearchParams(text)) {
    fields.set(name, [...(fields.get(name) ?? []), value]);
  }
  return { formParameters: matchers([...fields], redactor, "field") };
}

function sanitizeResponse(
  response: Json,
  redactor: Redactor,
  { stripHeaders }: RecordingRules,
): Stub["response"] {
  const dropped = new Set([...VOLATILE, ...stripHeaders.map((name) => name.toLowerCase())]);
  const recorded = Object.entries(isRecord(response.headers) ? response.headers : {});
  const listed = (value: unknown): string[] =>
    (Array.isArray(value) ? (value as unknown[]) : [value]).map(String);
  const headers = recorded
    .filter(([name, value]) => {
      const kept = !dropped.has(name.toLowerCase());
      // Not published, but a copy of it may be somewhere else.
      if (!kept && redactor.isSensitive(name)) learnCookies(listed(value), redactor);
      return kept;
    })
    .sort(([a], [b]) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
    .map(([name, value]): [string, string | string[]] => {
      const values = listed(value).map((item) => redactor.named(name, item));
      return [name, values.length === 1 ? values[0]! : values];
    });
  const [contentType = ""] = recorded
    .filter(([name]) => name.toLowerCase() === "content-type")
    .flatMap(([, value]) => listed(value));
  return {
    status: response.status,
    headers: Object.fromEntries(headers),
    contentType,
    body: sanitizeResponseBody(response, contentType, redactor),
  };
}

function learnCookies(values: readonly string[], redactor: Redactor): void {
  for (const value of values) {
    const [, content] = /^[^=;]+=([^;]*)/.exec(value) ?? [];
    if (content !== undefined && content.length >= 8) redactor.learn(content);
  }
}

function sanitizeResponseBody(response: Json, contentType: string, redactor: Redactor): Buffer {
  const { body, base64Body, jsonBody, bodyFileName } = response;
  if (jsonBody !== undefined || bodyFileName !== undefined) {
    throw unsafe("WireMock returned an unknown format");
  }
  if (typeof base64Body === "string") {
    const bytes = Buffer.from(base64Body, "base64");
    // Pictures, sound and fonts have no fields that could hold a credential.
    if (/^(image\/(?!svg)|audio\/|video\/|font\/)/i.test(contentType)) {
      if (redactor.leaks(bytes.toString("latin1"))) throw unsafe("its body contains a secret");
      return bytes;
    }
    const text = bytes.toString("utf8");
    const isText = !bytes.includes(0) && Buffer.from(text, "utf8").equals(bytes);
    if (!isText) {
      const type = contentType.split(";")[0] || "binary data";
      throw unsafe(`lamctl cannot look for secrets in ${type}`);
    }
    return Buffer.from(redactor.body(text, contentType), "utf8");
  }
  if (typeof body !== "string") return Buffer.alloc(0);
  const [, charset = "utf-8"] = /charset\s*=\s*"?([\w-]+)/i.exec(contentType) ?? [];
  // WireMock always answers in UTF-8, so other characters would arrive damaged.
  if (!/^(utf-?8|us-ascii)$/i.test(charset) && /[^\0-\x7f]/.test(body)) {
    throw unsafe(`its body uses the character set ${charset}`);
  }
  return Buffer.from(redactor.body(body, contentType), "utf8");
}

function toFixture(stub: Stub, redactor: Redactor): Fixture {
  const { name, title, request, priority, response } = stub;
  const { status, headers, contentType, body } = response;
  const text = body.toString("utf8");
  const isText = Buffer.from(text, "utf8").equals(body);
  // Templates in a recorded body are data. WireMock can only be told so for files.
  const separate = !isText || body.length > MAX_INLINE || text.includes("{{");
  const file = `${name}.${extensionOf(contentType, isText)}`;
  const id = digestData(name).slice(7);
  const mapping = `${JSON.stringify(
    {
      id: [8, 12, 16, 20, 32]
        .map((end, index, all) => id.slice(all[index - 1] ?? 0, end))
        .join("-"),
      name: title,
      priority,
      request,
      response: {
        status,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(separate
          ? {
              bodyFileName: file,
              transformerParameters: { disableBodyFileTemplating: true },
            }
          : body.length > 0
            ? { body: text }
            : {}),
      },
      metadata: { lam: { recorded: true } },
    },
    null,
    2,
  )}\n`;
  // The last line of defence, against secrets in places nobody thought of.
  if (redactor.leaks(mapping) || redactor.leaks(isText ? text : body.toString("latin1"))) {
    const reason = "a secret would remain in the recorded files";
    throw unsafe(`${redactor.text(title)} cannot be published: ${reason}`);
  }
  return { name, title, mapping, ...(separate ? { body: { file, content: body } } : {}) };
}

function extensionOf(contentType: string, isText: boolean): string {
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  const found = EXTENSIONS.find(([pattern]) => pattern.test(type));
  if (!found) return isText ? "txt" : "bin";
  return found[1] || type.slice(type.indexOf("/") + 1);
}
