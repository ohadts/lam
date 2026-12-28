import { LamError, isRecord, readTextIfExists } from "@lam/core";
import type { Command, Option } from "commander";
import { parse } from "yaml";
import { type Context, createToolbox, findProjectDir, lamYamlPath } from "../context.js";

/*
 * Every script calls `lamctl __complete` with the words before the cursor and the unfinished one, and
 * offers the lines it prints. They are passed as two values, because PowerShell drops empty
 * arguments and `--`. Where nothing is printed, the shell offers files.
 */
const SCRIPTS = {
  bash: `# lamctl completion for bash. Add to ~/.bashrc:  eval "$(lamctl completion bash)"
_lamctl_complete() {
  local current="\${COMP_WORDS[COMP_CWORD]}" IFS=$' '
  local before="\${COMP_WORDS[*]:1:COMP_CWORD-1}"
  IFS=$'\\n'
  COMPREPLY=($(compgen -W "$(lamctl __complete "--before=$before" "--current=$current" 2>/dev/null)" -- "$current"))
}
complete -o default -F _lamctl_complete lamctl
`,
  zsh: `#compdef lamctl
# lamctl completion for zsh. Add to ~/.zshrc after compinit:  eval "$(lamctl completion zsh)"
_lamctl_complete() {
  local -a items
  items=("\${(@f)$(lamctl __complete "--before=\${(j: :)words[2,CURRENT-1]}" "--current=\${words[CURRENT]}" 2>/dev/null)}")
  if [[ -n "\${items[1]}" ]]; then compadd -a items; else _files; fi
}
compdef _lamctl_complete lamctl
`,
  fish: `# lamctl completion for fish. Save as ~/.config/fish/completions/lamctl.fish
function __lamctl_complete
    set -l before (commandline -opc)
    set -l current (commandline -ct)
    lamctl __complete "--before=$before[2..-1]" "--current=$current" 2>/dev/null
end
complete -c lamctl -a '(__lamctl_complete)'
`,
  pwsh: `# lamctl completion for PowerShell. Add to $PROFILE:
#   lamctl completion pwsh | Out-String | Invoke-Expression
Register-ArgumentCompleter -Native -CommandName lamctl -ScriptBlock {
  param($current, $line, $cursor)
  $words = @($line.CommandElements | Select-Object -Skip 1 | ForEach-Object { $_.ToString() })
  if ($current -ne '' -and $words.Count -gt 0) { $words = @($words | Select-Object -SkipLast 1) }
  lamctl __complete "--before=$($words -join ' ')" "--current=$current" 2>$null |
    ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
}
`,
} as const;

export const COMPLETION_SHELLS = Object.keys(SCRIPTS) as (keyof typeof SCRIPTS)[];

export function completion({ reporter }: Context, shell: string): void {
  const script = Object.hasOwn(SCRIPTS, shell) ? SCRIPTS[shell as keyof typeof SCRIPTS] : undefined;
  if (script === undefined) {
    throw new LamError("LAM_E_USAGE", `there is no completion for "${shell}"`, {
      hint: `use one of ${COMPLETION_SHELLS.join(", ")}`,
    });
  }
  reporter.result({ shell, script }, script.trimEnd());
}

/** Print what can follow, one per line. Called by the scripts above. */
export async function complete(
  context: Context,
  program: Command,
  { before = "", current = "" }: { before?: string; current?: string },
): Promise<void> {
  const words = before.split(/\s+/).filter(Boolean);
  const candidates = await suggest(context, program, words, current);
  const matching = [...new Set(candidates)].filter((item) => item.startsWith(current));
  context.reporter.result(matching, matching.join("\n"));
}

async function suggest(
  context: Context,
  program: Command,
  words: readonly string[],
  current: string,
): Promise<string[]> {
  let command = program;
  let position = 0;
  let pending: Option | undefined;
  for (const word of words) {
    // From here on the words belong to another program.
    if (word === "--") return [];
    if (pending) {
      pending = undefined;
    } else if (word.startsWith("-")) {
      const option = optionsOf(command, program).find(
        (item) => word === item.long || word === item.short,
      );
      if (option && (option.required || option.optional)) pending = option;
    } else {
      const next = command.commands.find(
        (item) => item.name() === word || item.aliases().includes(word),
      );
      if (next) command = next;
      else position++;
    }
  }
  if (pending) return valuesOf(context, pending);
  if (current.startsWith("-")) {
    return optionsOf(command, program).flatMap(({ long }) => (long ? [long] : []));
  }
  const commands = visible(command).map((item) => item.name());
  const { registeredArguments: args } = command;
  const argument = args[position] ?? args.findLast(({ variadic }) => variadic);
  const kind = argument?.name() ?? "";
  if (kind === "shell") return [...COMPLETION_SHELLS];
  const project = /instance|target/.test(kind) ? Object.keys(await section(context, "assets")) : [];
  const assets = /asset|refs/.test(kind) ? await catalogNames(context) : [];
  return [...(position === 0 ? commands : []), ...project, ...assets];
}

const visible = (command: Command): Command[] => command.createHelp().visibleCommands(command);

function optionsOf(command: Command, program: Command): Option[] {
  const own: Option[] = [];
  for (let item: Command | null = command; item; item = item.parent) own.push(...item.options);
  return [...new Set([...own, ...program.options])];
}

async function valuesOf(context: Context, option: Option): Promise<string[]> {
  if (option.attributeName() === "profile") return Object.keys(await section(context, "profiles"));
  if (option.attributeName() === "from") return catalogNames(context);
  return option.argChoices ?? [];
}

/** A part of lam.yaml, also while the file is not valid. */
async function section({ cwd }: Context, name: string): Promise<Record<string, unknown>> {
  try {
    const dir = await findProjectDir(cwd);
    const text = dir === undefined ? undefined : await readTextIfExists(lamYamlPath(dir));
    const data: unknown = parse(text ?? "");
    const part = isRecord(data) ? data[name] : undefined;
    return isRecord(part) ? part : {};
  } catch {
    return {};
  }
}

async function catalogNames(context: Context): Promise<string[]> {
  const { resolver } = await createToolbox(context);
  return resolver.builtinNames();
}
