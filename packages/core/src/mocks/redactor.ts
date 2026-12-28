import { LamError } from "../errors/lam-error.js";
import { isRecord } from "../util/data.js";
import { type JsonNode, editJson, parseContainer } from "./json-text.js";

/** Stands for a secret in recorded responses. No template engine interprets it (specs/06 §6). */
export const REDACTED = "__LAM_REDACTED__";

/** Names of headers, parameters and fields whose values are never published. */
const SENSITIVE = [
  "authorization",
  "cookie",
  "api[-_ ]?key",
  "token",
  "secret(?!ar)",
  "passw(or)?d",
  "passphrase",
  "credential",
  "private[-_]?key",
  "session[-_]?(id|key)",
  "signature",
  "bearer",
  "card[-_]?number",
  "(^|[-_])(auth|jwt|pwd|sid|sig|pin|otp|cvv|cvc|ssn)$",
];
/** Names that only look like it, such as the usage counters of language models. */
const HARMLESS =
  /((max|min|total|prompt|completion|input|output|cached|reasoning)[-_]?tokens?|tokens?[-_]?(type|count|limit|usage|used|remaining|details))$/i;
/** Some services take their key in a query parameter with this name. In a body it is common. */
const SENSITIVE_QUERY = /^key$/i;

const SCHEME = /\b([Bb]earer|[Bb]asic)(\s+)(?=\S*(?:[0-9=]|[a-z][A-Z]))([A-Za-z0-9._~+/-]{6,}=*)/g;
const JWT = /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]*/g;
const USER_INFO = /(\/\/)([^\s/:@"'<>]*:[^\s/@"'<>]+)(@)/g;
const ASSIGNMENT = /(["']?)([\w.-]{2,64})\1(\s*[=:]\s*)(["']?)([^\s"'&;,<>]+)/g;

/** Shorter secrets are only recognized as a whole value, because they occur in other text. */
const MIN_PART = 6;
const MIN_WHOLE = 4;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function decoded(text: string): string {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    return text;
  }
}

/**
 * Finds and replaces secrets in HTTP messages. It remembers every secret it has replaced, so that
 * a second pass over the same messages also finds the copies in unexpected places.
 */
export class Redactor {
  readonly marker: string;
  readonly #names: RegExp;
  readonly #custom: RegExp | undefined;
  readonly #secrets = new Set<string>();
  #parts: RegExp | undefined;

  /** `patterns` are case-insensitive expressions for more names, from `mockRecord.redact`. */
  constructor(patterns: readonly string[], marker = REDACTED) {
    this.marker = marker;
    this.#names = new RegExp(SENSITIVE.join("|"), "i");
    this.#custom =
      patterns.length > 0
        ? new RegExp(patterns.map((pattern) => `(?:${pattern})`).join("|"), "i")
        : undefined;
  }

  isSensitive(name: string, place: "field" | "query" = "field"): boolean {
    if (this.#custom?.test(name)) return true;
    if (place === "query" && SENSITIVE_QUERY.test(name)) return true;
    return this.#names.test(name) && !HARMLESS.test(name);
  }

  /** Remember a secret, and the forms in which it may occur elsewhere. */
  learn(value: string): void {
    if (value === this.marker || value.includes(REDACTED)) return;
    const [, scheme, , credentials] = new RegExp(SCHEME.source).exec(value) ?? [];
    const basic =
      scheme?.toLowerCase() === "basic" && credentials !== undefined
        ? Buffer.from(credentials, "base64").toString("utf8")
        : undefined;
    const password = basic?.includes(":") ? basic.slice(basic.indexOf(":") + 1) : undefined;
    for (const text of [value, credentials, basic, password, decoded(value)]) {
      if (text === undefined || text.length < MIN_WHOLE || /^(true|false|null)$/.test(text)) {
        continue;
      }
      for (const form of [text, encodeURIComponent(text), JSON.stringify(text).slice(1, -1)]) {
        this.#secrets.add(form);
      }
    }
    this.#parts = undefined;
  }

  /** Whether a known secret occurs in text that must not contain any. */
  leaks(text: string): boolean {
    return this.#secretParts()?.test(text) ?? false;
  }

  #secretParts(): RegExp | undefined {
    if (!this.#parts) {
      const parts = [...this.#secrets].filter((secret) => secret.length >= MIN_PART);
      if (parts.length === 0) return undefined;
      parts.sort((a, b) => b.length - a.length);
      this.#parts = new RegExp(parts.map(escapeRegex).join("|"));
    }
    return this.#parts;
  }

  /** Hide what looks like a credential in free text, and every secret known so far. */
  text(text: string): string {
    if (this.#secrets.has(text)) return this.marker;
    const { marker } = this;
    const hide = (secret: string): string => {
      this.learn(secret);
      return marker;
    };
    const result = text
      .replace(JWT, hide)
      .replace(
        SCHEME,
        (_, scheme: string, space: string, value: string) => `${scheme}${space}${hide(value)}`,
      )
      .replace(
        USER_INFO,
        (_, start: string, value: string, end: string) => `${start}${hide(value)}${end}`,
      )
      .replace(
        ASSIGNMENT,
        (match, quote: string, name: string, between: string, open: string, value: string) =>
          this.isSensitive(name) && !value.includes(marker) && !/^(bearer|basic)$/i.test(value)
            ? `${quote}${name}${quote}${between}${open}${hide(value)}`
            : match,
      );
    const parts = this.#secretParts();
    return parts ? result.replace(new RegExp(parts.source, "g"), marker) : result;
  }

  /** Header or query value, which is hidden completely when its name says so. */
  named(name: string, value: string, place: "field" | "query" = "field"): string {
    if (!this.isSensitive(name, place)) return this.text(value);
    this.learn(value);
    return this.marker;
  }

  /** JSON text without secrets. Values that are not text keep their type. */
  json(text: string): string {
    return editJson(text, (node) => {
      if (this.#isSensitiveNode(node)) return this.#hidden(node);
      if (node.kind !== "string") return undefined;
      const value = node.value as string;
      const cleaned = parseContainer(value) ? this.json(value) : this.text(value);
      return cleaned === value ? undefined : JSON.stringify(cleaned);
    });
  }

  #hidden({ kind, value }: JsonNode): string | undefined {
    // Everything inside is visited in turn, and is sensitive because of where it is.
    if (kind === "object" || kind === "array" || kind === "null") return undefined;
    if (kind === "boolean") return "false";
    this.learn(String(value));
    return kind === "number" ? "0" : JSON.stringify(this.marker);
  }

  /** The same for text that requests are compared with. Hidden values become `anything`. */
  jsonPattern(text: string, anything: string): string {
    return editJson(text, (node) => {
      if (this.#isSensitiveNode(node)) {
        if (typeof node.value === "string") this.learn(node.value);
        return JSON.stringify(anything);
      }
      if (node.kind !== "string") return undefined;
      const value = node.value as string;
      const cleaned = parseContainer(value) ? this.json(value) : this.text(value);
      return cleaned === value ? undefined : JSON.stringify(anything);
    });
  }

  #isSensitiveNode({ path, parent }: JsonNode): boolean {
    if (path.some((key) => typeof key === "string" && this.isSensitive(key))) return true;
    // { "name": "password", "value": "…" }
    if (path.at(-1) !== "value" || !isRecord(parent)) return false;
    return ["name", "key", "field"].some((key) => {
      const name = parent[key];
      return typeof name === "string" && this.isSensitive(name);
    });
  }

  /** `a=1&token=…`, as in queries and submitted forms. */
  form(text: string, place: "field" | "query" = "field"): string {
    return text
      .split("&")
      .map((pair) => {
        const at = pair.indexOf("=");
        if (at < 0) return pair;
        const value = decoded(pair.slice(at + 1));
        const cleaned = this.named(decoded(pair.slice(0, at)), value, place);
        if (cleaned === value) return pair;
        const written = cleaned === this.marker ? cleaned : encodeURIComponent(cleaned);
        return `${pair.slice(0, at)}=${written}`;
      })
      .join("&");
  }

  /** Path and query of a request. */
  url(url: string): string {
    const at = url.indexOf("?");
    if (at < 0) return this.text(url);
    return `${this.text(url.slice(0, at))}?${this.form(url.slice(at + 1), "query")}`;
  }

  /** A body as text. Throws when its format does not allow finding the secrets in it. */
  body(text: string, contentType: string): string {
    if (text === "") return text;
    const type = contentType.split(";")[0]!.trim().toLowerCase();
    if (parseContainer(text)) return this.json(text);
    if (/[/+]json$/.test(type)) {
      if (/^\s*("|-?\d|true|false|null)/.test(text)) return this.text(text);
      throw unsafe("the body is declared as JSON, but is not valid");
    }
    if (/(event-stream|ndjson|jsonl|json-seq)$/.test(type)) return this.#lines(text);
    if (type === "application/x-www-form-urlencoded") return this.form(text);
    if (/[/+](xml|html)$/.test(type) || /^\s*<[?!a-z]/i.test(text)) return this.#markup(text);
    if (/(csv|yaml|toml|tab-separated-values)$/.test(type)) {
      const name = [...text.matchAll(/[\w.-]{2,64}/g)].find(([word]) => this.isSensitive(word));
      if (name) throw unsafe(`the body has a field ${name[0]} in a format lamctl cannot change`);
      return this.text(text);
    }
    if (type === "" || /^text\/|javascript$|graphql$/.test(type)) return this.text(text);
    throw unsafe(`lamctl cannot look for secrets in ${type}`);
  }

  #lines(text: string): string {
    return text
      .split("\n")
      .map((line) => {
        const [, prefix = "", rest = ""] = /^(\w+:\s*)?(.*)$/s.exec(line) ?? [];
        return parseContainer(rest) ? prefix + this.json(rest) : this.text(line);
      })
      .join("\n");
  }

  /** Markup is only accepted without sensitive names, because its structure is not parsed. */
  #markup(text: string): string {
    const names = [
      ...text.matchAll(/<\/?(?:[\w.-]+:)?([\w.-]+)/g),
      ...text.matchAll(/([\w.-]+)\s*=\s*["']/g),
      ...text.matchAll(/\b(?:name|id|key)\s*=\s*["']([^"']+)["']/gi),
    ].map(([, name]) => name!);
    const sensitive = names.find((name) => this.isSensitive(name));
    if (sensitive !== undefined) {
      throw unsafe(`the body has a field ${sensitive} in a format lamctl cannot change`);
    }
    return this.text(text);
  }
}

export function unsafe(reason: string): LamError {
  return new LamError("LAM_E_RECORDING_UNSAFE", reason);
}
