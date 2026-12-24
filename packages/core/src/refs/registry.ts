import { LamError } from "../errors/lam-error.js";
import { parseAssetRef } from "./asset-ref.js";

/** Where a registry lives: a Git repository or the packages of an npm scope (ADR-012). */
export type RegistryLocator =
  { type: "git"; url: string; gitref?: string } | { type: "npm"; scope: string };

export function parseRegistryLocator(text: string): RegistryLocator {
  const scope = /^npm:(@[a-z0-9~-][a-z0-9._~-]*)$/.exec(text)?.[1];
  if (scope !== undefined) return { type: "npm", scope };
  if (text.startsWith("git+")) {
    const ref = parseAssetRef(text);
    if (ref.kind === "git" && ref.subpath === undefined) {
      const { url, gitref } = ref;
      return { type: "git", url, ...(gitref === undefined ? {} : { gitref }) };
    }
  }
  throw new LamError("LAM_E_REF_INVALID", "a registry is a git+<url> or an npm:@<scope>", {
    hint: "e.g. git+https://github.com/acme/lam-assets.git or npm:@acme",
  });
}
