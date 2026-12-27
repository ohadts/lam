import { posix } from "node:path";
import vm from "node:vm";
import { z } from "zod";
import { LamError } from "../errors/lam-error.js";
import { fromZodIssues } from "../issues.js";
import { EnvName, strict } from "../schema/common.js";
import type { GlobalConfig } from "../schema/machine-files.js";
import { digestData } from "../util/digest.js";
import { canonicalPath } from "../util/files.js";
import { relativePathProblem } from "../util/paths.js";
import type { ResolvedAsset } from "./asset.js";

const TIMEOUT_MS = 100;
/** For generators that did run: other threads of this process may have used part of the time. */
const ATTEMPTS = 3;
/**
 * The limit is clock time, which a busy computer can use up before the generator gets its turn.
 * With less processor time than this it hardly ran, and gets another attempt with twice the time.
 */
const HARDLY_RAN_MS = TIMEOUT_MS / 2;
const LONGEST_TIMEOUT_MS = 5_000;

/** What a generator gets: plain data that is the same on every machine (specs/04 §5). */
export interface GeneratorContext {
  params: Readonly<Record<string, unknown>>;
  instance: { name: string };
  project: { name: string };
  /** Container ports by name. */
  ports: Readonly<Record<string, number>>;
}

const GeneratorResult = strict({
  files: z.array(strict({ path: z.string(), content: z.string() })),
  env: z.record(EnvName, z.string()).default({}),
});
export type GeneratorResult = z.output<typeof GeneratorResult>;

/** Why a generator may not return a path, or undefined when it may. */
export function generatedPathProblem(path: string): string | undefined {
  const problem = relativePathProblem(path);
  if (problem) return problem;
  const isPlain = path.split("/").every((part) => part !== "" && !/[<>:"|?*]|[. ]$/.test(part));
  return isPlain && posix.normalize(path) === path ? undefined : "is not a plain relative path";
}

type Approval = GlobalConfig["generatorApprovals"][number];

/** Identifies the origin of an asset and all of its content, for the consent of the user. */
export async function generatorIdentity(
  asset: ResolvedAsset,
  { projectDir, ref }: { projectDir: string; ref: string },
): Promise<Pick<Approval, "source" | "digest">> {
  const { source, git, npm, manifestDigest, fileDigests } = asset;
  const origin = git
    ? `${git.url}@${git.commit}${git.subpath === undefined ? "" : `#${git.subpath}`}`
    : npm
      ? `${npm.package}@${npm.version}`
      : await canonicalPath(posix.isAbsolute(ref) ? ref : `${projectDir}/${ref}`);
  return {
    source: `${source}:${origin}`,
    digest: digestData({ manifest: manifestDigest, files: fileDigests }),
  };
}

export const isApproved = (
  approvals: readonly Approval[],
  { source, digest }: Pick<Approval, "source" | "digest">,
): boolean => approvals.some((item) => item.source === source && item.digest === digest);

/**
 * Turn the module into a script. Only the documented form is accepted: one default export and no
 * imports. There is no module loader inside the context, so nothing else could work.
 */
function toScript(source: string): string {
  const exports = source.match(/^export\s+default\b/gm)?.length ?? 0;
  const others = /^\s*(import\b|export\s+(?!default\b))/m.test(source);
  if (exports !== 1 || others) {
    throw new Error("it must have exactly one `export default` and no imports or other exports");
  }
  // A promise that fails after the call would end the whole process.
  if (/\basync\b|\bimport\s*\(/.test(source)) {
    throw new Error("it must not use async functions or import(), not even in a comment");
  }
  return `"use strict"; ${source.replace(/^export\s+default\b/m, "globalThis.generate =")}`;
}

/**
 * Run a generator that may be trusted. The context has no access to Node, and everything passes
 * its border as JSON text, so that no object of lamctl is reachable from inside. This limits
 * accidents; it is not a sandbox against hostile code.
 */
export function runGenerator(asset: ResolvedAsset, context: GeneratorContext): GeneratorResult {
  const { manifest, files } = asset;
  const path = posix.normalize(manifest.spec.generator!);
  const label = `the generator of ${manifest.metadata.name}`;
  const evaluate = (timeout: number): unknown => {
    const script = new vm.Script(toScript(Buffer.from(files.get(path)!).toString("utf8")), {
      filename: path,
    });
    const sandbox = vm.createContext(Object.create(null) as vm.Context, {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate",
    });
    // Equal input must give equal files. Otherwise containers would be replaced for no reason.
    vm.runInContext(
      "for (const name of ['Date', 'Promise', 'console']) delete globalThis[name]; delete Math.random;",
      sandbox,
    );
    script.runInContext(sandbox, { timeout });
    const input = JSON.stringify(JSON.stringify(context));
    return vm.runInContext(`JSON.stringify(generate(JSON.parse(${input})))`, sandbox, {
      timeout,
    });
  };
  let text: unknown;
  let timeout = TIMEOUT_MS;
  for (let attempts = 0; ;) {
    const before = process.cpuUsage();
    try {
      text = evaluate(timeout);
      break;
    } catch (error) {
      // Errors thrown inside the context are not instances of the Error of this one.
      const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
      if (code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
        const { user, system } = process.cpuUsage(before);
        const used = (user + system) / 1000;
        if (used < HARDLY_RAN_MS && timeout < LONGEST_TIMEOUT_MS) {
          timeout *= 2;
          continue;
        }
        if (++attempts < ATTEMPTS) continue;
        throw new LamError(
          "LAM_E_GENERATOR_TIMEOUT",
          `${label} did not finish within ${timeout} ms (processor time: ${Math.round(used)} ms)`,
        );
      }
      throw new LamError("LAM_E_GENERATOR_FAILED", `${label} failed: ${String(message ?? error)}`);
    }
  }
  const result = GeneratorResult.safeParse(typeof text === "string" ? JSON.parse(text) : undefined);
  if (!result.success) {
    const problems = fromZodIssues(result.error.issues).map(
      ({ path: at, message }) => `${at.length > 0 ? `${at.join(".")}: ` : ""}${message}`,
    );
    throw new LamError(
      "LAM_E_GENERATOR_FAILED",
      `${label} returned something invalid: ${problems.join("; ")}`,
    );
  }
  const seen = new Set<string>();
  for (const { path: file } of result.data.files) {
    const problem = generatedPathProblem(file);
    if (problem) {
      throw new LamError(
        "LAM_E_PATH_ESCAPE",
        `${label} returned the path "${file}", which ${problem}`,
        {
          hint: "return paths below the folder of the instance, such as config/app.json",
        },
      );
    }
    // Windows and macOS treat names that differ only in case as the same file.
    if (seen.has(file.toLowerCase())) {
      throw new LamError("LAM_E_GENERATOR_FAILED", `${label} returned ${file} twice`);
    }
    seen.add(file.toLowerCase());
  }
  return result.data;
}
