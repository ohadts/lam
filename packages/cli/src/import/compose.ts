import { type AssetManifest, isRecord } from "@lam/core";
import { type KnownImage, knownImage, splitImage } from "./known-images.js";

export interface ImportedInstance {
  name: string;
  /** Entry below `assets:` in lam.yaml. */
  spec: { use: string; with?: Record<string, unknown>; ports?: Record<string, number> };
  /** Manifest of an asset of its own, for an image that no built-in asset replaces. */
  manifest?: Record<string, unknown>;
}

export interface ImportResult {
  instances: ImportedInstance[];
  /** What the result does not do, one sentence each. */
  notes: string[];
}

export interface ImportOptions {
  /** Name of the file, for descriptions. */
  source: string;
  /** Manifests of the built-in assets that are needed. */
  builtin: (name: string) => Promise<AssetManifest>;
}

type Fields = Record<string, unknown>;

/** Settings that are carried over, or that make no difference in lamctl. */
const HANDLED = new Set(
  "image command environment ports expose volumes healthcheck depends_on container_name hostname restart init platform pull_policy labels logging stop_grace_period stdin_open tty mem_limit".split(
    " ",
  ),
);
const HTTP_PORTS = new Set([80, 3000, 4000, 5000, 8000, 8080, 8081, 8888, 9000]);

/** Convert the services of a Compose file, as far as lamctl has something that corresponds. */
export async function importCompose(data: unknown, options: ImportOptions): Promise<ImportResult> {
  const services = isRecord(data) && isRecord(data.services) ? data.services : {};
  const notes: string[] = [];
  const instances: ImportedInstance[] = [];
  for (const [original, service] of Object.entries(services)) {
    if (!isRecord(service)) continue;
    const name = instanceName(original, instances);
    if (name !== original) notes.push(`${original}: called ${name} in lamctl`);
    const note = (text: string): void => void notes.push(`${name}: ${text}`);
    if (typeof service.image !== "string") {
      note("left out, because it has no image; lamctl does not build images");
      continue;
    }
    const known = knownImage(service.image);
    instances.push(
      known
        ? await fromCatalog(name, service, known, options, note)
        : fromImage(name, service, Object.keys(services), options, note),
    );
    const ignored = Object.keys(service).filter((key) => !HANDLED.has(key));
    if (ignored.length > 0) note(`not carried over: ${ignored.join(", ")}`);
  }
  return { instances, notes };
}

type Note = (text: string) => void;

async function fromCatalog(
  name: string,
  service: Fields,
  known: KnownImage,
  { builtin }: ImportOptions,
  note: Note,
): Promise<ImportedInstance> {
  const manifest = await builtin(known.asset);
  const parameters = manifest.spec.parameters;
  const image = String(service.image);
  let use = known.asset;
  const { tag } = splitImage(image);
  if (known.versioned && tag !== undefined && /^\d/.test(tag)) {
    const offered = (parameters.version?.enum ?? []).map(String);
    const version = offered.find(
      (value) =>
        new RegExp(`^${value.replace(".", "\\.")}(\\D|$)`).test(tag) || value.startsWith(`${tag}.`),
    );
    if (version !== undefined) use = `${known.asset}@${version}`;
    else
      note(
        `${image} becomes version ${String(parameters.version?.default)} (offered: ${offered.join(", ")})`,
      );
  }
  const values: Record<string, unknown> = {};
  const unused: string[] = [];
  for (const [key, value] of Object.entries(environment(service, note))) {
    const target = known.env?.[key];
    if (target) values[target.param] = target.list ? [value] : value;
    else unused.push(key);
  }
  if (unused.length > 0)
    note(`variables without a parameter in ${known.asset}: ${unused.join(", ")}`);

  const declared = Object.values(manifest.spec.services).flatMap(({ ports }) => ports);
  const ports: Record<string, number> = {};
  for (const { container, host } of publishedPorts(service, note)) {
    const port = declared.find(
      (item) =>
        container === item.container ||
        container === item.internal ||
        container === item.preferredHost,
    );
    if (!port) note(`port ${container} does not exist in ${known.asset}`);
    else if (host !== undefined) ports[port.name] = host;
  }
  const initial = mounts(service).filter(({ target }) =>
    target.startsWith("/docker-entrypoint-initdb.d"),
  );
  if (initial.length > 0) {
    note(
      `use seed: in lam.yaml for ${initial.map(({ source }) => source ?? "its initial data").join(", ")}`,
    );
  }
  return {
    name,
    spec: {
      use,
      ...(Object.keys(values).length > 0 ? { with: values } : {}),
      ...(Object.keys(ports).length > 0 ? { ports } : {}),
    },
  };
}

function fromImage(
  name: string,
  service: Fields,
  others: readonly string[],
  { source }: ImportOptions,
  note: Note,
): ImportedInstance {
  const image = String(service.image);
  const { tag } = splitImage(image);
  const isLatest = !image.includes("@") && (tag === undefined || tag === "latest");
  if (isLatest) note(`${image} can change at any time; choose a fixed tag`);

  const env = environment(service, note);
  for (const [key, value] of Object.entries(env)) {
    const used = others.find((other) =>
      new RegExp(`(^|[/@,])${escape(other)}(?=[:/,]|$)`).test(value),
    );
    if (used !== undefined) {
      note(
        `${key} names the service ${used}; lamctl outputs ${used} --internal shows its address in lamctl`,
      );
    }
  }
  const published = publishedPorts(service, note);
  for (const text of Array.isArray(service.expose) ? service.expose : []) {
    const container = Number(text);
    if (Number.isInteger(container) && !published.some((port) => port.container === container)) {
      published.push({ container });
    }
  }
  let hasHttp = false;
  const ports = published.map(({ container, host }) => {
    const isHttp = !hasHttp && HTTP_PORTS.has(container);
    hasHttp ||= isHttp;
    const preferred = host === undefined ? {} : { preferredHost: host };
    return { name: isHttp ? "http" : `tcp-${container}`, container, ...preferred };
  });

  const volumes: { name: string; path: string }[] = [];
  const mounted: { source: string; target: string }[] = [];
  for (const { source: from, target, isBind, readOnly } of mounts(service)) {
    if (!isBind) volumes.push({ name: volumeName(from ?? target, volumes), path: target });
    else if (!/^\.\//.test(from!) || from!.includes("..")) {
      note(`${from} is not mounted, because it is outside of the project`);
    } else {
      mounted.push({ source: from!, target });
      if (!readOnly)
        note(`${target} is read-only in lamctl; use a volume if the service writes to it`);
    }
  }
  if (service.entrypoint !== undefined) note("its entrypoint has to become part of command");
  const command = words(service.command);
  const main = ports[0];
  return {
    name,
    spec: { use: `./lam/assets/${name}.lam.yaml` },
    manifest: {
      apiVersion: "lam.dev/v1",
      kind: "Asset",
      metadata: { name, version: "0.1.0", description: `Imported from ${source}` },
      spec: {
        services: {
          main: {
            image,
            ...(isLatest ? { allowLatest: true } : {}),
            ...(command.length > 0 ? { command: command.map(literal) } : {}),
            ...(Object.keys(env).length > 0
              ? {
                  env: Object.fromEntries(
                    Object.entries(env).map(([key, value]) => [key, literal(value)]),
                  ),
                }
              : {}),
            ...(ports.length > 0 ? { ports } : {}),
            ...(volumes.length > 0 ? { volumes } : {}),
            ...(mounted.length > 0 ? { mounts: mounted } : {}),
            ...readiness(service.healthcheck, main?.name, note),
          },
        },
        outputs: {
          host: "${service.main.host}",
          ...(main ? { port: `\${service.main.ports.${main.name}}` } : {}),
          ...(main?.name === "http" ? { url: "http://${outputs.host}:${outputs.port}" } : {}),
        },
        ...(main
          ? {
              env: {
                common:
                  main.name === "http"
                    ? { "${instance.envName}_URL": "${outputs.url}" }
                    : {
                        "${instance.envName}_HOST": "${outputs.host}",
                        "${instance.envName}_PORT": "${outputs.port}",
                      },
              },
            }
          : {}),
      },
    },
  };
}

/** `$${` is how manifests write `${`. */
const literal = (text: string): string => text.replaceAll("${", () => "$${");
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function instanceName(original: string, taken: readonly ImportedInstance[]): string {
  const base =
    original
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^[^a-z]+|-+$/g, "")
      .slice(0, 28) || "service";
  // Names that mean something else to lamctl.
  const start = ["lam", "all", "self"].includes(base) ? `${base}-service` : base;
  let name = start;
  for (let count = 2; taken.some((item) => item.name === name); count++) name = `${start}-${count}`;
  return name;
}

function volumeName(from: string, taken: readonly { name: string }[]): string {
  return instanceName(from, taken as ImportedInstance[]);
}

/** Variables with a value. The others come from the shell of whoever runs Compose. */
function environment({ environment: value }: Fields, note: Note): Record<string, string> {
  const pairs: [string, unknown][] = Array.isArray(value)
    ? value.map((item) => {
        const [, key = "", text] = /^([^=]*)(?:=(.*))?$/s.exec(String(item)) ?? [];
        return [key, text];
      })
    : Object.entries(isRecord(value) ? value : {});
  const result: Record<string, string> = {};
  const missing: string[] = [];
  for (const [key, item] of pairs) {
    const text = item === undefined || item === null ? undefined : substitute(scalar(item));
    if (text === undefined) missing.push(key);
    else result[key] = text;
  }
  if (missing.length > 0) {
    note(`no value for ${missing.join(", ")}, which came from outside the file; set it yourself`);
  }
  return result;
}

const scalar = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

/**
 * Put the defaults of `${NAME:-default}` in. Values from the shell or `.env` are not used: they may
 * be secret, and lam.yaml is committed. Undefined when there is no default.
 */
function substitute(text: string): string | undefined {
  let isComplete = true;
  const result = text.replace(
    /\$(?:(\$)|\{(\w+)(?::?-([^}]*))?[^}]*\}|(\w+))/g,
    (_match, dollar?: string, _name?: string, fallback?: string) => {
      if (dollar !== undefined) return "$";
      if (fallback === undefined) isComplete = false;
      return fallback ?? "";
    },
  );
  return isComplete ? result : undefined;
}

interface PublishedPort {
  container: number;
  host?: number;
}

function publishedPorts({ ports }: Fields, note: Note): PublishedPort[] {
  const result: PublishedPort[] = [];
  for (const entry of Array.isArray(ports) ? (ports as unknown[]) : []) {
    const text = isRecord(entry)
      ? `${entry.published === undefined ? "" : `${scalar(entry.published)}:`}${scalar(entry.target)}/${scalar(entry.protocol ?? "tcp")}`
      : (substitute(scalar(entry)) ?? "");
    const [, host, container, protocol = "tcp"] =
      /^(?:(?:[\d.]+:)?(\d*):)?(\d+)(?:\/(\w+))?$/.exec(text) ?? [];
    if (container === undefined || protocol !== "tcp") {
      note(`port ${isRecord(entry) ? JSON.stringify(entry) : scalar(entry)} is not carried over`);
      continue;
    }
    result.push({ container: Number(container), ...(host ? { host: Number(host) } : {}) });
  }
  return result;
}

interface Mount {
  source?: string;
  target: string;
  isBind: boolean;
  readOnly: boolean;
}

function mounts({ volumes }: Fields): Mount[] {
  return (Array.isArray(volumes) ? (volumes as unknown[]) : []).flatMap((entry): Mount[] => {
    if (isRecord(entry)) {
      if (typeof entry.target !== "string") return [];
      const source = typeof entry.source === "string" ? { source: entry.source } : {};
      const isBind = entry.type === "bind" && "source" in source;
      return [{ ...source, target: entry.target, isBind, readOnly: entry.read_only === true }];
    }
    const text = scalar(entry);
    const [, source, target, mode] = /^(?:(.+?):)?(\/[^:]*)(?::([\w,]+))?$/.exec(text) ?? [];
    if (target === undefined) return [];
    const isBind = source !== undefined && /^[./~]|^[A-Za-z]:[\\/]/.test(source);
    const readOnly = mode?.split(",").includes("ro") ?? false;
    return [{ ...(source === undefined ? {} : { source }), target, isBind, readOnly }];
  });
}

/** Split a command like a shell, without anything that needs one. */
function words(command: unknown): string[] {
  if (Array.isArray(command))
    return command.map((item) => substitute(scalar(item)) ?? scalar(item));
  if (typeof command !== "string") return [];
  const text = substitute(command) ?? command;
  return [...text.matchAll(/(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s"']+))/g)].map(
    ([, double, single, plain]) => double?.replace(/\\(.)/g, "$1") ?? single ?? plain ?? "",
  );
}

function readiness(healthcheck: unknown, port: string | undefined, note: Note) {
  if (isRecord(healthcheck) && healthcheck.disable !== true) {
    const { test, interval, timeout, retries, start_period: startPeriod } = healthcheck;
    const list = Array.isArray(test) ? test.map(scalar) : [];
    const command =
      typeof test === "string"
        ? ["sh", "-c", test]
        : list[0] === "CMD-SHELL"
          ? ["sh", "-c", list.slice(1).join(" ")]
          : list[0] === "CMD"
            ? list.slice(1)
            : [];
    if (command.length > 0) {
      const duration = (value: unknown): value is string =>
        typeof value === "string" && /^[1-9]\d*(ms|s|m|h)$/.test(value);
      return {
        readiness: {
          exec: command.map((word) => literal(word.replaceAll("$$", "$"))),
          ...(duration(interval) ? { interval } : {}),
          ...(duration(timeout) ? { timeout } : {}),
          ...(typeof retries === "number" && retries > 0 ? { retries } : {}),
          ...(duration(startPeriod) ? { startPeriod } : {}),
        },
      };
    }
  }
  if (port !== undefined) return { readiness: { tcp: { port } } };
  note("counts as ready as soon as it runs; add a readiness check if others need it");
  return {};
}
