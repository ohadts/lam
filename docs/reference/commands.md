# All commands

<!-- Generated from the program by `pnpm generate`. Do not edit. -->

What `lam help <command>` shows. [Command line](../cli.md) explains the commands in more detail.

## Global flags

| Flag | Meaning |
| --- | --- |
| `--version` | print the version |
| `-C, --cwd <dir>` | run as if started in &lt;dir> |
| `--json` | print one JSON document on stdout |
| `--offline` | make no network requests |
| `--profile <name>` | select a profile from lam.yaml |
| `-q, --quiet` | print results and errors only |
| `-v, --verbose` | print more details |
| `--debug` | print stack traces and write a log to .lam/logs |
| `--no-color` | print without colors |
| `-y, --yes` | answer yes to confirmations |

## `lam init`

Create lam.yaml in the current folder.

```text
lam init [options]
```

| Flag | Meaning |
| --- | --- |
| `--name <name>` | project name; default: the name of the folder |
| `--force` | replace an existing lam.yaml |
| `-i, --interactive` | look at the project and choose its assets from a list |

## `lam install`

Add assets to the project, or install what lam.yaml and lam.lock describe.

```text
lam install [options] [refs...]
```

Also: `lam i`

| Argument | Meaning |
| --- | --- |
| `refs` | assets, such as postgres@16 or ./lam/assets/crm.lam.yaml |

| Flag | Meaning |
| --- | --- |
| `--as <instance>` | name of the new instance |
| `--with <key=value...>` | parameters of the asset |
| `--port <name=hostPort...>` | fixed host ports |
| `--no-up` | do not start the new instance in a running project |
| `--frozen-lockfile` | fail when lam.lock does not match, and change nothing |
| `--allow-generators` | approve the code that assets from outside the catalog run; review it first |

## `lam uninstall`

Remove instances from the project; their data is kept.

```text
lam uninstall [options] <instances...>
```

Also: `lam rm`

| Flag | Meaning |
| --- | --- |
| `--purge` | also delete their data and snapshots, after a confirmation |

## `lam update`

Move to newer assets, images and API descriptions, and show what changed.

```text
lam update [options] [instances...]
```

| Flag | Meaning |
| --- | --- |
| `--allow-generators` | approve the code that assets from outside the catalog run; review it first |

## `lam up`

Start the project, or some instances and what they depend on.

```text
lam up [options] [instances...]
```

| Flag | Meaning |
| --- | --- |
| `--recreate` | replace the containers even when nothing changed |
| `--wait-timeout <duration>` | limit for each service to become ready, such as 90s |
| `--no-seed` | leave new data without its seed until the next lam up |
| `--dry-run` | show what would happen and check it, without changing anything |
| `--allow-generators` | approve the code that assets from outside the catalog run; review it first |

## `lam down`

Stop and remove containers; data is kept.

```text
lam down [options] [instances...]
```

| Flag | Meaning |
| --- | --- |
| `--volumes` | also delete the data, after a confirmation |
| `--force` | stop even when a preStop step fails |

## `lam restart`

Replace containers and those that use them; data is kept.

```text
lam restart [options] [instances...]
```

## `lam seed`

Load the seed files of lam.yaml into instances that were never seeded.

```text
lam seed [options] [instances...]
```

| Flag | Meaning |
| --- | --- |
| `--force` | run the seed again on the data as it is |
| `--mark-seeded` | take the data as seeded, without running anything |

## `lam reset`

Delete the data, after a confirmation, and start again with the seed.

```text
lam reset [options] [instances...]
```

## `lam snapshot`

Save the data of an instance: lam snapshot db before-migration.

```text
lam snapshot [options] [instance] [name]
```

| Argument | Meaning |
| --- | --- |
| `name` | name of the snapshot; default: the current time |

| Flag | Meaning |
| --- | --- |
| `--all` | save every instance that keeps data, under the same name |

## `lam restore`

Replace the data of an instance with a snapshot, after a confirmation.

```text
lam restore [options] [instance] [name]
```

| Flag | Meaning |
| --- | --- |
| `--all` | restore every instance that has a snapshot with this name |
| `--force` | also accept a snapshot of another major version of the asset |

## `lam snapshots`

List snapshots with their size and date.

```text
lam snapshots [options] [instance]
```

| Flag | Meaning |
| --- | --- |
| `--all` | list those of every instance, which is the default |

## `lam status`

Show the containers of the project and whether they are healthy.

```text
lam status [options]
```

Also: `lam ps`

| Flag | Meaning |
| --- | --- |
| `-w, --watch` | keep the table up to date, with processor and memory use |

## `lam diff`

Show what lam up would change.

```text
lam diff [options] [instances...]
```

## `lam logs`

Print the output of containers.

```text
lam logs [options] [targets...]
```

| Argument | Meaning |
| --- | --- |
| `targets` | instances, or &lt;instance>/&lt;service> |

| Flag | Meaning |
| --- | --- |
| `-f, --follow` | keep printing new lines |
| `--since <time>` | only lines after a duration ago or a time, such as 10m |
| `--tail <lines>` | only the last lines of each container |

## `lam exec`

Run a command in a container: lam exec db -- psql -U lam.

```text
lam exec [options] <target> <command...>
```

| Argument | Meaning |
| --- | --- |
| `target` | an instance, or &lt;instance>/&lt;service> |

## `lam shell`

Open the client of an instance, such as psql, or sh.

```text
lam shell [options] <instance>
```

## `lam open`

Open the web interface of an instance in the browser.

```text
lam open [options] <instance>
```

## `lam env`

Print the variables your application needs, or write its env files.

```text
lam env [options]
```

| Flag | Meaning |
| --- | --- |
| `--format <format>` | what to print; default: dotenv (dotenv, shell, json, spring-properties, spring-yaml, dotnet-json) |
| `--shell <name>` | syntax for the shell format (bash, zsh, fish, pwsh) |
| `--write` | write the files listed under env.outputs in lam.yaml |

## `lam run`

Start the project, then run a command with its variables: lam run -- npm start.

```text
lam run [options] <command...>
```

| Flag | Meaning |
| --- | --- |
| `--no-up` | do not start anything first |

## `lam outputs`

Print how to reach an instance, or a single value.

```text
lam outputs [options] <instance> [key]
```

| Flag | Meaning |
| --- | --- |
| `--internal` | as other containers of the project reach it |
| `--show-secrets` | show secret values |

## `lam pull`

Download everything the project needs, so that it works offline.

```text
lam pull [options]
```

| Flag | Meaning |
| --- | --- |
| `--all-platforms` | also get images for other processors, for a bundle |

## `lam cache save`

Save the images of the project.

```text
lam cache save [options]
```

## `lam cache load`

Load the images of the project into Docker.

```text
lam cache load [options] [file]
```

| Argument | Meaning |
| --- | --- |
| `file` | a single archive from the cache of another computer |

## `lam cache ls`

List the saved images.

```text
lam cache ls [options]
```

## `lam cache prune`

Delete images no known project uses, after a confirmation.

```text
lam cache prune [options]
```

## `lam bundle load`

Check a bundle and load it, in a checkout of the same project.

```text
lam bundle load [options] <file>
```

## `lam doctor`

Find out what could keep lam up from working, without changing anything.

```text
lam doctor [options]
```

## `lam clean`

Remove containers and networks of projects and instances that are gone.

```text
lam clean [options]
```

## `lam mock record`

Pass requests on to the real API and remember its answers.

```text
lam mock record [options] <instance>
```

| Flag | Meaning |
| --- | --- |
| `--target <url>` | address of the real API; default: recordTarget in lam.yaml |

## `lam mock replay`

Stop recording and save what was recorded, without secrets.

```text
lam mock replay [options] <instance>
```

## `lam mock requests`

Show the requests a mock received, and how unknown ones differ from its stubs.

```text
lam mock requests [options] <instance>
```

| Flag | Meaning |
| --- | --- |
| `--unmatched` | only requests that no stub answered |
| `--since <duration>` | only the latest requests, for example 5m |

## `lam import compose`

Add the services of a Compose file, after showing what becomes of them.

```text
lam import compose [options] <file>
```

| Argument | Meaning |
| --- | --- |
| `file` | such as docker-compose.yml |

## `lam export compose`

Write a Compose file that works without lam.

```text
lam export compose [options]
```

| Flag | Meaning |
| --- | --- |
| `-o, --output <file>` | file to write; files it needs are placed next to it |

## `lam list`

List the instances of the project.

```text
lam list [options]
```

Also: `lam ls`

## `lam info`

Describe an asset or an instance.

```text
lam info [options] <asset|instance>
```

| Flag | Meaning |
| --- | --- |
| `--show-secrets` | show the values of secret parameters |

## `lam search`

Find assets in the catalog and in registries.

```text
lam search [options] [query...]
```

## `lam asset new`

Create the manifest of a new asset, with a README and checks.

```text
lam asset new [options] <name>
```

| Flag | Meaning |
| --- | --- |
| `--from <asset>` | start with a copy of an existing asset |

## `lam asset validate`

Check a manifest and show what it would run; starts nothing.

```text
lam asset validate [options] <file>
```

## `lam asset test`

Start an asset in a temporary project, check it, and remove everything again.

```text
lam asset test [options] <file>
```

| Flag | Meaning |
| --- | --- |
| `--allow-generators` | approve the code that assets from outside the catalog run; review it first |

## `lam registry add`

Add a Git repository or an npm scope with assets.

```text
lam registry add [options] <name> <address>
```

| Argument | Meaning |
| --- | --- |
| `address` | such as https://github.com/acme/lam-assets.git or @acme |

## `lam registry remove`

Remove a registry; installed assets keep working.

```text
lam registry remove [options] <name>
```

## `lam registry list`

List the registries.

```text
lam registry list [options]
```

## `lam registry sync`

Get the latest state of Git repositories, to work with it offline.

```text
lam registry sync [options]
```

## `lam completion`

Print a script that completes commands and instances in your shell.

```text
lam completion [options] <shell>
```

| Argument | Meaning |
| --- | --- |
| `shell` | bash, zsh, fish, pwsh |

## `lam version`

Print the versions of lam and its parts.

```text
lam version [options]
```
