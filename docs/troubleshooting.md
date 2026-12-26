# Troubleshooting

Start with `lam doctor`. It changes nothing, and names the command that repairs what it finds.

Every error has a code, says why it happened where that is not obvious, and what to do:

```text
✖ LAM_E_PORT_IN_USE: port 5432 for db is taken: it is in use by another process
  why:  another program, or another project, already listens on this port
  hint: pin another port under ports: in lam.yaml
```

[Error codes](errors.md) lists all of them. `--debug` also prints where in LAM it happened, and writes a log
without your passwords to `.lam/logs`.

## Docker is not found

`LAM_E_RUNTIME_UNAVAILABLE` means that `docker` did not answer. Start Docker Desktop, or on Linux run
`sudo systemctl start docker` and add yourself to the group `docker`. LAM uses the context that
`docker context show` prints, so select the right one if you have several.

## A service does not become ready

```bash
lam status
lam logs db --tail 100
```

- The first start of a big image can take longer than the limit: `lam up --wait-timeout 5m`.
- On Apple computers with ARM processors, images that only exist for Intel are emulated and slow.
- If the log speaks of memory, give Docker more. `lam doctor` knows how much the assets want.

What was started stays, so that you can look at it. The next `lam up` goes on from there.

## A command was interrupted

After Ctrl-C, a crash or a power cut, run the same command again. `lam up` finishes what is missing. A seed
that was interrupted is not repeated blindly: `lam up` tells you, and `lam reset <instance>` starts over
with empty data. `lam seed <instance> --mark-seeded` keeps what is there.

`LAM_E_LOCKED` means that another command is working in the project. If it no longer exists, LAM notices
that by itself.

## The data does not fit

`LAM_E_VOLUME_INCOMPATIBLE`: the volume was written by another major version. Go back to that version,
restore a snapshot that fits, or delete the data with `lam reset <instance>`. See
[Volumes and versions](concepts.md#volumes-and-versions).

## The lock does not match

`LAM_E_LOCK_MISMATCH` after a `git pull` means that a file of an asset is not the one the lock was made
for. If the change is wanted, `lam install` or `lam update` accepts it, and you commit `lam.lock`. If
nobody changed anything, look at the [line endings](windows.md#paths-and-line-endings).

## Something is missing offline

`LAM_E_OFFLINE_REQUIRED` names what was never downloaded. Go online once and run `lam pull`. See
[Working offline](offline.md).

## My application does not see the values

```bash
lam env
```

- Start the application with `lam run -- <command>`, or let it read one of the files under `env.outputs`.
- A variable of your shell wins over a file. `lam run` tells you which ones it replaces.
- An application in a container cannot use `127.0.0.1`. `lam outputs <instance> --internal` shows the
  addresses for containers.

## Start over

```bash
lam down --volumes
lam up
```

This deletes the data of the project after a question. `lam clean` removes containers that belong to no
project any more. Nothing outside of LAM's own containers, networks and volumes is ever deleted.

## Report a problem

Run the command again with `--debug` and send its output, the newest file in `.lam/logs`, and the output of
`lam version` and `lam doctor`. Look through them first: LAM hides passwords it knows, but not the names of
your projects.
