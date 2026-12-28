import type { LamErrorCode } from "@lam/core";

/**
 * Why the problems occur that people meet most, between what happened and what to do. Only where it
 * says more than the message.
 */
export const REASONS: Partial<Record<LamErrorCode, string>> = {
  LAM_E_RUNTIME_UNAVAILABLE: "lamctl runs everything in containers and needs Docker for that",
  LAM_E_PORT_IN_USE: "another program, or another project, already listens on this port",
  LAM_E_HEALTH_TIMEOUT: "the container runs, but its readiness check never succeeded",
  LAM_E_SERVICE_FAILED: "the program in the container ended; its last lines are above",
  LAM_E_OFFLINE_REQUIRED:
    "it was never downloaded on this computer, and there is no network to ask",
  LAM_E_LOCK_MISMATCH: "lam.lock records exactly what was installed, and this is something else",
  LAM_E_DIGEST_MISMATCH: "the content differs from its checksum, so it was changed or damaged",
  LAM_E_EULA_REQUIRED: "its publisher only allows use after you have accepted the license",
  LAM_E_GENERATOR_UNTRUSTED:
    "the asset wants to run code on your computer, which nobody approved yet",
  LAM_E_ENV_COLLISION:
    "two instances set the same variable, so your application would see only one",
  LAM_E_LOCKED: "two commands at once could damage the state of the project",
  LAM_E_PROJECT_NOT_FOUND: "commands work on the project of the current folder",
  LAM_E_PROVIDER_IN_USE: "other running instances would lose what they depend on",
  LAM_E_VOLUME_INCOMPATIBLE:
    "the data was written by another version, which cannot be converted here",
  LAM_E_AMBIGUOUS_ASSET: "several registries have an asset of this name",
};
