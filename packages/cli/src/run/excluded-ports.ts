import { execFile } from "node:child_process";
import type { PortInterval } from "@lam/core";

/** Read the table of `netsh`. Its headings are translated, its numbers are not. */
export function parseExcludedPorts(output: string): PortInterval[] {
  return output.split(/\r?\n/).flatMap((line): PortInterval[] => {
    const match = /^\s*(\d+)\s+(\d+)\s*\*?\s*$/.exec(line);
    return match ? [[Number(match[1]), Number(match[2])]] : [];
  });
}

/** Ports Windows keeps for Hyper-V and others: binding them fails although nobody listens. */
export function readExcludedPorts(platform: NodeJS.Platform): Promise<PortInterval[]> {
  if (platform !== "win32") return Promise.resolve([]);
  const args = ["int", "ipv4", "show", "excludedportrange", "protocol=tcp"];
  return new Promise((resolve) => {
    execFile("netsh", args, { windowsHide: true, timeout: 5_000 }, (error, stdout) => {
      // Without the list, ports are still tested by binding them.
      resolve(error ? [] : parseExcludedPorts(stdout));
    });
  });
}
