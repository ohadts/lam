import { MASK } from "../plan/plan.js";
import { canonicalJson } from "../util/digest.js";
import { isRecord } from "../util/data.js";
import { LamError } from "../errors/lam-error.js";
import type { HttpMockAdmin, JournalEntry, RawRequest, RawStub } from "./admin.js";
import { parseContainer } from "./json-text.js";
import { Redactor } from "./redactor.js";

/** One way in which a request differs from the closest stub. */
export interface Difference {
  /** For example `method`, `query.page`, `header.X-Api-Key` or `body.$.amount`. */
  field: string;
  expected: string | null;
  /** Null when the request does not have the field. */
  actual: string | null;
}

export interface ReceivedRequest {
  at: string;
  method: string;
  url: string;
  status: number;
  matched: boolean;
  /** Name of the stub that answered. */
  stub: string | null;
  headers: Record<string, string>;
  body: string | null;
  /** The closest stub, for a request that matched none. */
  nearest: { stub: string; differences: Difference[] } | null;
}

/** The stub that answers everything else when `strict` is off. */
function isFallback({ metadata }: RawStub): boolean {
  return isRecord(metadata) && isRecord(metadata.lam) && metadata.lam.unmatched === true;
}

/** What a mock received, without secrets. The latest request comes first. */
export async function describeJournal(
  admin: HttpMockAdmin,
  patterns: readonly string[],
  { unmatched, sinceMs }: { unmatched: boolean; sinceMs?: number | undefined },
): Promise<ReceivedRequest[]> {
  const entries = (await admin.journal({ sinceMs }))
    .map((entry) => ({ ...entry, matched: entry.matched && !isFallback(entry.stub) }))
    .filter(({ matched }) => !unmatched || !matched);
  const redactor = new Redactor(patterns, MASK);
  const nearest = new Map<string, Promise<{ stub: RawStub; differences: Difference[] } | null>>();
  const found = await Promise.all(
    entries.map(async (entry) => {
      if (entry.matched) return null;
      const { method, url, headers, bodyAsBase64 } = entry.request;
      const key = canonicalJson([method, url, headers, bodyAsBase64]);
      if (!nearest.has(key)) nearest.set(key, compareWithNearest(admin, entry.request));
      return nearest.get(key)!;
    }),
  );
  const describe = () =>
    entries.map((entry, index) => describeEntry(entry, found[index]!, redactor));
  // The first pass learns the secrets, the second also hides their copies.
  describe();
  return describe();
}

function describeEntry(
  { request, matched, status, stub }: JournalEntry,
  nearest: { stub: RawStub; differences: Difference[] } | null,
  redactor: Redactor,
): ReceivedRequest {
  const { method, url, loggedDate } = request;
  const headers = Object.entries(request.headers).map(([name, value]): [string, string] => [
    name,
    redactor.named(name, [value].flat().join(", ")),
  ]);
  return {
    at: new Date(loggedDate).toISOString(),
    method,
    url: redactor.url(url),
    status,
    matched,
    stub: matched ? redactor.text(stubName(stub)) : null,
    headers: Object.fromEntries(headers),
    body: describeBody(request, redactor),
    nearest: nearest && {
      stub: redactor.text(stubName(nearest.stub)),
      differences: nearest.differences.map((item) => hideDifference(item, redactor)),
    },
  };
}

function headerOf({ headers }: RawRequest, wanted: string): string | null {
  const found = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === wanted.toLowerCase(),
  );
  return found ? [found[1]].flat().join(", ") : null;
}

function describeBody(request: RawRequest, redactor: Redactor): string | null {
  const bytes = Buffer.from(request.bodyAsBase64, "base64");
  if (bytes.length === 0) return null;
  const text = bytes.toString("utf8");
  if (bytes.includes(0) || !Buffer.from(text, "utf8").equals(bytes)) {
    return `(${bytes.length} bytes of binary data)`;
  }
  try {
    return redactor.body(text, headerOf(request, "content-type") ?? "");
  } catch (error) {
    if (!(error instanceof LamError)) throw error;
    return `(${bytes.length} bytes, not shown: ${error.message})`;
  }
}

function hideDifference({ field, expected, actual }: Difference, redactor: Redactor): Difference {
  const [place = "", ...rest] = field.split(".");
  const names = place === "body" ? rest : [rest.join(".")];
  const kind = place === "query" ? "query" : "field";
  const sensitive = names.some((name) => name !== "" && redactor.isSensitive(name, kind));
  const hide = (value: string | null): string | null => {
    if (value === null) return null;
    if (place === "url") return redactor.url(value);
    if (sensitive) return redactor.named("password", value);
    if (parseContainer(value)) return redactor.json(value);
    return place === "body" && value.includes("=") ? redactor.form(value) : redactor.text(value);
  };
  return { field: redactor.text(field), expected: hide(expected), actual: hide(actual) };
}

function stubName({ name, request }: RawStub): string {
  if (typeof name === "string" && name !== "") return name;
  const { method = "ANY", ...rest } = isRecord(request) ? request : {};
  const url = URL_MATCHERS.map((key) => rest[key]).find((value) => value !== undefined);
  return `${String(method)} ${typeof url === "string" ? url : "any address"}`;
}

const URL_MATCHERS = ["url", "urlPath", "urlPattern", "urlPathPattern", "urlPathTemplate"];

async function compareWithNearest(admin: HttpMockAdmin, request: RawRequest) {
  const stub = (await admin.nearest(request)).find((item) => !isFallback(item));
  if (!stub) return null;
  return { stub, differences: await differencesTo(admin, request, stub) };
}

/** Every predicate of a stub that a request does not satisfy. WireMock is asked about each one. */
async function differencesTo(
  admin: HttpMockAdmin,
  request: RawRequest,
  stub: RawStub,
): Promise<Difference[]> {
  const wanted = isRecord(stub.request) ? stub.request : {};
  const found: Difference[] = [];
  const { method = "ANY" } = wanted;
  if (method !== "ANY" && method !== request.method) {
    found.push({ field: "method", expected: String(method), actual: request.method });
  }
  const query = new URLSearchParams(request.url.split(/\?(.*)/s)[1] ?? "");
  const form = new URLSearchParams(request.body);
  const cookies = new Map(
    (headerOf(request, "cookie") ?? "")
      .split(/;\s*/)
      .map((pair): [string, string] => [pair.split("=")[0]!, pair.split("=").slice(1).join("=")]),
  );
  const listed = (values: string[]): string | null =>
    values.length === 0 ? null : values.join(", ");
  const named: [string, string, (name: string) => string | null][] = [
    ["queryParameters", "query", (name) => listed(query.getAll(name))],
    ["headers", "header", (name) => headerOf(request, name)],
    ["cookies", "cookie", (name) => cookies.get(name) ?? null],
    ["formParameters", "form", (name) => listed(form.getAll(name))],
  ];
  for (const [key, value] of Object.entries(wanted)) {
    if (key === "method") continue;
    const group = named.find(([field]) => field === key);
    if (URL_MATCHERS.includes(key)) {
      if (await admin.satisfies(request, { [key]: value })) continue;
      // Parameters are compared one by one.
      const actual =
        key === "url" || key === "urlPattern" ? request.url : request.url.split("?")[0]!;
      found.push({ field: "url", expected: String(value), actual });
    } else if (group && isRecord(value)) {
      const [, place, actual] = group;
      for (const [name, pattern] of Object.entries(value)) {
        if (await admin.satisfies(request, { [key]: { [name]: pattern } })) continue;
        const expected = describePattern(pattern);
        found.push({ field: `${place}.${name}`, expected, actual: actual(name) });
      }
    } else if (key === "bodyPatterns" && Array.isArray(value)) {
      for (const pattern of value as unknown[]) {
        if (await admin.satisfies(request, { bodyPatterns: [pattern] })) continue;
        found.push(...bodyDifferences(pattern, request));
      }
    } else if (!(await admin.satisfies(request, { [key]: value }))) {
      found.push({ field: key, expected: canonicalJson(value), actual: null });
    }
  }
  return found;
}

function describePattern(pattern: unknown): string {
  if (!isRecord(pattern)) return canonicalJson(pattern);
  const [operator, ...others] = Object.entries(pattern);
  if (!operator || others.length > 0) return canonicalJson(pattern);
  const [name, value] = operator;
  if (name === "matches" && value === "(?s).*") return "any value";
  if (name === "absent") return "no value";
  const text = typeof value === "string" ? value : canonicalJson(value);
  return name === "equalTo" ? text : `${name} ${text}`;
}

function bodyDifferences(pattern: unknown, request: RawRequest): Difference[] {
  const text = request.body === "" ? null : request.body;
  if (isRecord(pattern) && pattern.equalToJson !== undefined) {
    const { equalToJson, ignoreExtraElements, ignoreArrayOrder } = pattern;
    const expected =
      typeof equalToJson === "string" ? parseContainer(equalToJson) : (equalToJson as object);
    const actual = text === null ? undefined : parseContainer(text);
    if (expected && actual) {
      const found: Difference[] = [];
      const ignore = { extra: ignoreExtraElements === true, order: ignoreArrayOrder === true };
      compareJson("body.$", expected, actual, ignore, found);
      if (found.length > 0) return found;
    }
  }
  return [{ field: "body", expected: describePattern(pattern), actual: text }];
}

const jsonText = (value: unknown): string | null =>
  value === undefined ? null : typeof value === "string" ? value : canonicalJson(value);

function compareJson(
  field: string,
  expected: unknown,
  actual: unknown,
  ignore: { extra: boolean; order: boolean },
  found: Difference[],
): void {
  const placeholder = typeof expected === "string" && /^\$\{json-unit\./.test(expected);
  if (placeholder) {
    const kind = /any-(string|number|boolean)/.exec(expected)?.[1];
    if (actual !== undefined && (kind === undefined || typeof actual === kind)) return;
    found.push({ field, expected: `any ${kind ?? "value"}`, actual: jsonText(actual) });
    return;
  }
  if (isRecord(expected) && isRecord(actual)) {
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if (!Object.hasOwn(expected, key) && ignore.extra) continue;
      const [a, b] = [expected, actual].map((item) =>
        Object.hasOwn(item, key) ? item[key] : undefined,
      );
      compareJson(`${field}.${key}`, a, b, ignore, found);
    }
    return;
  }
  if (Array.isArray(expected) && Array.isArray(actual) && !ignore.order) {
    for (let index = 0; index < Math.max(expected.length, actual.length); index++) {
      compareJson(`${field}[${index}]`, expected[index], actual[index], ignore, found);
    }
    return;
  }
  if (expected !== undefined && actual !== undefined) {
    if (canonicalJson(expected) === canonicalJson(actual)) return;
  }
  found.push({ field, expected: jsonText(expected), actual: jsonText(actual) });
}
