#!/usr/bin/env node
import { EXIT, releaseHeldLocks, removeUnfinished } from "@lam/core";
import { main } from "./main.js";

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    removeUnfinished();
    releaseHeldLocks();
    // Nothing may run after the locks are released, so this cannot wait for the event loop.
    // eslint-disable-next-line n/no-process-exit
    process.exit(EXIT.interrupted);
  });
}

// Setting the code instead of exiting lets Node finish writing to pipes.
process.exitCode = await main({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  env: process.env,
  platform: process.platform,
  arch: process.arch,
  stdout: process.stdout,
  stderr: process.stderr,
});
