# Getting started

You need [Node.js](https://nodejs.org) 20.19 or later and Docker with its Compose plugin, such as Docker
Desktop or Docker Engine. `lam doctor` checks both.

```bash
npm install --global @lam/cli
lam doctor
```

## A new project

```bash
lam init
lam install postgres@16 --as db
lam install redis
lam up
```

`lam init` creates `lam.yaml`, and `lam install` adds to it. `lam up` downloads the images, starts the
containers and waits until they can be used:

```text
SERVICE     STATE    HEALTH   PORTS          UPTIME
cache/main  running  healthy  redis:6379     3s
db/main     running  healthy  postgres:5432  4s

Variables: .env.lam
```

Commit `lam.yaml`, `lam.lock` and the folder `lam/`. Everybody who runs `lam up` in the project then gets
exactly the same versions.

## An existing project

```bash
lam init --interactive
```

LAM looks at `application*.yml`, `package.json`, `*.csproj` and Compose files, and selects what they
mention. Nothing in them is changed. If you already have a Compose file, convert all of it:

```bash
lam import compose docker-compose.yml
```

You see what becomes of every service, and what is not carried over, before anything is written.

## Run your application

```bash
lam run -- npm start
lam run -- ./mvnw spring-boot:run
```

`lam run` starts what is missing and hands your program variables such as `DATABASE_URL` and
`REDIS_URL`. `lam env` prints them. The same values are in `.env.lam`, for programs that you start in
another way. [Spring Boot](spring-boot.md) and .NET get a file in their own format.

## Look around

```bash
lam status --watch
lam logs db -f
lam shell db
lam outputs db
```

`lam shell` opens the client that belongs to the asset, here `psql`. `lam open` shows its web page, if
it has one.

## Data

```yaml
assets:
  db:
    use: postgres@16
    seed: { sql: ./db/init }
```

The seed fills a new database once. Try things out and go back:

```bash
lam snapshot db before
lam restore db before
lam reset db
```

`lam down` stops everything and keeps the data. `lam down --volumes` deletes it after a question.

## Go offline

```bash
lam pull
```

From now on everything above works without a network. See [Working offline](offline.md).

## Complete commands with Tab

::: code-group

```bash [bash]
echo 'eval "$(lam completion bash)"' >> ~/.bashrc
```

```bash [zsh]
echo 'eval "$(lam completion zsh)"' >> ~/.zshrc
```

```bash [fish]
lam completion fish > ~/.config/fish/completions/lam.fish
```

```powershell [PowerShell]
Add-Content $PROFILE 'lam completion pwsh | Out-String | Invoke-Expression'
```

:::

Open a new shell. Names of instances and profiles come from the `lam.yaml` of the current folder.
