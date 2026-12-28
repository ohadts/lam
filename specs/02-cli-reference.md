# 02 — CLI reference

General form: `lamctl [global flags] <command> [args] [flags]`

## Global flags

| Flag | Meaning |
|---|---|
| `-C, --cwd <dir>` | Run as if started in `<dir>` |
| `--json` | Machine-readable output on stdout (every command that prints data supports it) |
| `--offline` | Forbid external access, allowing local probes and service traffic; fail with `LAM_E_OFFLINE_REQUIRED` if something must be fetched |
| `--profile <name>` | Select a profile and its dependencies for scoped commands (see 03-project-file §5) |
| `-q, --quiet` / `-v, --verbose` / `--debug` | Output level; `--debug` shows stack traces and writes `.lam/logs/` |
| `--no-color` | Also respected via `NO_COLOR` env |
| `-y, --yes` | Assume yes for confirmations |

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Generic / unexpected error |
| 2 | Usage error (bad args) |
| 3 | Validation error (lam.yaml / manifest / params) |
| 4 | Runtime unavailable (Docker not installed / not running) |
| 5 | Health check timeout |
| 6 | Offline requirement violated (something must be fetched) |
| 7 | Conflict (port in use, lock held, name collision, incompatible volume or snapshot) |
| 8 | Hook or seed action failed |
| 130 | Interrupted (Ctrl-C) — temporary files and locks are cleaned up; started containers and recovery records are kept |

Codes added for recovery and safety checks:

| Error | Exit | When |
|---|---|---|
| `LAM_E_HOOK_FAILED` | 8 | A `postStart` or `preStop` action failed |
| `LAM_E_SEED_FAILED` | 8 | A seed action failed during this run |
| `LAM_E_SEED_INCOMPLETE` | 8 | An earlier seed failed partway and has not been resolved |
| `LAM_E_VOLUME_INCOMPATIBLE` | 7 | Existing data does not match the engine version |
| `LAM_E_SNAPSHOT_INCOMPATIBLE` | 7 | The snapshot is from another manifest major version |
| `LAM_E_RECORDING_UNSAFE` | 3 | A recorded payload cannot be sanitized |
| `LAM_E_PATH_ESCAPE` | 3 | A path leaves its permitted root |
| `LAM_E_DIGEST_MISMATCH` | 3 | An artifact does not match its recorded digest |

## Commands

### Project

| Command | Description |
|---|---|
| `lamctl init [--name <n>] [--interactive]` | Create `lam.yaml`, `lam/` folder, add `.lam/` and `.env.lam` to `.gitignore`. Refuses if lam.yaml exists (unless `--force`). Interactive wizard in stage 11. |
| `lamctl install <ref…> [--as <instance>] [--with k=v…] [--port name=hostPort…] [--no-up]` | Add assets. `<ref>` forms: `postgres`, `postgres@16`, `./path/x.lam.yaml`, `git+https://…#path@ref`, `npm:@team/lam-asset-foo@^1`, `<registry>/<name>`. Resolves, validates, updates lam.yaml (preserving comments) and lam.lock, pre-pulls images unless `--offline`. If the project is running, starts only the new instance unless `--no-up`. No args → install everything in lam.yaml/lam.lock (like `npm install`). |
| `lamctl install --frozen-lockfile` | No refs or editing flags. Require an exact, complete lock for this platform. Missing lock, drift or changed local inputs fail before writes or runtime changes (exit 3, `LAM_E_LOCK_MISMATCH`). Verified missing artifacts may be fetched online. |
| `lamctl uninstall <instance…> [--purge]` | Stop and remove owned containers, update YAML and lock, retain data. `--purge` lists and confirms deletion of owned volumes and snapshots (`-y` allowed). Refuse removal of shared dependencies still in use. |
| `lamctl update [instance…]` | Re-resolve to newest manifest versions allowed by the ref range; show diff; update lock. Built-ins may move to a new manifest major: list the breaking changes and confirm first (unless `-y`). |
| `lamctl list` (`ls`) | Instances in project: name, type@version, source, state, host ports. |
| `lamctl info <asset-ref\|instance>` | Manifest details: description, parameters (with defaults), outputs, services, images. |
| `lamctl search [query]` | Search builtin catalog + configured registries. |

### Lifecycle

| Command | Description |
|---|---|
| `lamctl diff [instance…]` | Preview additions, service changes with reasons, removals, retained or affected volumes, port and env changes. JSON uses stable sorted arrays and masks secrets. Exit 0 for a successful comparison even with changes. |
| `lamctl up --dry-run [instance…]` | Same diff plus preflight checks for config, dependencies, ports, artifacts, trust and licenses. Print unresolved work and fail with the corresponding exit code if blocked. No prompts, pulls, writes, hooks or starts. |
| `lamctl up [instance…] [--wait-timeout 120s] [--recreate] [--no-seed]` | Plan → apply → wait healthy → run `postStart` hooks → first-time `seed` unless `--no-seed` (leave pending for the next eligible `up`) → render env files. Prints status table + where env files were written. |
| `lamctl down [instance…] [--volumes] [--force]` | Stop and remove containers. Volumes kept unless `--volumes` (confirm unless `-y`). Skip `preStop` on stopped containers. `--force` overrides hook failure only. Volume deletion still requires `--volumes` and confirmation. |
| `lamctl restart [instance…]` | down + up for the given instances, volumes kept. Restarts active consumers of a shared provider too (see 03-project-file §5). |
| `lamctl status` (`ps`) | Per service: state, health, host ports, uptime. `--watch` live view (stage 11). |
| `lamctl logs [instance[/service]…] [-f] [--since 10m] [--tail 200]` | Multiplexed, colour-prefixed logs. |
| `lamctl exec <instance[/service]> -- <cmd…>` | Run a command inside a container (TTY if stdin is a TTY). |
| `lamctl shell <instance>` | Open the asset's preferred client (manifest `shell` field: e.g. `psql`, `redis-cli`, `mongosh`), falling back to `sh`. |
| `lamctl open <instance>` | Open the asset's web UI in a browser if it declares one (RabbitMQ mgmt, Mailpit, Cosmos Data Explorer, WireMock admin). |

### App wiring

| Command | Description |
|---|---|
| `lamctl env [--shell <name>] [--format dotenv\|shell\|json\|spring-properties\|spring-yaml\|dotnet-json] [--write]` | Print (or write per lam.yaml `env.outputs`) connection vars. Requires running instances for dynamic ports, but works from state otherwise. |
| `lamctl run [--no-up] -- <cmd…>` | Ensure `up`, then spawn `<cmd>` with env vars injected, forwarding signals and exit code. |
| `lamctl outputs <instance> [key]` | Print one instance's outputs (host view; `--internal` for container view). |

### Data

| Command | Description |
|---|---|
| `lamctl seed [instance…] [--force \| --mark-seeded]` | Run seed hooks. Default: only instances never seeded; `--force` re-runs; `--mark-seeded` acknowledges existing volume data without running scripts. Mutually exclusive with `--force`. |
| `lamctl reset [instance…]` | Wipe data (remove volumes), re-create, re-seed. Confirm unless `-y`. Restarts active consumers and names them in the confirmation. |
| `lamctl snapshot <instance\|--all> [name]` | Save current data (volume export or asset-defined dump) to `.lam/snapshots`. Name defaults to timestamp. |
| `lamctl restore <instance\|--all> <name> [--force]` | Preflight and confirm replacement. `--force` only overrides manifest-major incompatibility. |
| `lamctl snapshots [instance\|--all]` | List snapshots with size and date. |

> NOTE (ADR-141): `seed` starts what it needs, and `restore` leaves the instance running.
> NOTE (ADR-144): further codes are `LAM_E_DATA_INCOMPLETE` (7), `LAM_E_SNAPSHOT_EXISTS` (7), `LAM_E_SNAPSHOT_FAILED` (8), `LAM_E_SNAPSHOT_NOT_FOUND` (2) and `LAM_E_SNAPSHOT_CORRUPT` (3).

### Mocks (HTTP)

| Command | Description |
|---|---|
| `lamctl mock record <instance> [--target <url>]` | Switch an `http-mock` instance to proxy+record mode. |
| `lamctl mock replay <instance>` | Stop recording, persist recorded mappings into the project's mappings folder, switch to replay. |
| `lamctl mock requests <instance> [--unmatched] [--since <duration>]` | Show requests received (unmatched ones highlighted) — the "why did my mock not match" tool. |

### Offline

| Command | Description |
|---|---|
| `lamctl pull [--all-platforms]` | Pull every image the project needs (and resolve all manifests). |
| `lamctl cache save` / `lamctl cache load [file]` / `lamctl cache ls` / `lamctl cache prune` | Manage the image tarball cache in `~/.lam/cache/images`. |
| `lamctl bundle [-o lam-bundle.tar]` / `lamctl bundle load <file>` | One portable file with manifests + images for an air-gapped machine. |
| `lamctl clean` | Preview orphaned project containers and unused networks with ownership and reason, including those of projects whose directory no longer exists. Confirm removal unless `-y`. Preserve volumes, snapshots, other clones, unknown owners and active instances outside the current profile. |
| `lamctl doctor [--offline]` | Diagnose runtime, ports, disk, memory, images present, lock consistency. Read-only: each finding names the command that fixes it. Exit 0 only when preflight finds no blocking check. Runtime health is verified by `up`. |

### Assets & registries (authoring)

| Command | Description |
|---|---|
| `lamctl asset new <name> [--from postgres]` | Scaffold a manifest in `lam/assets/<name>.lam.yaml`. |
| `lamctl asset validate <file>` | Schema + semantic validation, prints the resolved plan for default params. |
| `lamctl asset test <file>` | Start the asset in an isolated temp project, wait healthy, check outputs, tear down. |
| `lamctl registry [--global] add <name> <git-url\|npm-scope>` / `remove` / `list` / `sync` | Manage project registries by default or global config with `--global`. Apply the same scope to remove, list and sync. |

### Misc

| Command | Description |
|---|---|
| `lamctl import compose <file>` | Preview conversion into catalog and custom assets, report unsupported settings and confirm edits. |
| `lamctl export compose [-o file]` | Write standalone Compose plus portable relative sidecars including generated configs and required mounts. Warn about embedded credentials. No lamctl installation required to start. |
| `lamctl completion <bash\|zsh\|fish\|pwsh>` | Shell completion script. |
| `lamctl version` | CLI version, core version, runtime info. |

## Command safeguards

- lamctl makes no background or update-check requests in v1.
- `--show-secrets` reveals values only for explicit `info` and `outputs` requests.
  `--allow-generators` approves reviewed file/git/npm code during install, update, up or asset test.
  `--yes` cannot grant code trust or accept licenses.
- Destructive confirmations name affected resources. Without a TTY or `--yes`, exit 2
  before mutation. `--force` does not grant deletion consent.
- `install` prefetches required images even with `--no-up`. Offline install requires cached
  inputs. For a running project apply only new requested instances and missing dependencies,
  refresh outputs and preserve healthy peers. Never implicitly reset data.
- `env --format shell --shell <bash|zsh|fish|pwsh>` selects the target shell explicitly.
  `run --no-up` skips all implicit starts. `run` preserves child streams and exit status.

## Output rules

- Human output: concise, aligned tables, colour only when TTY. Spinners only when TTY.
- `--json`: a single JSON document (or NDJSON for streaming commands like `logs -f`),
  nothing else on stdout. Logs/progress go to stderr.
- Every failure ends with a one-line **hint**, e.g.
  `✖ LAM_E_PORT_IN_USE: port 5432 is in use by another process`
  `  hint: pin another port with  lamctl install postgres --port postgres=5433  (or set ports: in lam.yaml)`
