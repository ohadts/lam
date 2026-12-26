import { join, posix } from "node:path";
import {
  CAPTURED_HEADERS,
  type HttpMockAdmin,
  LamError,
  type LockResult,
  type ReceivedRequest,
  type ResolvedInstance,
  baseAddress,
  describeJournal,
  mockAddress,
  mocksDirOf,
  parseDuration,
  publishFixtures,
  sanitizeRecording,
  suggestionHint,
  waitForStubs,
  withProjectLock,
} from "@lam/core";
import { readConnections } from "../connections.js";
import { type Context, createToolbox, openProject, readProject } from "../context.js";
import { table } from "../reporter.js";
import { type Session, prepareSession, stateWriter } from "../session.js";
import { applySession } from "./lifecycle.js";

const ASSET = "http-mock";
/** WireMock forgets older requests. */
const JOURNAL_LIMIT = 10_000;

const usage = (message: string, hint: string): LamError =>
  new LamError("LAM_E_USAGE", message, { hint });

/** The instance, when it is one that can record. */
function mockInstance(
  { instances }: Pick<LockResult, "instances">,
  name: string,
): ResolvedInstance {
  const instance = instances.get(name);
  const mocks = [...instances].filter(([, { asset }]) => asset.manifest.metadata.name === ASSET);
  if (instance && mocks.some(([key]) => key === name)) return instance;
  const names = mocks.map(([key]) => key);
  if (instance) {
    throw usage(
      `${name} is not an instance of ${ASSET}`,
      names.length > 0
        ? `instances of ${ASSET}: ${names.join(", ")}`
        : `add one with lamctl install ${ASSET}`,
    );
  }
  throw new LamError("LAM_E_SELECTION_INVALID", `there is no instance named \`${name}\``, {
    hint: suggestionHint(name, names, `instances of ${ASSET}`),
  });
}

/** The address to record from, as the container has to use it. */
function recordingTarget(text: unknown, name: string): { shown: string; url: string } {
  if (typeof text !== "string") {
    throw usage(
      `${name} has no address to record from`,
      "add --target <url>, or set recordTarget in lam.yaml",
    );
  }
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || !["http:", "https:"].includes(url.protocol)) {
    throw usage(
      "the target is not an http or https address",
      "use --target https://api.example.com",
    );
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    // It is kept in the state file and shown in messages.
    throw usage(
      "the target must not contain a user name, password, query or fragment",
      "send credentials with the requests instead; they are not saved",
    );
  }
  const shown = url.href.replace(/\/$/, "");
  if (/^(localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname)) {
    // Inside the container, that would be the container.
    url.hostname = "host.docker.internal";
  }
  return { shown, url: url.href.replace(/\/$/, "") };
}

function adminOf(context: Context, session: Session, name: string): HttpMockAdmin | undefined {
  const { observed, toolbox } = session;
  const address = mockAddress(name, observed.services, toolbox.settings.bindAddress);
  return address === undefined ? undefined : context.services.mockAdmin(address);
}

export async function mockRecord(
  context: Context,
  name: string,
  options: { target?: string },
): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const { gate } = await createToolbox(context, project);
    await gate.request("record a mock", async () => {
      const preview = await prepareSession(context, project, {
        targets: [name],
        preview: true,
      }).catch((error: unknown) => {
        // Then the normal way may still work, for example because images are missing.
        if (error instanceof LamError && error.code === "LAM_E_OFFLINE_REQUIRED") return undefined;
        throw error;
      });
      // Mistakes should show before anything starts.
      if (preview)
        recordingTarget(
          options.target ?? mockInstance(preview.locked, name).params.recordTarget,
          name,
        );

      const session = await prepareSession(context, project, { targets: [name] });
      const instance = mockInstance(session.locked, name);
      const target = recordingTarget(options.target ?? instance.params.recordTarget, name);
      const { state, runtime, plan } = session;
      if (state.mocks[name]?.mode === "record") {
        throw new LamError("LAM_E_RECORDING_STATE", `${name} is already recording`, {
          hint: `run lamctl mock replay ${name} to save the recording`,
        });
      }
      await applySession(context, session, {}, "mock");
      const observed = await runtime.observe(plan.project.id);
      const admin = adminOf(context, { ...session, observed }, name)!;
      // What an earlier version of this command left must not end up in the recording.
      await admin.clear();
      const startedAt = new Date().toISOString();
      // Written first, so that an interruption never leaves an unknown proxy behind.
      state.mocks[name] = { mode: "record", target: target.shown, startedAt };
      await stateWriter(project)(state);
      const { captureHeaders } = project.model.mockRecord;
      await admin.startRecording({
        target: target.url,
        captureHeaders: [...CAPTURED_HEADERS, ...captureHeaders],
      });
      if (!target.url.startsWith(target.shown)) {
        context.reporter.notice(`the container reaches ${target.shown} as ${target.url}`);
      }
      const baseUrl = mockAddress(name, observed.services, session.toolbox.settings.bindAddress)!;
      context.reporter.success(`${name} is recording ${target.shown}`);
      context.reporter.result(
        { instance: name, mode: "record", target: target.shown, baseUrl },
        context.reporter.quiet
          ? baseUrl
          : `Send your requests to ${baseUrl}, then run lamctl mock replay ${name}`,
      );
    });
  });
}

export async function mockReplay(context: Context, name: string): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const session = await prepareSession(context, project, { targets: [name], recording: name });
    const { params } = mockInstance(session.locked, name);
    const { state } = session;
    const { reporter } = context;
    const folder = posix.normalize(
      typeof params.mappings === "string" ? params.mappings : mocksDirOf(name),
    );
    const admin = adminOf(context, session, name);
    const wasRecording = state.mocks[name]?.mode === "record";
    /** Drop the proxy and everything raw. The state changes only once that has worked. */
    const finish = async (): Promise<void> => {
      await admin?.clear();
      state.mocks[name] = { mode: "replay" };
      await stateWriter(project)(state);
    };

    if (!wasRecording) {
      await finish();
      reporter.notice(
        admin
          ? `${name} was not recording; it has read its files again`
          : `${name} is not running; it reads its files when it starts`,
      );
      const result = { instance: name, mode: "replay", stubs: [], changedFiles: [], warnings: [] };
      return reporter.result(result, "");
    }
    if (!admin || !(await admin.isRecording())) {
      await finish();
      const reason = "its container was stopped or replaced";
      throw new LamError("LAM_E_RECORDING_STATE", `the recording of ${name} is lost: ${reason}`, {
        hint: `earlier files are unchanged; run lamctl mock record ${name} to start again`,
      });
    }

    const raw = await admin.stopRecording();
    let published: {
      fixtures: ReturnType<typeof sanitizeRecording>["fixtures"];
      changed: string[];
    };
    let warnings: string[];
    try {
      const { fixtures, warnings: found } = sanitizeRecording(raw, project.model.mockRecord);
      warnings = found;
      const changed = await publishFixtures(join(dir, folder), fixtures);
      published = { fixtures, changed };
    } catch (error) {
      await finish();
      if (error instanceof LamError && error.code === "LAM_E_RECORDING_UNSAFE") {
        throw new LamError(error.code, `${error.message}. Nothing was saved`, { hint: error.hint });
      }
      throw error;
    }
    await finish();
    const { fixtures, changed } = published;
    if (raw.length >= JOURNAL_LIMIT) {
      warnings.push(`${name} received more than ${JOURNAL_LIMIT} requests; the oldest are missing`);
    }
    for (const warning of warnings) reporter.warn(warning);
    const ids = fixtures.map(({ mapping }) => (JSON.parse(mapping) as { id: string }).id);
    if (!(await waitForStubs(admin, ids))) {
      throw new LamError("LAM_E_SERVICE_FAILED", `${name} has not read the recorded files`, {
        hint: `the files in ${folder} are complete; run lamctl restart ${name}`,
      });
    }
    if (fixtures.length === 0) reporter.warn("no requests were recorded");
    reporter.success(`${name} answers from its files again`);
    reporter.result(
      {
        instance: name,
        mode: "replay",
        stubs: fixtures.map(({ name, title }) => ({ name, request: title })),
        changedFiles: changed.map((file) => `${folder}/${file}`),
        warnings,
      },
      fixtures.length === 0
        ? ""
        : `Saved ${fixtures.length} answers in ${folder} (${changed.length} files changed). Review them before you commit them.`,
    );
  });
}

export interface MockRequestsOptions {
  unmatched?: boolean;
  since?: string;
}

export async function mockRequests(
  context: Context,
  name: string,
  { unmatched = false, since }: MockRequestsOptions,
): Promise<void> {
  if (since !== undefined && !/^[1-9]\d*(ms|s|m|h)$/.test(since)) {
    throw usage(`--since: "${since}" is not a duration`, "use a value such as 90s or 5m");
  }
  const project = await openProject(context.cwd);
  const { input, ports, running } = await readConnections(context, project);
  mockInstance(input, name);
  const port = ports[`${name}.http`];
  if (!running.has(name) || port === undefined) {
    throw new LamError("LAM_E_SERVICE_FAILED", `${name} is not running`, {
      hint: `run lamctl up ${name}`,
    });
  }
  const base = baseAddress(input.settings.bindAddress, port);
  const requests = await describeJournal(
    context.services.mockAdmin(base),
    project.model.mockRecord.redact,
    { unmatched, sinceMs: since === undefined ? undefined : parseDuration(since) },
  );
  context.reporter.result({ instance: name, requests }, renderRequests(requests, unmatched));
}

function renderRequests(requests: readonly ReceivedRequest[], unmatched: boolean): string {
  if (requests.length === 0) return unmatched ? "No unmatched requests" : "No requests";
  const rows = requests.map(({ at, method, url, status, matched, stub }) => [
    at.slice(11, 19),
    method,
    url,
    String(status),
    matched ? (stub ?? "-") : "none",
  ]);
  const details = requests.flatMap(({ method, url, matched, nearest }) => {
    if (matched) return [];
    if (!nearest) return [`${method} ${url}\n  there are no stubs to compare it with`];
    const lines = nearest.differences.map(
      ({ field, expected, actual }) =>
        `  ${field}: expected ${expected ?? "nothing"}, got ${actual ?? "nothing"}`,
    );
    const title = `${method} ${url}\n  closest stub: ${nearest.stub}`;
    return [[title, ...(lines.length > 0 ? lines : ["  it matches now"])].join("\n")];
  });
  return [table(["time", "method", "url", "status", "stub"], rows), ...new Set(details)].join(
    "\n\n",
  );
}
