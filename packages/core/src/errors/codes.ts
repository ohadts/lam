/** Process exit codes (specs/02). */
export const EXIT = {
  ok: 0,
  generic: 1,
  usage: 2,
  validation: 3,
  runtimeUnavailable: 4,
  healthTimeout: 5,
  offline: 6,
  conflict: 7,
  actionFailed: 8,
  interrupted: 130,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

interface ErrorCodeInfo {
  exitCode: ExitCode;
  /** When the error occurs. Published in docs/errors.md. */
  description: string;
  /** Default one-line hint, used when the thrower has nothing more specific to say. */
  hint: string;
}

/**
 * Every error lamctl can show. Codes are stable: never rename or reuse one.
 * After a change run `pnpm generate` to refresh docs/errors.md.
 */
export const ERROR_CODES = {
  LAM_E_INTERNAL: {
    exitCode: EXIT.generic,
    description: "An unexpected error inside lamctl.",
    hint: "run again with --debug and report the output as a bug",
  },
  LAM_E_FETCH_FAILED: {
    exitCode: EXIT.generic,
    description: "An artifact could not be downloaded or is not available for download.",
    hint: "check the network connection and try again",
  },
  LAM_E_COMMAND_FAILED: {
    exitCode: EXIT.generic,
    description: "The program given to lamctl run cannot be started.",
    hint: "check its name, and that it is installed and on the PATH",
  },
  LAM_E_USAGE: {
    exitCode: EXIT.usage,
    description: "The command line is not valid.",
    hint: "run the command with --help",
  },
  LAM_E_CONFIRMATION_REQUIRED: {
    exitCode: EXIT.usage,
    description: "The command needs a confirmation it did not get.",
    hint: "run it in a terminal and answer yes, or pass --yes",
  },
  LAM_E_SELECTION_INVALID: {
    exitCode: EXIT.usage,
    description: "A command names an instance or profile that cannot be selected.",
    hint: "run lamctl list to see the instances of the project",
  },
  LAM_E_SNAPSHOT_NOT_FOUND: {
    exitCode: EXIT.usage,
    description: "There is no snapshot with this name.",
    hint: "run lamctl snapshots to list them",
  },
  LAM_E_SNAPSHOT_CORRUPT: {
    exitCode: EXIT.validation,
    description: "A snapshot is damaged or incomplete. Nothing was changed.",
    hint: "restore another snapshot; lamctl snapshots lists them",
  },
  LAM_E_ARCHIVE_INVALID: {
    exitCode: EXIT.validation,
    description:
      "A bundle or image archive is incomplete or not one lamctl made. Nothing was imported.",
    hint: "create or copy the file again",
  },
  LAM_E_FILE_UNREADABLE: {
    exitCode: EXIT.validation,
    description: "A file lamctl needs does not exist or cannot be read.",
    hint: "check that the path exists and that you may read it",
  },
  LAM_E_PROJECT_NOT_FOUND: {
    exitCode: EXIT.validation,
    description: "There is no lam.yaml at the given location.",
    hint: "run lamctl init to create one, or use -C <dir> to select another project",
  },
  LAM_E_YAML_SYNTAX: {
    exitCode: EXIT.validation,
    description: "A YAML file cannot be parsed.",
    hint: "fix the YAML syntax at the reported position",
  },
  LAM_E_YAML_DUPLICATE_KEY: {
    exitCode: EXIT.validation,
    description: "The same key appears twice in one YAML mapping.",
    hint: "remove or rename one of the two entries",
  },
  LAM_E_VERSION_UNSUPPORTED: {
    exitCode: EXIT.validation,
    description: "A file uses a format version this lamctl release does not know.",
    hint: "upgrade lamctl to a release that supports this format version",
  },
  LAM_E_SCHEMA_INVALID: {
    exitCode: EXIT.validation,
    description: "A value has the wrong type or shape for its field.",
    hint: "compare the field with the file reference in the documentation",
  },
  LAM_E_KEY_UNKNOWN: {
    exitCode: EXIT.validation,
    description: "A file contains a field lamctl does not define.",
    hint: "remove the field or correct its spelling",
  },
  LAM_E_VALIDATION: {
    exitCode: EXIT.validation,
    description: "A file has several different problems, listed individually.",
    hint: "fix the listed problems and run the command again",
  },
  LAM_E_NAME_INVALID: {
    exitCode: EXIT.validation,
    description: "A name contains characters that are not allowed.",
    hint: "use lowercase letters, digits and hyphens, starting with a letter",
  },
  LAM_E_NAME_RESERVED: {
    exitCode: EXIT.validation,
    description: "An instance uses a name reserved by lamctl (`lam`, `all`, `self`).",
    hint: "choose another instance name",
  },
  LAM_E_NAME_DUPLICATE: {
    exitCode: EXIT.validation,
    description: "Two items that need distinct names or paths share one.",
    hint: "give each item its own name",
  },
  LAM_E_REF_INVALID: {
    exitCode: EXIT.validation,
    description: "An asset reference does not match any supported form.",
    hint: "use a name (postgres@16), ./path/x.lam.yaml, git+https://…#path@ref or npm:package@range",
  },
  LAM_E_REFERENCE_UNKNOWN: {
    exitCode: EXIT.validation,
    description:
      "Something refers to an instance, service, port or other item that is not declared.",
    hint: "declare the item or correct the reference",
  },
  LAM_E_DEPENDENCY_CYCLE: {
    exitCode: EXIT.validation,
    description: "Services or assets depend on each other in a circle.",
    hint: "remove one of the dependencies in the cycle",
  },
  LAM_E_REQUIREMENT_UNMET: {
    exitCode: EXIT.validation,
    description:
      "An asset requires another one that is missing, disabled, unsuitable or ambiguous.",
    hint: "install the required asset, or name an instance under with._requires in lam.yaml",
  },
  LAM_E_REGEX_INVALID: {
    exitCode: EXIT.validation,
    description: "A pattern is not a valid regular expression.",
    hint: "correct the pattern; it uses JavaScript regular expression syntax",
  },
  LAM_E_INTERPOLATION_SYNTAX: {
    exitCode: EXIT.validation,
    description: "A `${…}` expression is malformed.",
    hint: "write $${ to produce a literal ${",
  },
  LAM_E_INTERPOLATION_UNKNOWN_ROOT: {
    exitCode: EXIT.validation,
    description: "A `${…}` expression starts with a name that is not available there.",
    hint: "write $${ to produce a literal ${, or use one of the available roots",
  },
  LAM_E_INTERPOLATION_UNRESOLVED: {
    exitCode: EXIT.validation,
    description: "A `${…}` expression points at something that has no value.",
    hint: 'correct the path or add a default, e.g. ${params.name ?? "value"}',
  },
  LAM_E_INTERPOLATION_FILTER: {
    exitCode: EXIT.validation,
    description: "An interpolation filter is unknown or cannot process its input.",
    hint: 'available filters: upper, lower, json, base64, urlencode, join(",")',
  },
  LAM_E_INTERPOLATION_CYCLE: {
    exitCode: EXIT.validation,
    description: "Outputs refer to each other in a circle.",
    hint: "remove one of the references in the cycle",
  },
  LAM_E_TEMPLATE_INVALID: {
    exitCode: EXIT.validation,
    description: "A file template is malformed or uses something that has no value.",
    hint: "available helpers: each, if, unless, json, eq; write \\{{ for a literal {{",
  },
  LAM_E_PARAM_UNKNOWN: {
    exitCode: EXIT.validation,
    description: "A parameter is not declared by the asset.",
    hint: "run lamctl info <asset> to list its parameters",
  },
  LAM_E_PARAM_INVALID: {
    exitCode: EXIT.validation,
    description: "A parameter value does not satisfy the asset's rules for it.",
    hint: "run lamctl info <asset> to see the accepted values",
  },
  LAM_E_PARAM_REQUIRED: {
    exitCode: EXIT.validation,
    description: "A parameter without a default was not given a value.",
    hint: "set the parameter under with: in lam.yaml",
  },
  LAM_E_IMAGE_UNTAGGED: {
    exitCode: EXIT.validation,
    description: "A container image has no explicit tag, or uses `latest`, without opting in.",
    hint: "pin a tag, or set allowLatest: true on the service",
  },
  LAM_E_PROBE_MISSING: {
    exitCode: EXIT.validation,
    description: "A service exposes ports but declares no readiness probe.",
    hint: "add a readiness block, e.g. readiness: { tcp: { port: <name> } }",
  },
  LAM_E_MANIFEST_FORBIDDEN: {
    exitCode: EXIT.validation,
    description:
      "A manifest asks for host access or privileges lamctl never grants, such as a writable host mount or a privileged container.",
    hint: "remove the setting; assets only get read-only mounts and an unprivileged container",
  },
  LAM_E_PATH_ESCAPE: {
    exitCode: EXIT.validation,
    description: "A path leaves its permitted root.",
    hint: "use a relative path with forward slashes that stays inside the folder",
  },
  LAM_E_ENV_COLLISION: {
    exitCode: EXIT.validation,
    description: "Two sources produce the same environment variable (compared case-insensitively).",
    hint: "set env.prefix for one of the instances in lam.yaml",
  },
  LAM_E_EDIT_FAILED: {
    exitCode: EXIT.validation,
    description: "lam.yaml cannot be edited automatically without changing its meaning.",
    hint: "make the change by hand",
  },
  LAM_E_DIGEST_MISMATCH: {
    exitCode: EXIT.validation,
    description: "An artifact does not match its recorded digest.",
    hint: "fetch the artifact again; do not use the current copy",
  },
  LAM_E_LOCK_MISMATCH: {
    exitCode: EXIT.validation,
    description: "lam.lock is missing, out of date, or disagrees with the content of an asset.",
    hint: "run lamctl install, or lamctl update <instance> to accept new content",
  },
  LAM_E_AMBIGUOUS_ASSET: {
    exitCode: EXIT.validation,
    description: "Several registries offer an asset with this name.",
    hint: "use the qualified form <registry>/<name>",
  },
  LAM_E_ASSET_NOT_FOUND: {
    exitCode: EXIT.validation,
    description: "No catalog or registry offers the requested asset.",
    hint: "run lamctl search to list the available assets",
  },
  LAM_E_PLATFORM_UNSUPPORTED: {
    exitCode: EXIT.validation,
    description: "An image does not exist for the platform containers run on.",
    hint: "choose an asset or version that supports the platform",
  },
  LAM_E_EULA_REQUIRED: {
    exitCode: EXIT.validation,
    description: "An image requires accepting a license first.",
    hint: "run the command interactively, or set LAM_ACCEPT_EULA=<id> after reading the license",
  },
  LAM_E_GENERATOR_UNTRUSTED: {
    exitCode: EXIT.validation,
    description: "An asset wants to run generator code you have not approved.",
    hint: "review the generator, then pass --allow-generators",
  },
  LAM_E_GENERATOR_TIMEOUT: {
    exitCode: EXIT.validation,
    description: "A generator did not finish in time.",
    hint: "generators must be small pure functions; check it for endless loops",
  },
  LAM_E_GENERATOR_FAILED: {
    exitCode: EXIT.validation,
    description: "A generator failed or returned something lamctl cannot use.",
    hint: "check the parameters of the instance, and the generator of the asset",
  },
  LAM_E_RECORDING_UNSAFE: {
    exitCode: EXIT.validation,
    description: "A recorded payload cannot be sanitized.",
    hint: "exclude the request from the recording, or write its mapping by hand",
  },
  LAM_E_RUNTIME_UNAVAILABLE: {
    exitCode: EXIT.runtimeUnavailable,
    description: "The container runtime is missing, stopped or cannot do what is needed.",
    hint: "check that Docker is installed and running",
  },
  LAM_E_HEALTH_TIMEOUT: {
    exitCode: EXIT.healthTimeout,
    description: "A service did not become ready in time.",
    hint: "check lamctl logs, or allow more time with --wait-timeout",
  },
  LAM_E_SERVICE_FAILED: {
    exitCode: EXIT.healthTimeout,
    description: "A container could not start, or ended before its service was ready.",
    hint: "check lamctl logs <instance> and the parameters of the asset",
  },
  LAM_E_OFFLINE_REQUIRED: {
    exitCode: EXIT.offline,
    description: "Something must be fetched, but lamctl is offline.",
    hint: "run lamctl pull while online",
  },
  LAM_E_INSTANCE_EXISTS: {
    exitCode: EXIT.conflict,
    description: "The project already has an instance with this name.",
    hint: "choose another name with --as <instance>",
  },
  LAM_E_PROJECT_EXISTS: {
    exitCode: EXIT.conflict,
    description: "The folder already contains a lam.yaml.",
    hint: "use --force to replace it",
  },
  LAM_E_LOCKED: {
    exitCode: EXIT.conflict,
    description: "Another lamctl process is changing this project.",
    hint: "wait for it to finish and try again",
  },
  LAM_E_IDENTITY_AMBIGUOUS: {
    exitCode: EXIT.conflict,
    description:
      "Existing containers or volumes could belong to more than one project or instance.",
    hint: "run lamctl clean to see them, and remove the ones you do not need",
  },
  LAM_E_PORT_IN_USE: {
    exitCode: EXIT.conflict,
    description: "A pinned host port is in use by something else.",
    hint: "pin another port under ports: in lam.yaml",
  },
  LAM_E_PROVIDER_IN_USE: {
    exitCode: EXIT.conflict,
    description: "An instance cannot be stopped or removed, because others need it.",
    hint: "include the instances that use it",
  },
  LAM_E_VOLUME_INCOMPATIBLE: {
    exitCode: EXIT.conflict,
    description: "Existing data does not match the engine version.",
    hint: "go back to the previous version and take a snapshot, or run lamctl reset to discard the data",
  },
  LAM_E_DATA_INCOMPLETE: {
    exitCode: EXIT.conflict,
    description: "Volumes of an instance are missing, for example after an interrupted reset.",
    hint: "run lamctl reset <instance> to start with new data",
  },
  LAM_E_RECORDING_STATE: {
    exitCode: EXIT.conflict,
    description: "A mock is already recording, or its recording was lost.",
    hint: "run lamctl mock record <instance> to start again",
  },
  LAM_E_SNAPSHOT_EXISTS: {
    exitCode: EXIT.conflict,
    description: "The instance already has a snapshot with this name.",
    hint: "choose another name; lamctl snapshots lists them",
  },
  LAM_E_SNAPSHOT_INCOMPATIBLE: {
    exitCode: EXIT.conflict,
    description: "The snapshot is from another manifest major version, asset or engine.",
    hint: "use --force to restore it anyway",
  },
  LAM_E_SNAPSHOT_FAILED: {
    exitCode: EXIT.actionFailed,
    description: "A snapshot could not be taken or restored.",
    hint: "check the message above and lamctl logs <instance>",
  },
  LAM_E_ASSET_TEST_FAILED: {
    exitCode: EXIT.actionFailed,
    description: "`lamctl asset test` found that an asset does not do what it promises.",
    hint: "run the command again with -v for details",
  },
  LAM_E_HOOK_FAILED: {
    exitCode: EXIT.actionFailed,
    description: "A `postStart` or `preStop` action failed.",
    hint: "check lamctl logs <instance>; the step is retried on the next lamctl up",
  },
  LAM_E_SEED_FAILED: {
    exitCode: EXIT.actionFailed,
    description: "A seed action failed during this run.",
    hint: "fix the seed content, then run lamctl reset <instance>",
  },
  LAM_E_INTERRUPTED: {
    exitCode: EXIT.interrupted,
    description: "The command was interrupted.",
    hint: "run lamctl up to continue, or lamctl down to stop everything",
  },
  LAM_E_SEED_INCOMPLETE: {
    exitCode: EXIT.actionFailed,
    description: "An earlier seed failed partway and has not been resolved.",
    hint: "run lamctl reset <instance>, or lamctl seed <instance> with --force or --mark-seeded",
  },
} as const satisfies Record<`LAM_E_${string}`, ErrorCodeInfo>;

export type LamErrorCode = keyof typeof ERROR_CODES;

export function isLamErrorCode(value: unknown): value is LamErrorCode {
  return typeof value === "string" && Object.hasOwn(ERROR_CODES, value);
}
