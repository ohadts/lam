import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { expect, it } from "vitest";
import { WEB, dockerProject, page, statusOf } from "./docker-sandbox.test-support.js";

const docker = (...args: string[]) => execa("docker", args);

describeDocker("lamctl up on real containers", () => {
  it("AC-03.7: exits 5 with the last log lines when a service never gets ready", async () => {
    const box = await dockerProject(
      "assets:\n  bad: { use: ./bad.lam.yaml }\n  dead: { use: ./dead.lam.yaml }\n",
    );
    const asset = (name: string, command: string) => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: 1.0.0 }
spec:
  services:
    main:
      image: busybox:1.37
      command: [sh, -c, "${command}"]
      ports: [{ name: http, container: 80 }]
      readiness: { tcp: { port: http }, interval: 100ms, timeout: 1s, retries: 5 }
  outputs: { port: "\${service.main.ports.http}" }
`;
    await box.write("bad.lam.yaml", asset("bad", "echo waiting for nothing; sleep 300"));
    await box.write("dead.lam.yaml", asset("dead", "echo cannot go on; exit 9"));
    const { code, stderr } = await box.lam(["up"]);
    expect(code, stderr).toBe(5);
    expect(stderr).toContain("bad/main: it was not ready");
    expect(stderr).toContain("| waiting for nothing");
    expect(stderr).toContain("dead/main: its container exited with code 9");
    expect(stderr).toContain("| cannot go on");
  });

  it("AC-03.18: recovers from deleted and stopped containers, lost files and stale state", async () => {
    const box = await dockerProject(
      "assets:\n  one: { use: ./web.lam.yaml, ports: { http: 18101 } }\n  two: { use: ./web.lam.yaml, ports: { http: 18102 } }\nenv: { prefix: { two: TWO_ } }\n",
    );
    await box.write("web.lam.yaml", WEB);
    await box.ok("up");
    const first = await statusOf(box);
    const id = (name: string) => first[`${name}/main`]!.containerId!;
    await docker("exec", id("one"), "sh", "-c", "echo kept > /data/file");

    await docker("rm", "-f", id("one"));
    await box.ok("up");
    let now = await statusOf(box);
    expect(now["two/main"]!.containerId).toBe(id("two"));
    const { stdout } = await docker("exec", now["one/main"]!.containerId!, "cat", "/data/file");
    expect(stdout).toBe("kept");

    // What a restart of Docker leaves behind: containers that exist but do not run.
    const ids = Object.values(now).map(({ containerId }) => containerId!);
    await docker("stop", "-t", "0", ...ids);
    await box.ok("up");
    now = await statusOf(box);
    expect(Object.values(now).map(({ containerId }) => containerId)).toEqual(ids);
    expect(Object.values(now).every(({ health }) => health === "healthy")).toBe(true);

    // Unhealthy: the container runs, but its server does not answer until it is restarted.
    await docker("exec", ids[0]!, "killall", "httpd");
    const { stderr: restarted } = await box.ok("up");
    expect(restarted).toContain("restarting one/main: it is not ready");
    expect((await statusOf(box))["one/main"]).toMatchObject({
      health: "healthy",
      containerId: ids[0],
    });

    await box.write(".lam/state.json", "{ damaged");
    // Without the registry only the labels in Docker know the project.
    await rm(join(box.root, "home", "projects.json"));
    await rm(join(box.dir, ".lam", "generated", "two"), { recursive: true, force: true });
    const { stderr } = await box.ok("up");
    expect(stderr).toContain("recovered the project");
    now = await statusOf(box);
    expect(now["one/main"]!.containerId).toBe(ids[0]);
    expect(now["two/main"]!.containerId).not.toBe(ids[1]);
    expect(await page(18102)).toBe("hello");
  });
});
