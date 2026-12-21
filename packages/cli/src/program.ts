import { Command } from "commander";
import { readCliVersion } from "./version.js";

export function createProgram(): Command {
  const program = new Command();
  program
    .name("lam")
    .description("Local Assets Manager: npm for your project's infrastructure dependencies")
    .version(readCliVersion(), "--version", "print the version")
    .helpOption("-h, --help", "show help")
    .action(() => {
      program.outputHelp();
    });
  return program;
}
