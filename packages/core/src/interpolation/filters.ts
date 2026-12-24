import { LamError } from "../errors/lam-error.js";
import { closest } from "../util/suggest.js";
import type { FilterCall, Literal } from "./parser.js";

interface Filter {
  maxArgs: number;
  apply(input: unknown, args: readonly Literal[]): unknown;
}

function scalarText(input: unknown, filter: string): string {
  if (typeof input === "string") return input;
  if (typeof input === "number" || typeof input === "boolean") return String(input);
  throw new LamError(
    "LAM_E_INTERPOLATION_FILTER",
    `filter \`${filter}\` needs a single value, not ${Array.isArray(input) ? "a list" : "an object"}`,
    { hint: "use json or join to turn it into text first" },
  );
}

function textFilter(name: string, convert: (text: string) => string): Filter {
  return { maxArgs: 0, apply: (input) => convert(scalarText(input, name)) };
}

const FILTERS: ReadonlyMap<string, Filter> = new Map<string, Filter>([
  ["upper", textFilter("upper", (text) => text.toUpperCase())],
  ["lower", textFilter("lower", (text) => text.toLowerCase())],
  ["base64", textFilter("base64", (text) => Buffer.from(text, "utf8").toString("base64"))],
  ["urlencode", textFilter("urlencode", encodeURIComponent)],
  ["json", { maxArgs: 0, apply: (input) => JSON.stringify(input) }],
  [
    "join",
    {
      maxArgs: 1,
      apply(input, [separator = ","]) {
        if (!Array.isArray(input)) {
          throw new LamError("LAM_E_INTERPOLATION_FILTER", "filter `join` needs a list");
        }
        return input.map((item) => scalarText(item, "join")).join(String(separator));
      },
    },
  ],
]);

/** Look a filter up and check its arguments. Works without knowing the input. */
export function checkFilter({ name, args }: FilterCall): Filter {
  const filter = FILTERS.get(name);
  if (!filter) {
    const match = closest(name, FILTERS.keys());
    throw new LamError(
      "LAM_E_INTERPOLATION_FILTER",
      `unknown filter \`${name}\``,
      match === undefined ? {} : { hint: `did you mean \`${match}\`?` },
    );
  }
  if (args.length > filter.maxArgs) {
    throw new LamError(
      "LAM_E_INTERPOLATION_FILTER",
      `filter \`${name}\` takes ${filter.maxArgs === 0 ? "no arguments" : "one argument at most"}`,
    );
  }
  return filter;
}

export function applyFilter(call: FilterCall, input: unknown): unknown {
  return checkFilter(call).apply(input, call.args);
}
