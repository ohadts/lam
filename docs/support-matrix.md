# Where LAM runs

A combination counts as **verified** only when the real thing ran on it: LAM, a Docker engine and
containers. Simulated tests, such as those with a fake runtime, are listed on their own and are no proof.

## Verified

| System                                            | Processor | Shell                    | Engine                              | Date       | Evidence                                                                                                                                            |
| ------------------------------------------------- | --------- | ------------------------ | ----------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows 11 Pro                                    | amd64     | Started by Node          | Docker Desktop, engine 28.4.0       | 2026-12-26 | All Docker suites (`pnpm test:integration`)                                                                                                         |
| Windows 11 Pro                                    | amd64     | PowerShell 5.1 and `cmd` | Docker Desktop, engine 28.4.0       | 2026-12-26 | Suite `shells`: the package installed with npm, in a folder with spaces and letters outside ASCII, `lam.yaml` with CRLF                             |
| Linux, in a privileged container on that computer | amd64     | sh                       | Docker Engine 28, both image stores | 2026-12-26 | Suites `traffic`, `stores`, `remote`, `acceptance`, `power-loss`, `release`: preparation, bundles, no traffic when disconnected, a restarted engine |

These runs use the source tree or a package built from it. They were started by tests, not by a person, and are no smoke runs of a release. Those are in
[`smoke-results`](smoke-results/1.0.0.md).

## Expected to work, not verified

| Combination                                      | What is known                                                                                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| macOS on Apple Silicon, Docker Desktop           | Images exist for arm64, with two [exceptions](#emulated). Nothing has run there yet.                                                |
| macOS on Intel                                   | As above                                                                                                                            |
| Linux on a computer of its own                   | Only nested machines have been tested. Mocks in record mode reach the host through `host-gateway`, which behaves differently there. |
| Linux on arm64                                   | The lock pins both platforms; nothing has run                                                                                       |
| WSL2 with Docker Desktop or its own engine       | Not run                                                                                                                             |
| PowerShell 7                                     | Completion script tried in 5.1 only                                                                                                 |
| Docker Desktop with the containerd image store   | Tested on the engine itself, not in Docker Desktop                                                                                  |
| OrbStack, Colima, Rancher Desktop with `dockerd` | They provide the Docker API and Compose; nothing has run                                                                            |
| Node.js 20 and 24                                | Development uses 22. Continuous integration is set up for 20 and 22.                                                                |

## Emulated

Computers with ARM processors run images for Intel through emulation. Two built-in assets need that, because
their images have no variant for arm64: `azure-service-bus` (its SQL Server) and `openapi-mock` (Prism).
`lam doctor` says so. Expect a slow start and more memory than the catalog names. Not measured.

## Known limits

- Windows reserves ranges of ports. LAM avoids them, but a port you insist on may be impossible.
- Folders below `/mnt/c` in WSL are slow, and file changes in them are not always noticed.
- Microsoft's emulators for Service Bus, Event Hubs and Cosmos DB have not been started by LAM's tests yet,
  because their licences need a person to accept them.
- Recording an API that runs on `localhost` has been tested on Windows only.

## Not supported

- Podman and `nerdctl`
- Windows containers
- Remote Docker contexts: ports and mounted files are on the other computer
- Compose version 1
- Node.js before 20.19

## Only simulated

| Behaviour                          | How it is tested                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| Signals and Ctrl-C on macOS        | The same tests, in continuous integration once it runs                         |
| Architecture of ARM                | Image and lock logic with fixtures                                             |
| An engine that stops or is missing | Fake runtime; a restart of the real engine is tested in a nested Linux machine |
| Terminal with keys and lists       | Streams that behave like a terminal                                            |
