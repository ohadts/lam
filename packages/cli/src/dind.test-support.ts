import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";

/** With clients of the services in the example project, and what the traffic test needs. */
const DOCKERFILE = `FROM docker:28-dind
RUN apk add --no-cache nodejs util-linux-misc nftables postgresql16-client redis \\
  && adduser -D -u 1000 -G docker dev \\
  && mkdir -p /work /home/lam && chown dev /work /home/lam \\
  && printf '#!/bin/sh\\nexec node /lam/dist/cli.mjs "$@"\\n' > /usr/local/bin/lam \\
  && chmod +x /usr/local/bin/lam
ENV LAM_HOME=/home/lam
`;
const TAG = "lam-test-dind:28";
const LABEL = "dev.lam.test=true";

/** Keeps what Docker Hub sent, which allows only a hundred anonymous downloads in an hour. */
const MIRROR_IMAGE = "ghcr.io/distribution/distribution:3.0.0";
const MIRROR = "lam-test-mirror";

/** How Docker keeps images: whether it uses the containerd store. */
export const STORES = { classic: "false", containerd: "true" } as const;
export type Store = keyof typeof STORES;

export async function buildNestedDocker(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "lam-dind-"));
  try {
    await mkdir(join(root, "image"));
    await writeFile(join(root, "image", "Dockerfile"), DOCKERFILE);
    await execa("docker", ["build", "-q", "--label", LABEL, "-t", TAG, join(root, "image")]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Start the cache for images of Docker Hub, or use the one of another test file. It ends by itself.
 * Without it, Docker asks Docker Hub directly. Returns its address.
 */
async function startMirror(): Promise<string> {
  const started = await execa(
    "docker",
    [
      ...["run", "--detach", "--rm", "--name", MIRROR, "--label", LABEL],
      ...["--volume", `${MIRROR}:/var/lib/registry`],
      ...["--env", "REGISTRY_PROXY_REMOTEURL=https://registry-1.docker.io"],
      ...["--env", "OTEL_TRACES_EXPORTER=none", "--entrypoint", "timeout", MIRROR_IMAGE],
      ...["1800", "registry", "serve", "/etc/distribution/config.yml"],
    ],
    { reject: false },
  );
  if (started.exitCode !== 0 && !started.stderr.includes("already in use")) {
    throw new Error(started.stderr);
  }
  const { stdout } = await execa("docker", [
    ...["inspect", "--format", "{{.NetworkSettings.Networks.bridge.IPAddress}}", MIRROR],
  ]);
  return `http://${stdout.trim()}:5000`;
}

/**
 * A Linux machine with its own Docker, inside a container, so that nobody's own images and settings
 * change. `lam` runs in /work as the user `dev`.
 */
export class NestedDocker {
  readonly name: string;

  private constructor(name: string) {
    this.name = name;
  }

  static async start(
    label: string,
    options: { store: Store; bundle: string; offline?: boolean; daemon?: string[] },
  ): Promise<NestedDocker> {
    const machine = new NestedDocker(`lam-test-${label}-${process.pid}`);
    const mirror = options.offline ? [] : ["--registry-mirror", await startMirror()];
    await execa("docker", [
      ...["run", "--detach", "--rm", "--privileged", "--name", machine.name, "--label", LABEL],
      ...(options.offline ? ["--network", "none"] : []),
      ...["--env", "DOCKER_TLS_CERTDIR=", TAG],
      ...["--feature", `containerd-snapshotter=${STORES[options.store]}`],
      ...mirror,
      ...(options.daemon ?? []),
    ]);
    try {
      await machine.copyIn(options.bundle, "/lam");
      await machine.root("until docker info >/dev/null 2>&1; do sleep 0.3; done", {
        timeout: 60_000,
      });
      return machine;
    } catch (error) {
      await machine.remove();
      throw error;
    }
  }

  /** Run a script as root, who owns the Docker daemon. */
  root(script: string, options: { reject?: boolean; timeout?: number; input?: string } = {}) {
    return this.#exec("root", script, options);
  }

  /** Run a script as the user. `lam` is the program of this repository. */
  run(script: string, options: { reject?: boolean; timeout?: number; input?: string } = {}) {
    return this.#exec("dev", `umask 077; ${script}`, options);
  }

  #exec(
    user: string,
    script: string,
    options: { reject?: boolean; timeout?: number; input?: string },
  ) {
    return execa(
      "docker",
      ["exec", "--interactive", "--user", user, "-w", "/work", this.name, "sh", "-ec", script],
      { env: { MSYS_NO_PATHCONV: "1" }, input: "", ...options },
    );
  }

  async write(path: string, content: string): Promise<void> {
    await this.run(`mkdir -p "$(dirname ${path})"; cat > ${path}`, { input: content });
  }

  copyIn(from: string, to: string) {
    return execa("docker", ["cp", from, `${this.name}:${to}`]);
  }

  async copyTo(other: NestedDocker, path: string): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "lam-dind-"));
    try {
      await execa("docker", ["cp", `${this.name}:${path}`, join(root, "file")]);
      await other.copyIn(join(root, "file"), path);
      await other.root(`chmod -R a+rX ${path}`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  async remove(): Promise<void> {
    await execa("docker", ["rm", "--force", "--volumes", this.name], { reject: false });
  }
}
