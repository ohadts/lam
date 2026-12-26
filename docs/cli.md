# Command line

`lam [global flags] <command> [arguments] [flags]`

LAM runs containers with Docker and its Compose plugin (version 2 or later). Every command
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

### `lam init [--name <name>] [--force] [--interactive]`

Creates `lam.yaml` and the folder `lam/`, and adds `.lam/` and `.env.lam` to `.gitignore`. It also
adds a line to `.gitattributes` that keeps the files in `lam/` identical on every operating system.
The project is named after the folder unless you pass `--name`. An existing `lam.yaml` is only
replaced with `--force`.

`--interactive` (`-i`) first looks at the project: `application*.yml` and `.properties`, `package.json`,
`*.csproj` and Compose files. It then shows the built-in assets, with those selected that the project
mentions. For a Spring project it also sets up `application-lam.yml` and the profile `lam`, for .NET
`appsettings.Lam.json`.

### `lam install [refs…]`

```bash
lam install postgres@16 --as db --with user=app databases=app,audit --port postgres=5433
lam install redis postgres
lam install ./lam/assets/crm.lam.yaml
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

Without references, `lam install` brings `lam.lock` in line with `lam.yaml`. Instances that did not
change keep their pins, even if an image tag has moved in the meantime. A changed local manifest,
or a file it uses, is locked again with a notice.

Two instances of one asset produce the same variables. `lam install` then warns and suggests a
prefix to add under `env.prefix`.

### `lam update [instances…] [--allow-generators]`

Moves instances to what their references give now, and shows every change to a manifest and its
files:

- assets from a registry, a Git repository or npm: the newest version within the range in
  `lam.yaml`, or the current content of the same tag
- built-in assets: the version that comes with the installed `lam`. `postgres@16` chooses the
  version of PostgreSQL, not of the asset; `postgres@manifest:1.2.0` keeps the asset itself
- images: the current build of the same tag
- API descriptions from the internet

When an asset gets a new major version that you did not ask for in `lam.yaml`, LAM lists the
parameters and outputs that are gone or changed, and asks. If your parameters no longer fit, or you
say no, `lam.yaml` and `lam.lock` stay as they are. Changed code of a generator needs
`--allow-generators` again. Nothing is restarted: run `lam up` afterwards.

### `lam uninstall <instances…> [--purge]` (`rm`)

Stops the containers of instances and removes them from `lam.yaml` and `lam.lock`. Their data is kept
unless you pass `--purge`, which lists volumes and snapshots and asks before it deletes them. It refuses while `env.vars` or another instance
still refers to them.

### `lam list` (`ls`)

Shows the instances with their version, source, state and host ports. A port is `auto` until LAM
has chosen one.

### `lam info <asset|instance>`

Describes an asset, or an instance of the project with its parameter values: parameters, outputs,
services, images, ports and volumes. Secret values appear as `••••` unless you pass
`--show-secrets`.

### `lam search [query]`

Searches names, titles, tags and descriptions of the built-in assets and of all registries. An asset
of a registry is shown as `<registry>/<name>`, which is how to install it.

### `lam up [instances…] [--wait-timeout <duration>] [--recreate] [--no-seed] [--dry-run] [--allow-generators]`

Starts the project and waits until every service is ready. Images are downloaded first when they are
missing. Services start after the ones they depend on, and only services whose configuration changed
are replaced. Running `lam up` again when nothing changed does nothing.

- With instance names or `--profile`, only those instances and what they depend on are started.
- Without them, containers of instances that are disabled or no longer in `lam.yaml` are removed.
  Their data is kept.
- `--wait-timeout` limits the wait for each service, for example `90s`.
- New data gets the [seed](files.md#seeds) of `lam.yaml` once. `--no-seed` leaves that to the next
  `lam up`.
- `--dry-run` shows what would happen and checks ports and images, without changing anything.

Finally LAM writes the files listed under `env.outputs` in `lam.yaml` and prints their paths. They
contain the variables of the selected instances and of those that were already running. An explicit
`--profile` limits them to its members. Missing files are written again, without touching containers.

LAM adds each file to `.gitignore`. It asks before it replaces a file that it did not write or that
is under version control. Without a terminal it stops before anything changes, unless you pass
`--yes`.

When something fails, everything that works keeps running, and the next `lam up` continues from
there. After Ctrl-C, LAM names the containers that remain.

### `lam down [instances…] [--volumes] [--force]`

Stops and removes containers. Data is kept unless you pass `--volumes`, which lists the data and
asks first. If a `preStop` step of an asset fails, its containers keep running. `--force` stops them
anyway and never deletes data.

LAM refuses to stop an instance that another running one [requires](files.md#requirements).

### `lam restart [instances…]`

Replaces containers, including those of instances that use the given ones. Data is kept.

### `lam seed [instances…] [--force | --mark-seeded]`

Starts the project if necessary and loads the [seed files](files.md#seeds) into instances that were
never seeded. Without names it looks at every instance that has a seed.

- `--force` runs the seed again, on the data as it is.
- `--mark-seeded` runs nothing. It records that the current data needs no seed.

LAM never repeats a seed on its own, because scripts are rarely safe to run twice:

| Situation                                          | What `lam up` does                               |
| -------------------------------------------------- | ------------------------------------------------ |
| The data is new                                    | Runs the seed                                    |
| The seed files changed since                       | Says so, and leaves the data alone               |
| Data exists, but `.lam/` was deleted               | Warns, and leaves the data alone                 |
| The seed failed or was interrupted partway through | Exits with `LAM_E_SEED_INCOMPLETE` (exit code 8) |

`lam seed --force`, `lam seed --mark-seeded` or `lam reset` resolves the last three.

### `lam reset [instances…]`

Deletes the data of instances, or of the whole project, and starts them again with their seed. It
lists the volumes and asks first; without a terminal it needs `--yes`. Running instances that use
the given ones are restarted and keep their own data. If something fails, they stay stopped and LAM
says how to start them.

### `lam snapshot <instance> [name]` and `lam snapshot --all [name]`

Saves the data of an instance in `.lam/snapshots`. Only data on disk counts: `redis` keeps its entries
there when it has `persistence: aof`. The name defaults to the current time. With
`--all`, every instance that keeps data is saved under the same name. If one fails, the others are
still saved, and the command fails at the end.

PostgreSQL is saved with its own tools while it runs. For other assets LAM stops the instance and
those that use it, copies the volumes and starts them again.

### `lam restore <instance> <name> [--force]` and `lam restore --all <name>`

Replaces the data of an instance with a snapshot, after a confirmation. The snapshot is checked
first, and loaded into new volumes. The original volumes are deleted only when the instance works
with the restored ones. If anything fails, the instance is stopped and `lam up` continues with the
original data.

A snapshot of another major version of the asset is refused unless you pass `--force`. Copied
volumes only fit the engine version that wrote them, and `--force` does not change that. Snapshots
of PostgreSQL also load into a newer version. That is how to upgrade it:

```sh
lam snapshot db before-upgrade   # still with the old version
# change the version in lam.yaml
lam restore db before-upgrade
```

### `lam snapshots [instance]`

Lists snapshots with their size and time.

### `lam status [--watch]` (`ps`)

Shows the state, health, host ports and uptime of every service.

`--watch` (`-w`) keeps the table up to date and adds the use of processor and memory. Select a service with
the arrow keys. `l` shows its logs and `r` restarts its instance, together with those that use it. `q` ends
the view, but nothing in the project. Without a terminal a new table is printed every five seconds, and with
`--json` one line of JSON.

### `lam diff [instances…]`

Shows what `lam up` would change, and why, without changing anything. This includes the files under
`env.outputs`, but not the values in them.

### `lam logs [targets…] [-f | --follow] [--since <time>] [--tail <lines>]`

Prints the output of containers. A target is an instance or `<instance>/<service>`. `--since` takes
a duration such as `10m` or a time. With `--json`, every line is a JSON document of its own.

### `lam exec <target> -- <command…>`

Runs a command in a container and returns its exit code:

```bash
lam exec db -- psql -U lam -c "select 1"
```

### `lam env [--format <format>] [--shell <name>] [--write]`

Prints the variables your application needs, with real credentials. Nothing is started. For
instances that do not run, LAM uses the ports of the last time and says so.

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
eval "$(lam env --format shell)"            # bash, zsh
lam env --format shell | source             # fish
lam env --shell pwsh | Invoke-Expression    # PowerShell
```

LAM recognizes the shell from the environment. `--shell` selects one of `bash`, `zsh`, `fish` and
`pwsh`. In `env.outputs` the file extension decides: `.ps1`, `.fish`, or bash for everything else.

`--write` writes the files under `env.outputs`, as `lam up` does.

In `dotenv` files, quotes are only used where they are needed, because Spring and
`docker run --env-file` do not understand them. Values that combine `'` with `"`, `$` or `\` and
need quotes follow the rules of Docker Compose, which npm `dotenv` reads differently. Use `lam run`
for such values.

### `lam run [--no-up] -- <command…>`

Starts the project like `lam up`, then runs a command with the `dotenv` variables:

```sh
lam run -- npm start
```

- The command gets your environment too. Variables of LAM win, and LAM names the ones it replaces.
- It uses your terminal directly. LAM prints its own messages to stderr only.
- `lam run` ends with the exit code of the command, or 128 plus the number of the signal that ended
  it. Ctrl-C and other signals go to the command, which decides what to do.
- `--no-up` starts nothing and uses what `lam env` would print.
- The containers keep running afterwards.

The program can print the credentials it receives. LAM does not filter its output.

### `lam outputs <instance> [key] [--internal] [--show-secrets]`

Prints how to reach an instance, or one value for use in scripts. `--internal` shows the addresses
other containers of the project use. Secrets, and everything that contains one, appear as `••••`
unless you pass `--show-secrets`.

Some assets also offer files, such as the certificate of `azure-cosmos`. `lam outputs cosmos cert`
copies it to `.lam/exports/` and prints its path. The instance has to run.

### `lam shell <instance>` and `lam open <instance>`

`shell` opens the client the asset prefers, such as `psql`, or `sh` when the container has none.
`open` shows the web interface of an asset in your browser, if it has one.

### `lam pull [--all-platforms]`

Download everything the project needs, so that it works [offline](offline.md): asset definitions,
API descriptions, and the images of all instances. `--all-platforms` gets the images for both amd64
and arm64, and lists those that do not exist for one of them. Asks for licences first.

### `lam cache save`, `load [file]`, `ls` and `prune`

Keep images as files in `~/.lam/cache/images`. `load` compares each file with `lam.lock` before
Docker sees it. `prune` deletes what no known project uses, after a confirmation.

### `lam bundle [-o | --output <file>] [--all-platforms]`

Write one file with everything the project needs, by default `lam-bundle.tar`.

### `lam bundle load <file>`

Load a bundle in a checkout of the same project. Everything in it is compared with `lam.lock`
first. See [Working offline](offline.md#moving-a-project-to-a-computer-without-internet).

### `lam doctor`

Look for what could keep `lam up` from working. Changes nothing. Exits with 0 when there are only
warnings, and otherwise with the code of the first failure. `--json` prints
`{ ok, checks: [{ id, status, message, hint, code }] }`, with the status `pass`, `warn` or `fail`.

### `lam clean`

Lists containers and networks that nothing uses any more and removes them after you agree: those of
projects whose folder is gone, and of instances that left this project. Data stays, and so does
everything whose owner is not certain.

### `lam mock record <instance> [--target <url>]`

Passes requests on to the real API and remembers the answers. The target defaults to
`recordTarget` in `lam.yaml`. Fails while offline. See [Mocking third-party APIs](mocks.md).

### `lam mock replay <instance>`

Stops recording and saves the answers in the folder of the mock, without secrets. Without a
recording, it only makes the mock read its files again. Exits with 3 and saves nothing when a
secret might remain.

### `lam mock requests <instance> [--unmatched] [--since <duration>]`

Lists the requests a mock received, the latest first. For those no stub answered, it shows the
closest stub and what differs.

### `lam import compose <file>`

Adds the services of a Compose file to `lam.yaml`, or creates one. Services with an image LAM knows, such as
`postgres:16-alpine`, become instances of built-in assets, with their user, password, databases and ports.
Every other image gets a manifest in `lam/assets/`. You see all of it, and what is not carried over, before
anything is written. `--yes` writes at once.

Services that are built from source are left out: run them with [`lam run`](#lam-run-no-up-command). Values
from your shell or a `.env` file are not used, because `lam.yaml` is committed; the list names them.

### `lam export compose [-o | --output <file>]`

Writes a Compose file that works without LAM. The files it needs are copied to a folder next to it.
The export contains the credentials of the project.

### `lam completion <shell>`

Prints a script for `bash`, `zsh`, `fish` or `pwsh` that completes commands, flags, instances, profiles and
assets with the Tab key. [Getting started](getting-started.md#complete-commands-with-tab) shows where it goes.

### `lam version`

Shows the versions of the CLI and its core, and the runtime. `lam --version` prints only the first.

### `lam asset new <name> [--from <asset>]`

Creates `lam/assets/<name>.lam.yaml` with a README and a file for checks. `--from` starts with a
copy of another asset, such as `--from postgres`. In a folder with a `registry.yaml` the asset gets
a folder of its own, `assets/<name>/`. See [Writing assets](custom-assets.md).

### `lam asset validate <file>`

Checks a manifest and shows what it would run with its defaults. `<file>` can also be a folder with
an `asset.lam.yaml`. It starts nothing and runs no code of the asset.

### `lam asset test <file> [--allow-generators]`

Starts the asset in a temporary project, waits until it is ready, checks its ports and outputs and
your own checks, restarts it, saves and restores its data if it has any, and removes everything.

### `lam registry [--global] add <name> <address>`, `remove <name>`, `list` and `sync`

Says where the assets of your team are: a Git repository, or a scope of an npm registry.

```bash
lam registry add team https://github.com/acme/lam-assets.git
lam registry add acme @acme
lam install team/customer-profile@^2
```

The commands work with `registries:` in `lam.yaml`, or with `~/.lam/config.yaml` after `--global`.
`add` fetches the repository before it writes anything. `sync` gets the latest state of all Git
repositories, which `lam search` and an offline `lam install` then use.

## Exit codes

| Code | Meaning                                             |
| ---- | --------------------------------------------------- |
| 0    | Success                                             |
| 1    | Unexpected error                                    |
| 2    | Wrong usage of the command line                     |
| 3    | `lam.yaml`, `lam.lock` or a manifest is not valid   |
| 4    | The container runtime is not available              |
| 5    | A service failed or was not ready in time           |
| 6    | Something must be downloaded, but LAM is offline    |
| 7    | Conflict, such as a port in use or a locked project |
| 8    | A hook, seed or snapshot failed                     |
| 130  | Interrupted                                         |

`lam run` and `lam exec` return the exit code of the program they run.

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
