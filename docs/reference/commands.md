# All commands

<!-- Generated from the program by `pnpm generate`. Do not edit. -->

What `lamctl help <command>` shows. [Command line](../cli.md) explains the commands in more detail.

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

## `lamctl init`

Create lam.yaml in the current folder.

```text
lamctl init [options]
```

| Flag | Meaning |
| --- | --- |
| `--name <name>` | project name; default: the name of the folder |
| `--force` | replace an existing lam.yaml |
| `-i, --interactive` | look at the project and choose its assets from a list |

## `lamctl install`

Add assets to the project, or install what lam.yaml and lam.lock describe.

```text
lamctl install [options] [refs...]
```

Also: `lamctl i`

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

## `lamctl uninstall`

Remove instances from the project; their data is kept.

```text
lamctl uninstall [options] <instances...>
```

Also: `lamctl rm`

| Flag | Meaning |
| --- | --- |
| `--purge` | also delete their data and snapshots, after a confirmation |

## `lamctl update`

Move to newer assets, images and API descriptions, and show what changed.

```text
lamctl update [options] [instances...]
```

| Flag | Meaning |
| --- | --- |
| `--allow-generators` | approve the code that assets from outside the catalog run; review it first |

## `lamctl up`

Start the project, or some instances and what they depend on.

```text
lamctl up [options] [instances...]
```

| Flag | Meaning |
| --- | --- |
| `--recreate` | replace the containers even when nothing changed |
| `--wait-timeout <duration>` | limit for each service to become ready, such as 90s |
| `--no-seed` | leave new data without its seed until the next lamctl up |
| `--dry-run` | show what would happen and check it, without changing anything |
| `--allow-generators` | approve the code that assets from outside the catalog run; review it first |

## `lamctl down`

Stop and remove containers; data is kept.

```text
lamctl down [options] [instances...]
```

| Flag | Meaning |
| --- | --- |
| `--volumes` | also delete the data, after a confirmation |
| `--force` | stop even when a preStop step fails |

## `lamctl restart`

Replace containers and those that use them; data is kept.

```text
lamctl restart [options] [instances...]
```

## `lamctl seed`

Load the seed files of lam.yaml into instances that were never seeded.

```text
lamctl seed [options] [instances...]
```

| Flag | Meaning |
| --- | --- |
| `--force` | run the seed again on the data as it is |
| `--mark-seeded` | take the data as seeded, without running anything |

## `lamctl reset`

Delete the data, after a confirmation, and start again with the seed.

```text
lamctl reset [options] [instances...]
```

## `lamctl snapshot`

Save the data of an instance: lamctl snapshot db before-migration.

```text
lamctl snapshot [options] [instance] [name]
```

| Argument | Meaning |
| --- | --- |
| `name` | name of the snapshot; default: the current time |

| Flag | Meaning |
| --- | --- |
| `--all` | save every instance that keeps data, under the same name |

## `lamctl restore`

Replace the data of an instance with a snapshot, after a confirmation.

```text
lamctl restore [options] [instance] [name]
```

| Flag | Meaning |
| --- | --- |
| `--all` | restore every instance that has a snapshot with this name |
| `--force` | also accept a snapshot of another major version of the asset |

## `lamctl snapshots`

List snapshots with their size and date.

```text
lamctl snapshots [options] [instance]
```

| Flag | Meaning |
| --- | --- |
| `--all` | list those of every instance, which is the default |

## `lamctl status`

Show the containers of the project and whether they are healthy.

```text
lamctl status [options]
```

Also: `lamctl ps`

| Flag | Meaning |
| --- | --- |
| `-w, --watch` | keep the table up to date, with processor and memory use |

## `lamctl diff`

Show what lamctl up would change.

```text
lamctl diff [options] [instances...]
```

## `lamctl logs`

Print the output of containers.

```text
lamctl logs [options] [targets...]
```

| Argument | Meaning |
| --- | --- |
| `targets` | instances, or &lt;instance>/&lt;service> |

| Flag | Meaning |
| --- | --- |
| `-f, --follow` | keep printing new lines |
| `--since <time>` | only lines after a duration ago or a time, such as 10m |
| `--tail <lines>` | only the last lines of each container |

## `lamctl exec`

Run a command in a container: lamctl exec db -- psql -U lam.

```text
lamctl exec [options] <target> <command...>
```

| Argument | Meaning |
| --- | --- |
| `target` | an instance, or &lt;instance>/&lt;service> |

## `lamctl shell`

Open the client of an instance, such as psql, or sh.

```text
lamctl shell [options] <instance>
```

## `lamctl open`

Open the web interface of an instance in the browser.

```text
lamctl open [options] <instance>
```

## `lamctl env`

Print the variables your application needs, or write its env files.

```text
lamctl env [options]
```

| Flag | Meaning |
| --- | --- |
| `--format <format>` | what to print; default: dotenv (dotenv, shell, json, spring-properties, spring-yaml, dotnet-json) |
| `--shell <name>` | syntax for the shell format (bash, zsh, fish, pwsh) |
| `--write` | write the files listed under env.outputs in lam.yaml |

## `lamctl run`

Start the project, then run a command with its variables: lamctl run -- npm start.

```text
lamctl run [options] <command...>
```

| Flag | Meaning |
| --- | --- |
| `--no-up` | do not start anything first |

## `lamctl outputs`

Print how to reach an instance, or a single value.

```text
lamctl outputs [options] <instance> [key]
```

| Flag | Meaning |
| --- | --- |
| `--internal` | as other containers of the project reach it |
| `--show-secrets` | show secret values |

## `lamctl pull`

Download everything the project needs, so that it works offline.

```text
lamctl pull [options]
```

| Flag | Meaning |
| --- | --- |
| `--all-platforms` | also get images for other processors, for a bundle |

## `lamctl cache save`

Save the images of the project.

```text
lamctl cache save [options]
```

## `lamctl cache load`

Load the images of the project into Docker.

```text
lamctl cache load [options] [file]
```

| Argument | Meaning |
| --- | --- |
| `file` | a single archive from the cache of another computer |

## `lamctl cache ls`

List the saved images.

```text
lamctl cache ls [options]
```

## `lamctl cache prune`

Delete images no known project uses, after a confirmation.

```text
lamctl cache prune [options]
```

## `lamctl bundle load`

Check a bundle and load it, in a checkout of the same project.

```text
lamctl bundle load [options] <file>
```

## `lamctl doctor`

Find out what could keep lamctl up from working, without changing anything.

```text
lamctl doctor [options]
```

## `lamctl clean`

Remove containers and networks of projects and instances that are gone.

```text
lamctl clean [options]
```

## `lamctl mock record`

Pass requests on to the real API and remember its answers.

```text
lamctl mock record [options] <instance>
```

| Flag | Meaning |
| --- | --- |
| `--target <url>` | address of the real API; default: recordTarget in lam.yaml |

## `lamctl mock replay`

Stop recording and save what was recorded, without secrets.

```text
lamctl mock replay [options] <instance>
```

## `lamctl mock requests`

Show the requests a mock received, and how unknown ones differ from its stubs.

```text
lamctl mock requests [options] <instance>
```

| Flag | Meaning |
| --- | --- |
| `--unmatched` | only requests that no stub answered |
| `--since <duration>` | only the latest requests, for example 5m |

## `lamctl import compose`

Add the services of a Compose file, after showing what becomes of them.

```text
lamctl import compose [options] <file>
```

| Argument | Meaning |
| --- | --- |
| `file` | such as docker-compose.yml |

## `lamctl export compose`

Write a Compose file that works without lamctl.

```text
lamctl export compose [options]
```

| Flag | Meaning |
| --- | --- |
| `-o, --output <file>` | file to write; files it needs are placed next to it |

## `lamctl list`

List the instances of the project.

```text
lamctl list [options]
```

Also: `lamctl ls`

## `lamctl info`

Describe an asset or an instance.

```text
lamctl info [options] <asset|instance>
```

| Flag | Meaning |
| --- | --- |
| `--show-secrets` | show the values of secret parameters |

## `lamctl search`

Find assets in the catalog and in registries.

```text
lamctl search [options] [query...]
```

## `lamctl asset new`

Create the manifest of a new asset, with a README and checks.

```text
lamctl asset new [options] <name>
```

| Flag | Meaning |
| --- | --- |
| `--from <asset>` | start with a copy of an existing asset |

## `lamctl asset validate`

Check a manifest and show what it would run; starts nothing.

```text
lamctl asset validate [options] <file>
```

## `lamctl asset test`

Start an asset in a temporary project, check it, and remove everything again.

```text
lamctl asset test [options] <file>
```

| Flag | Meaning |
| --- | --- |
| `--allow-generators` | approve the code that assets from outside the catalog run; review it first |

## `lamctl registry add`

Add a Git repository or an npm scope with assets.

```text
lamctl registry add [options] <name> <address>
```

| Argument | Meaning |
| --- | --- |
| `address` | such as https://github.com/acme/lam-assets.git or @acme |

## `lamctl registry remove`

Remove a registry; installed assets keep working.

```text
lamctl registry remove [options] <name>
```

## `lamctl registry list`

List the registries.

```text
lamctl registry list [options]
```

## `lamctl registry sync`

Get the latest state of Git repositories, to work with it offline.

```text
lamctl registry sync [options]
```

## `lamctl completion`

Print a script that completes commands and instances in your shell.

```text
lamctl completion [options] <shell>
```

| Argument | Meaning |
| --- | --- |
| `shell` | bash, zsh, fish, pwsh |

## `lamctl version`

Print the versions of lamctl and its parts.

```text
lamctl version [options]
```
