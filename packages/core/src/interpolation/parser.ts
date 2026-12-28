import { LamError } from "../errors/lam-error.js";

export type PathSegment = string | number;
export type Literal = string | number | boolean | null;

export type Operand = { type: "path"; path: PathSegment[] } | { type: "literal"; value: Literal };

export interface FilterCall {
  name: string;
  args: Literal[];
}

/** One `${…}`: alternatives tried in order (`??`), then filters applied to the result. */
export interface Expression {
  source: string;
  alternatives: Operand[];
  filters: FilterCall[];
}

export type TemplatePart = string | Expression;

type Token =
  | { type: "ident" | "punct"; text: string; at: number }
  | { type: "string"; text: string; at: number }
  | { type: "number"; text: string; value: number; at: number }
  | { type: "end"; text: string; at: number };

const TOKEN =
  /\s*(?:([a-zA-Z_][a-zA-Z0-9_-]*)|(-?\d+(?:\.\d+)?)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\?\?|[.[\]|(),}]))/y;

function syntaxError(text: string, at: number, reason: string): never {
  const start = Math.max(0, at - 20);
  const excerpt = `${start > 0 ? "…" : ""}${text.slice(start, at + 20)}`.replace(/\s+/g, " ");
  throw new LamError("LAM_E_INTERPOLATION_SYNTAX", `${reason} near "${excerpt}"`, {
    details: { offset: at },
  });
}

const KEYWORDS: ReadonlyMap<string, Literal> = new Map<string, Literal>([
  ["true", true],
  ["false", false],
  ["null", null],
]);

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

function unquote(text: string): string {
  return text.slice(1, -1).replace(/\\(.)/gs, (_, char: string) => ESCAPES[char] ?? char);
}

/** Recursive-descent parser for the inside of one `${…}`. */
class ExpressionParser {
  readonly #text: string;
  #position: number;
  #token: Token;

  constructor(text: string, start: number) {
    this.#text = text;
    this.#position = start;
    this.#token = this.#read();
  }

  /** Parse up to and including the closing brace. */
  parse(): { alternatives: Operand[]; filters: FilterCall[]; end: number } {
    const alternatives = [this.#operand()];
    while (this.#accept("??")) alternatives.push(this.#operand());
    const filters: FilterCall[] = [];
    while (this.#accept("|")) filters.push(this.#filter());
    // Do not read past the brace: what follows is ordinary text.
    if (!this.#at("}")) this.#fail(`expected "}"`);
    return { alternatives, filters, end: this.#token.at + 1 };
  }

  #read(): Token {
    TOKEN.lastIndex = this.#position;
    const match = TOKEN.exec(this.#text);
    if (!match) {
      const rest = this.#text.slice(this.#position);
      const at = this.#position + (rest.length - rest.trimStart().length);
      if (rest.trim() === "") return { type: "end", text: "", at };
      return syntaxError(this.#text, at, `unexpected character "${this.#text[at]}"`);
    }
    this.#position = TOKEN.lastIndex;
    const [, ident, number, string, punct] = match;
    const text = ident ?? number ?? string ?? punct!;
    const at = TOKEN.lastIndex - text.length;
    if (number !== undefined) return { type: "number", text, value: Number(number), at };
    if (string !== undefined) return { type: "string", text: unquote(string), at };
    return { type: ident === undefined ? "punct" : "ident", text, at };
  }

  /** Read through a method, so TypeScript does not assume the token is still the same. */
  #peek(): Token {
    return this.#token;
  }

  #at(punct: string): boolean {
    return this.#token.type === "punct" && this.#token.text === punct;
  }

  #next(): Token {
    const token = this.#token;
    this.#token = this.#read();
    return token;
  }

  #accept(punct: string): boolean {
    if (!this.#at(punct)) return false;
    this.#next();
    return true;
  }

  #expect(punct: string): void {
    if (!this.#accept(punct)) this.#fail(`expected "${punct}"`);
  }

  #fail(reason: string): never {
    const message = this.#token.type === "end" ? "missing closing }" : reason;
    return syntaxError(this.#text, this.#token.at, message);
  }

  #literal(): { value: Literal } | undefined {
    const token = this.#token;
    let value: Literal;
    if (token.type === "string") value = token.text;
    else if (token.type === "number") value = token.value;
    else if (token.type === "ident" && KEYWORDS.has(token.text)) value = KEYWORDS.get(token.text)!;
    else return undefined;
    this.#next();
    return { value };
  }

  #operand(): Operand {
    const literal = this.#literal();
    if (literal) return { type: "literal", value: literal.value };
    if (this.#token.type !== "ident") this.#fail("expected a path or a value");
    const path: PathSegment[] = [this.#next().text];
    for (;;) {
      if (this.#accept(".")) {
        if (this.#token.type !== "ident") this.#fail("expected a name after the dot");
        path.push(this.#next().text);
      } else if (this.#accept("[")) {
        const token = this.#peek();
        if (token.type === "string") path.push(token.text);
        else if (token.type === "number" && /^\d+$/.test(token.text)) path.push(token.value);
        else this.#fail("expected an index or a quoted name");
        this.#next();
        this.#expect("]");
      } else return { type: "path", path };
    }
  }

  #filter(): FilterCall {
    if (this.#token.type !== "ident") this.#fail("expected a filter name");
    const name = this.#next().text;
    const args: Literal[] = [];
    if (this.#accept("(") && !this.#accept(")")) {
      do {
        const literal = this.#literal();
        if (!literal) this.#fail("expected a quoted text or a number");
        args.push(literal.value);
      } while (this.#accept(","));
      this.#expect(")");
    }
    return { name, args };
  }
}

/** Split a string into literal text and expressions. `$${` stands for a literal `${`. */
export function parseTemplate(text: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let literal = "";
  let index = 0;
  while (index < text.length) {
    const next = text.indexOf("$", index);
    if (next < 0) break;
    literal += text.slice(index, next);
    if (text.startsWith("$${", next)) {
      literal += "${";
      index = next + 3;
    } else if (text.startsWith("${", next)) {
      if (literal !== "") parts.push(literal);
      literal = "";
      const { alternatives, filters, end } = new ExpressionParser(text, next + 2).parse();
      parts.push({ source: text.slice(next, end), alternatives, filters });
      index = end;
    } else {
      literal += "$";
      index = next + 1;
    }
  }
  literal += text.slice(index);
  if (literal !== "") parts.push(literal);
  return parts;
}

export function formatReference(path: readonly PathSegment[]): string {
  return path
    .map((segment, index) => {
      if (typeof segment === "number") return `[${segment}]`;
      if (index === 0) return segment;
      return /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(segment)
        ? `.${segment}`
        : `[${JSON.stringify(segment)}]`;
    })
    .join("");
}
