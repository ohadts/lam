import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

const asset = (name: string, extra = "") => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: 1.0.0 }
spec:
  dockerMemory: 4Gi
${extra}  services:
    main: { image: "example/${name}:1", readiness: { exec: ["true"], interval: 10ms } }
  exports:
    cert: { service: main, path: /data/${name}.crt, description: the certificate }
`;
const eula = (id: string) =>
  `  eula: { id: ${id}, url: "https://example.com/${id}", text: For tests only }\n`;

/** `bus` needs a license itself, and a private instance with another one. */
async function project(yaml = "assets: { bus: { use: ./bus.lam.yaml } }\n"): Promise<Sandbox> {
  const box = await Sandbox.project(yaml);
  box.services = { catalogDir: join(box.dir, "catalog") };
  await box.write("catalog/store/asset.lam.yaml", asset("store", eula("store-terms")));
  const requires = "  requires: [{ as: data, asset: store, autoInstall: true }]\n";
  await box.write("bus.lam.yaml", asset("bus", eula("bus-terms") + requires));
  return box;
}

const config = (box: Sandbox) =>
  readFile(join(box.root, "home", "config.yaml"), "utf8").catch(() => "");
const downloads = (box: Sandbox) => box.runtime.calls.filter((call) => /^(pull|create)/.test(call));

describe("AC-08.2: consent for licenses", () => {
  it("without a terminal, needs LAM_ACCEPT_EULA with every ID", async () => {
    const box = await project();
    for (const args of [["up"], ["up", "--yes"], ["install", "--frozen-lockfile"], ["install"]]) {
      const { code, stderr } = await box.lam(args);
      if (args[1] === "--frozen-lockfile") {
        // There is a lam.lock after the first attempt, so only the license is missing.
        expect(stderr).toContain("LAM_E_EULA_REQUIRED");
      }
      expect({ code, stderr }).toMatchObject({
        code: 3,
        stderr: expect.stringMatching(
          /LAM_E_EULA_REQUIRED[^]*https:\/\/example\.com\/bus-terms[^]*https:\/\/example\.com\/store-terms/,
        ) as string,
      });
    }
    box.env.LAM_ACCEPT_EULA = "bus-terms";
    const partly = await box.lam(["up"]);
    expect(partly.code).toBe(3);
    expect(partly.stderr).toContain("bus-data: accept the license store-terms");
    expect(partly.stderr).not.toContain("license bus-terms");
    expect(downloads(box)).toEqual([]);
    box.env.LAM_ACCEPT_EULA = "bus-terms,store-terms";
    await box.ok("up");
    // The variable speaks for one run only.
    expect(await config(box)).not.toContain("acceptedEulas");
    delete box.env.LAM_ACCEPT_EULA;
    expect((await box.lam(["up"])).code).toBe(3);
  });

  it("asks once in a terminal, and remembers the answer for every project", async () => {
    const box = await project();
    const questions: string[] = [];
    box.services.ask = (question) => {
      questions.push(question);
      return Promise.resolve("y");
    };
    await box.ok("up", "--yes");
    expect(questions).toHaveLength(2);
    expect(questions[0]).toMatch(/For tests only[^]*https:\/\/example\.com[^]*accept it\?/);
    expect(await config(box)).toMatch(
      /acceptedEulas:\n\s+- id: [\w-]+\n\s+url: https:.*\n\s+acceptedAt: /,
    );
    delete box.services.ask;
    await box.ok("up");
    await box.ok("install");
    expect(questions).toHaveLength(2);
  });
});

describe("AC-08.12: checks before anything is downloaded", () => {
  it.each(["n", "", "yes please"])("%j is a refusal, and stores nothing", async (answer) => {
    const box = await project();
    box.services.ask = () => Promise.resolve(answer);
    expect((await box.lam(["up"])).code).toBe(3);
    expect(downloads(box)).toEqual([]);
    expect(await config(box)).not.toContain("acceptedEulas");
  });

  it("install changes nothing without consent, and JSON output never asks", async () => {
    const box = await project("assets: {}\n");
    const before = await box.read("lam.yaml");
    box.services.ask = () => Promise.reject(new Error("asked"));
    expect((await box.lam(["install", "./bus.lam.yaml", "--json"])).code).toBe(3);
    expect(await box.read("lam.yaml")).toBe(before);
    expect(downloads(box)).toEqual([]);
  });

  it("a dry run names the licenses, and disabled instances need none", async () => {
    const box = await project();
    // Writes lam.lock before it fails.
    await box.lam(["up"]);
    const { code, stderr } = await box.lam(["up", "--dry-run"]);
    expect({ code, stderr }).toMatchObject({ code: 3 });
    expect(stderr).toContain("LAM_E_EULA_REQUIRED");
    await box.write(
      "lam.yaml",
      "lamVersion: 1\nname: shop\nassets: { bus: { use: ./bus.lam.yaml, enabled: false } }\n",
    );
    await box.ok("up");
  });

  it("warns once when Docker has too little memory", async () => {
    const box = await project();
    box.env.LAM_ACCEPT_EULA = "bus-terms,store-terms";
    box.runtime.memoryBytes = 2 * 1024 ** 3;
    const { stderr } = await box.ok("up");
    expect(stderr).toContain("bus needs Docker to have 4 GiB of memory, but it has 2.0 GiB");
    expect((await box.ok("up")).stderr).not.toContain("GiB");
  });
});

it("copies an exported file to this machine and prints where it is", async () => {
  const box = await project();
  box.env.LAM_ACCEPT_EULA = "bus-terms,store-terms";
  await box.ok("up");
  const path = join(box.dir, ".lam", "exports", "bus", "bus.crt");
  expect((await box.ok("outputs", "bus", "cert")).stdout.trim()).toBe(path);
  expect(await readFile(path, "utf8")).toBe("content of /data/bus.crt\n");
  expect((await box.ok("outputs", "bus")).stderr).toContain(
    "lamctl outputs bus cert copies the certificate",
  );
  await box.ok("down");
  const stopped = await box.lam(["outputs", "bus", "cert"]);
  expect(stopped).toMatchObject({ stdout: "" });
  expect(stopped.stderr).toContain("bus is not running");
});
