# Windows

LAM runs in PowerShell, `cmd`, Git Bash and inside WSL. You need Docker Desktop or another Docker with
Linux containers.

## Shells

::: code-group

```powershell [PowerShell]
lam env --shell pwsh | Invoke-Expression
lam run -- .\mvnw.cmd spring-boot:run
```

```bat [cmd]
lam run -- mvnw.cmd spring-boot:run
```

```bash [bash and zsh]
eval "$(lam env --format shell)"
lam run -- ./mvnw spring-boot:run
```

:::

- `lam run` starts `.cmd` files such as `npm` directly, in every shell.
- `cmd` has no command that takes over the variables of `lam env`. Start programs with `lam run`.
- PowerShell removes the `--` before LAM sees it. LAM puts it back in front of the program that `lam run`
  and `lam exec` start, so commands from these pages work as they are.
- Git Bash turns arguments such as `/data/x` into Windows paths. Prefix the command with
  `MSYS_NO_PATHCONV=1` when you pass paths of a container to `lam exec`.

## Paths and line endings

Paths in `lam.yaml` use forward slashes and are relative, on every operating system. `lam init` adds a
line to `.gitattributes` so that Git does not change the files in `lam/`. If the lock still differs from
that of a colleague on Linux, look at the line endings of the asset's files with `git ls-files --eol`.

## Ports

Windows reserves ranges of ports, for example for Hyper-V. LAM asks for them and chooses others. A port you
insist on cannot be used while it is reserved; this shows the ranges:

```powershell
netsh interface ipv4 show excludedportrange protocol=tcp
```

## WSL

LAM works in WSL when Docker does. Keep the project inside the file system of Linux, because folders below
`/mnt/c` are slow. LAM on Windows and LAM in WSL have separate `~/.lam` folders, so licences and
approvals are separate too. Use one of them per checkout.

## Clocks

After sleep the clock of the virtual machine can be wrong, which breaks tokens and certificates.
`lam doctor` notices it; `wsl --shutdown` and starting Docker again repairs it.
