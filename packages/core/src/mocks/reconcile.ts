import { LamError } from "../errors/lam-error.js";
import { localAddress } from "../engine/probes.js";
import type { ObservedService } from "../engine/runtime.js";
import { instanceOfKey } from "../engine/stop.js";
import type { StateFile } from "../schema/machine-files.js";
import type { HttpMockAdmin } from "./admin.js";

/** Creates a client for the mock server at a base URL. */
export type MockAdminFactory = (base: string) => HttpMockAdmin;

/** Address of the mock server of an instance, when it runs. */
export function mockAddress(
  instance: string,
  services: readonly ObservedService[],
  bindAddress: string,
): string | undefined {
  const container = services.find(
    ({ key, status }) => instanceOfKey(key) === instance && status === "running",
  );
  const port = container?.ports[0]?.host;
  return port === undefined ? undefined : baseAddress(bindAddress, port);
}

/** Base URL of a port on this machine. */
export function baseAddress(bindAddress: string, port: number): string {
  const host = localAddress(bindAddress);
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/**
 * Bring recordings in the state in line with what the mock servers do (specs/03 §6). A recording
 * lives in the memory of its container, so it ends when that is replaced or restarted, and when
 * lamctl is offline. Then the server is put back to the committed fixtures; it never resumes.
 */
export async function settleRecordings({
  state,
  services,
  offline,
  bindAddress,
  createAdmin,
}: {
  /** Updated in place. */
  state: StateFile;
  services: readonly ObservedService[];
  offline: boolean;
  bindAddress: string;
  createAdmin: MockAdminFactory;
}): Promise<{ active: string[]; ended: string[] }> {
  const active: string[] = [];
  const ended: string[] = [];
  for (const [name, { mode }] of Object.entries(state.mocks)) {
    if (mode !== "record") continue;
    const address = mockAddress(name, services, bindAddress);
    if (address !== undefined) {
      const admin = createAdmin(address);
      try {
        if (!offline && (await admin.isRecording())) {
          active.push(name);
          continue;
        }
        await admin.clear();
      } catch (error) {
        if (!(error instanceof LamError)) throw error;
        // It may still be starting. The state keeps saying so until the server was reached.
        active.push(name);
        continue;
      }
    }
    state.mocks[name] = { mode: "replay" };
    ended.push(name);
  }
  return { active, ended };
}
