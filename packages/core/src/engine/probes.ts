import { request } from "node:http";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { PlannedReadiness, PlannedService } from "../plan/plan.js";
import type { ObservedService, Runtime } from "./runtime.js";

/**
 * Docker accepts connections to a published port before the software listens, and then closes them
 * at once. A connection only counts when it survives this long.
 */
const TCP_SETTLE_MS = 150;

type HttpRequest = {
  host: string;
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
};

/** Address where this machine reaches ports published on `bindAddress`. */
export function localAddress(bindAddress: string): string {
  return bindAddress === "0.0.0.0" ? "127.0.0.1" : bindAddress === "::" ? "::1" : bindAddress;
}

/** Status code of a request to a published port. Rejects when there is no answer. */
export function httpStatus(options: HttpRequest): Promise<number> {
  const { timeoutMs, body, signal, ...target } = options;
  return new Promise((resolve, reject) => {
    const attempt = request(
      {
        ...target,
        agent: false,
        signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    attempt.once("error", reject);
    attempt.end(body);
  });
}

function acceptsConnections(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    let settle: NodeJS.Timeout | undefined;
    const finish = (ready: boolean): void => {
      clearTimeout(settle);
      socket.destroy();
      resolve(ready);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => {
      settle = setTimeout(() => finish(true), Math.min(TCP_SETTLE_MS, timeoutMs));
    });
    // Software that speaks first, like MySQL, is certainly listening.
    socket.once("data", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("close", () => finish(false));
  });
}

export interface ProbeTarget {
  runtime: Runtime;
  service: PlannedService;
  container: ObservedService;
  bindAddress: string;
  signal?: AbortSignal | undefined;
}

/** Run every probe of a service once. */
export async function probeOnce(target: ProbeTarget): Promise<boolean> {
  const { runtime, service, container, bindAddress, signal } = target;
  if (!service.readiness) return true;
  const { probes, timeoutMs } = service.readiness;
  const host = localAddress(bindAddress);
  const portOf = (name: string): number => service.ports.find((port) => port.name === name)!.host;
  const run = async (probe: PlannedReadiness["probes"][number]): Promise<boolean> => {
    if (probe.exec) {
      const command = probe.exec.value as string[];
      const { exitCode } = await runtime.exec(container.containerId, command, {
        timeoutMs,
        ...(signal ? { signal } : {}),
      });
      return exitCode === 0;
    }
    if (probe.tcp) return acceptsConnections(host, portOf(probe.tcp.port), timeoutMs);
    if (probe.http) {
      const { port, path, expectStatus } = probe.http;
      const status = await httpStatus({ host, port: portOf(port), path, timeoutMs, signal });
      return status === expectStatus;
    }
    if (probe.log) {
      const pattern = new RegExp(probe.log.pattern);
      // Only lines of the current run count: an earlier one may have been ready too. Docker may
      // record the start after the first lines, so the end of the run before is the limit.
      const { previousEnd: since } = container;
      const lines = runtime.logs([container], since === undefined ? {} : { since });
      for await (const { line } of lines) if (pattern.test(line)) return true;
    }
    return false;
  };
  const results = await Promise.all(probes.map((probe) => run(probe).catch(() => false)));
  signal?.throwIfAborted();
  return !results.includes(false);
}

export type WaitResult = "ready" | "timeout" | "exited";

/** Probe a service until it is ready, its attempts are used up or its container ends. */
export async function waitUntilReady(
  target: ProbeTarget & {
    /** Limit for the whole wait. */
    timeoutMs: number;
    /** Attempts, when fewer than the manifest allows. */
    attempts?: number;
    isRunning: () => Promise<boolean>;
  },
): Promise<WaitResult> {
  const { service, timeoutMs, signal, isRunning } = target;
  const { readiness } = service;
  const started = performance.now();
  if (!readiness) return (await isRunning()) ? "ready" : "exited";
  const attempts = Math.min(readiness.retries, target.attempts ?? Infinity);
  for (let failures = 0; ;) {
    if (await probeOnce(target)) return "ready";
    const elapsed = performance.now() - started;
    if (!(await isRunning())) return "exited";
    // Failures during the start period do not use up attempts.
    if (elapsed >= readiness.startPeriodMs) failures++;
    if (failures >= attempts || elapsed + readiness.intervalMs > timeoutMs) return "timeout";
    await sleep(readiness.intervalMs, undefined, signal ? { signal } : {});
  }
}
