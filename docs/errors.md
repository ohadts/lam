# Error codes

<!-- Generated from packages/core/src/errors/codes.ts by `pnpm generate`. Do not edit. -->

Every error lamctl reports has a stable code. The exit code is what the `lamctl` process returns.

| Code | Exit | Meaning | What to do |
| --- | --- | --- | --- |
| `LAM_E_INTERNAL` | 1 | An unexpected error inside lamctl. | run again with --debug and report the output as a bug |
| `LAM_E_FETCH_FAILED` | 1 | An artifact could not be downloaded or is not available for download. | check the network connection and try again |
| `LAM_E_COMMAND_FAILED` | 1 | The program given to lamctl run cannot be started. | check its name, and that it is installed and on the PATH |
| `LAM_E_USAGE` | 2 | The command line is not valid. | run the command with --help |
| `LAM_E_CONFIRMATION_REQUIRED` | 2 | The command needs a confirmation it did not get. | run it in a terminal and answer yes, or pass --yes |
| `LAM_E_SELECTION_INVALID` | 2 | A command names an instance or profile that cannot be selected. | run lamctl list to see the instances of the project |
| `LAM_E_SNAPSHOT_NOT_FOUND` | 2 | There is no snapshot with this name. | run lamctl snapshots to list them |
| `LAM_E_SNAPSHOT_CORRUPT` | 3 | A snapshot is damaged or incomplete. Nothing was changed. | restore another snapshot; lamctl snapshots lists them |
| `LAM_E_ARCHIVE_INVALID` | 3 | A bundle or image archive is incomplete or not one lamctl made. Nothing was imported. | create or copy the file again |
| `LAM_E_FILE_UNREADABLE` | 3 | A file lamctl needs does not exist or cannot be read. | check that the path exists and that you may read it |
| `LAM_E_PROJECT_NOT_FOUND` | 3 | There is no lam.yaml at the given location. | run lamctl init to create one, or use -C &lt;dir> to select another project |
| `LAM_E_YAML_SYNTAX` | 3 | A YAML file cannot be parsed. | fix the YAML syntax at the reported position |
| `LAM_E_YAML_DUPLICATE_KEY` | 3 | The same key appears twice in one YAML mapping. | remove or rename one of the two entries |
| `LAM_E_VERSION_UNSUPPORTED` | 3 | A file uses a format version this lamctl release does not know. | upgrade lamctl to a release that supports this format version |
| `LAM_E_SCHEMA_INVALID` | 3 | A value has the wrong type or shape for its field. | compare the field with the file reference in the documentation |
| `LAM_E_KEY_UNKNOWN` | 3 | A file contains a field lamctl does not define. | remove the field or correct its spelling |
| `LAM_E_VALIDATION` | 3 | A file has several different problems, listed individually. | fix the listed problems and run the command again |
| `LAM_E_NAME_INVALID` | 3 | A name contains characters that are not allowed. | use lowercase letters, digits and hyphens, starting with a letter |
| `LAM_E_NAME_RESERVED` | 3 | An instance uses a name reserved by lamctl (`lam`, `all`, `self`). | choose another instance name |
| `LAM_E_NAME_DUPLICATE` | 3 | Two items that need distinct names or paths share one. | give each item its own name |
| `LAM_E_REF_INVALID` | 3 | An asset reference does not match any supported form. | use a name (postgres@16), ./path/x.lam.yaml, git+https://…#path@ref or npm:package@range |
| `LAM_E_REFERENCE_UNKNOWN` | 3 | Something refers to an instance, service, port or other item that is not declared. | declare the item or correct the reference |
| `LAM_E_DEPENDENCY_CYCLE` | 3 | Services or assets depend on each other in a circle. | remove one of the dependencies in the cycle |
| `LAM_E_REQUIREMENT_UNMET` | 3 | An asset requires another one that is missing, disabled, unsuitable or ambiguous. | install the required asset, or name an instance under with._requires in lam.yaml |
| `LAM_E_REGEX_INVALID` | 3 | A pattern is not a valid regular expression. | correct the pattern; it uses JavaScript regular expression syntax |
| `LAM_E_INTERPOLATION_SYNTAX` | 3 | A `${…}` expression is malformed. | write $${ to produce a literal ${ |
| `LAM_E_INTERPOLATION_UNKNOWN_ROOT` | 3 | A `${…}` expression starts with a name that is not available there. | write $${ to produce a literal ${, or use one of the available roots |
| `LAM_E_INTERPOLATION_UNRESOLVED` | 3 | A `${…}` expression points at something that has no value. | correct the path or add a default, e.g. ${params.name ?? "value"} |
| `LAM_E_INTERPOLATION_FILTER` | 3 | An interpolation filter is unknown or cannot process its input. | available filters: upper, lower, json, base64, urlencode, join(",") |
| `LAM_E_INTERPOLATION_CYCLE` | 3 | Outputs refer to each other in a circle. | remove one of the references in the cycle |
| `LAM_E_TEMPLATE_INVALID` | 3 | A file template is malformed or uses something that has no value. | available helpers: each, if, unless, json, eq; write \{{ for a literal {{ |
| `LAM_E_PARAM_UNKNOWN` | 3 | A parameter is not declared by the asset. | run lamctl info &lt;asset> to list its parameters |
| `LAM_E_PARAM_INVALID` | 3 | A parameter value does not satisfy the asset's rules for it. | run lamctl info &lt;asset> to see the accepted values |
| `LAM_E_PARAM_REQUIRED` | 3 | A parameter without a default was not given a value. | set the parameter under with: in lam.yaml |
| `LAM_E_IMAGE_UNTAGGED` | 3 | A container image has no explicit tag, or uses `latest`, without opting in. | pin a tag, or set allowLatest: true on the service |
| `LAM_E_PROBE_MISSING` | 3 | A service exposes ports but declares no readiness probe. | add a readiness block, e.g. readiness: { tcp: { port: &lt;name> } } |
| `LAM_E_MANIFEST_FORBIDDEN` | 3 | A manifest asks for host access or privileges lamctl never grants, such as a writable host mount or a privileged container. | remove the setting; assets only get read-only mounts and an unprivileged container |
| `LAM_E_PATH_ESCAPE` | 3 | A path leaves its permitted root. | use a relative path with forward slashes that stays inside the folder |
| `LAM_E_ENV_COLLISION` | 3 | Two sources produce the same environment variable (compared case-insensitively). | set env.prefix for one of the instances in lam.yaml |
| `LAM_E_EDIT_FAILED` | 3 | lam.yaml cannot be edited automatically without changing its meaning. | make the change by hand |
| `LAM_E_DIGEST_MISMATCH` | 3 | An artifact does not match its recorded digest. | fetch the artifact again; do not use the current copy |
| `LAM_E_LOCK_MISMATCH` | 3 | lam.lock is missing, out of date, or disagrees with the content of an asset. | run lamctl install, or lamctl update &lt;instance> to accept new content |
| `LAM_E_AMBIGUOUS_ASSET` | 3 | Several registries offer an asset with this name. | use the qualified form &lt;registry>/&lt;name> |
| `LAM_E_ASSET_NOT_FOUND` | 3 | No catalog or registry offers the requested asset. | run lamctl search to list the available assets |
| `LAM_E_PLATFORM_UNSUPPORTED` | 3 | An image does not exist for the platform containers run on. | choose an asset or version that supports the platform |
| `LAM_E_EULA_REQUIRED` | 3 | An image requires accepting a license first. | run the command interactively, or set LAM_ACCEPT_EULA=&lt;id> after reading the license |
| `LAM_E_GENERATOR_UNTRUSTED` | 3 | An asset wants to run generator code you have not approved. | review the generator, then pass --allow-generators |
| `LAM_E_GENERATOR_TIMEOUT` | 3 | A generator did not finish in time. | generators must be small pure functions; check it for endless loops |
| `LAM_E_GENERATOR_FAILED` | 3 | A generator failed or returned something lamctl cannot use. | check the parameters of the instance, and the generator of the asset |
| `LAM_E_RECORDING_UNSAFE` | 3 | A recorded payload cannot be sanitized. | exclude the request from the recording, or write its mapping by hand |
| `LAM_E_RUNTIME_UNAVAILABLE` | 4 | The container runtime is missing, stopped or cannot do what is needed. | check that Docker is installed and running |
| `LAM_E_HEALTH_TIMEOUT` | 5 | A service did not become ready in time. | check lamctl logs, or allow more time with --wait-timeout |
| `LAM_E_SERVICE_FAILED` | 5 | A container could not start, or ended before its service was ready. | check lamctl logs &lt;instance> and the parameters of the asset |
| `LAM_E_OFFLINE_REQUIRED` | 6 | Something must be fetched, but lamctl is offline. | run lamctl pull while online |
| `LAM_E_INSTANCE_EXISTS` | 7 | The project already has an instance with this name. | choose another name with --as &lt;instance> |
| `LAM_E_PROJECT_EXISTS` | 7 | The folder already contains a lam.yaml. | use --force to replace it |
| `LAM_E_LOCKED` | 7 | Another lamctl process is changing this project. | wait for it to finish and try again |
| `LAM_E_IDENTITY_AMBIGUOUS` | 7 | Existing containers or volumes could belong to more than one project or instance. | run lamctl clean to see them, and remove the ones you do not need |
| `LAM_E_PORT_IN_USE` | 7 | A pinned host port is in use by something else. | pin another port under ports: in lam.yaml |
| `LAM_E_PROVIDER_IN_USE` | 7 | An instance cannot be stopped or removed, because others need it. | include the instances that use it |
| `LAM_E_VOLUME_INCOMPATIBLE` | 7 | Existing data does not match the engine version. | go back to the previous version and take a snapshot, or run lamctl reset to discard the data |
| `LAM_E_DATA_INCOMPLETE` | 7 | Volumes of an instance are missing, for example after an interrupted reset. | run lamctl reset &lt;instance> to start with new data |
| `LAM_E_RECORDING_STATE` | 7 | A mock is already recording, or its recording was lost. | run lamctl mock record &lt;instance> to start again |
| `LAM_E_SNAPSHOT_EXISTS` | 7 | The instance already has a snapshot with this name. | choose another name; lamctl snapshots lists them |
| `LAM_E_SNAPSHOT_INCOMPATIBLE` | 7 | The snapshot is from another manifest major version, asset or engine. | use --force to restore it anyway |
| `LAM_E_SNAPSHOT_FAILED` | 8 | A snapshot could not be taken or restored. | check the message above and lamctl logs &lt;instance> |
| `LAM_E_ASSET_TEST_FAILED` | 8 | `lamctl asset test` found that an asset does not do what it promises. | run the command again with -v for details |
| `LAM_E_HOOK_FAILED` | 8 | A `postStart` or `preStop` action failed. | check lamctl logs &lt;instance>; the step is retried on the next lamctl up |
| `LAM_E_SEED_FAILED` | 8 | A seed action failed during this run. | fix the seed content, then run lamctl reset &lt;instance> |
| `LAM_E_INTERRUPTED` | 130 | The command was interrupted. | run lamctl up to continue, or lamctl down to stop everything |
| `LAM_E_SEED_INCOMPLETE` | 8 | An earlier seed failed partway and has not been resolved. | run lamctl reset &lt;instance>, or lamctl seed &lt;instance> with --force or --mark-seeded |
