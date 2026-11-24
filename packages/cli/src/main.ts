import { Command } from "commander";
import pkg from "../package.json" with { type: "json" };

const program = new Command()
  .name("lam")
  .description("LAM — Local Assets Manager: local stand-ins for your project's dependencies")
  .version(pkg.version, "-v, --version");

await program.parseAsync(process.argv);
