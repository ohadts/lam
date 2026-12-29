# Troubleshooting

Start with `lamctl doctor`. It changes nothing, and names the command that repairs what it finds.

Every error has a code, says why it happened where that is not obvious, and what to do:

```text
✖ LAM_E_PORT_IN_USE: port 5432 for db is taken: it is in use by another process
  why:  another program, or another project, already listens on this port
  hint: pin another port under ports: in lam.yaml
```

[Error codes](errors.md) lists all of them. `--debug` also prints where in lamctl it happened, and writes a log
without your passwords to `.lam/logs`.

## Docker is not found

`LAM_E_RUNTIME_UNAVAILABLE` means that `docker` did not answer. Start Docker Desktop, or on Linux run
`sudo systemctl start docker` and add yourself to the group `docker`. lamctl uses the context that
`docker context show` prints, so select the right one if you have several.

If the hint names the buildx plugin, Docker works but cannot read the digests of images. Install the package
`docker-buildx` (Ubuntu) or `docker-buildx-plugin` (packages from Docker), then run the command again.

## A service does not become ready

```bash
lamctl status
lamctl logs db --tail 100
```

- The first start of a big image can take longer than the limit: `lamctl up --wait-timeout 5m`.
- On computers with ARM processors, images that only exist for Intel are emulated and slow. On a Mac, keep
  Rosetta switched on in the settings of Docker Desktop. A Linux computer may need emulation to be installed
  first; without it, the logs of the container say `exec format error`.
- If the log speaks of memory, give Docker more. `lamctl doctor` knows how much the assets want.

What was started stays, so that you can look at it. The next `lamctl up` goes on from there.

## A command was interrupted

After Ctrl-C, a crash or a power cut, run the same command again. `lamctl up` finishes what is missing. A seed
that was interrupted is not repeated blindly: `lamctl up` tells you, and `lamctl reset <instance>` starts over
with empty data. `lamctl seed <instance> --mark-seeded` keeps what is there.

`LAM_E_LOCKED` means that another command is working in the project. If it no longer exists, lamctl notices
that by itself.

## The data does not fit

`LAM_E_VOLUME_INCOMPATIBLE`: the volume was written by another major version. Go back to that version,
restore a snapshot that fits, or delete the data with `lamctl reset <instance>`. See
[Volumes and versions](concepts.md#volumes-and-versions).

## The lock does not match

`LAM_E_LOCK_MISMATCH` after a `git pull` means that a file of an asset is not the one the lock was made
for. If the change is wanted, `lamctl install` or `lamctl update` accepts it, and you commit `lam.lock`. If
nobody changed anything, look at the [line endings](windows.md#paths-and-line-endings).

## Something is missing offline

`LAM_E_OFFLINE_REQUIRED` names what was never downloaded. Go online once and run `lamctl pull`. See
[Working offline](offline.md).

## My application does not see the values

```bash
lamctl env
```

- Start the application with `lamctl run -- <command>`, or let it read one of the files under `env.outputs`.
- A variable of your shell wins over a file. `lamctl run` tells you which ones it replaces.
- An application in a container cannot use `127.0.0.1`. `lamctl outputs <instance> --internal` shows the
  addresses for containers.

## Tab offers files instead of instances

The shell offers files when completion is not loaded, or when the folder has no `lam.yaml`. To load it for the
current PowerShell window only:

```powershell
lamctl completion pwsh | Out-String | Invoke-Expression
```

If that helps, the line is missing in your profile: `Get-Content $PROFILE` shows it. When `Add-Content` fails
although the folder exists, Windows may protect your documents. Look for a blocked `powershell.exe` under
**Windows Security → Virus & threat protection → Protection history**. You do not have to switch the protection
off or allow PowerShell for good: `notepad $PROFILE` lets you add the line by hand.

## Start over

```bash
lamctl down --volumes
lamctl up
```

This deletes the data of the project after a question. `lamctl clean` removes containers that belong to no
project any more. Nothing outside of lamctl's own containers, networks and volumes is ever deleted.

## Report a problem

Run the command again with `--debug` and send its output, the newest file in `.lam/logs`, and the output of
`lamctl version` and `lamctl doctor`. Look through them first: lamctl hides passwords it knows, but not the names of
your projects.
