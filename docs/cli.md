# Command line

`lamctl [global flags] <command> [arguments] [flags]`

lamctl runs containers with Docker and its Compose plugin (version 2 or later). Every command
finds the project by looking for `lam.yaml` in the current folder and then in the folders above it.

## Global flags

| Flag               | Meaning                                                               |
| ------------------ | --------------------------------------------------------------------- |
| `-C, --cwd <dir>`  | Run as if started in `<dir>`                                          |
| `--json`           | Print one JSON document on stdout, also for errors                    |
| `--offline`        | Make no network requests; fail with exit code 6 if one is needed      |
| `--profile <name>` | Use a profile from `lam.yaml`                                         |
| `-q, --quiet`      | Print results, warnings and errors only                               |
| `-v, --verbose`    | Print more details                                                    |
| `--debug`          | Print stack traces and write a log to `.lam/logs` (the last ten stay) |
| `--no-color`       | Print without colors; setting `NO_COLOR` does the same                |
| `-y, --yes`        | Answer yes to confirmations, but not to licences                      |

Results go to stdout. Notices, warnings and errors go to stderr.

## Commands

### `lamctl init [--name <name>] [--force] [--interactive]`

Creates `lam.yaml` and the folder `lam/`, and adds `.lam/` and `.env.lam` to `.gitignore`. It also
adds a line to `.gitattributes` that keeps the files in `lam/` identical on every operating system.
The project is named after the folder unless you pass `--name`. An existing `lam.yaml` is only
replaced with `--force`.

`--interactive` (`-i`) first looks at the project: `application*.yml` and `.properties`, `package.json`,
`*.csproj` and Compose files. It then shows the built-in assets, with those selected that the project
mentions. For a Spring project it also sets up `application-lam.yml` and the profile `lam`, for .NET
`appsettings.Lam.json`.

### `lamctl install [refs…]`

```bash
lamctl install postgres@16 --as db --with user=app databases=app,audit --port postgres=5433
lamctl install redis postgres
lamctl install ./lam/assets/crm.lam.yaml
```

Adds assets to `lam.yaml` and pins them in `lam.lock`. Comments and formatting of `lam.yaml` stay as
they are. Commit both files. The images are downloaded right away, so Docker must be running. If the
project is running, the new instances are started too.

| Flag                      | Meaning                                                                           |
| ------------------------- | --------------------------------------------------------------------------------- |
| `--as <instance>`         | Name of the instance. Default: the name of the asset                              |
| `--with <key=value…>`     | Parameters. Separate list items with commas, or write JSON                        |
| `--port <name=hostPort…>` | Fixed host ports                                                                  |
| `--no-up`                 | Do not start the instance in a running project                                    |
| `--frozen-lockfile`       | For CI: fail if `lam.lock` does not match, and change nothing                     |
| `--allow-generators`      | Approve the code of assets from outside the catalog ([more](files.md#generators)) |

`--as`, `--with` and `--port` need exactly one reference, written before them. A file path is
relative to the folder you are in.

Without references, `lamctl install` brings `lam.lock` in line with `lam.yaml`. Instances that did not
change keep their pins, even if an image tag has moved in the meantime. A changed local manifest,
or a file it uses, is locked again with a notice.

Two instances of one asset produce the same variables. `lamctl install` then warns and suggests a
prefix to add under `env.prefix`.

### `lamctl update [instances…] [--allow-generators]`

Moves instances to what their references give now, and shows every change to a manifest and its
files:

- assets from a registry, a Git repository or npm: the newest version within the range in
  `lam.yaml`, or the current content of the same tag
- built-in assets: the version that comes with the installed `lamctl`. `postgres@16` chooses the
  version of PostgreSQL, not of the asset; `postgres@manifest:1.2.0` keeps the asset itself
- images: the current build of the same tag
- API descriptions from the internet

When an asset gets a new major version that you did not ask for in `lam.yaml`, lamctl lists the
parameters and outputs that are gone or changed, and asks. If your parameters no longer fit, or you
say no, `lam.yaml` and `lam.lock` stay as they are. Changed code of a generator needs
`--allow-generators` again. Nothing is restarted: run `lamctl up` afterwards.

### `lamctl uninstall <instances…> [--purge]` (`rm`)

Stops the containers of instances and removes them from `lam.yaml` and `lam.lock`. Their data is kept
unless you pass `--purge`, which lists volumes and snapshots and asks before it deletes them. It refuses while `env.vars` or another instance
still refers to them.

### `lamctl list` (`ls`)

Shows the instances with their version, source, state and host ports. A port is `auto` until lamctl
has chosen one.

### `lamctl info <asset|instance>`

Describes an asset, or an instance of the project with its parameter values: parameters, outputs,
services, images, ports and volumes. Secret values appear as `••••` unless you pass
`--show-secrets`.

### `lamctl search [query]`

Searches names, titles, tags and descriptions of the built-in assets and of all registries. An asset
of a registry is shown as `<registry>/<name>`, which is how to install it.

### `lamctl up [instances…] [--wait-timeout <duration>] [--recreate] [--no-seed] [--dry-run] [--allow-generators]`

Starts the project and waits until every service is ready. Images are downloaded first when they are
missing. Services start after the ones they depend on, and only services whose configuration changed
are replaced. Running `lamctl up` again when nothing changed does nothing.

- With instance names or `--profile`, only those instances and what they depend on are started.
- Without them, containers of instances that are disabled or no longer in `lam.yaml` are removed.
  Their data is kept.
- `--wait-timeout` limits the wait for each service, for example `90s`.
- New data gets the [seed](files.md#seeds) of `lam.yaml` once. `--no-seed` leaves that to the next
  `lamctl up`.
- `--dry-run` shows what would happen and checks ports and images, without changing anything.

Finally lamctl writes the files listed under `env.outputs` in `lam.yaml` and prints their paths. They
contain the variables of the selected instances and of those that were already running. An explicit
`--profile` limits them to its members. Missing files are written again, without touching containers.

lamctl adds each file to `.gitignore`. It asks before it replaces a file that it did not write or that
is under version control. Without a terminal it stops before anything changes, unless you pass
`--yes`.

When something fails, everything that works keeps running, and the next `lamctl up` continues from
there. After Ctrl-C, lamctl names the containers that remain.

### `lamctl down [instances…] [--volumes] [--force]`

Stops and removes containers. Data is kept unless you pass `--volumes`, which lists the data and
asks first. If a `preStop` step of an asset fails, its containers keep running. `--force` stops them
anyway and never deletes data.

lamctl refuses to stop an instance that another running one [requires](files.md#requirements).

### `lamctl restart [instances…]`

Replaces containers, including those of instances that use the given ones. Data is kept.

### `lamctl seed [instances…] [--force | --mark-seeded]`

Starts the project if necessary and loads the [seed files](files.md#seeds) into instances that were
never seeded. Without names it looks at every instance that has a seed.

- `--force` runs the seed again, on the data as it is.
- `--mark-seeded` runs nothing. It records that the current data needs no seed.

lamctl never repeats a seed on its own, because scripts are rarely safe to run twice:

| Situation                                          | What `lamctl up` does                            |
| -------------------------------------------------- | ------------------------------------------------ |
| The data is new                                    | Runs the seed                                    |
| The seed files changed since                       | Says so, and leaves the data alone               |
| Data exists, but `.lam/` was deleted               | Warns, and leaves the data alone                 |
| The seed failed or was interrupted partway through | Exits with `LAM_E_SEED_INCOMPLETE` (exit code 8) |

`lamctl seed --force`, `lamctl seed --mark-seeded` or `lamctl reset` resolves the last three.

### `lamctl reset [instances…]`

Deletes the data of instances, or of the whole project, and starts them again with their seed. It
lists the volumes and asks first; without a terminal it needs `--yes`. Running instances that use
the given ones are restarted and keep their own data. If something fails, they stay stopped and lamctl
says how to start them.

### `lamctl snapshot <instance> [name]` and `lamctl snapshot --all [name]`

Saves the data of an instance in `.lam/snapshots`. Only data on disk counts: `redis` keeps its entries
there when it has `persistence: aof`. The name defaults to the current time. With
`--all`, every instance that keeps data is saved under the same name. If one fails, the others are
still saved, and the command fails at the end.

PostgreSQL is saved with its own tools while it runs. For other assets lamctl stops the instance and
those that use it, copies the volumes and starts them again.

### `lamctl restore <instance> <name> [--force]` and `lamctl restore --all <name>`

Replaces the data of an instance with a snapshot, after a confirmation. The snapshot is checked
first, and loaded into new volumes. The original volumes are deleted only when the instance works
with the restored ones. If anything fails, the instance is stopped and `lamctl up` continues with the
original data.

A snapshot of another major version of the asset is refused unless you pass `--force`. Copied
volumes only fit the engine version that wrote them, and `--force` does not change that. Snapshots
of PostgreSQL also load into a newer version. That is how to upgrade it:

```sh
lamctl snapshot db before-upgrade   # still with the old version
# change the version in lam.yaml
lamctl restore db before-upgrade
```

### `lamctl snapshots [instance]`

Lists snapshots with their size and time.

### `lamctl status [--watch]` (`ps`)

Shows the state, health, host ports and uptime of every service.

`--watch` (`-w`) keeps the table up to date and adds the use of processor and memory. Select a service with
the arrow keys. `l` shows its logs and `r` restarts its instance, together with those that use it. `q` ends
the view, but nothing in the project. Without a terminal a new table is printed every five seconds, and with
`--json` one line of JSON.

### `lamctl diff [instances…]`

Shows what `lamctl up` would change, and why, without changing anything. This includes the files under
`env.outputs`, but not the values in them.

### `lamctl logs [targets…] [-f | --follow] [--since <time>] [--tail <lines>]`

Prints the output of containers. A target is an instance or `<instance>/<service>`. `--since` takes
a duration such as `10m` or a time. With `--json`, every line is a JSON document of its own.

### `lamctl exec <target> -- <command…>`

Runs a command in a container and returns its exit code:

```bash
lamctl exec db -- psql -U lam -c "select 1"
```

### `lamctl env [--format <format>] [--shell <name>] [--write]`

Prints the variables your application needs, with real credentials. Nothing is started. For
instances that do not run, lamctl uses the ports of the last time and says so.

| Format              | For                                                                   |
| ------------------- | --------------------------------------------------------------------- |
| `dotenv`            | `.env` files (the default)                                            |
| `shell`             | bash, zsh, fish and PowerShell                                        |
| `json`              | Scripts                                                               |
| `spring-properties` | Spring Boot, `application-<profile>.properties`                       |
| `spring-yaml`       | Spring Boot, `application-<profile>.yml` ([guide](spring-boot.md))    |
| `dotnet-json`       | .NET, `appsettings.<environment>.json`; `A:B` becomes a nested object |

To set the variables in your current shell:

```sh
eval "$(lamctl env --format shell)"            # bash, zsh
lamctl env --format shell | source             # fish
lamctl env --shell pwsh | Invoke-Expression    # PowerShell
```

lamctl recognizes the shell from the environment. `--shell` selects one of `bash`, `zsh`, `fish` and
`pwsh`. In `env.outputs` the file extension decides: `.ps1`, `.fish`, or bash for everything else.

`--write` writes the files under `env.outputs`, as `lamctl up` does.

In `dotenv` files, quotes are only used where they are needed, because Spring and
`docker run --env-file` do not understand them. Values that combine `'` with `"`, `$` or `\` and
need quotes follow the rules of Docker Compose, which npm `dotenv` reads differently. Use `lamctl run`
for such values.

### `lamctl run [--no-up] -- <command…>`

Starts the project like `lamctl up`, then runs a command with the `dotenv` variables:

```sh
lamctl run -- npm start
```

- The command gets your environment too. Variables of lamctl win, and lamctl names the ones it replaces.
- It uses your terminal directly. lamctl prints its own messages to stderr only.
- `lamctl run` ends with the exit code of the command, or 128 plus the number of the signal that ended
  it. Ctrl-C and other signals go to the command, which decides what to do.
- `--no-up` starts nothing and uses what `lamctl env` would print.
- The containers keep running afterwards.

The program can print the credentials it receives. lamctl does not filter its output.

### `lamctl outputs <instance> [key] [--internal] [--show-secrets]`

Prints how to reach an instance, or one value for use in scripts. `--internal` shows the addresses
other containers of the project use. Secrets, and everything that contains one, appear as `••••`
unless you pass `--show-secrets`.

Some assets also offer files, such as the certificate of `azure-cosmos`. `lamctl outputs cosmos cert`
copies it to `.lam/exports/` and prints its path. The instance has to run.

### `lamctl shell <instance>` and `lamctl open <instance>`

`shell` opens the client the asset prefers, such as `psql`, or `sh` when the container has none.
`open` shows the web interface of an asset in your browser, if it has one.

### `lamctl pull [--all-platforms]`

Download everything the project needs, so that it works [offline](offline.md): asset definitions,
API descriptions, and the images of all instances. `--all-platforms` gets the images for both amd64
and arm64, and lists those that do not exist for one of them. Asks for licences first.

### `lamctl cache save`, `load [file]`, `ls` and `prune`

Keep images as files in `~/.lam/cache/images`. `load` compares each file with `lam.lock` before
Docker sees it. `prune` deletes what no known project uses, after a confirmation.

### `lamctl bundle [-o | --output <file>] [--all-platforms]`

Write one file with everything the project needs, by default `lam-bundle.tar`.

### `lamctl bundle load <file>`

Load a bundle in a checkout of the same project. Everything in it is compared with `lam.lock`
first. See [Working offline](offline.md#moving-a-project-to-a-computer-without-internet).

### `lamctl doctor`

Look for what could keep `lamctl up` from working. Changes nothing. Exits with 0 when there are only
warnings, and otherwise with the code of the first failure. `--json` prints
`{ ok, checks: [{ id, status, message, hint, code }] }`, with the status `pass`, `warn` or `fail`.

### `lamctl clean`

Lists containers and networks that nothing uses any more and removes them after you agree: those of
projects whose folder is gone, and of instances that left this project. Data stays, and so does
everything whose owner is not certain.

### `lamctl mock record <instance> [--target <url>]`

Passes requests on to the real API and remembers the answers. The target defaults to
`recordTarget` in `lam.yaml`. Fails while offline. See [Mocking third-party APIs](mocks.md).

### `lamctl mock replay <instance>`

Stops recording and saves the answers in the folder of the mock, without secrets. Without a
recording, it only makes the mock read its files again. Exits with 3 and saves nothing when a
secret might remain.

### `lamctl mock requests <instance> [--unmatched] [--since <duration>]`

Lists the requests a mock received, the latest first. For those no stub answered, it shows the
closest stub and what differs.

### `lamctl import compose <file>`

Adds the services of a Compose file to `lam.yaml`, or creates one. Services with an image lamctl knows, such as
`postgres:16-alpine`, become instances of built-in assets, with their user, password, databases and ports.
Every other image gets a manifest in `lam/assets/`. You see all of it, and what is not carried over, before
anything is written. `--yes` writes at once.

Services that are built from source are left out: run them with [`lamctl run`](#lamctl-run-no-up-command). Values
from your shell or a `.env` file are not used, because `lam.yaml` is committed; the list names them.

### `lamctl export compose [-o | --output <file>]`

Writes a Compose file that works without lamctl. The files it needs are copied to a folder next to it.
The export contains the credentials of the project.

### `lamctl completion <shell>`

Prints a script for `bash`, `zsh`, `fish` or `pwsh` that completes commands, flags, instances, profiles and
assets with the Tab key. [Getting started](getting-started.md#complete-commands-with-tab) shows where it goes.

### `lamctl version`

Shows the versions of the CLI and its core, and the runtime. `lamctl --version` prints only the first.

### `lamctl asset new <name> [--from <asset>]`

Creates `lam/assets/<name>.lam.yaml` with a README and a file for checks. `--from` starts with a
copy of another asset, such as `--from postgres`. In a folder with a `registry.yaml` the asset gets
a folder of its own, `assets/<name>/`. See [Writing assets](custom-assets.md).

### `lamctl asset validate <file>`

Checks a manifest and shows what it would run with its defaults. `<file>` can also be a folder with
an `asset.lam.yaml`. It starts nothing and runs no code of the asset.

### `lamctl asset test <file> [--allow-generators]`

Starts the asset in a temporary project, waits until it is ready, checks its ports and outputs and
your own checks, restarts it, saves and restores its data if it has any, and removes everything.

### `lamctl registry [--global] add <name> <address>`, `remove <name>`, `list` and `sync`

Says where the assets of your team are: a Git repository, or a scope of an npm registry.

```bash
lamctl registry add team https://github.com/acme/lam-assets.git
lamctl registry add acme @acme
lamctl install team/customer-profile@^2
```

The commands work with `registries:` in `lam.yaml`, or with `~/.lam/config.yaml` after `--global`.
`add` fetches the repository before it writes anything. `sync` gets the latest state of all Git
repositories, which `lamctl search` and an offline `lamctl install` then use.

## Exit codes

| Code | Meaning                                             |
| ---- | --------------------------------------------------- |
| 0    | Success                                             |
| 1    | Unexpected error                                    |
| 2    | Wrong usage of the command line                     |
| 3    | `lam.yaml`, `lam.lock` or a manifest is not valid   |
| 4    | The container runtime is not available              |
| 5    | A service failed or was not ready in time           |
| 6    | Something must be downloaded, but lamctl is offline |
| 7    | Conflict, such as a port in use or a locked project |
| 8    | A hook, seed or snapshot failed                     |
| 130  | Interrupted                                         |

`lamctl run` and `lamctl exec` return the exit code of the program they run.

[Error codes](errors.md) lists the reasons behind them.

## Settings

From strongest to weakest: command line, environment variable, `settings` in `lam.yaml`, `settings`
in `~/.lam/config.yaml`, default.

| Setting       | Environment variable | Default       |
| ------------- | -------------------- | ------------- |
| `offline`     | `LAM_OFFLINE=1`      | `false`       |
| `waitTimeout` | `LAM_WAIT_TIMEOUT`   | `120s`        |
| `bindAddress` | `LAM_BIND_ADDRESS`   | `127.0.0.1`   |
| `portRange`   | `LAM_PORT_RANGE`     | `20000-29999` |

`offline` is different: every source can turn it on, and none can turn it off again.

`LAM_ACCEPT_EULA=<id>[,<id>]` accepts licences for one run, see [Azure locally](azure.md#licences).

`LAM_HOME` moves the folder `~/.lam`, which holds the global configuration and the cache.
