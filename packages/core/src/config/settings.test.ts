import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { GlobalConfigSchema, NetworkGate, lamHome, loadGlobalConfig } from "../index.js";
import { tempDir, writeFiles } from "../test-support.js";
import { resolveSettings } from "./settings.js";

const global = GlobalConfigSchema.parse({
  settings: { waitTimeout: "1s", bindAddress: "10.0.0.1", portRange: [1, 2] },
});
const none = GlobalConfigSchema.parse({});

it("AC-02.17: command line wins over environment, project, global config and defaults", () => {
  const env = { LAM_WAIT_TIMEOUT: "3s" };
  const project = { waitTimeout: "2s", bindAddress: "10.0.0.2" };
  expect(resolveSettings({ cli: { waitTimeout: "4s" }, env, project, global })).toMatchObject({
    waitTimeoutMs: 4000,
    bindAddress: "10.0.0.2",
    portRange: [1, 2],
  });
  expect(resolveSettings({ env, project, global }).waitTimeoutMs).toBe(3000);
  expect(resolveSettings({ env: {}, project, global }).waitTimeoutMs).toBe(2000);
  expect(resolveSettings({ env: {}, global }).waitTimeoutMs).toBe(1000);
  expect(resolveSettings({ env: {}, global: none })).toMatchObject({
    offline: false,
    waitTimeoutMs: 120_000,
    bindAddress: "127.0.0.1",
    portRange: [20000, 29999],
  });
  expect(resolveSettings({ env: { LAM_PORT_RANGE: "5-9" }, global }).portRange).toEqual([5, 9]);
});

it("AC-02.17: any source can turn offline on and none can turn it off", () => {
  const on = GlobalConfigSchema.parse({ settings: { offline: true } });
  const offline = (input: Omit<Parameters<typeof resolveSettings>[0], "global">, config = none) =>
    resolveSettings({ ...input, global: config }).offline;
  expect(offline({ env: {} })).toBe(false);
  expect(offline({ env: { LAM_OFFLINE: "0" } })).toBe(false);
  expect(offline({ env: { LAM_OFFLINE: "1" }, cli: { offline: false } })).toBe(true);
  expect(offline({ env: {}, cli: { offline: true }, project: { offline: false } })).toBe(true);
  expect(offline({ env: {}, project: { offline: true } })).toBe(true);
  expect(offline({ env: { LAM_OFFLINE: "0" } }, on)).toBe(true);
});

it("AC-02.17: an invalid environment variable is named in the error", () => {
  for (const [name, value] of [
    ["LAM_WAIT_TIMEOUT", "soon"],
    ["LAM_PORT_RANGE", "9-5"],
    ["LAM_BIND_ADDRESS", "everywhere"],
  ] as const) {
    expect(() => resolveSettings({ env: { [name]: value }, global: none })).toThrow(name);
  }
});

it("AC-02.17: LAM_HOME moves the config and the cache", async () => {
  expect(lamHome({})).toBe(join(homedir(), ".lam"));
  const home = await writeFiles(await tempDir(), { "config.yaml": "settings: { offline: true }" });
  expect(lamHome({ LAM_HOME: home })).toBe(resolve(home));
  expect((await loadGlobalConfig(home)).settings.offline).toBe(true);
  expect((await loadGlobalConfig(join(home, "none"))).settings).toEqual({});
  expect(resolveSettings({ env: { LAM_HOME: home }, global: none }).cacheDir).toBe(
    join(home, "cache"),
  );
  const custom = GlobalConfigSchema.parse({ cacheDir: "other" });
  expect(resolveSettings({ env: { LAM_HOME: home }, global: custom }).cacheDir).toBe(
    join(home, "other"),
  );
  await writeFiles(home, { "config.yaml": "settings: { offlin: true }" });
  await expect(loadGlobalConfig(home)).rejects.toMatchObject({ code: "LAM_E_KEY_UNKNOWN" });
});

it("AC-02.17: the network gate counts requests and refuses them offline", async () => {
  const online = new NetworkGate({ offline: false });
  expect(await online.request("ask", () => Promise.resolve(1))).toBe(1);
  expect(online.requests).toBe(1);
  const offline = new NetworkGate({ offline: true });
  let called = false;
  const attempt = offline.request("ask", () => Promise.resolve((called = true)));
  await expect(attempt).rejects.toMatchObject({ code: "LAM_E_OFFLINE_REQUIRED", exitCode: 6 });
  expect([called, offline.requests]).toEqual([false, 0]);
});
