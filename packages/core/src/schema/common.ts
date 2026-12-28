import semver from "semver";
import { z } from "zod";
import type { LamErrorCode } from "../errors/codes.js";
import { LamError } from "../errors/lam-error.js";
import { packKeyMessages } from "../issues.js";
import { parseAssetRef } from "../refs/asset-ref.js";
import { parseRegistryLocator } from "../refs/registry.js";
import { suggestionHint } from "../util/suggest.js";
import { containerPathProblem, relativePathProblem } from "../util/paths.js";

/** Object that rejects unknown fields, with a suggestion for each one. */
export function strict<Shape extends z.core.$ZodLooseShape>(
  shape: Shape,
  forbidden: readonly string[] = [],
) {
  return z.strictObject(shape, {
    error: (issue) => {
      if (issue.code !== "unrecognized_keys") return undefined;
      return packKeyMessages(
        issue.keys.map((key) =>
          forbidden.includes(key)
            ? {
                message: `\`${key}\` is not allowed in a manifest`,
                code: "LAM_E_MANIFEST_FORBIDDEN",
              }
            : {
                message: `unknown field \`${key}\``,
                hint: suggestionHint(key, Object.keys(shape), "fields"),
              },
        ),
      );
    },
  });
}

/** String that must satisfy `problem`, which returns the reason when it does not. */
export function checkedString(
  problem: (value: string) => string | undefined,
  code: LamErrorCode = "LAM_E_SCHEMA_INVALID",
) {
  return z.string().superRefine((value, ctx) => {
    const reason = problem(value);
    if (reason !== undefined) ctx.addIssue({ code: "custom", message: reason, params: { code } });
  });
}

/** String accepted by a parser that throws LamError. */
function parsedString(parse: (value: string) => unknown) {
  return z.string().superRefine((value, ctx) => {
    try {
      parse(value);
    } catch (error) {
      if (!(error instanceof LamError)) throw error;
      const { message, code, hint } = error;
      ctx.addIssue({ code: "custom", message, params: { code, hint } });
    }
  });
}

function name(pattern: RegExp, what: string) {
  return z.string().regex(pattern, `${what} must match ${pattern.source}`);
}

export const NonEmpty = z.string().min(1, "must not be empty");
export const Scalar = z.union([z.string(), z.number(), z.boolean()]);

export const ProjectName = name(/^[a-z0-9][a-z0-9-]{0,62}$/, "project name");
export const InstanceName = name(/^[a-z][a-z0-9-]{0,30}$/, "instance name");
export const AssetName = name(/^[a-z][a-z0-9-]*$/, "name");
export const RegistryName = name(/^[a-z][a-z0-9-]*$/, "registry name");
/** Names usable as one segment of an interpolation path. */
export const Key = name(/^[a-zA-Z][a-zA-Z0-9_-]*$/, "name");
export const EnvName = name(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "environment variable name");
/** Also allows Spring (`a.b-c`) and .NET (`A:B`) property names. */
export const PropertyName = name(/^[^\s=#"'\\$]+$/, "variable name");
/**
 * Names of default variables may contain the name of the instance, because an application often
 * uses several instances of the same asset.
 */
const INSTANCE_PART = /\$\{instance\.(name|envName)\}/g;
export const EnvNameTemplate = name(
  /^([a-zA-Z_]|\$\{instance\.envName\})([a-zA-Z0-9_]|\$\{instance\.envName\})*$/,
  "environment variable name",
);
export const PropertyNameTemplate = name(
  /^([^\s=#"'\\$]|\$\{instance\.(name|envName)\})+$/,
  "variable name",
);

/** `payments-api` as a part of a variable name: `PAYMENTS_API`. */
export const envNameOf = (instance: string): string => instance.replaceAll("-", "_").toUpperCase();

export const variableName = (template: string, instance: string): string =>
  template.replace(INSTANCE_PART, (_, part: string) =>
    part === "name" ? instance : envNameOf(instance),
  );

export const HeaderName = name(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/, "HTTP header name");

const DURATION = /^(\d+)(ms|s|m|h)$/;
const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;

/** Milliseconds in a duration such as `500ms`, `3s`, `2m`. */
export function parseDuration(text: string): number {
  const match = DURATION.exec(text);
  if (!match) throw new LamError("LAM_E_SCHEMA_INVALID", `invalid duration "${text}"`);
  return Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS];
}

export const Duration = z.string().regex(DURATION, "expected a duration such as 500ms, 3s or 2m");
export const PositiveDuration = z
  .string()
  .regex(/^0*[1-9]\d*(ms|s|m|h)$/, "expected a duration above zero, such as 500ms, 3s or 2m");

export const Port = z.int().min(1).max(65535);
export const Digest = z.string().regex(/^sha256:[0-9a-f]{64}$/, "expected sha256:<64 hex digits>");
export const Timestamp = z.iso.datetime({ offset: true });
export const Platform = z
  .string()
  .regex(/^[a-z0-9]+\/[a-z0-9]+(\/[a-z0-9]+)?$/, "expected os/arch, such as linux/amd64");
export const SemVer = checkedString((value) =>
  semver.valid(value) === value ? undefined : "expected a semantic version such as 1.2.0",
);

export const RegexSource = checkedString((value) => {
  try {
    new RegExp(value);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}, "LAM_E_REGEX_INVALID");

export const RelativePath = checkedString((value) => {
  const problem = relativePathProblem(value);
  return problem && `path "${value}" ${problem}`;
}, "LAM_E_PATH_ESCAPE");

/** Paths that contain expressions are checked again once their value is known. */
export const RelativePathTemplate = checkedString((value) => {
  if (value.includes("${")) return undefined;
  const problem = relativePathProblem(value);
  return problem && `path "${value}" ${problem}`;
}, "LAM_E_PATH_ESCAPE");

export const ContainerPathTemplate = checkedString((value) => {
  if (value.includes("${")) return undefined;
  const problem = containerPathProblem(value);
  return problem && `path "${value}" ${problem}`;
});

export const IpAddress = checkedString((value) =>
  [z.ipv4(), z.ipv6()].some((schema) => schema.safeParse(value).success)
    ? undefined
    : "expected an IP address such as 127.0.0.1",
);

export const AssetRefString = parsedString(parseAssetRef);
export const RegistryLocatorString = parsedString(parseRegistryLocator);
export const Registries = z.record(RegistryName, RegistryLocatorString);

/** Settings shared by lam.yaml and ~/.lam/config.yaml. No defaults, so precedence stays visible. */
export const Settings = strict({
  offline: z.boolean().optional(),
  waitTimeout: PositiveDuration.optional(),
  bindAddress: IpAddress.optional(),
  portRange: z
    .tuple([Port, Port])
    .refine(([from, to]) => from <= to, "the first port must not be above the last")
    .optional(),
});
export type Settings = z.output<typeof Settings>;

/** Report entries whose key repeats an earlier one. */
export function uniqueBy<Item>(key: (item: Item) => string, what: string, field?: string) {
  return (items: readonly Item[], ctx: z.core.$RefinementCtx): void => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const value = key(item);
      if (seen.has(value)) {
        ctx.addIssue({
          code: "custom",
          message: `duplicate ${what} \`${value}\``,
          path: field === undefined ? [index] : [index, field],
          params: { code: "LAM_E_NAME_DUPLICATE" },
        });
      }
      seen.add(value);
    });
  };
}
