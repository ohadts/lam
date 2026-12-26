# Smoke run

A person does this on a real computer before a release, with the packed or published CLI. It takes about 15
minutes. Record the result in `docs/smoke-results/<version>.md`, one section per environment:

1. Linux with Docker Engine
2. macOS on Apple Silicon with Docker Desktop
3. Windows 11 with Docker Desktop, in **PowerShell**
4. Windows 11 with Docker Desktop, in **cmd**

Take the package from the workflow **Release**, started by hand. Its summary shows the digest that belongs into
`tarball`; the gate compares it with what would be published ([checklist](docs/release-checklist.md)).

You need Node.js 20.19 or later and 8 GB of memory for Docker. `azure-service-bus` asks for the licences of
Microsoft's emulator and SQL Server. Read them; nobody can accept them for you. If you do not, record the step
as skipped. The release stays blocked then.

## Steps

Use a new folder whose name has a space and a letter outside ASCII, such as `lam smoke ü`.

| #   | Command                                                                | Expected                                                    |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1   | `npm install --global ./lam-cli-<version>.tgz`                         | No errors                                                   |
| 2   | `lam --version`, `lam doctor`                                          | The version; no crosses                                     |
| 3   | `lam init`                                                             | `lam.yaml` exists                                           |
| 4   | `lam install postgres redis azure-service-bus http-mock`               | A question about licences, then four instances in the file  |
| 5   | `lam up`                                                               | All services healthy; note the time                         |
| 6   | `lam run -- node -e "console.log(process.env.DATABASE_URL)"`           | An address                                                  |
| 7   | `lam exec postgres -- psql -U lam -c "create table smoke (id int)"`    | `CREATE TABLE`                                              |
| 8   | `lam snapshot postgres one`                                            | A snapshot                                                  |
| 9   | `lam exec postgres -- psql -U lam -c "drop table smoke"`               | `DROP TABLE`                                                |
| 10  | `lam restore postgres one`, then answer yes                            | Restored                                                    |
| 11  | `lam exec postgres -- psql -U lam -c "select * from smoke"`            | An empty table, no error                                    |
| 12  | `lam status --watch`: arrow keys, `l`, `l`, `r`, `q`                   | Logs, a restart, and the terminal is as before              |
| 13  | `lam run -- node -e "setInterval(()=>{},1000)"`, then Ctrl-C           | Ends at once; `lam status` still shows healthy services     |
| 14  | `lam pull`, `lam down`, **switch the network off**, `lam up --offline` | All services healthy                                        |
| 15  | Network on. `lam uninstall postgres --purge`, then answer yes          | Container and data gone, the others still run               |
| 16  | `lam down --volumes`, then answer yes                                  | `docker ps -a --filter label=dev.lam.project` lists nothing |
| 17  | `npm uninstall --global @lam/cli`                                      | `lam` is no longer found                                    |

Completion: follow [Getting started](docs/getting-started.md#complete-commands-with-tab) for your shell and
complete `lam up p` with Tab.

Also note the versions of the system, Docker, Node.js and the shell, and everything that surprised you.
