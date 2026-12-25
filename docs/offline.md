# Working offline

LAM only goes online to download something that is missing. After one preparation, everything
works without a network: `up`, `run`, `env`, `seed`, `reset`, `snapshot`, `restore`, `logs`, and
mocks that replay a recording.

## Before you go offline

```sh
lam pull
```

This gets the images, asset definitions and API descriptions of all instances, also of those your
profile leaves out, and the small image LAM copies data with. `lam doctor --offline` tells you
whether anything is still missing.

Without a network, `lam up` then works as usual. If something was forgotten, LAM notices within a
few seconds, names it and exits with code 6:

```
✖ LAM_E_OFFLINE_REQUIRED: cannot pull the image redis:7-alpine: registry-1.docker.io cannot be reached
  hint: run lam pull while online
```

To forbid downloads even when there is a network, use `--offline`, `LAM_OFFLINE=1`, or
`settings.offline: true` in `lam.yaml` or `~/.lam/config.yaml`. LAM then does not even test
whether a server can be reached.

LAM controls its own requests and those Docker makes for it. A program inside a container may still
try to reach something, for example to look for updates. It has to work without an answer, and the
assets of LAM are tested like that.

## Moving a project to a computer without internet

On a computer with internet, in the project:

```sh
lam bundle -o project.tar
```

Copy the repository, including `lam.lock`, and `project.tar` to the other computer. There:

```sh
lam bundle load project.tar
lam up --offline
```

The file holds the images, asset definitions, generators and API descriptions of `lam.lock`. It
holds no data, passwords from your environment or approvals: whoever loads it is asked for licences
and generators as after `git clone`.

- **Another processor.** A bundle is for the kind of processor it was made on. Use
  `lam bundle --all-platforms` for a team with both Intel and Apple computers. Images that do not
  exist for one of them are listed and left out.
- **Trust.** `lam bundle load` compares every file and image with the `lam.lock` of your checkout,
  and built-in assets with the list of releases inside your LAM. If anything differs, nothing is
  loaded. So a bundle cannot bring in anything that `lam.lock` does not name.
- **Versions.** The LAM on the other computer must be as new as the one that made the bundle, or
  newer.

## Keeping images as files

Docker deletes images when you clean it up. `lam cache` keeps them as files in
`~/.lam/cache/images`, for all projects together:

| Command                 | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| `lam cache save`        | Save the images of this project                                     |
| `lam cache load`        | Load them into Docker, after comparing them with `lam.lock`         |
| `lam cache load <file>` | Load one archive of another computer; keep its `.json` file with it |
| `lam cache ls`          | List the files, with their size and the projects that use them      |
| `lam cache prune`       | Delete files that no project LAM knows uses, after a confirmation   |

## Checking a computer

```sh
lam doctor
```

It checks Docker, its memory and clock, the free disk space, `lam.lock`, licences, ports, images and
generated files. It changes nothing, and names the command that repairs each finding. A cross is
something that keeps `lam up` from working, and makes `lam doctor` fail with the exit code `lam up`
would have. An exclamation mark is only a warning.
