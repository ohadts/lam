import type { Environment } from "../config/settings.js";
import { type EnvValues, envText } from "./render.js";

export const SHELL_NAMES = ["bash", "zsh", "fish", "pwsh"] as const;
export type ShellName = (typeof SHELL_NAMES)[number];

/** The shell a command was typed in, as far as the environment tells. */
export function detectShell(env: Environment, platform: NodeJS.Platform): ShellName {
  // Only PowerShell sets this on Linux and macOS. On Windows it always exists.
  if (platform !== "win32" && env.PSModulePath) return "pwsh";
  // Git Bash sets SHELL on Windows; PowerShell and cmd.exe do not.
  const name = env.SHELL?.split(/[\\/]/)
    .at(-1)
    ?.replace(/\.exe$/i, "");
  if (name === "zsh" || name === "fish" || name === "pwsh") return name;
  return name === undefined && platform === "win32" ? "pwsh" : "bash";
}

/** Shell whose syntax a generated file needs, by its extension. */
export function shellOfFile(path: string): ShellName {
  if (path.endsWith(".ps1")) return "pwsh";
  return path.endsWith(".fish") ? "fish" : "bash";
}

/** Whether shells can export a variable of this name. `spring.a` and `A:B` are not possible. */
export const isShellVariable = (name: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);

/** Statements that export variables. Names that shells do not allow are left out. */
export function renderShell(shell: ShellName, values: EnvValues): string {
  return Object.entries(values)
    .filter(([name]) => isShellVariable(name))
    .map(([name, value]) => `${assign(shell, name, envText(value))}\n`)
    .join("");
}

function assign(shell: ShellName, name: string, text: string): string {
  switch (shell) {
    case "fish":
      return `set -gx ${name} '${text.replace(/[\\']/g, "\\$&")}'`;
    case "pwsh":
      return `$env:${name} = ${quotePowerShell(text)}`;
    default:
      return `export ${name}='${text.replaceAll("'", "'\\''")}'`;
  }
}

function quotePowerShell(text: string): string {
  // PowerShell takes typographic quotes for quotes as well.
  if (!/[\n\r]/.test(text)) return `'${text.replace(/['‘’‚‛]/g, "$&$&")}'`;
  // Invoke-Expression gets every line on its own, so line breaks must be escaped.
  const escaped = text
    .replace(/[`$"“”„]/g, "`$&")
    .replace(/\n/g, "`n")
    .replace(/\r/g, "`r");
  return `"${escaped}"`;
}
