import { STATE_DIR, type Plan, type PlannedService, type PrepareInput } from "@lam/core";
import { Document } from "yaml";

export const LABEL = {
  project: "dev.lam.project",
  instance: "dev.lam.instance",
  service: "dev.lam.service",
  asset: "dev.lam.asset",
  version: "dev.lam.version",
  path: "dev.lam.path",
  volume: "dev.lam.volume",
  volumeId: "dev.lam.volume-id",
  /** On containers that only copy a volume. */
  helper: "dev.lam.helper",
  fingerprint: "dev.lam.fingerprint",
  compatibility: "dev.lam.compatibility",
} as const;

/** How often Docker repeats a healthcheck. lamctl probes on its own, so this is only for display. */
const DISPLAY_INTERVAL = "30s";

export const projectName = (projectId: string): string => `lam-${projectId}`;

/** Compose replaces `$` in every string. */
const literal = (value: unknown): string => String(value).replaceAll("$", "$$$$");

const milliseconds = (value: number): string => `${value}ms`;

/** A healthcheck Docker can run: only commands, because images may lack tools for the rest. */
function healthcheck({ readiness }: PlannedService, interval?: string) {
  const [probe, ...others] = readiness?.probes ?? [];
  if (!readiness || !probe?.exec || others.length > 0) return undefined;
  return {
    test: ["CMD", ...(probe.exec.value as string[]).map(literal)],
    interval: interval ?? milliseconds(readiness.intervalMs),
    timeout: milliseconds(readiness.timeoutMs),
    retries: readiness.retries,
    start_period: milliseconds(readiness.startPeriodMs),
  };
}

function toYaml(data: unknown, comment: string): string {
  const document = new Document(data, { aliasDuplicateObjects: false });
  document.commentBefore = comment;
  return document.toString({
    lineWidth: 0,
    // Compose reads some plain values as numbers or booleans that this library does not.
    defaultStringType: "QUOTE_DOUBLE",
    defaultKeyType: "PLAIN",
  });
}

function common(service: PlannedService, bindAddress: string) {
  const { env, command, ports } = service;
  return {
    ...(command.length > 0 ? { command: command.map(({ value }) => literal(value)) } : {}),
    ...(Object.keys(env).length > 0
      ? {
          environment: Object.fromEntries(
            Object.entries(env).map(([name, { value }]) => [name, literal(value)]),
          ),
        }
      : {}),
    ...(ports.length > 0
      ? {
          ports: ports.map(({ container, host, protocol }) => ({
            target: container,
            published: String(host),
            host_ip: bindAddress,
            protocol,
          })),
        }
      : {}),
  };
}

const bind = (source: string, target: string) => ({
  type: "bind",
  source: literal(source),
  target: literal(target),
  read_only: true,
  bind: { create_host_path: false },
});

/**
 * `.lam/compose.yaml` for a plan. Host paths are relative to the file, so apart from one label
 * the result only depends on the operating system. Network and volumes are external: lamctl creates them,
 * because Compose offers to delete a volume whose definition changed.
 */
export function renderCompose(
  plan: Plan,
  { volumes, images }: PrepareInput,
  { os, labels = {} }: { os: NodeJS.Platform; labels?: Readonly<Record<string, string>> },
): string {
  const services = Object.fromEntries(
    plan.instances.flatMap(({ name, asset, services: items }) =>
      items.map((service) => {
        const mounts = [
          ...service.volumes.map(({ key, target }) => ({
            type: "volume",
            source: key.replace("/", "-"),
            target: literal(target),
          })),
          ...service.files.map(({ path, target }) => bind(`./${path}`, target)),
          ...service.mounts.map(({ source, target }) => bind(`../${source}`, target)),
        ];
        const check = healthcheck(service, DISPLAY_INTERVAL);
        return [
          service.hostname,
          {
            image: images.get(service.key) ?? service.image.reference,
            pull_policy: "never",
            hostname: service.hostname,
            restart: "no",
            // Docker Desktop provides this name itself. On Linux it has to be asked for.
            ...(os === "linux" ? { extra_hosts: ["host.docker.internal:host-gateway"] } : {}),
            ...common(service, plan.bindAddress),
            ...(mounts.length > 0 ? { volumes: mounts } : {}),
            ...(check ? { healthcheck: check } : {}),
            labels: Object.fromEntries(
              Object.entries({
                [LABEL.project]: plan.project.id,
                [LABEL.instance]: name,
                [LABEL.service]: service.key.slice(name.length + 1),
                [LABEL.asset]: asset.name,
                [LABEL.version]: asset.version,
                [LABEL.path]: plan.project.dir,
                [LABEL.fingerprint]: service.fingerprint,
                ...labels,
              }).map(([label, value]) => [label, literal(value)]),
            ),
          },
        ];
      }),
    ),
  );
  const used = plan.instances.flatMap((instance) =>
    instance.services.flatMap((service) => service.volumes.map(({ key }) => key)),
  );
  return toYaml(
    {
      name: projectName(plan.project.id),
      services,
      ...(used.length > 0
        ? {
            volumes: Object.fromEntries(
              used.map((key) => [
                key.replace("/", "-"),
                { name: volumes.get(key)!.name, external: true },
              ]),
            ),
          }
        : {}),
      networks: { default: { name: projectName(plan.project.id), external: true } },
    },
    ` Written by lamctl into ${STATE_DIR}/. Contains credentials. Do not edit or commit it.`,
  );
}

/** A file next to the exported Compose file. `source` is a path below the project or its state. */
export interface Sidecar {
  /** Path relative to the Compose file, with forward slashes. */
  path: string;
  from: { kind: "generated"; key: string; mount: number } | { kind: "project"; path: string };
}

/**
 * A Compose file that works without lamctl (specs/02). Everything it mounts is listed as a sidecar in
 * the folder `filesDir` next to it.
 */
export function exportCompose(plan: Plan, filesDir: string): { text: string; sidecars: Sidecar[] } {
  const sidecars: Sidecar[] = [];
  const all = new Map(
    plan.instances.flatMap(({ services }) => services.map((service) => [service.key, service])),
  );
  const volumeKeys = new Set<string>();
  const services = Object.fromEntries(
    [...all.values()].map((service) => {
      const { key, image, hostname, dependsOn } = service;
      const add = (label: string, from: Sidecar["from"]): string => {
        const path = `${filesDir}/${hostname}/${label}`;
        sidecars.push({ path, from });
        return `./${path}`;
      };
      const mounts = [
        ...service.volumes.map((volume) => {
          volumeKeys.add(volume.key);
          return {
            type: "volume",
            source: volume.key.replace("/", "-"),
            target: literal(volume.target),
          };
        }),
        ...service.files.map(({ path, target }, mount) =>
          bind(
            add(path.slice(path.lastIndexOf("/") + 1), { kind: "generated", key, mount }),
            target,
          ),
        ),
        ...service.mounts.map(({ source, target }, index) =>
          bind(add(`mount-${index}`, { kind: "project", path: source }), target),
        ),
      ];
      const check = healthcheck(service);
      return [
        hostname,
        {
          image: image.reference,
          hostname,
          ...common(service, plan.bindAddress),
          ...(mounts.length > 0 ? { volumes: mounts } : {}),
          ...(check ? { healthcheck: check } : {}),
          ...(dependsOn.length > 0
            ? {
                depends_on: Object.fromEntries(
                  dependsOn.map((dependency) => {
                    const provider = all.get(dependency)!;
                    const condition = healthcheck(provider) ? "service_healthy" : "service_started";
                    return [provider.hostname, { condition }];
                  }),
                ),
              }
            : {}),
        },
      ];
    }),
  );
  const text = toYaml(
    {
      name: plan.project.name,
      services,
      ...(volumeKeys.size > 0
        ? {
            volumes: Object.fromEntries([...volumeKeys].map((key) => [key.replace("/", "-"), {}])),
          }
        : {}),
    },
    " Exported by lamctl. Contains the credentials of the project.",
  );
  return { text, sidecars };
}
