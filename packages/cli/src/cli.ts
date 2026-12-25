#!/usr/bin/env node
import { EXIT, releaseHeldLocks, removeUnfinished } from "@lam/core";
import { main } from "./main.js";
import type { ForwardedSignal } from "./run/child.js";

/** How long a cancelled command may take to say what is left. */
const GRACE_MS = 10_000;

const cancel = new AbortController();
let receiver: ((signal: ForwardedSignal) => void) | undefined;

function exitNow(): void {
  removeUnfinished();
  releaseHeldLocks();
  // Nothing may run after the locks are released, so this cannot wait for the event loop.
  // eslint-disable-next-line n/no-process-exit
  process.exit(EXIT.interrupted);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    if (receiver) return receiver(signal);
    if (cancel.signal.aborted) exitNow();
    cancel.abort();
    setTimeout(exitNow, GRACE_MS).unref();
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
  stdin: process.stdin,
  signal: cancel.signal,
  intercept: (handler) => {
    receiver = handler;
    return () => (receiver = undefined);
  },
});
