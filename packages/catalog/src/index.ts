import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReleaseIndex } from "@lam/core";

/** Names of the built-in assets. Each has a folder in `assets/` with its manifest. */
export const BUILTIN_ASSETS: readonly string[] = [
  "postgres",
  "redis",
  "mysql",
  "mongo",
  "rabbitmq",
  "kafka",
  "mailpit",
  "minio",
  "keycloak",
  "http-mock",
  "openapi-mock",
  "azurite",
  "azure-service-bus",
  "azure-event-hubs",
  "azure-cosmos",
];

/**
 * Digests of every built-in asset ever released. Projects locked to an earlier release are only
 * run when their content is listed here. Written by `pnpm generate`.
 */
export const RELEASE_INDEX = JSON.parse(
  readFileSync(shipped("release-index.json"), "utf8"),
) as ReleaseIndex;

/** Folder with the built-in assets. */
export function catalogDir(): string {
  return shipped("assets/");
}

/** The CLI bundle carries a copy next to its own file; everywhere else they are in this package. */
function shipped(name: string): string {
  const bundled = fileURLToPath(new URL(`./${name}`, import.meta.url));
  return existsSync(bundled) ? bundled : fileURLToPath(new URL(`../${name}`, import.meta.url));
}
