import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type HttpMockAdmin,
  type JournalEntry,
  LamError,
  type RawStub,
  StateFileSchema,
} from "@lam/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

/** The real asset without what needs a real server. */
const MOCK = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: http-mock, version: 1.0.0 }
spec:
  parameters:
    mappings: { type: string }
    recordTarget: { type: string }
    latency: { type: integer, default: 0 }
  services:
    main:
      image: example/mock:1
      env: { LATENCY: "\${params.latency}" }
      ports: [{ name: http, container: 8080, preferredHost: 8089 }]
      mounts:
        - { source: "\${params.mappings ?? lam.mocksDir}/mappings", target: /m, create: true }
        - { source: "\${params.mappings ?? lam.mocksDir}/__files", target: /f, create: true }
      readiness: { exec: [ready], interval: 10ms, timeout: 1s, retries: 3 }
  outputs: { baseUrl: "http://\${service.main.host}:\${service.main.ports.http}" }
  env:
    common: { "\${instance.envName}_BASE_URL": "\${outputs.baseUrl}" }
    spring: { "lam.mocks.\${instance.name}.base-url": "\${outputs.baseUrl}" }
`;

const OPENAPI = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: openapi-mock, version: 1.0.0 }
spec:
  parameters: { spec: { type: string, required: true } }
  services:
    main:
      image: example/prism:1
      ports: [{ name: http, container: 4010 }]
      files: [{ target: /spec, openapi: { document: spec } }]
      readiness: { exec: [ready], interval: 10ms, timeout: 1s, retries: 3 }
`;

const YAML = `assets:
  payments-api:
    use: http-mock
    with: { recordTarget: "https://sandbox.example.com/" }
`;

const recorded = (secret: string): RawStub => ({
  id: "raw",
  request: {
    method: "GET",
    url: "/v1/account",
    headers: { Authorization: { equalTo: `Bearer ${secret}` } },
  },
  response: {
    status: 200,
    headers: { "Content-Type": "application/json", Date: new Date().toUTCString() },
    body: `{"id":1,"token":"${secret}"}`,
  },
});

/** Behaves like WireMock, as far as lamctl talks to it. */
class FakeAdmin implements HttpMockAdmin {
  recording: string | undefined;
  raw: RawStub[] = [];
  entries: JournalEntry[] = [];
  calls: string[] = [];
  failing: string | undefined;
  /** Base URL of the last client. */
  base = "";

  constructor(readonly dir: string) {}

  #call(name: string): void {
    this.calls.push(name);
    if (this.failing === name) throw new LamError("LAM_E_SERVICE_FAILED", "fake failure");
  }
  isRecording(): Promise<boolean> {
    return Promise.resolve(this.recording !== undefined);
  }
  async startRecording({ target }: { target: string }): Promise<void> {
    await Promise.resolve();
    this.#call("start");
    this.recording = target;
  }
  async stopRecording(): Promise<RawStub[]> {
    await Promise.resolve();
    this.#call("stop");
    this.recording = undefined;
    return this.raw;
  }
  async clear(): Promise<void> {
    await Promise.resolve();
    this.#call("clear");
    this.recording = undefined;
  }
  async stubIds(): Promise<string[]> {
    const files = await readdir(this.dir).catch(() => []);
    return Promise.all(
      files.map(async (file) => {
        const { id } = JSON.parse(await readFile(join(this.dir, file), "utf8")) as { id: string };
        return id;
      }),
    );
  }
  journal(): Promise<JournalEntry[]> {
    return Promise.resolve(this.entries);
  }
  nearest(): Promise<RawStub[]> {
    return Promise.resolve([
      { name: "charge", request: { method: "POST", url: "/v1/charges?key=stub-secret-1" } },
    ]);
  }
  satisfies(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

async function project(yaml = YAML) {
  const box = await Sandbox.project(yaml);
  const admin = new FakeAdmin(join(box.dir, "lam/mocks/payments-api/mappings"));
  const catalogDir = join(box.root, "catalog");
  await box.write("../catalog/http-mock/asset.lam.yaml", MOCK);
  await box.write("../catalog/openapi-mock/asset.lam.yaml", OPENAPI);
  box.services = {
    catalogDir,
    mockAdmin: (base) => {
      admin.base = base;
      return admin;
    },
  };
  return { box, admin };
}

const modeOf = async (box: Sandbox) =>
  StateFileSchema.parse(JSON.parse(await box.read(".lam/state.json"))).mocks["payments-api"]?.mode;

const fixtures = async (box: Sandbox) =>
  Object.fromEntries(
    Object.entries(await box.snapshot())
      .map(([path, text]) => [path.replaceAll("\\", "/"), text] as const)
      .filter(([path]) => path.includes("/lam/mocks/")),
  );

describe("lamctl mock record and replay", () => {
  it("records the target of lam.yaml, and saves it without secrets", async () => {
    const { box, admin } = await project();
    const { stdout } = await box.ok("mock", "record", "payments-api", "--json");
    expect(JSON.parse(stdout)).toEqual({
      instance: "payments-api",
      mode: "record",
      target: "https://sandbox.example.com",
      baseUrl: "http://127.0.0.1:8089",
    });
    expect(admin).toMatchObject({
      recording: "https://sandbox.example.com",
      base: "http://127.0.0.1:8089",
    });
    expect((await box.ok("status")).stderr).toContain("payments-api is recording");
    const again = await box.lam(["mock", "record", "payments-api"]);
    expect(again).toMatchObject({ code: 7 });
    expect(again.stderr).toContain("LAM_E_RECORDING_STATE");

    admin.raw = [recorded("very-secret-1")];
    const { stdout: json } = await box.ok("mock", "replay", "payments-api", "--json");
    expect(JSON.parse(json)).toMatchObject({
      mode: "replay",
      stubs: [{ request: "GET /v1/account" }],
    });
    expect(await modeOf(box)).toBe("replay");
    const all = await box.snapshot();
    expect(Object.values(all).join("\n")).not.toContain("very-secret-1");
    expect(Object.keys(await fixtures(box))).toHaveLength(1);
  });

  it("AC-07.4: recording the same answers twice changes no file", async () => {
    const { box, admin } = await project();
    const run = async (secret: string) => {
      await box.ok("mock", "record", "payments-api");
      admin.raw = [recorded(secret)];
      return JSON.parse((await box.ok("mock", "replay", "payments-api", "--json")).stdout) as {
        changedFiles: string[];
      };
    };
    expect((await run("very-secret-1")).changedFiles).toHaveLength(1);
    const before = await fixtures(box);
    expect((await run("other-secret-2")).changedFiles).toEqual([]);
    expect(await fixtures(box)).toEqual(before);
  });

  it("AC-07.10: refuses unsupported content with exit code 3 and keeps earlier files", async () => {
    const { box, admin } = await project();
    await box.ok("mock", "record", "payments-api");
    admin.raw = [recorded("very-secret-1")];
    await box.ok("mock", "replay", "payments-api");
    const before = await fixtures(box);
    await box.ok("mock", "record", "payments-api");
    admin.raw = [
      {
        request: { method: "GET", url: "/zip" },
        response: {
          status: 200,
          headers: { "Content-Type": "application/zip" },
          base64Body: Buffer.from("PK\0raw-secret-1").toString("base64"),
        },
      },
    ];
    const { code, stderr } = await box.lam(["mock", "replay", "payments-api", "--debug"]);
    expect(code).toBe(3);
    expect(stderr).toContain("LAM_E_RECORDING_UNSAFE");
    expect(await fixtures(box)).toEqual(before);
    expect(Object.values(await box.snapshot()).join("\n")).not.toContain("raw-secret-1");
    expect(admin.recording).toBeUndefined();
    expect(await modeOf(box)).toBe("replay");
  });

  it("AC-07.11: offline, recording fails before anything changes", async () => {
    const { box, admin } = await project();
    await box.ok("up");
    const before = await box.snapshot();
    const { code, stderr } = await box.lam(["mock", "record", "payments-api", "--offline"]);
    expect(code).toBe(6);
    expect(stderr).toContain("LAM_E_OFFLINE_REQUIRED");
    expect(await box.snapshot()).toEqual(before);
    expect(admin.calls).toEqual([]);
  });

  it("AC-07.11: an interrupted recording does not survive an offline start", async () => {
    const { box, admin } = await project();
    await box.ok("mock", "record", "payments-api");
    const { stderr } = await box.ok("up", "--offline");
    expect(stderr).toContain("lamctl is offline");
    expect(admin.recording).toBeUndefined();
    expect(await modeOf(box)).toBe("replay");
    expect(await fixtures(box)).toEqual({});
  });

  it("AC-07.11: a recording ends with its container, and goes on during lamctl up", async () => {
    const { box, admin } = await project();
    await box.ok("mock", "record", "payments-api");
    expect((await box.ok("up")).stderr).toContain("payments-api is recording");
    expect(await modeOf(box)).toBe("record");
    // The new container knows nothing of it.
    admin.recording = undefined;
    const { code, stderr } = await box.lam(["mock", "replay", "payments-api"]);
    expect(code).toBe(7);
    expect(stderr).toContain("is lost");
    await box.ok("mock", "record", "payments-api");
    expect((await box.ok("down")).stderr).toContain("was discarded");
    expect(await modeOf(box)).toBe("replay");
  });

  it("AC-07.11: tries again when the proxy could not be removed", async () => {
    const { box, admin } = await project();
    await box.ok("mock", "record", "payments-api");
    admin.failing = "clear";
    expect((await box.lam(["mock", "replay", "payments-api"])).code).not.toBe(0);
    expect(await modeOf(box)).toBe("record");
    admin.failing = undefined;
    await box.ok("up");
    expect(await modeOf(box)).toBe("replay");
  });

  it("reaches a server on this machine from the container", async () => {
    const { box, admin } = await project();
    const target = "http://localhost:9999/api";
    const { stderr } = await box.ok("mock", "record", "payments-api", "--target", target);
    expect(admin.recording).toBe("http://host.docker.internal:9999/api");
    expect(stderr).toContain("http://localhost:9999/api as http://host.docker.internal:9999/api");
  });

  it.each([
    ["ftp://example.com", "http or https"],
    ["https://ann:pw@example.com", "must not contain"],
    ["https://example.com?key=1", "must not contain"],
  ])("refuses the target %s before starting anything", async (target, message) => {
    const { box } = await project();
    const args = ["mock", "record", "payments-api", "--target", target];
    const { code, stderr } = await box.lam(args);
    expect(code).toBe(2);
    expect(stderr).toContain(message);
    expect(box.runtime.calls.filter((call) => call.startsWith("create"))).toEqual([]);
  });

  it("names the instances that can record", async () => {
    const { box } = await project(
      `${YAML}  pets: { use: openapi-mock, with: { spec: ./a.yaml } }\n`,
    );
    await box.write("a.yaml", "openapi: 3.0.0\npaths: {}\n");
    await box.ok("up");
    for (const [name, code] of [
      ["pets", 2],
      ["nope", 2],
    ] as const) {
      const result = await box.lam(["mock", "requests", name]);
      expect(result.stderr).toContain("payments-api");
      expect(result.code).toBe(code);
    }
  });
});

describe("lamctl mock requests", () => {
  const request = {
    url: "/v1/charge?key=raw-secret-1",
    method: "POST",
    headers: { Authorization: "Bearer raw-secret-2", "Content-Type": "application/json" },
    loggedDate: 1_766_656_800_000,
    body: '{"password":"raw-secret-3","copy":"raw-secret-2"}',
    bodyAsBase64: Buffer.from('{"password":"raw-secret-3","copy":"raw-secret-2"}').toString(
      "base64",
    ),
  };

  it("AC-07.10: shows no secrets, neither of requests nor of stubs", async () => {
    const { box, admin } = await project();
    await box.ok("up");
    admin.entries = [{ request, matched: false, status: 404, stub: {} }];
    for (const args of [[], ["--json"]]) {
      const { stdout, stderr } = await box.ok("mock", "requests", "payments-api", ...args);
      expect(stdout + stderr).not.toMatch(/raw-secret|stub-secret/);
      expect(stdout).toContain("••••");
      expect(stdout).toContain("/v1/charges?key=");
    }
  });

  it("filters matched requests, and counts the answer for unknown ones as unmatched", async () => {
    const { box, admin } = await project();
    await box.ok("up");
    const fallback = { metadata: { lam: { unmatched: true } } };
    admin.entries = [
      { request, matched: true, status: 200, stub: { name: "known" } },
      { request, matched: true, status: 200, stub: fallback },
    ];
    const count = async (...args: string[]) => {
      const { stdout } = await box.ok("mock", "requests", "payments-api", "--json", ...args);
      return (JSON.parse(stdout) as { requests: unknown[] }).requests.length;
    };
    expect(await count()).toBe(2);
    expect(await count("--unmatched")).toBe(1);
    const bad = await box.lam(["mock", "requests", "payments-api", "--since", "soon"]);
    expect(bad.code).toBe(2);
  });
});

describe("names of variables", () => {
  it("contain the name of the instance", async () => {
    const { box } = await project();
    await box.ok("up");
    expect((await box.ok("env")).stdout).toContain("PAYMENTS_API_BASE_URL=http://127.0.0.1:8089");
    expect((await box.ok("env", "--format", "spring-properties")).stdout).toContain(
      "lam.mocks.payments-api.base-url=http",
    );
  });

  it("the folders for mocks are created by lamctl up, not by a preview", async () => {
    const { box } = await project();
    await box.ok("install");
    await box.ok("up", "--dry-run");
    expect(await readdir(join(box.dir, "lam"))).toEqual([]);
    await box.ok("up");
    const folders = await readdir(join(box.dir, "lam/mocks/payments-api"));
    expect(folders.sort()).toEqual(["__files", "mappings"]);
  });
});

describe("API descriptions from the internet", () => {
  async function server(documents: Record<string, string>) {
    const requests: string[] = [];
    const http = createServer((request, response) => {
      requests.push(request.url!);
      const text = documents[request.url!];
      response.statusCode = text === undefined ? 404 : 200;
      response.end(text);
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const close = () => new Promise<void>((resolve) => http.close(() => resolve()));
    onTestFinished(close);
    const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    return { base, requests, close };
  }
  const ROOT = 'openapi: 3.0.0\npaths: { /pets: { $ref: "parts/pets.yaml" } }\n';
  const PETS = "get: { responses: { 200: { description: ok } } }\n";
  const withSpec = (base: string) =>
    project(`assets:\n  pets: { use: openapi-mock, with: { spec: "${base}/api.yaml" } }\n`);

  it("AC-07.7: works offline after the installation, without its server", async () => {
    const { base, requests, close } = await server({ "/api.yaml": ROOT, "/parts/pets.yaml": PETS });
    const { box } = await withSpec(base);
    await box.ok("install");
    expect(requests).toEqual(["/api.yaml", "/parts/pets.yaml"]);
    expect((await box.read("lam.lock")).match(/url: /g)).toHaveLength(2);
    await box.ok("up");
    await box.ok("down");
    await close();
    await box.ok("up", "--offline");
    expect(requests).toHaveLength(2);
    const files = Object.entries(await box.snapshot());
    const main = files.find(([path]) => path.endsWith("openapi.json"))!;
    expect(main[1]).toMatch(/"\$ref": "ref-[0-9a-f]{12}\.json"/);
  });

  it("AC-07.12: accepts changed bytes only with lamctl update", async () => {
    const documents = { "/api.yaml": ROOT, "/parts/pets.yaml": PETS };
    const { base } = await server(documents);
    const { box } = await withSpec(base);
    await box.ok("install");
    const lock = await box.read("lam.lock");
    documents["/parts/pets.yaml"] = PETS.replace("ok", "fine");
    // The cached copy is still what the lock says.
    await box.ok("up");
    expect(await box.read("lam.lock")).toBe(lock);
    const { rm } = await import("node:fs/promises");
    await rm(join(box.dir, ".lam/cache/specs"), { recursive: true });
    const { code, stderr } = await box.lam(["up"]);
    expect(code).toBe(3);
    expect(stderr).toContain("LAM_E_DIGEST_MISMATCH");
    expect(stderr).toContain("lamctl update");
    const { stdout } = await box.ok("update", "pets", "--json");
    expect(JSON.parse(stdout)).toEqual({ updated: ["pets"], lockChanged: true, changes: [] });
    await box.ok("up");
    expect(await box.read("lam.lock")).not.toBe(lock);
    expect((await box.ok("update")).stdout).toContain("up to date");
  });

  it("does not let a mistake in one description stop other instances", async () => {
    const { box } = await project(
      `${YAML}  pets: { use: openapi-mock, with: { spec: ./gone.yaml } }\n`,
    );
    await box.ok("up", "payments-api");
    const { code, stderr } = await box.lam(["up"]);
    expect(code).not.toBe(0);
    expect(stderr).toContain("gone.yaml");
  });

  it.each([
    ['openapi: 3.0.0\npaths: { /a: { $ref: "../../outside.yaml" } }\n', "LAM_E_PATH_ESCAPE"],
    ['openapi: 3.0.0\npaths: { /a: { $ref: "file:///etc/passwd" } }\n', "LAM_E_SCHEMA_INVALID"],
    ["title: no description\n", "LAM_E_SCHEMA_INVALID"],
    ["a: [\n", "LAM_E_SCHEMA_INVALID"],
    ["openapi: 3.0.0\npaths: &a { /a: *a }\n", "*a stands inside &a"],
  ])("refuses the description %j", async (text, code) => {
    const { box } = await project(
      "assets:\n  pets: { use: openapi-mock, with: { spec: ./a.yaml } }\n",
    );
    await box.write("a.yaml", text);
    expect((await box.lam(["up"])).stderr).toContain(code);
  });
});
