import { createHash } from "node:crypto";
import { z } from "zod";

/** What `--json` promises to scripts. Strict, so that a new field is a deliberate change. */
export const ListOutputSchema = z.strictObject({
  project: z.strictObject({ name: z.string(), dir: z.string() }),
  instances: z.array(
    z.strictObject({
      name: z.string(),
      ref: z.string(),
      managedBy: z.string().nullable(),
      asset: z.string().nullable(),
      version: z.string().nullable(),
      manifestVersion: z.string().nullable(),
      source: z.enum(["builtin", "file", "git", "npm"]).nullable(),
      enabled: z.boolean(),
      state: z.enum(["running", "partial", "stopped", "disabled", "unknown"]),
      ports: z.array(
        z.strictObject({
          name: z.string(),
          container: z.int(),
          host: z.int().nullable(),
          pinned: z.boolean(),
        }),
      ),
    }),
  ),
});

export const StatusOutputSchema = z.strictObject({
  project: z.strictObject({ id: z.string(), name: z.string(), dir: z.string() }),
  services: z.array(
    z.strictObject({
      service: z.string(),
      state: z.enum(["created", "running", "paused", "restarting", "exited", "dead", "missing"]),
      health: z.enum(["healthy", "unhealthy", "unknown"]),
      ports: z.array(
        z.strictObject({ name: z.string().nullable(), container: z.int(), host: z.int() }),
      ),
      startedAt: z.string().nullable(),
      containerId: z.string().nullable(),
    }),
  ),
  /** Only after commands that write them. */
  envFiles: z
    .array(
      z.strictObject({
        path: z.string(),
        format: z.string(),
        action: z.enum(["create", "update", "unchanged"]),
      }),
    )
    .optional(),
});

export const InfoOutputSchema = z.strictObject({
  instance: z.strictObject({ name: z.string(), enabled: z.boolean() }).nullable(),
  ref: z.string(),
  source: z.enum(["builtin", "file", "git", "npm"]),
  name: z.string(),
  version: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  license: z.string().nullable(),
  homepage: z.string().nullable(),
  tags: z.array(z.string()),
  platforms: z.array(z.string()).nullable(),
  parameters: z.array(
    z.strictObject({
      name: z.string(),
      type: z.union([z.string(), z.array(z.string())]),
      description: z.string().nullable(),
      required: z.boolean(),
      secret: z.boolean(),
      default: z.unknown(),
      enum: z.array(z.unknown()).optional(),
      value: z.unknown().optional(),
    }),
  ),
  outputs: z.array(
    z.strictObject({ name: z.string(), secret: z.boolean(), description: z.string().nullable() }),
  ),
  services: z.array(
    z.strictObject({
      name: z.string(),
      image: z.string(),
      ports: z.array(z.strictObject({ name: z.string(), container: z.int() })),
      volumes: z.array(z.string()),
    }),
  ),
});

/** Digests for image references, for the file named by LAM_FAKE_IMAGES. */
export function fixtureDigests(refs: readonly string[]): Record<string, Record<string, string>> {
  const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
  return Object.fromEntries(
    refs.map((ref) => [
      ref,
      Object.fromEntries(
        ["linux/amd64", "linux/arm64"].map((platform) => [platform, digest(ref + platform)]),
      ),
    ]),
  );
}

export const SnapshotsOutputSchema = z.strictObject({
  snapshots: z.array(
    z.strictObject({
      instance: z.string(),
      name: z.string(),
      createdAt: z.iso.datetime(),
      size: z.int(),
      strategy: z.enum(["volume", "exec"]),
      asset: z.string(),
      manifestVersion: z.string(),
    }),
  ),
});
