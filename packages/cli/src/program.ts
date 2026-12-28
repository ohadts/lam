import { ENV_FORMATS, SHELL_NAMES } from "@lam/core";
import { Command, Option } from "commander";
import type { Context, GlobalFlags } from "./context.js";
import { info, list, plan, search, version } from "./commands/inspect.js";
import { clean } from "./commands/clean.js";
import { exec, logs, open, shell } from "./commands/containers.js";
import { type EnvOptions, env, outputs, run } from "./commands/env.js";
import { exportToCompose } from "./commands/export.js";
import {
  type SeedCommandOptions,
  reset,
  restore,
  seed,
  snapshot,
  snapshots,
} from "./commands/data.js";
import { COMPLETION_SHELLS, complete, completion } from "./commands/completion.js";
import { importFromCompose } from "./commands/import.js";
import { type InitOptions, init } from "./commands/init.js";
import { watchStatus } from "./commands/watch.js";
import { type InstallOptions, install, uninstall } from "./commands/install.js";
import {
  type DownOptions,
  type UpOptions,
  diff,
  down,
  restart,
  status,
  up,
} from "./commands/lifecycle.js";
import { type MockRequestsOptions, mockRecord, mockReplay, mockRequests } from "./commands/mock.js";
import { doctor } from "./commands/doctor.js";
import {
  bundle,
  bundleLoad,
  cacheList,
  cacheLoad,
  cachePrune,
  cacheSave,
  pull,
} from "./commands/offline.js";
import { assetNew, assetTest, assetValidate } from "./commands/asset.js";
import {
  type RegistryOptions,
  registryAdd,
  registryList,
  registryRemove,
  registrySync,
} from "./commands/registry.js";
import { type UpdateOptions, update } from "./commands/update.js";
import { readCliVersion } from "./version.js";

/** A command. It may return an exit code. */
export type Action = (context: Context) => Promise<number | void> | void;

/** Runs a command with the context built from the global flags. */
export type Runner = (flags: GlobalFlags, command: string, action: Action) => Promise<void>;

const ALLOW_GENERATORS =
  "approve the code that assets from outside the catalog run; review it first";

/** Define the command line. Without a runner it only describes itself, as for the help text. */
export function createProgram(runner: Runner = () => Promise.resolve()): Command {
  const program = new Command();
  program
    .name("lamctl")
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

  const start = (command: Command, action: Action) =>
    runner(program.opts<GlobalFlags>(), command.name(), action);

  program
    .command("init")
    .description("create lam.yaml in the current folder")
    .option("--name <name>", "project name; default: the name of the folder")
    .option("--force", "replace an existing lam.yaml")
    .option("-i, --interactive", "look at the project and choose its assets from a list")
    .action((options: InitOptions, command: Command) =>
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
    .option("--allow-generators", ALLOW_GENERATORS)
    .action((refs: string[], options: InstallOptions, command: Command) =>
      start(command, (context) => install(context, refs, options)),
    );

  program
    .command("uninstall")
    .alias("rm")
    .description("remove instances from the project; their data is kept")
    .argument("<instances...>")
    .option("--purge", "also delete their data and snapshots, after a confirmation")
    .action((names: string[], options: { purge?: boolean }, command: Command) =>
      start(command, (context) => uninstall(context, names, options)),
    );

  program
    .command("update")
    .description("move to newer assets, images and API descriptions, and show what changed")
    .argument("[instances...]")
    .option("--allow-generators", ALLOW_GENERATORS)
    .action((names: string[], options: UpdateOptions, command: Command) =>
      start(command, (context) => update(context, names, options)),
    );

  program
    .command("up")
    .description("start the project, or some instances and what they depend on")
    .argument("[instances...]")
    .option("--recreate", "replace the containers even when nothing changed")
    .option("--wait-timeout <duration>", "limit for each service to become ready, such as 90s")
    .option("--no-seed", "leave new data without its seed until the next lamctl up")
    .option("--dry-run", "show what would happen and check it, without changing anything")
    .option("--allow-generators", ALLOW_GENERATORS)
    .action((targets: string[], options: UpOptions, command: Command) =>
      start(command, (context) => up(context, targets, options)),
    );

  program
    .command("down")
    .description("stop and remove containers; data is kept")
    .argument("[instances...]")
    .option("--volumes", "also delete the data, after a confirmation")
    .option("--force", "stop even when a preStop step fails")
    .action((targets: string[], options: DownOptions, command: Command) =>
      start(command, (context) => down(context, targets, options)),
    );

  program
    .command("restart")
    .description("replace containers and those that use them; data is kept")
    .argument("[instances...]")
    .action((targets: string[], _options: unknown, command: Command) =>
      start(command, (context) => restart(context, targets)),
    );

  program
    .command("seed")
    .description("load the seed files of lam.yaml into instances that were never seeded")
    .argument("[instances...]")
    .option("--force", "run the seed again on the data as it is")
    .option("--mark-seeded", "take the data as seeded, without running anything")
    .action((targets: string[], options: SeedCommandOptions, command: Command) =>
      start(command, (context) => seed(context, targets, options)),
    );

  program
    .command("reset")
    .description("delete the data, after a confirmation, and start again with the seed")
    .argument("[instances...]")
    .action((targets: string[], _options: unknown, command: Command) =>
      start(command, (context) => reset(context, targets)),
    );

  program
    .command("snapshot")
    .description("save the data of an instance: lamctl snapshot db before-migration")
    .argument("[instance]")
    .argument("[name]", "name of the snapshot; default: the current time")
    .option("--all", "save every instance that keeps data, under the same name")
    .action(
      (
        first: string | undefined,
        second: string | undefined,
        options: { all?: boolean },
        command: Command,
      ) => start(command, (context) => snapshot(context, [first, second], options)),
    );

  program
    .command("restore")
    .description("replace the data of an instance with a snapshot, after a confirmation")
    .argument("[instance]")
    .argument("[name]")
    .option("--all", "restore every instance that has a snapshot with this name")
    .option("--force", "also accept a snapshot of another major version of the asset")
    .action(
      (
        first: string | undefined,
        second: string | undefined,
        options: { all?: boolean; force?: boolean },
        command: Command,
      ) => start(command, (context) => restore(context, [first, second], options)),
    );

  program
    .command("snapshots")
    .description("list snapshots with their size and date")
    .argument("[instance]")
    .option("--all", "list those of every instance, which is the default")
    .action((name: string | undefined, options: { all?: boolean }, command: Command) =>
      start(command, (context) => snapshots(context, name, options)),
    );

  program
    .command("status")
    .alias("ps")
    .description("show the containers of the project and whether they are healthy")
    .option("-w, --watch", "keep the table up to date, with processor and memory use")
    .action((options: { watch?: boolean }, command: Command) =>
      start(command, options.watch ? watchStatus : status),
    );

  program
    .command("diff")
    .description("show what lamctl up would change")
    .argument("[instances...]")
    .action((targets: string[], _options: unknown, command: Command) =>
      start(command, (context) => diff(context, targets)),
    );

  program
    .command("logs")
    .description("print the output of containers")
    .argument("[targets...]", "instances, or <instance>/<service>")
    .option("-f, --follow", "keep printing new lines")
    .option("--since <time>", "only lines after a duration ago or a time, such as 10m")
    .option("--tail <lines>", "only the last lines of each container")
    .action(
      (
        targets: string[],
        options: { follow?: boolean; since?: string; tail?: string },
        command: Command,
      ) => start(command, (context) => logs(context, targets, options)),
    );

  program
    .command("exec")
    .description("run a command in a container: lamctl exec db -- psql -U lam")
    .argument("<target>", "an instance, or <instance>/<service>")
    .argument("<command...>")
    .action((target: string, words: string[], _options: unknown, command: Command) =>
      start(command, (context) => exec(context, target, words)),
    );

  program
    .command("shell")
    .description("open the client of an instance, such as psql, or sh")
    .argument("<instance>")
    .action((target: string, _options: unknown, command: Command) =>
      start(command, (context) => shell(context, target)),
    );

  program
    .command("open")
    .description("open the web interface of an instance in the browser")
    .argument("<instance>")
    .action((target: string, _options: unknown, command: Command) =>
      start(command, (context) => open(context, target)),
    );

  program
    .command("env")
    .description("print the variables your application needs, or write its env files")
    .addOption(
      new Option("--format <format>", "what to print; default: dotenv").choices(ENV_FORMATS),
    )
    .addOption(new Option("--shell <name>", "syntax for the shell format").choices(SHELL_NAMES))
    .option("--write", "write the files listed under env.outputs in lam.yaml")
    .action((options: EnvOptions, command: Command) =>
      start(command, (context) => env(context, options)),
    );

  program
    .command("run")
    .description(
      "start the project, then run a command with its variables: lamctl run -- npm start",
    )
    .argument("<command...>")
    .option("--no-up", "do not start anything first")
    .action((words: string[], options: { up?: boolean }, command: Command) =>
      start(command, (context) => run(context, words, options)),
    );

  program
    .command("outputs")
    .description("print how to reach an instance, or a single value")
    .argument("<instance>")
    .argument("[key]")
    .option("--internal", "as other containers of the project reach it")
    .option("--show-secrets", "show secret values")
    .action(
      (
        name: string,
        key: string | undefined,
        options: { internal?: boolean; showSecrets?: boolean },
        command: Command,
      ) => start(command, (context) => outputs(context, name, key, options)),
    );

  program
    .command("pull")
    .description("download everything the project needs, so that it works offline")
    .option("--all-platforms", "also get images for other processors, for a bundle")
    .action((options: { allPlatforms?: boolean }, command: Command) =>
      start(command, (context) => pull(context, options)),
    );

  const cache = program.command("cache").description("keep images as files in ~/.lam/cache/images");
  cache
    .command("save")
    .description("save the images of the project")
    .action((_options: unknown, command: Command) => start(command, cacheSave));
  cache
    .command("load")
    .description("load the images of the project into Docker")
    .argument("[file]", "a single archive from the cache of another computer")
    .action((file: string | undefined, _options: unknown, command: Command) =>
      start(command, (context) => cacheLoad(context, file)),
    );
  cache
    .command("ls")
    .description("list the saved images")
    .action((_options: unknown, command: Command) => start(command, cacheList));
  cache
    .command("prune")
    .description("delete images no known project uses, after a confirmation")
    .action((_options: unknown, command: Command) => start(command, cachePrune));

  const bundling = program
    .command("bundle")
    .description(
      "write one file with everything the project needs, for a computer without internet",
    )
    .option("-o, --output <file>", "file to write; default: lam-bundle.tar")
    .option("--all-platforms", "include images for amd64 and arm64")
    .action((options: { output?: string; allPlatforms?: boolean }, command: Command) =>
      start(command, (context) => bundle(context, options)),
    );
  bundling
    .command("load")
    .description("check a bundle and load it, in a checkout of the same project")
    .argument("<file>")
    .action((file: string, _options: unknown, command: Command) =>
      start(command, (context) => bundleLoad(context, file)),
    );

  program
    .command("doctor")
    .description("find out what could keep lamctl up from working, without changing anything")
    .action((_options: unknown, command: Command) => start(command, doctor));

  program
    .command("clean")
    .description("remove containers and networks of projects and instances that are gone")
    .action((_options: unknown, command: Command) => start(command, clean));

  const mock = program.command("mock").description("record and inspect the mocks of HTTP APIs");
  mock
    .command("record")
    .description("pass requests on to the real API and remember its answers")
    .argument("<instance>")
    .option("--target <url>", "address of the real API; default: recordTarget in lam.yaml")
    .action((name: string, options: { target?: string }, command: Command) =>
      start(command, (context) => mockRecord(context, name, options)),
    );
  mock
    .command("replay")
    .description("stop recording and save what was recorded, without secrets")
    .argument("<instance>")
    .action((name: string, _options: unknown, command: Command) =>
      start(command, (context) => mockReplay(context, name)),
    );
  mock
    .command("requests")
    .description("show the requests a mock received, and how unknown ones differ from its stubs")
    .argument("<instance>")
    .option("--unmatched", "only requests that no stub answered")
    .option("--since <duration>", "only the latest requests, for example 5m")
    .action((name: string, options: MockRequestsOptions, command: Command) =>
      start(command, (context) => mockRequests(context, name, options)),
    );

  const importing = program.command("import").description("convert other setups to lam.yaml");
  importing
    .command("compose")
    .description("add the services of a Compose file, after showing what becomes of them")
    .argument("<file>", "such as docker-compose.yml")
    .action((file: string, _options: unknown, command: Command) =>
      start(command, (context) => importFromCompose(context, file)),
    );

  const exporting = program.command("export").description("convert the project to other formats");
  exporting
    .command("compose")
    .description("write a Compose file that works without lamctl")
    .option("-o, --output <file>", "file to write; files it needs are placed next to it")
    .action((options: { output?: string }, command: Command) =>
      start(command, (context) => exportToCompose(context, options)),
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
    .description("find assets in the catalog and in registries")
    .argument("[query...]")
    .action((words: string[], _options: unknown, command: Command) =>
      start(command, (context) => search(context, words)),
    );

  const asset = program.command("asset").description("write assets of your own");
  asset
    .command("new")
    .description("create the manifest of a new asset, with a README and checks")
    .argument("<name>")
    .option("--from <asset>", "start with a copy of an existing asset")
    .action((name: string, options: { from?: string }, command: Command) =>
      start(command, (context) => assetNew(context, name, options)),
    );
  asset
    .command("validate")
    .description("check a manifest and show what it would run; starts nothing")
    .argument("<file>")
    .action((file: string, _options: unknown, command: Command) =>
      start(command, (context) => assetValidate(context, file)),
    );
  asset
    .command("test")
    .description("start an asset in a temporary project, check it, and remove everything again")
    .argument("<file>")
    .option("--allow-generators", ALLOW_GENERATORS)
    .action((file: string, options: { allowGenerators?: boolean }, command: Command) =>
      start(command, (context) => assetTest(context, file, options)),
    );

  const registry = program
    .command("registry")
    .description("manage where assets of your team come from")
    .option("--global", "use the registries of all your projects, in ~/.lam/config.yaml");
  const scope = (): RegistryOptions => registry.opts<RegistryOptions>();
  registry
    .command("add")
    .description("add a Git repository or an npm scope with assets")
    .argument("<name>")
    .argument("<address>", "such as https://github.com/acme/lam-assets.git or @acme")
    .action((name: string, address: string, _options: unknown, command: Command) =>
      start(command, (context) => registryAdd(context, name, address, scope())),
    );
  registry
    .command("remove")
    .description("remove a registry; installed assets keep working")
    .argument("<name>")
    .action((name: string, _options: unknown, command: Command) =>
      start(command, (context) => registryRemove(context, name, scope())),
    );
  registry
    .command("list")
    .description("list the registries")
    .action((_options: unknown, command: Command) =>
      start(command, (context) => registryList(context, scope())),
    );
  registry
    .command("sync")
    .description("get the latest state of Git repositories, to work with it offline")
    .action((_options: unknown, command: Command) =>
      start(command, (context) => registrySync(context, scope())),
    );

  program
    .command("completion")
    .description("print a script that completes commands and instances in your shell")
    .argument("<shell>", COMPLETION_SHELLS.join(", "))
    .action((name: string, _options: unknown, command: Command) =>
      start(command, (context) => completion(context, name)),
    );
  program
    .command("__complete", { hidden: true })
    .option("--before <words>")
    .option("--current <word>")
    .action((options: { before?: string; current?: string }, command: Command) =>
      start(command, (context) => complete(context, program, options)),
    );

  program
    .command("version")
    .description("print the versions of lamctl and its parts")
    .action((_options: unknown, command: Command) => start(command, version));

  program
    .command("plan", { hidden: true })
    .description("show what lamctl would run, for debugging")
    .argument("[instances...]")
    .action((targets: string[], _options: unknown, command: Command) =>
      start(command, (context) => plan(context, targets)),
    );
  return program;
}
