import { describe, expect, it } from "vitest";
import { LamError } from "../errors/lam-error.js";
import { type AssetRef, formatAssetRef, parseAssetRef } from "./asset-ref.js";
import { parseRegistryLocator } from "./registry.js";

const named = (name: string, rest: object = {}): AssetRef => ({ kind: "named", name, ...rest });
const range = (value: string) => ({ selector: { type: "range", value } });
const tag = (value: string) => ({ selector: { type: "tag", value } });
const GIT = "https://github.com/acme/assets.git";

const VALID: [ref: string, expected: AssetRef][] = [
  ["postgres", named("postgres")],
  ["postgres@16", named("postgres", range("16"))],
  ["redis@^7.2", named("redis", range("^7.2"))],
  ["kafka@>=3 <4", named("kafka", range(">=3 <4"))],
  ["keycloak@24.0-alpine", named("keycloak", tag("24.0-alpine"))],
  ["azure-cosmos@vnext-latest", named("azure-cosmos", tag("vnext-latest"))],
  [
    "postgres@manifest:1.2.0",
    named("postgres", { selector: { type: "manifest", value: "1.2.0" } }),
  ],
  ["team/customer-profile", named("customer-profile", { registry: "team" })],
  ["team/customer-profile@^2", named("customer-profile", { registry: "team", ...range("^2") })],
  ["./lam/assets/crm.lam.yaml", { kind: "file", path: "./lam/assets/crm.lam.yaml" }],
  ["../shared/x.lam.yaml", { kind: "file", path: "../shared/x.lam.yaml" }],
  ["/opt/assets/x.lam.yaml", { kind: "file", path: "/opt/assets/x.lam.yaml" }],
  ["./with space/a@b.lam.yaml", { kind: "file", path: "./with space/a@b.lam.yaml" }],
  [`git+${GIT}`, { kind: "git", url: GIT }],
  [`git+${GIT}@v1.2.0`, { kind: "git", url: GIT, gitref: "v1.2.0" }],
  [`git+${GIT}@feature/new`, { kind: "git", url: GIT, gitref: "feature/new" }],
  [`git+${GIT}#assets/crm`, { kind: "git", url: GIT, subpath: "assets/crm" }],
  [`git+${GIT}#assets/crm@v1`, { kind: "git", url: GIT, subpath: "assets/crm", gitref: "v1" }],
  [
    `git+${GIT}#packages/@acme/crm@crm@1.0.0`,
    { kind: "git", url: GIT, subpath: "packages/@acme/crm", gitref: "crm@1.0.0" },
  ],
  [
    "git+ssh://git@github.com/acme/assets.git@main",
    { kind: "git", url: "ssh://git@github.com/acme/assets.git", gitref: "main" },
  ],
  ["git+file:///C:/repos/assets", { kind: "git", url: "file:///C:/repos/assets" }],
  ["npm:lam-asset-foo", { kind: "npm", package: "lam-asset-foo" }],
  ["npm:lam-asset-foo@1.2.3", { kind: "npm", package: "lam-asset-foo", range: "1.2.3" }],
  ["npm:@team/lam-asset-foo", { kind: "npm", package: "@team/lam-asset-foo" }],
  ["npm:@team/lam-asset-foo@^1", { kind: "npm", package: "@team/lam-asset-foo", range: "^1" }],
];

const INVALID: [ref: string, reason: string][] = [
  ["", "empty"],
  [" postgres", "space"],
  ["Postgres", "lowercase"],
  ["1password", "lowercase"],
  ["postgres@", "after @"],
  ["postgres@a b", "after @"],
  ["postgres@manifest:^1", "exact version"],
  ["a/b/c", "lowercase"],
  ["/crm", "must end with .lam.yaml"],
  ["./crm.yaml", "must end with .lam.yaml"],
  ["./.lam.yaml", "must end with .lam.yaml"],
  ["crm.lam.yaml", "must start with"],
  [".\\crm.lam.yaml", "forward slashes"],
  ["C:\\assets\\crm.lam.yaml", "forward slashes"],
  ["git+", "expected git+<url>"],
  ["git+git@github.com:acme/assets.git", "expected git+<url>"],
  ["git+https:///assets.git", "no host"],
  ["git+ssh://-oProxyCommand=x/assets.git", "host is not valid"],
  [`git+${GIT}#../outside`, "leaves its root"],
  [`git+${GIT}#`, "is empty"],
  [`git+${GIT}@--upload-pack=x`, "not a valid branch"],
  [`git+${GIT}@a..b`, "not a valid branch"],
  ["npm:", "expected npm:"],
  ["npm:Bad Name", "expected npm:"],
  ["npm:foo@latest", "not a version range"],
  ["npm:foo@", "not a version range"],
];

describe("AC-01.4: asset references", () => {
  it.each(VALID)("parses %s", (ref, expected) => {
    expect(parseAssetRef(ref)).toEqual(expected);
    expect(formatAssetRef(parseAssetRef(ref))).toBe(ref);
  });

  it.each(INVALID)("rejects %j", (ref, reason) => {
    expect(() => parseAssetRef(ref)).toThrow(LamError);
    expect(() => parseAssetRef(ref)).toThrow(reason);
  });

  it("rejects credentials in a URL without repeating them", () => {
    for (const userinfo of ["user:hunter2", "hunter2"]) {
      const parse = () => parseAssetRef(`git+https://${userinfo}@github.com/acme/assets.git`);
      expect(parse).toThrow("must not contain credentials");
      expect(parse).not.toThrow("hunter2");
    }
  });
});

describe("registry locators", () => {
  it("accepts a Git URL and an npm scope", () => {
    expect(parseRegistryLocator(`git+${GIT}@main`)).toEqual({
      type: "git",
      url: GIT,
      gitref: "main",
    });
    expect(parseRegistryLocator("npm:@acme")).toEqual({ type: "npm", scope: "@acme" });
  });

  it.each(["npm:acme", GIT, `git+${GIT}#sub`, "team"])("rejects %s", (text) => {
    expect(() => parseRegistryLocator(text)).toThrow("a registry is");
  });
});
