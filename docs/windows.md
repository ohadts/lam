# Windows

lamctl runs in PowerShell, `cmd`, Git Bash and inside WSL. You need Docker Desktop or another Docker with
Linux containers.

## Shells

::: code-group

```powershell [PowerShell]
lamctl env --shell pwsh | Invoke-Expression
lamctl run -- .\mvnw.cmd spring-boot:run
```

```bat [cmd]
lamctl run -- mvnw.cmd spring-boot:run
```

```bash [bash and zsh]
eval "$(lamctl env --format shell)"
lamctl run -- ./mvnw spring-boot:run
```

:::

- `lamctl run` starts `.cmd` files such as `npm` directly, in every shell.
- `cmd` has no command that takes over the variables of `lamctl env`. Start programs with `lamctl run`.
- PowerShell removes the `--` before lamctl sees it. lamctl puts it back in front of the program that `lamctl run`
  and `lamctl exec` start, so commands from these pages work as they are.
- Git Bash turns arguments such as `/data/x` into Windows paths. Prefix the command with
  `MSYS_NO_PATHCONV=1` when you pass paths of a container to `lamctl exec`.

## Paths and line endings

Paths in `lam.yaml` use forward slashes and are relative, on every operating system. `lamctl init` adds a
line to `.gitattributes` so that Git does not change the files in `lam/`. If the lock still differs from
that of a colleague on Linux, look at the line endings of the asset's files with `git ls-files --eol`.

## Ports

Windows reserves ranges of ports, for example for Hyper-V. lamctl asks for them and chooses others. A port you
insist on cannot be used while it is reserved; this shows the ranges:

```powershell
netsh interface ipv4 show excludedportrange protocol=tcp
```

## WSL

lamctl works in WSL when Docker does. Keep the project inside the file system of Linux, because folders below
`/mnt/c` are slow. lamctl on Windows and lamctl in WSL have separate `~/.lam` folders, so licences and
approvals are separate too. Use one of them per checkout.

## Clocks

After sleep the clock of the virtual machine can be wrong, which breaks tokens and certificates.
`lamctl doctor` notices it; `wsl --shutdown` and starting Docker again repairs it.
