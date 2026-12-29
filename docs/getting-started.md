# Getting started

You need [Node.js](https://nodejs.org) 20.19 or later and Docker with its Compose and buildx plugins. Docker
Desktop has both. With Docker Engine from the packages of Ubuntu, install them as well:
`sudo apt install docker.io docker-compose-v2 docker-buildx`. `lamctl doctor` checks Docker, but not yet buildx.

```bash
npm install --global lamctl
lamctl doctor
```

## A new project

```bash
lamctl init
lamctl install postgres@16 --as db
lamctl install redis
lamctl up
```

`lamctl init` creates `lam.yaml`, and `lamctl install` adds to it. `lamctl up` downloads the images, starts the
containers and waits until they can be used:

```text
SERVICE     STATE    HEALTH   PORTS          UPTIME
cache/main  running  healthy  redis:6379     3s
db/main     running  healthy  postgres:5432  4s

Variables: .env.lam
```

Commit `lam.yaml`, `lam.lock` and the folder `lam/`. Everybody who runs `lamctl up` in the project then gets
exactly the same versions.

## An existing project

```bash
lamctl init --interactive
```

lamctl looks at `application*.yml`, `package.json`, `*.csproj` and Compose files, and selects what they
mention. Nothing in them is changed. If you already have a Compose file, convert all of it:

```bash
lamctl import compose docker-compose.yml
```

You see what becomes of every service, and what is not carried over, before anything is written.

## Run your application

```bash
lamctl run -- npm start
lamctl run -- ./mvnw spring-boot:run
```

`lamctl run` starts what is missing and hands your program variables such as `DATABASE_URL` and
`REDIS_URL`. `lamctl env` prints them. The same values are in `.env.lam`, for programs that you start in
another way. [Spring Boot](spring-boot.md) and .NET get a file in their own format.

## Look around

```bash
lamctl status --watch
lamctl logs db -f
lamctl shell db
lamctl outputs db
```

`lamctl shell` opens the client that belongs to the asset, here `psql`. `lamctl open` shows its web page, if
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
lamctl snapshot db before
lamctl restore db before
lamctl reset db
```

`lamctl down` stops everything and keeps the data. `lamctl down --volumes` deletes it after a question.

## Go offline

```bash
lamctl pull
```

From now on everything above works without a network. See [Working offline](offline.md).

## Complete commands with Tab

::: code-group

```bash [bash]
echo 'eval "$(lamctl completion bash)"' >> ~/.bashrc
```

```bash [zsh]
echo 'eval "$(lamctl completion zsh)"' >> ~/.zshrc
```

```bash [fish]
lamctl completion fish > ~/.config/fish/completions/lamctl.fish
```

```powershell [PowerShell]
New-Item -ItemType Directory -Force (Split-Path $PROFILE)
Add-Content $PROFILE 'lamctl completion pwsh | Out-String | Invoke-Expression'
```

:::

Open a new shell. Names of instances and profiles come from the `lam.yaml` of the current folder. If Tab still
offers files, see [Troubleshooting](troubleshooting.md#tab-offers-files-instead-of-instances).
