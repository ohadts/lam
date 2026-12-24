import semver from "semver";
import { LamError } from "../errors/lam-error.js";
import { relativePathProblem } from "../util/paths.js";

/**
 * What follows `@` in a named reference. For built-ins, a range or tag is a shortcut for the
 * asset's `versionParam`, not the manifest version. Only the resolver knows which one applies.
 */
export type Selector =
  | { type: "range"; value: string }
  | { type: "tag"; value: string }
  | { type: "manifest"; value: string };

export type AssetRef =
  | { kind: "file"; path: string }
  | { kind: "git"; url: string; subpath?: string; gitref?: string }
  | { kind: "npm"; package: string; range?: string }
  | { kind: "named"; registry?: string; name: string; selector?: Selector };

const MANIFEST_SUFFIX = ".lam.yaml";
const NAME = /^[a-z][a-z0-9-]*$/;
const TAG = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
const NPM_NAME = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;

function invalid(ref: string, reason: string, hint?: string): never {
  // Never echo credentials that were pasted into a URL.
  const shown = ref.replace(/(:\/\/)[^/@]*@/, "$1***@");
  throw new LamError(
    "LAM_E_REF_INVALID",
    `invalid asset reference "${shown}": ${reason}`,
    hint === undefined ? {} : { hint },
  );
}

/** Parse an asset reference (specs/03 §3). Throws LAM_E_REF_INVALID. */
export function parseAssetRef(ref: string): AssetRef {
  if (ref === "") invalid(ref, "it is empty");
  if (ref !== ref.trim()) invalid(ref, "it starts or ends with a space");
  if (ref.startsWith("git+")) return parseGit(ref);
  if (ref.startsWith("npm:")) return parseNpm(ref);
  if (/^(\.{0,2}\/)/.test(ref)) return parseFile(ref);
  if (ref.includes("\\") || /^[a-z]:/i.test(ref)) {
    invalid(ref, "file paths use forward slashes", "write it like ./lam/assets/name.lam.yaml");
  }
  if (ref.endsWith(MANIFEST_SUFFIX)) {
    invalid(ref, "a file path must start with ./, ../ or /", `use ./${ref}`);
  }
  return parseNamed(ref);
}

function parseFile(ref: string): AssetRef {
  if (ref.includes("\\")) {
    invalid(ref, "file paths use forward slashes", ref.replaceAll("\\", "/"));
  }
  if (!ref.endsWith(MANIFEST_SUFFIX) || ref.endsWith(`/${MANIFEST_SUFFIX}`)) {
    invalid(ref, `a manifest file name must end with ${MANIFEST_SUFFIX}`);
  }
  return { kind: "file", path: ref };
}

/**
 * Split `path@ref` at the first `@` that does not start a path segment, so that both
 * `packages/@scope/x@v1` and tags like `x@pkg@1.0.0` work.
 */
function splitGitRef(text: string): [path: string, gitref: string | undefined] {
  const index = text.search(/(?<=[^/])@/);
  return index < 0 ? [text, undefined] : [text.slice(0, index), text.slice(index + 1)];
}

/** Check a repository URL and return the part before and after its host. */
function checkGitUrl(ref: string, url: string): void {
  const match = /^(https?|ssh|git|file):\/\/([^/]*)(\/.+)$/.exec(url);
  if (!match) {
    invalid(
      ref,
      "expected git+<url> with an https, http, ssh, git or file URL",
      "e.g. git+https://github.com/acme/assets.git or git+ssh://git@github.com/acme/assets.git",
    );
  }
  const [, scheme, authority = ""] = match;
  const at = authority.lastIndexOf("@");
  const userinfo = at < 0 ? "" : authority.slice(0, at);
  const host = authority.slice(at + 1);
  if (userinfo.includes(":") || (userinfo !== "" && scheme !== "ssh")) {
    invalid(ref, "URLs must not contain credentials", "use your Git credential helper instead");
  }
  if (scheme !== "file" && host === "") invalid(ref, "the URL has no host");
  // A leading hyphen would be read as an option by ssh.
  if (host.startsWith("-") || userinfo.startsWith("-")) invalid(ref, "the URL host is not valid");
  if (/[\s\\]/.test(url)) invalid(ref, "the URL contains a space or backslash");
}

function parseGit(ref: string): AssetRef {
  const body = ref.slice("git+".length);
  const hash = body.indexOf("#");
  let url: string;
  let subpath: string | undefined;
  let gitref: string | undefined;
  if (hash >= 0) {
    url = body.slice(0, hash);
    [subpath, gitref] = splitGitRef(body.slice(hash + 1));
  } else {
    // An `@` in the host part belongs to a user name such as git@github.com.
    const pathStart = /^[a-z]+:\/\/[^/]*/.exec(body)?.[0].length ?? 0;
    const [path, found] = splitGitRef(body.slice(pathStart));
    url = body.slice(0, pathStart) + path;
    gitref = found;
  }
  checkGitUrl(ref, url);
  if (subpath !== undefined) {
    const problem = relativePathProblem(subpath);
    if (problem) invalid(ref, `the path after # ${problem}`);
  }
  if (gitref !== undefined && !isGitRef(gitref)) {
    invalid(ref, "the part after @ is not a valid branch, tag or commit");
  }
  return {
    kind: "git",
    url,
    ...(subpath === undefined ? {} : { subpath }),
    ...(gitref === undefined ? {} : { gitref }),
  };
}

/** The rules of `git check-ref-format` that matter, plus no leading hyphen. */
function isGitRef(text: string): boolean {
  return (
    /^[^\s~^:?*[\\\p{Cc}]+$/u.test(text) &&
    !/^[-/]|\.\.|\/\/|@\{|[/.]$|\.lock$/.test(text) &&
    !text.split("/").some((part) => part.startsWith("."))
  );
}

function parseNpm(ref: string): AssetRef {
  const body = ref.slice("npm:".length);
  const at = body.indexOf("@", 1);
  const name = at < 0 ? body : body.slice(0, at);
  if (!NPM_NAME.test(name)) invalid(ref, "expected npm:<package> or npm:<package>@<range>");
  if (at < 0) return { kind: "npm", package: name };
  const range = body.slice(at + 1);
  if (range === "" || semver.validRange(range) === null) {
    invalid(ref, `"${range}" is not a version range`, "use a range such as ^1, ~1.2 or 1.2.3");
  }
  return { kind: "npm", package: name, range };
}

function parseNamed(ref: string): AssetRef {
  const at = ref.indexOf("@");
  const path = at < 0 ? ref : ref.slice(0, at);
  const parts = path.split("/");
  if (parts.length > 2 || !parts.every((part) => NAME.test(part))) {
    invalid(ref, "names use lowercase letters, digits and hyphens, as <name> or <registry>/<name>");
  }
  const name = parts.at(-1)!;
  const registry = parts.length === 2 ? parts[0] : undefined;
  const selector = at < 0 ? undefined : parseSelector(ref, ref.slice(at + 1));
  return {
    kind: "named",
    ...(registry === undefined ? {} : { registry }),
    name,
    ...(selector === undefined ? {} : { selector }),
  };
}

const MANIFEST_PREFIX = "manifest:";

function parseSelector(ref: string, text: string): Selector {
  if (text.startsWith(MANIFEST_PREFIX)) {
    const value = text.slice(MANIFEST_PREFIX.length);
    if (semver.valid(value) !== value) {
      invalid(ref, "@manifest: needs an exact version", "e.g. postgres@manifest:1.2.0");
    }
    return { type: "manifest", value };
  }
  if (text !== "" && semver.validRange(text) !== null) return { type: "range", value: text };
  if (TAG.test(text)) return { type: "tag", value: text };
  return invalid(ref, "the part after @ is neither a version range nor a tag");
}

/** The inverse of parseAssetRef. */
export function formatAssetRef(ref: AssetRef): string {
  switch (ref.kind) {
    case "file":
      return ref.path;
    case "git": {
      const subpath = ref.subpath === undefined ? "" : `#${ref.subpath}`;
      return `git+${ref.url}${subpath}${ref.gitref === undefined ? "" : `@${ref.gitref}`}`;
    }
    case "npm":
      return `npm:${ref.package}${ref.range === undefined ? "" : `@${ref.range}`}`;
    case "named": {
      const { registry, name, selector } = ref;
      const prefix = selector?.type === "manifest" ? MANIFEST_PREFIX : "";
      const suffix = selector === undefined ? "" : `@${prefix}${selector.value}`;
      return `${registry === undefined ? "" : `${registry}/`}${name}${suffix}`;
    }
  }
}
