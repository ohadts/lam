/** Global flags that take a value. */
export const VALUE_FLAGS: readonly string[] = ["-C", "--cwd", "--profile"];
/** Commands that end with the command line of another program, and what comes before it. */
const FOREIGN: Readonly<Record<string, number>> = { run: 0, exec: 1 };

/**
 * Put `--` in front of the program that `lamctl run` and `lamctl exec` start, when it is missing. The
 * script with which npm starts lamctl in PowerShell loses it, so that `lamctl exec db -- psql -U lam`
 * arrives without. Flags after the name of the program are never meant for lamctl.
 */
export function separateForeign(args: readonly string[]): string[] {
  let command: string | undefined;
  let missing = 0;
  for (let index = 0; index < args.length; index++) {
    const word = args[index]!;
    if (word === "--") break;
    if (word.startsWith("-")) {
      if (VALUE_FLAGS.includes(word)) index++;
    } else if (command === undefined) {
      command = word;
      if (!Object.hasOwn(FOREIGN, command)) break;
      missing = FOREIGN[command]!;
    } else if (missing-- === 0) return [...args.slice(0, index), "--", ...args.slice(index)];
  }
  return [...args];
}
