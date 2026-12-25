import { connect } from "node:net";
import type { Environment } from "../config/settings.js";
import { cancellableLookup } from "./lookup.js";

/** Tells whether a host answers. Used only while a download makes no progress. */
export type Reachable = (host: string, port: number) => Promise<boolean>;

const TIMEOUT_MS = 1_500;

/** Resolve a name and open a connection. Sends nothing. */
export const canConnect: Reachable = (host, port) =>
  new Promise((resolve) => {
    const lookup = new AbortController();
    const socket = connect({
      ...{ host, port, timeout: TIMEOUT_MS },
      lookup: cancellableLookup(lookup.signal),
    });
    const settle = (reached: boolean) => {
      clearTimeout(limit);
      lookup.abort();
      socket.destroy();
      resolve(reached);
    };
    // The timeout of a socket does not cover the lookup of the name.
    const limit = setTimeout(() => settle(false), TIMEOUT_MS);
    socket.once("connect", () => settle(true));
    socket.once("timeout", () => settle(false));
    socket.once("error", () => settle(false));
  });

const DOCKER_HUB = "registry-1.docker.io";

/** Where a request goes: a URL, or an image reference. A proxy of the environment comes first. */
export function endpointOf(target: string, env: Environment = {}): { host: string; port: number } {
  const isAddress = /^[a-z][a-z0-9+.-]*:\/\//i.test(target);
  // As Docker does: the first part is a registry when it looks like a host name.
  const [first = "", ...rest] = target.split("/");
  const isHost = rest.length > 0 && (/[.:]/.test(first) || first === "localhost");
  const registry = !isHost || first === "docker.io" ? DOCKER_HUB : first;
  const direct = parse(isAddress ? target : `https://${registry}`) ?? {
    host: DOCKER_HUB,
    port: 443,
  };
  // Downloads by HTTP do not use the proxy, only Docker does.
  const proxy = isAddress ? undefined : (env.HTTPS_PROXY ?? env.https_proxy);
  if (!proxy || isExcluded(direct.host, env.NO_PROXY ?? env.no_proxy ?? "")) return direct;
  return parse(proxy.includes("://") ? proxy : `http://${proxy}`) ?? direct;
}

function isExcluded(host: string, list: string): boolean {
  if (host === "localhost" || host.startsWith("127.")) return true;
  return list
    .split(",")
    .map((item) => item.trim().replace(/^\*?\./, ""))
    .some((item) => item === "*" || (item !== "" && (host === item || host.endsWith(`.${item}`))));
}

function parse(url: string): { host: string; port: number } | undefined {
  try {
    const { hostname, port, protocol } = new URL(url);
    if (hostname === "") return undefined;
    const usual = protocol === "http:" ? 80 : 443;
    return { host: hostname.replace(/^\[|\]$/g, ""), port: port === "" ? usual : Number(port) };
  } catch {
    return undefined;
  }
}
