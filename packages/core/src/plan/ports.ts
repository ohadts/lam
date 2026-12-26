import { LamError } from "../errors/lam-error.js";
import type { ServiceDefinition } from "../schema/asset-manifest.js";
import type { PortProbe, Protocol } from "./port-probe.js";

export interface PortRequest {
  instance: string;
  port: ServiceDefinition["ports"][number];
  /** Host port from `ports:` in lam.yaml. */
  pin?: number | undefined;
}

export interface PortAllocationInput {
  requests: readonly PortRequest[];
  /** Ports lamctl gave out before, by `<instance>.<port>`. */
  allocated: Readonly<Record<string, number>>;
  /** Ports that belong to instances outside this plan. */
  reserved: ReadonlySet<number>;
  range: readonly [from: number, to: number];
  address: string;
  probe: PortProbe;
  /**
   * Ports bound by containers of this project that this operation may replace. When given, a port
   * from last time is only reused if it is one of these or still free (specs/01 §10).
   */
  held?: ReadonlySet<number>;
}

export function portKey(instance: string, port: string): string {
  return `${instance}.${port}`;
}

/** Find pinned ports that something else uses. Containers of this project may keep theirs. */
export async function checkPins({
  requests,
  allocated,
  address,
  probe,
  held,
}: Pick<PortAllocationInput, "requests" | "allocated" | "address" | "probe" | "held">): Promise<{
  pinned: Record<string, number>;
  problems: LamError[];
}> {
  const pinned: Record<string, number> = {};
  const problems: LamError[] = [];
  const owners = new Map<number, string>();
  for (const { instance, port, pin } of requests) {
    if (pin === undefined) continue;
    const key = portKey(instance, port.name);
    const other = owners.get(pin);
    if (other !== undefined) {
      problems.push(portInUse(pin, key, `it is also pinned for ${other}`));
      continue;
    }
    owners.set(pin, key);
    const ours = held ? held.has(pin) : allocated[key] === pin;
    if (ours || (await probe.isFree(pin, address, port.protocol))) pinned[key] = pin;
    else problems.push(portInUse(pin, key, "it is in use by another process"));
  }
  return { pinned, problems };
}

/**
 * Choose host ports (specs/01 §5): the pin, else the port from last time, else the usual port of
 * the software, else the first free one in the range. TCP and UDP share numbers for simplicity.
 */
export async function allocatePorts(input: PortAllocationInput): Promise<Record<string, number>> {
  const { requests, allocated, range, address, probe, held } = input;
  const isOurs = async (port: number, protocol: Protocol, assumed: boolean): Promise<boolean> =>
    held ? held.has(port) || probe.isFree(port, address, protocol) : assumed;
  const { pinned: result, problems } = await checkPins(input);
  if (problems[0]) throw problems[0];

  const taken = new Set([...input.reserved, ...Object.values(result)]);
  const open: PortRequest[] = [];
  for (const request of requests) {
    if (request.pin !== undefined) continue;
    const key = portKey(request.instance, request.port.name);
    const previous = allocated[key];
    const { protocol } = request.port;
    if (
      previous !== undefined &&
      !taken.has(previous) &&
      (await isOurs(previous, protocol, true))
    ) {
      result[key] = previous;
      taken.add(previous);
    } else open.push(request);
  }
  if (open.length === 0) return result;

  const excluded = await probe.excludedRanges();
  const usable = async (port: number, protocol: Protocol): Promise<boolean> =>
    !taken.has(port) &&
    !excluded.some(([from, to]) => port >= from && port <= to) &&
    probe.isFree(port, address, protocol);
  for (const { instance, port } of open) {
    let chosen: number | undefined;
    if (port.preferredHost !== undefined && (await usable(port.preferredHost, port.protocol))) {
      chosen = port.preferredHost;
    }
    for (let next = range[0]; chosen === undefined && next <= range[1]; next++) {
      if (await usable(next, port.protocol)) chosen = next;
    }
    if (chosen === undefined) {
      throw new LamError(
        "LAM_E_PORT_IN_USE",
        `no port between ${range[0]} and ${range[1]} is free for ${instance}`,
        { hint: "widen settings.portRange in lam.yaml" },
      );
    }
    taken.add(chosen);
    result[portKey(instance, port.name)] = chosen;
  }
  return result;
}

function portInUse(port: number, key: string, reason: string): LamError {
  const [instance, name] = key.split(".");
  return new LamError("LAM_E_PORT_IN_USE", `port ${port} for ${instance} is taken: ${reason}`, {
    hint: `pin another port with assets.${instance}.ports.${name} in lam.yaml`,
  });
}
