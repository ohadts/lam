import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execa } from "execa";

/** With clients of the services in the example project, and what the traffic test needs. */
const DOCKERFILE = `FROM docker:28-dind
RUN apk add --no-cache nodejs npm git util-linux-misc nftables postgresql16-client redis \\
  && adduser -D -u 1000 -G docker dev \\
  && mkdir -p /work /home/lam && chown dev /work /home/lam \\
  && printf '#!/bin/sh\\nexec node /lam/dist/cli.mjs "$@"\\n' > /usr/local/bin/lamctl \\
  && chmod +x /usr/local/bin/lamctl
ENV LAM_HOME=/home/lam
`;
const TAG = "lam-test-dind:28";
/** Also builds Java programs. */
const JAVA_DOCKERFILE = `FROM ${TAG}
RUN apk add --no-cache openjdk21-jdk
`;
const JAVA_TAG = "lam-test-dind-java:28";
/** What Maven downloaded, which is not part of what the tests are about. */
const MAVEN_CACHE = "lam-test-maven:/home/dev/.m2";
const LABEL = "dev.lam.test=true";

/** Keeps what Docker Hub sent, which allows only a hundred anonymous downloads in an hour. */
const MIRROR_IMAGE = "ghcr.io/distribution/distribution:3.0.0";
const MIRROR = "lam-test-mirror";

/** How Docker keeps images: whether it uses the containerd store. */
export const STORES = { classic: "false", containerd: "true" } as const;
export type Store = keyof typeof STORES;

export async function buildNestedDocker({ java = false } = {}): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "lam-dind-"));
  try {
    await mkdir(join(root, "image"));
    await writeFile(join(root, "image", "Dockerfile"), DOCKERFILE);
    await execa("docker", ["build", "-q", "--label", LABEL, "-t", TAG, join(root, "image")]);
    if (!java) return;
    await writeFile(join(root, "image", "Dockerfile"), JAVA_DOCKERFILE);
    await execa("docker", ["build", "-q", "--label", LABEL, "-t", JAVA_TAG, join(root, "image")]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Start the cache for images of Docker Hub, or use the one of another test file. It ends by itself.
 * Without it, Docker asks Docker Hub directly. Returns its address.
 */
async function startMirror(tries = 20): Promise<string> {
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
  const { stdout } = await execa(
    "docker",
    [
      ...["container", "inspect", "--format"],
      ...["{{.NetworkSettings.Networks.bridge.IPAddress}}", MIRROR],
    ],
    { reject: false },
  );
  // One that is starting has no address yet, and one that just ended is gone.
  if (stdout.trim() === "" && tries > 0) {
    await delay(500);
    return startMirror(tries - 1);
  }
  return `http://${stdout.trim()}:5000`;
}

interface MachineOptions {
  store: Store;
  bundle?: string;
  offline?: boolean;
  daemon?: string[];
  java?: boolean;
  /** For every command in the machine. */
  env?: Record<string, string>;
}

/**
 * A Linux machine with its own Docker, inside a container, so that nobody's own images and settings
 * change. `lamctl` runs in /work as the user `dev`.
 */
export class NestedDocker {
  readonly name: string;

  private constructor(name: string) {
    this.name = name;
  }

  static async start(label: string, options: MachineOptions): Promise<NestedDocker> {
    const machine = new NestedDocker(`lam-test-${label}-${process.pid}`);
    try {
      await machine.#boot(options);
    } catch (error) {
      // On GitHub two machines once stopped right after they were started. Say why, and try once more.
      const reason = await machine.#whyStopped();
      await machine.remove();
      if (reason === undefined) throw error;
      console.warn(`${machine.name} stopped while it was starting:\n${reason}`);
      try {
        await machine.#boot(options);
      } catch (again) {
        const why = await machine.#whyStopped();
        await machine.remove();
        throw why === undefined ? again : new Error(`${machine.name} stopped twice:\n${why}`);
      }
    }
    return machine;
  }

  async #boot(options: MachineOptions): Promise<void> {
    const mirror = options.offline ? [] : ["--registry-mirror", await startMirror()];
    await execa("docker", [
      // Without --rm, so that the log is there when it stops too early.
      ...["run", "--detach", "--privileged", "--name", this.name, "--label", LABEL],
      ...(options.offline ? ["--network", "none"] : []),
      // Empty after a restart, as on a real computer. Docker does not start with old files in it.
      ...["--env", "DOCKER_TLS_CERTDIR=", "--tmpfs", "/run"],
      ...Object.entries(options.env ?? {}).flatMap(([name, value]) => [
        "--env",
        `${name}=${value}`,
      ]),
      ...(options.java ? ["--volume", MAVEN_CACHE, JAVA_TAG] : [TAG]),
      ...["--feature", `containerd-snapshotter=${STORES[options.store]}`],
      ...mirror,
      ...(options.daemon ?? []),
    ]);
    if (options.bundle) {
      await this.copyIn(options.bundle, "/lam");
      // On Linux the copy stays as private as the temporary folder it comes from.
      await this.root("chmod -R a+rX /lam");
    }
    await this.root("until docker info >/dev/null 2>&1; do sleep 0.3; done", { timeout: 60_000 });
  }

  /** The end of its log, or undefined when it is still running or never existed. */
  async #whyStopped(): Promise<string | undefined> {
    const format = "{{.State.Running}} exit code {{.State.ExitCode}}";
    const state = await execa("docker", ["container", "inspect", "--format", format, this.name], {
      reject: false,
    });
    if (state.exitCode !== 0 || state.stdout.startsWith("true")) return undefined;
    const log = await execa("docker", ["logs", "--tail", "30", this.name], {
      reject: false,
      all: true,
    });
    return `${state.stdout.replace("false ", "")}\n${log.all}`;
  }

  /** Run a script as root, who owns the Docker daemon. */
  root(script: string, options: { reject?: boolean; timeout?: number; input?: string } = {}) {
    return this.#exec("root", script, options);
  }

  /** Run a script as the user. `lamctl` is the program of this repository. */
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

  /** Install the packed CLI as a user does, in place of the program in /lam. */
  async install(archive: string): Promise<void> {
    await this.copyIn(archive, "/lamctl.tgz");
    await this.root(
      "rm /usr/local/bin/lamctl; npm install --global --prefix /usr/local --no-audit --no-fund /lamctl.tgz",
    );
  }

  /** Bring the CLI that `other` has installed to a machine without a network. */
  async installFrom(other: NestedDocker): Promise<void> {
    await other.root("tar cf /installed.tar -C /usr/local/lib node_modules/lamctl");
    await other.copyTo(this, "/installed.tar");
    await this.root(
      "mkdir -p /usr/local/lib; tar xf /installed.tar -C /usr/local/lib; ln -sf ../lib/node_modules/lamctl/dist/cli.js /usr/local/bin/lamctl",
    );
  }

  async write(path: string, content: string): Promise<void> {
    await this.run(`mkdir -p "$(dirname ${path})"; cat > ${path}`, { input: content });
  }

  /** Stop the machine without warning, and wait until its Docker is there again. */
  async restart(): Promise<void> {
    await execa("docker", ["restart", "--time", "0", this.name]);
    await this.root("until docker info >/dev/null 2>&1; do sleep 0.3; done", { timeout: 60_000 });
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
