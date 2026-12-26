import {
  LamError,
  type LogLine,
  type ObservedService,
  type Runtime,
  instanceOfKey,
  suggestionHint,
} from "@lam/core";
import { type Context, createToolbox, openProject } from "../context.js";
import { inspectProject, prepareSession } from "../session.js";

const PREFIX_COLORS = [36, 33, 32, 35, 34, 31];

async function findContainers(
  context: Context,
): Promise<{ runtime: Runtime; services: ObservedService[] }> {
  const project = await openProject(context.cwd);
  const { runtime } = await createToolbox(context, project);
  const { observed } = await inspectProject(context, project, runtime, { preview: true });
  return { runtime, services: observed.services };
}

/** Containers named by `<instance>` or `<instance>/<service>`. */
function matching(services: readonly ObservedService[], target: string): ObservedService[] {
  const found = services.filter(({ key }) => key === target || instanceOfKey(key) === target);
  if (found.length > 0) return found;
  const known = [...new Set(services.flatMap(({ key }) => [instanceOfKey(key), key]))];
  throw new LamError("LAM_E_SELECTION_INVALID", `\`${target}\` has no container`, {
    hint: known.length > 0 ? suggestionHint(target, known, "names") : "run lamctl up first",
  });
}

/** The one container a command runs in: the only one, or the service called `main`. */
function single(services: readonly ObservedService[], target: string): ObservedService {
  const found = matching(services, target);
  const chosen = found.length === 1 ? found[0] : found.find(({ key }) => key === `${target}/main`);
  if (!chosen) {
    throw new LamError("LAM_E_SELECTION_INVALID", `${target} has several services`, {
      hint: `use one of ${found.map(({ key }) => key).join(", ")}`,
    });
  }
  if (chosen.status !== "running") {
    throw new LamError("LAM_E_SELECTION_INVALID", `${chosen.key} is not running`, {
      hint: "run lamctl up first",
    });
  }
  return chosen;
}

export async function logs(
  context: Context,
  targets: readonly string[],
  { follow = false, since, tail }: { follow?: boolean; since?: string; tail?: string },
): Promise<void> {
  if (tail !== undefined && !/^\d+$/.test(tail)) {
    throw new LamError("LAM_E_USAGE", `--tail: "${tail}" is not a number of lines`);
  }
  if (since !== undefined && !/^(\d+(\.\d+)?(ms|s|m|h))+$|^\d{4}-\d{2}-\d{2}/.test(since)) {
    throw new LamError("LAM_E_USAGE", `--since: "${since}" is not a duration or time`, {
      hint: "use a value such as 10m or 2026-01-31T12:00:00Z",
    });
  }
  const { runtime, services } = await findContainers(context);
  const chosen =
    targets.length === 0
      ? services
      : [...new Set(targets.flatMap((target) => matching(services, target)))];
  const { reporter, signal } = context;
  const width = Math.max(0, ...chosen.map(({ key }) => key.length));
  const colors = new Map(
    chosen.map(({ key }, index) => [key, PREFIX_COLORS[index % PREFIX_COLORS.length]!]),
  );
  const print = (line: LogLine): void =>
    reporter.stream(
      line,
      `${reporter.paint(colors.get(line.service)!, `${line.service.padEnd(width)} |`)} ${line.line}`,
    );
  const options = {
    follow,
    ...(since === undefined ? {} : { since }),
    ...(tail === undefined ? {} : { tail: Number(tail) }),
    ...(signal ? { signal } : {}),
  };
  for await (const line of runtime.logs(chosen, options)) print(line);
}

export async function exec(
  context: Context,
  target: string,
  command: readonly string[],
): Promise<number> {
  const { runtime, services } = await findContainers(context);
  const container = single(services, target);
  return runInteractive(context, runtime, container, command);
}

async function runInteractive(
  { services }: Context,
  runtime: Runtime,
  { containerId }: ObservedService,
  command: readonly string[],
): Promise<number> {
  const result = await runtime.exec(containerId, command, { stdio: "inherit", tty: services.tty });
  return result.exitCode;
}

export async function shell(context: Context, target: string): Promise<number> {
  const project = await openProject(context.cwd);
  const session = await prepareSession(context, project, { preview: true, targets: [target] });
  const { runtime, observed, plan } = session;
  const client = plan.instances.find(({ name }) => name === target)!.shell;
  const place = client ? `${target}/${client.service}` : target;
  const container = single(observed.services, place);
  const command = (client?.command.value as string[] | undefined) ?? ["sh"];
  if (client) {
    // The image may lack the preferred client.
    const found = await runtime.exec(container.containerId, [
      "sh",
      "-c",
      'command -v "$0"',
      command[0]!,
    ]);
    if (found.exitCode !== 0) {
      context.reporter.notice(`${command[0]} is not in the container, starting sh`);
      return runInteractive(context, runtime, container, ["sh"]);
    }
  }
  return runInteractive(context, runtime, container, command);
}

export async function open(context: Context, target: string): Promise<void> {
  const project = await openProject(context.cwd);
  const session = await prepareSession(context, project, { preview: true, targets: [target] });
  const { ui } = session.plan.instances.find(({ name }) => name === target)!;
  if (!ui) {
    throw new LamError("LAM_E_SELECTION_INVALID", `${target} has no web interface`, {
      hint: `run lamctl info ${target} to see its outputs`,
    });
  }
  single(session.observed.services, `${target}/${ui.service}`);
  const opened = await context.services.openUrl(ui.url);
  if (!opened) context.reporter.notice("no browser could be opened");
  context.reporter.result({ url: ui.url }, ui.url);
}
