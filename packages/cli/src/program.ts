import { Command } from "commander";
import type { Context, GlobalFlags } from "./context.js";
import { info, list, plan, search, version } from "./commands/inspect.js";
import { init } from "./commands/init.js";
import { type InstallOptions, install, uninstall } from "./commands/install.js";
import { readCliVersion } from "./version.js";

/** Runs a command with the context built from the global flags. */
export type Runner = (
  flags: GlobalFlags,
  command: string,
  action: (context: Context) => Promise<void> | void,
) => Promise<void>;

/** Define the command line. Without a runner it only describes itself, as for the help text. */
export function createProgram(run: Runner = () => Promise.resolve()): Command {
  const program = new Command();
  program
    .name("lam")
    .description("Local Assets Manager: npm for your project's infrastructure dependencies")
    .version(readCliVersion(), "--version", "print the version")
    .helpOption("-h, --help", "show help")
    .helpCommand("help [command]", "show help for a command")
    .option("-C, --cwd <dir>", "run as if started in <dir>")
    .option("--json", "print one JSON document on stdout")
    .option("--offline", "make no network requests")
    .option("--profile <name>", "select a profile from lam.yaml")
    .option("-q, --quiet", "print results and errors only")
    .option("-v, --verbose", "print more details")
    .option("--debug", "print stack traces and write a log to .lam/logs")
    .option("--no-color", "print without colors")
    .option("-y, --yes", "answer yes to confirmations")
    .showHelpAfterError(false)
    // Before the subcommands, which inherit these settings.
    .exitOverride();

  const start = (command: Command, action: (context: Context) => Promise<void> | void) =>
    run(program.opts<GlobalFlags>(), command.name(), action);

  program
    .command("init")
    .description("create lam.yaml in the current folder")
    .option("--name <name>", "project name; default: the name of the folder")
    .option("--force", "replace an existing lam.yaml")
    .action((options: { name?: string; force?: boolean }, command: Command) =>
      start(command, (context) => init(context, options)),
    );

  program
    .command("install")
    .alias("i")
    .description("add assets to the project, or install what lam.yaml and lam.lock describe")
    .argument("[refs...]", "assets, such as postgres@16 or ./lam/assets/crm.lam.yaml")
    .option("--as <instance>", "name of the new instance")
    .option("--with <key=value...>", "parameters of the asset")
    .option("--port <name=hostPort...>", "fixed host ports")
    .option("--no-up", "do not start the new instance in a running project")
    .option("--frozen-lockfile", "fail when lam.lock does not match, and change nothing")
    .action((refs: string[], options: InstallOptions, command: Command) =>
      start(command, (context) => install(context, refs, options)),
    );

  program
    .command("uninstall")
    .alias("rm")
    .description("remove instances from the project; their data is kept")
    .argument("<instances...>")
    .action((names: string[], _options: unknown, command: Command) =>
      start(command, (context) => uninstall(context, names)),
    );

  program
    .command("list")
    .alias("ls")
    .description("list the instances of the project")
    .action((_options: unknown, command: Command) => start(command, list));

  program
    .command("info")
    .description("describe an asset or an instance")
    .argument("<asset|instance>")
    .option("--show-secrets", "show the values of secret parameters")
    .action((target: string, options: { showSecrets?: boolean }, command: Command) =>
      start(command, (context) => info(context, target, options)),
    );

  program
    .command("search")
    .description("find assets in the catalog")
    .argument("[query...]")
    .action((words: string[], _options: unknown, command: Command) =>
      start(command, (context) => search(context, words)),
    );

  program
    .command("version")
    .description("print the versions of lam and its parts")
    .action((_options: unknown, command: Command) => start(command, version));

  program
    .command("plan", { hidden: true })
    .description("show what lam would run, for debugging")
    .argument("[instances...]")
    .action((targets: string[], _options: unknown, command: Command) =>
      start(command, (context) => plan(context, targets)),
    );
  return program;
}
