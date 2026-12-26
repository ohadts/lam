import { setTimeout as delay } from "node:timers/promises";
import { LamError, type LogLine, type ServiceStats, instanceOfKey } from "@lam/core";
import { type Context, openProject } from "../context.js";
import { table } from "../reporter.js";
import {
  type ServiceStatus,
  describeServices,
  formatPorts,
  formatUptime,
  previewOrObserve,
  restart,
} from "./lifecycle.js";

const REFRESH_MS = 2_000;
/** Between tables that are printed below each other. */
const PLAIN_REFRESH_MS = 5_000;
const LOG_LINES = 200;
const SCREEN = {
  enter: "\u001B[?1049h\u001B[?25l",
  leave: "\u001B[?25h\u001B[?1049l",
  clear: "\u001B[H\u001B[2J",
};

/** Show the state of the project until the user has seen enough. */
export async function watchStatus(context: Context): Promise<void> {
  const { flags, env, services, signal } = context;
  const { keys, screen } = services;
  if (keys && screen && !flags.json && env.TERM !== "dumb") {
    return new LiveView(context, keys, screen).run();
  }
  const wait = services.wait ?? pause;
  for (;;) {
    const { rows, project } = await readStatus(context);
    const stats = await readStats(context, rows);
    if (signal?.aborted) return;
    const time = new Date(services.now?.() ?? Date.now()).toISOString();
    context.reporter.stream(
      {
        time,
        project,
        services: rows.map((row) => ({ ...row, ...stats.get(row.containerId ?? "") })),
      },
      `${time}\n${statusTable(context, rows, stats)}\n`,
    );
    await wait(PLAIN_REFRESH_MS, signal);
    if (signal?.aborted) return;
  }
}

const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  delay(ms, undefined, signal ? { signal } : {}).catch(() => undefined);

async function readStatus(context: Context) {
  const project = await openProject(context.cwd);
  const { session, runtime, projectId } = await previewOrObserve(context, project);
  const rows = await describeServices(context, { runtime, plan: session?.plan }, projectId);
  return { rows, runtime, project: { id: projectId, name: project.model.name, dir: project.dir } };
}

type Stats = ReadonlyMap<string, ServiceStats>;

async function readStats(context: Context, rows: readonly ServiceStatus[]): Promise<Stats> {
  const running = rows.flatMap(({ state, containerId }) =>
    state === "running" && containerId !== null ? [containerId] : [],
  );
  if (running.length === 0) return new Map();
  const runtime = context.services.runtime({ imageCacheDir: "", signal: context.signal });
  // A container may stop between the two questions.
  return runtime.stats(running).catch(() => new Map());
}

const HEADER = ["service", "state", "health", "ports", "cpu", "memory", "uptime"];

function statusTable(context: Context, rows: readonly ServiceStatus[], stats: Stats): string {
  if (rows.length === 0) return "Nothing is running";
  const now = context.services.now?.() ?? Date.now();
  return table(
    HEADER,
    rows.map((row) => {
      const used = stats.get(row.containerId ?? "");
      return [
        row.service,
        row.state,
        row.health,
        formatPorts(row.ports),
        used ? `${used.cpuPercent.toFixed(1)}%` : "-",
        used ? `${Math.round(used.memoryBytes / 1024 ** 2)} MiB` : "-",
        row.startedAt === null ? "-" : formatUptime(row.startedAt, now),
      ];
    }),
  );
}

/** The table of all services, with keys that act on the selected one. */
class LiveView {
  #rows: ServiceStatus[] = [];
  #stats: Stats = new Map();
  #readingStats: Promise<void> | undefined;
  #selected = 0;
  #message = "";
  #logs: LogLine[] | undefined;
  readonly #pressed: string[] = [];
  #wake: () => void = () => undefined;
  /** Aborted when the user leaves. A restart then ends early and gives its lock back. */
  readonly #end = new AbortController();

  constructor(
    private readonly context: Context,
    private readonly keys: NonNullable<Context["services"]["keys"]>,
    private readonly screen: NonNullable<Context["services"]["screen"]>,
  ) {}

  async run(): Promise<void> {
    const { signal } = this.context;
    const leave = (): void => {
      this.#end.abort();
      this.#wake();
    };
    signal?.addEventListener("abort", leave, { once: true });
    const release = this.keys((key) => {
      if (key === "q" || key === "ctrl-c") return leave();
      this.#pressed.push(key);
      this.#wake();
    });
    this.screen.write(SCREEN.enter);
    try {
      while (!this.#end.signal.aborted) {
        await this.#refresh();
        if (this.#logs) await this.#readLogs();
        this.#draw();
        if (this.#pressed.length === 0) await this.#pause();
        for (let key = this.#pressed.shift(); key !== undefined; key = this.#pressed.shift()) {
          await this.#press(key);
          this.#draw();
        }
      }
    } finally {
      release();
      signal?.removeEventListener("abort", leave);
      this.screen.write(SCREEN.leave);
      await this.#readingStats;
    }
  }

  /** Until the next refresh or key. */
  async #pause(): Promise<void> {
    const stop = new AbortController();
    const woken = new Promise<void>((resolve) => (this.#wake = resolve));
    if (this.#end.signal.aborted) return;
    const wait = this.context.services.wait ?? pause;
    await Promise.race([woken, wait(REFRESH_MS, stop.signal)]);
    stop.abort();
  }

  async #refresh(): Promise<void> {
    const { reporter } = this.context;
    try {
      // Warnings of the plan would destroy the picture.
      const quiet = { ...this.context, reporter: reporter.silent() };
      this.#rows = (await readStatus(quiet)).rows;
    } catch (error) {
      if (!(error instanceof LamError)) throw error;
      this.#message = `${error.message} (${error.hint})`;
    }
    this.#selected = Math.max(0, Math.min(this.#selected, this.#rows.length - 1));
    // Docker needs a second or two to measure, which must not hold up the rest.
    this.#readingStats ??= readStats(
      { ...this.context, signal: this.#end.signal },
      this.#rows,
    ).then((stats) => {
      this.#stats = stats;
      this.#readingStats = undefined;
    });
  }

  async #press(key: string): Promise<void> {
    if (key === "up" || key === "k") this.#selected = Math.max(0, this.#selected - 1);
    if (key === "down" || key === "j") {
      this.#selected = Math.min(this.#rows.length - 1, this.#selected + 1);
    }
    if (this.#logs) {
      if (key === "l" || key === "escape") this.#logs = undefined;
      else await this.#readLogs();
      return;
    }
    if (key === "l") await this.#readLogs();
    if (key === "r") await this.#restart();
  }

  async #readLogs(): Promise<void> {
    const row = this.#rows[this.#selected];
    if (!row?.containerId) {
      this.#message = "it has no container; start it with lamctl up";
      return;
    }
    const { runtime, project } = await readStatus({
      ...this.context,
      reporter: this.context.reporter.silent(),
    });
    const { services } = await runtime.observe(project.id);
    const chosen = services.filter(({ key }) => key === row.service);
    this.#logs = [];
    for await (const line of runtime.logs(chosen, { tail: LOG_LINES })) this.#logs.push(line);
  }

  async #restart(): Promise<void> {
    const row = this.#rows[this.#selected];
    if (!row) return;
    const instance = instanceOfKey(row.service);
    this.#message = `restarting ${instance}…`;
    this.#draw();
    try {
      const reporter = this.context.reporter.silent();
      await restart({ ...this.context, reporter, signal: this.#end.signal }, [instance]);
      this.#message = `restarted ${instance}`;
    } catch (error) {
      if (!(error instanceof LamError)) throw error;
      this.#message = `${error.code}: ${error.message.split("\n")[0]} (${error.hint})`;
    }
  }

  #draw(): void {
    if (this.#end.signal.aborted) return;
    const { columns = 80, rows: height = 24 } = this.screen;
    const { reporter } = this.context;
    const row = this.#rows[this.#selected];
    const lines: string[] = [];
    if (this.#logs) {
      const shown = this.#logs.slice(-(height - 3)).map(({ line }) => line);
      lines.push(`Logs of ${row?.service ?? "?"}`, ...shown, "");
      lines.push("up/down other service   l back   q quit");
    } else {
      const [header = "", ...body] = statusTable(this.context, this.#rows, this.#stats).split("\n");
      lines.push(`  ${header}`);
      body.forEach((text, index) => {
        lines.push(`${index === this.#selected ? ">" : " "} ${text}`);
      });
      lines.push("", this.#message, "up/down select   l logs   r restart   q quit");
    }
    // Wider lines would wrap and push the top out of sight.
    const fitted = lines.map((line, index) => {
      const text = clean(line).slice(0, columns);
      return !this.#logs && index === this.#selected + 1 ? reporter.paint(7, text) : text;
    });
    this.screen.write(`${SCREEN.clear}${fitted.join("\n")}`);
  }
}

/** Without control characters, which logs may contain. */
const clean = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replaceAll("\t", "  ").replace(/\u001B\[[\d;?]*[A-Za-z]|[\u0000-\u001F]/g, "");
