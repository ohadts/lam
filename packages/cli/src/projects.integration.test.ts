import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { expect, it } from "vitest";
import { WEB, dockerProject, page, statusOf } from "./docker-sandbox.test-support.js";

const docker = (...args: string[]) => execa("docker", args);

describeDocker("projects that change or run side by side", () => {
  it("AC-03.10: two copies of a project run side by side", async () => {
    const yaml = "assets:\n  web: { use: ./web.lam.yaml, with: { text: TEXT } }\n";
    const boxes = [];
    for (const text of ["first", "second"]) {
      const box = await dockerProject(yaml.replace("TEXT", text));
      await box.write("web.lam.yaml", WEB);
      await box.ok("up");
      boxes.push(box);
    }
    const ports = await Promise.all(
      boxes.map(async (box) => (await statusOf(box))["web/main"]!.ports[0]!.host),
    );
    expect(ports[0]).not.toBe(ports[1]);
    expect(await Promise.all(ports.map(page))).toEqual(["first", "second"]);
    await boxes[0]!.ok("down");
    expect(await page(ports[1]!)).toBe("second");
  });

  it("AC-03.14: installs into a running project and uninstalls again", async () => {
    const box = await dockerProject(
      "assets:\n  db: { use: postgres@16, ports: { postgres: 15433 } }\nenv: { include: [db] }\n",
    );
    await box.ok("up");
    const { containerId } = (await statusOf(box))["db/main"]!;
    await box.ok("install", "redis", "--port", "redis=16380");
    const now = await statusOf(box);
    expect(now["db/main"]!.containerId).toBe(containerId);
    expect(now["redis/main"]).toMatchObject({ health: "healthy" });
    const later = await box.ok("install", "redis", "--as", "later", "--no-up");
    expect(later.stdout).toContain("added later");
    expect((await statusOf(box))["later/main"]).toMatchObject({ state: "missing" });
    await box.ok("uninstall", "redis");
    expect(Object.keys(await statusOf(box)).sort()).toEqual(["db/main", "later/main"]);
    const { projectId } = JSON.parse(await box.read(".lam/state.json")) as { projectId: string };
    const volumes = await docker(
      "volume",
      "ls",
      "-q",
      "--filter",
      `label=dev.lam.project=${projectId}`,
    );
    expect(volumes.stdout).toContain("redis-data");
  });

  it("AC-03.13: up notices a changed local asset", async () => {
    const box = await dockerProject(
      "assets:\n  web: { use: ./web.lam.yaml, ports: { http: 18103 } }\n",
    );
    await box.write("web.lam.yaml", WEB);
    await box.ok("up");
    const before = (await statusOf(box))["web/main"]!.containerId;
    const lock = await box.read("lam.lock");
    await box.write("web.lam.yaml", WEB.replace("default: hello", "default: changed"));
    await box.ok("up");
    expect((await statusOf(box))["web/main"]!.containerId).not.toBe(before);
    expect(await box.read("lam.lock")).not.toBe(lock);
    expect(await page(18103)).toBe("changed");
  });
});
