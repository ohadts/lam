import { isAbsolute, join, relative, resolve } from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { LamError } from "../errors/lam-error.js";
import { DiskTree } from "../resolve/file-tree.js";
import type { Action } from "../schema/asset-manifest.js";
import { parseDuration } from "../schema/common.js";
import { STATE_DIR } from "../state/state-store.js";
import { finishTemporary, temporaryPath } from "../util/atomic.js";
import { pathKind } from "../util/files.js";
import { httpStatus, localAddress } from "./probes.js";
import type { ObservedService, Runtime } from "./runtime.js";

const HTTP_TIMEOUT_MS = 30_000;

export interface ActionContext {
  runtime: Runtime;
  instance: string;
  projectDir: string;
  bindAddress: string;
  container: (service: string) => ObservedService | undefined;
  /** Container port of a named port. */
  containerPort: (service: string, port: string) => number | undefined;
  mask: (text: string) => string;
  signal?: AbortSignal | undefined;
}

export function actionService(action: Action): string | undefined {
  return (action.exec ?? action.copyTo ?? action.http)?.service;
}

export function describeAction(action: Action, index: number): string {
  const kind = action.exec ? "exec" : action.copyTo ? "copyTo" : action.http ? "http" : "wait";
  return action.name ?? `${kind} (step ${index + 1})`;
}

/** Run one step of a hook. Throws a plain error that says what went wrong. */
export async function runAction(action: Action, context: ActionContext): Promise<void> {
  const { runtime, signal, mask } = context;
  if (action.wait !== undefined) {
    await sleep(parseDuration(action.wait), undefined, signal ? { signal } : {});
    return;
  }
  const service = actionService(action)!;
  const container = context.container(service);
  if (container?.status !== "running") throw new Error(`service ${service} is not running`);
  if (action.exec) {
    const { exitCode, stdout, stderr } = await runtime.exec(
      container.containerId,
      action.exec.command,
      signal ? { signal } : {},
    );
    if (exitCode === 0) return;
    const output = (stderr.trim() || stdout.trim()).split("\n").slice(-5).join("\n");
    throw new Error(mask(`exit code ${exitCode}${output ? `: ${output}` : ""}`));
  }
  if (action.copyTo) {
    const { from, to } = action.copyTo;
    await copyIntoContainer(context, container.containerId, from, to);
    return;
  }
  const { port, method, path, headers, body, expectStatus } = action.http!;
  const wanted = context.containerPort(service, port);
  const published = container.ports.find((item) => item.container === wanted);
  if (!published) throw new Error(`port ${port} of ${service} is not published`);
  const status = await httpStatus({
    host: localAddress(context.bindAddress),
    port: published.host,
    method,
    path,
    headers,
    ...(body === undefined ? {} : { body }),
    timeoutMs: HTTP_TIMEOUT_MS,
    signal,
  });
  if (status !== expectStatus) throw new Error(`status ${status} instead of ${expectStatus}`);
}

/** Copy a file or folder of the project into a container, with Unix line endings in text files. */
async function copyIntoContainer(
  { runtime, projectDir }: ActionContext,
  containerId: string,
  from: string,
  to: string,
): Promise<void> {
  const source = resolve(projectDir, from);
  const inside = relative(projectDir, source);
  if (inside.startsWith("..") || isAbsolute(inside)) {
    throw new LamError("LAM_E_PATH_ESCAPE", `${from} is outside the project`);
  }
  const kind = await pathKind(source);
  if (!kind) throw new Error(`${from} does not exist`);
  const staging = temporaryPath(join(projectDir, STATE_DIR, "copy"));
  try {
    const tree = new DiskTree(projectDir, { normalizeText: true });
    const copy = async (path: string, target: string): Promise<void> => {
      if ((await pathKind(join(projectDir, path))) !== "directory") {
        await writeFile(target, await tree.read(path));
        return;
      }
      await mkdir(target, { recursive: true });
      for (const name of await tree.list(path)) await copy(join(path, name), join(target, name));
    };
    await mkdir(staging, { recursive: true });
    const content = join(staging, "content");
    await copy(inside, content);
    await runtime.copyTo(containerId, content, to);
  } finally {
    await rm(staging, { recursive: true, force: true });
    finishTemporary(staging);
  }
}
