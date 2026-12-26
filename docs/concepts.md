# Concepts

## Assets and instances

An **asset** describes a piece of software: its images, parameters, how to tell that it is ready, and what
an application needs to connect. lamctl comes with [assets for common software](assets/index.md), and you can
[write your own](custom-assets.md).

An **instance** is an asset in your project, under a name you choose. A project can have the same asset
twice, for example two databases:

```yaml
lamVersion: 1
name: shop
assets:
  db: { use: postgres@16 }
  reports: { use: postgres@17, with: { databases: [reports] } }
```

An instance has one or more **services**. Each is a container, called `db/main` in tables.

## lam.yaml and lam.lock

`lam.yaml` says what you want, and `lam.lock` records what that was exactly: the digest of every image
and of every file. Commit both. lamctl only looks for something newer when you say so with
`lamctl install <asset>` or `lamctl update`. `lamctl up` stops when what it finds is not what the lock names.

## What belongs to a computer

| Place             | What                                                      |
| ----------------- | --------------------------------------------------------- |
| `.lam/`           | State, generated files, snapshots and logs of the project |
| `.env.lam`        | Variables with the ports and credentials of this computer |
| `~/.lam/`         | Cache, licences you accepted and generators you approved  |
| Volumes of Docker | The data of your databases                                |

None of it is committed. lamctl only touches containers, networks and volumes that carry its labels, and
only those of the project.

## Ports

Every asset asks for its usual port, such as 5432. If that is taken, lamctl chooses another one and keeps
it. Your application should therefore read its variables instead of fixed numbers. To insist on a port,
write `ports: { postgres: 5433 }`. All ports listen on `127.0.0.1` only.

## Volumes and versions

The data of an instance is in volumes that survive `lamctl down`, `lamctl restart` and new images. Data written
by PostgreSQL 16 cannot be read by 17, so `lamctl up` stops with `LAM_E_VOLUME_INCOMPATIBLE` instead of
starting on it. To move to a new major version, install it as a second instance and copy the data over with the
program's own tools, such as `pg_dump`. When the data can go, change the version, run `lamctl install` and
then `lamctl reset db`; the seed fills the new database. A snapshot only fits the version it was made with.

## Profiles

A profile is a named part of the project, for days when you do not need everything:

```yaml
profiles:
  default: [db, cache]
  full: [db, cache, payments, search]
```

```bash
lamctl up
lamctl up --profile full
lamctl run --profile full -- npm start
lamctl down --profile full
```

- Without `--profile`, the one called `default` applies to `up`, `run`, `env` and `diff`. If there is none,
  everything does.
- What an instance requires is always started with it, even if the profile does not name it.
- Another profile does not stop what already runs. A plain `lamctl down` stops everything.
- The files under `env.outputs` have the variables of the profile you used last.

## Approvals

Two things need your explicit yes, once per person: the **licence** of some images, and **generators**,
which are code that an asset wants to run on your computer. Approvals are stored in `~/.lam/config.yaml`
and never come with a project. `--yes` answers neither.

## Output for people and programs

Results go to stdout; progress, warnings and errors go to stderr. `--json` prints one document, or one
line per item for `logs` and `status --watch`, and errors in the same way. `--quiet` leaves results and
problems. Passwords appear as `••••`, except in what you explicitly ask for: `lamctl env`,
`lamctl outputs --show-secrets` and the generated files.
