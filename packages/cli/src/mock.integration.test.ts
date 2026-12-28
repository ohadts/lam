import { randomBytes } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { type IncomingMessage, type RequestListener, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { expect, it, onTestFinished } from "vitest";
import { dockerProject } from "./docker-sandbox.test-support.js";
import type { Sandbox } from "./sandbox.test-support.js";

interface Answer {
  status: number;
  headers: IncomingMessage["headers"];
  bytes: Buffer;
  text: string;
}

interface Options {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

function send(url: string, { method, headers = {}, body }: Options = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const verb = method ?? (body === undefined ? "GET" : "POST");
    const call = request(url, { method: verb, headers, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        const bytes = Buffer.concat(chunks);
        const { statusCode: status = 0, headers } = response;
        resolve({ status, headers, bytes, text: bytes.toString("utf8") });
      });
    });
    call.on("error", reject);
    call.end(body);
  });
}

/** An API on this machine that containers can reach. */
async function api(listener: RequestListener) {
  let count = 0;
  const server = createServer((incoming, response) => {
    count++;
    // Read everything first, as real servers do.
    incoming.resume();
    incoming.on("end", () => listener(incoming, response));
  });
  // Docker Desktop connects to loopback, Linux to the address of the bridge.
  const host = process.platform === "linux" ? "0.0.0.0" : "127.0.0.1";
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const close = (): Promise<void> => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(() => resolve()));
  };
  onTestFinished(close);
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { url, close, requests: () => count };
}

const json = async <Result>(box: Sandbox, ...args: string[]): Promise<Result> =>
  JSON.parse((await box.ok(...args, "--json")).stdout) as Result;

const record = async (box: Sandbox, target: string): Promise<string> =>
  (await json<{ baseUrl: string }>(box, "mock", "record", "payments-api", "--target", target))
    .baseUrl;

/** Everything in the project folder, except images of containers. */
async function projectText(box: Sandbox): Promise<string> {
  return Object.entries(await box.snapshot())
    .flat()
    .join("\n");
}

const MOCK = "assets:\n  payments-api: { use: http-mock }\n";

describeDocker("HTTP mocks", () => {
  it("AC-07.2, AC-07.9: records once, then replays without the API, also from a fresh start", async () => {
    const upstream = await api((incoming, response) => {
      const count = upstream.requests();
      response.setHeader("Content-Type", "application/json");
      if (incoming.method === "POST") response.statusCode = 201;
      response.end(`{ "path": "${incoming.url}",  "n": ${count}.50 }`);
    });
    const box = await dockerProject(MOCK);
    const base = await record(box, upstream.url);
    const calls: [string, Options][] = [
      ["/v1/customers?page=2", {}],
      ["/v1/charges", { body: '{"amount":5}', headers: { "Content-Type": "application/json" } }],
      ["/v1/charges/1", { method: "DELETE" }],
    ];
    const answers = async (address: string) => {
      const all: unknown[] = [];
      for (const [path, options] of calls) {
        const { status, text } = await send(address + path, options);
        all.push([status, text]);
      }
      return all;
    };
    const live = await answers(base);
    expect(upstream.requests()).toBe(3);
    const { stdout } = await box.ok("mock", "replay", "payments-api");
    expect(stdout).toContain("Saved 3 answers in lam/mocks/payments-api");
    // Nothing falls back to the API while it still runs, nor later.
    expect(await answers(base)).toEqual(live);
    expect((await send(`${base}/v1/unknown`)).status).toBe(404);
    expect(upstream.requests()).toBe(3);
    await upstream.close();

    await box.ok("down", "--volumes", "--yes");
    await rm(join(box.dir, ".lam"), { recursive: true });
    await box.ok("up", "--offline");
    const { stdout: url } = await box.ok("outputs", "payments-api", "baseUrl");
    expect(await answers(url.trim())).toEqual(live);
    expect((await send(`${url.trim()}/v1/unknown`)).status).toBe(404);
  });

  it("AC-07.14: secrets may differ on replay, but must be there; the rest must not change", async () => {
    const upstream = await api((incoming, response) => {
      response.setHeader("Content-Type", "application/json");
      response.end(
        `{"access_token":"answer-secret-9","tenant":"${String(incoming.headers["x-tenant"])}"}`,
      );
    });
    const box = await dockerProject(
      "mockRecord: { captureHeaders: [X-Tenant] }\n" +
        "assets:\n  payments-api: { use: http-mock, with: { globalResponseTemplating: true } }\n",
    );
    const base = await record(box, upstream.url);
    const login = (change: Options = {}, path = "/login?api_key=query-secret-9&v=2") =>
      send(base + path, {
        body: '{"user":"ann","password":"body-secret-9"}',
        ...change,
        headers: {
          Authorization: "Bearer header-secret-9",
          "X-Tenant": "north",
          "Content-Type": "application/json",
          ...change.headers,
        },
      });
    expect((await login()).text).toContain("answer-secret-9");
    await box.ok("mock", "replay", "payments-api");
    expect(await projectText(box)).not.toContain("secret-9");

    const same = await login();
    expect(same.status).toBe(200);
    expect(same.text).toBe('{"access_token":"__LAM_REDACTED__","tenant":"north"}');
    const other = { headers: { Authorization: "Bearer another-1" } };
    expect((await login(other)).status).toBe(200);
    expect((await login({}, "/login?api_key=another&v=2")).status).toBe(200);
    expect((await login({ body: '{"user":"ann","password":"another"}' })).status).toBe(200);

    expect((await login({ headers: { "X-Tenant": "south" } })).status).toBe(404);
    expect((await login({}, "/login?v=2")).status).toBe(404);
    expect((await login({}, "/login?api_key=another&v=3")).status).toBe(404);
    expect((await login({ body: '{"user":"ann"}' })).status).toBe(404);
    expect((await login({ body: '{"user":"bob","password":"x"}' })).status).toBe(404);
    const missing = await send(`${base}/login?api_key=x&v=2`, {
      body: '{"user":"ann","password":"x"}',
      headers: { "X-Tenant": "north", "Content-Type": "application/json" },
    });
    expect(missing.status).toBe(404);
  });

  it("AC-07.15: large text and pictures stay in memory until they are saved by lamctl", async () => {
    const text = `first {{request.url}}\n${"long line\n".repeat(40_000)}`;
    const picture = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]), randomBytes(300_000)]);
    const upstream = await api(({ url }, response) => {
      const kind = { "/text": "text/plain", "/picture": "image/png" }[url!];
      response.setHeader("Content-Type", kind ?? "application/zip");
      response.end({ "/text": text, "/picture": picture }[url!] ?? "PK\0raw-archive-secret");
    });
    const box = await dockerProject(
      "assets:\n  payments-api: { use: http-mock, with: { globalResponseTemplating: true } }\n",
    );
    const folder = join(box.dir, "lam/mocks/payments-api");
    const files = () => readdir(folder, { recursive: true });
    const base = await record(box, upstream.url);
    await send(`${base}/text`);
    await send(`${base}/picture`);
    // The mounts are read-only and WireMock is told not to save anything.
    expect((await files()).sort()).toEqual(["__files", "mappings"]);
    await box.ok("mock", "replay", "payments-api");
    const saved = (await files()).sort();
    expect(saved).toHaveLength(6);
    expect((await send(`${base}/text`)).text).toBe(text);
    expect((await send(`${base}/picture`)).bytes.equals(picture)).toBe(true);

    await record(box, upstream.url);
    await send(`${base}/archive.zip`);
    const { code, stderr } = await box.lam(["mock", "replay", "payments-api"]);
    expect(code, stderr).toBe(3);
    expect((await files()).sort()).toEqual(saved);
    // Neither the proxy nor the raw stub is left.
    expect((await send(`${base}/archive.zip`)).status).toBe(404);
    const { text: stubs } = await send(`${base}/__admin/mappings`);
    expect(stubs).not.toContain("proxyBaseUrl");
    expect(stubs).not.toContain("archive");
    expect((await send(`${base}/picture`)).bytes.equals(picture)).toBe(true);
    expect(await projectText(box)).not.toContain("raw-archive-secret");
  });

  it("AC-07.1, AC-07.5, AC-07.13: answers from files, and explains what did not match", async () => {
    const box = await dockerProject(MOCK);
    const stub = {
      name: "create a charge",
      request: {
        method: "POST",
        urlPath: "/v1/charges",
        queryParameters: { currency: { equalTo: "EUR" } },
        headers: { "X-Api-Key": { matches: ".+" } },
        bodyPatterns: [{ equalToJson: { amount: 5, card: { type: "visa" } } }],
      },
      response: { status: 201, jsonBody: { id: "ch_1" } },
    };
    await box.write("lam/mocks/payments-api/mappings/charge.json", JSON.stringify(stub));
    await box.ok("up");
    const base = (await box.ok("outputs", "payments-api", "baseUrl")).stdout.trim();
    const charge = (currency: string, body: string) =>
      send(`${base}/v1/charges?currency=${currency}`, {
        body,
        headers: { "X-Api-Key": "raw-secret-7", "Content-Type": "application/json" },
      });
    const good = await charge("EUR", '{"amount":5,"card":{"type":"visa"}}');
    expect(good).toMatchObject({ status: 201, text: '{"id":"ch_1"}' });
    expect((await charge("USD", '{"amount":7,"card":{"type":"visa"}}')).status).toBe(404);

    interface Requests {
      requests: { url: string; matched: boolean; stub: string | null; nearest: unknown }[];
    }
    const args = ["mock", "requests", "payments-api"];
    const all = await json<Requests>(box, ...args);
    expect(all.requests).toMatchObject([
      { matched: false, stub: null },
      { matched: true, stub: "create a charge", nearest: null },
    ]);
    const { requests } = await json<Requests>(box, ...args, "--unmatched");
    expect(requests).toMatchObject([
      {
        method: "POST",
        url: "/v1/charges?currency=USD",
        nearest: {
          stub: "create a charge",
          differences: [
            { field: "query.currency", expected: "EUR", actual: "USD" },
            { field: "body.$.amount", expected: "5", actual: "7" },
          ],
        },
      },
    ]);
    const { stdout } = await box.ok(...args, "--unmatched");
    expect(stdout).toContain("query.currency: expected EUR, got USD");
    expect(JSON.stringify(all)).not.toContain("raw-secret-7");

    // Older requests are left out, by the clock of the container.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await send(`${base}/new`);
    const latest = await json<Requests>(box, ...args, "--unmatched", "--since", "2s");
    expect(latest.requests.map(({ url }) => url)).toEqual(["/new"]);

    // Edited files are read without a restart.
    stub.response.jsonBody.id = "ch_2";
    await box.write("lam/mocks/payments-api/mappings/charge.json", JSON.stringify(stub));
    await box.ok("mock", "replay", "payments-api");
    expect((await charge("EUR", '{"amount":5,"card":{"type":"visa"}}')).text).toContain("ch_2");
  });

  it("AC-07.12: with strict off, unknown requests get an empty answer", async () => {
    const box = await dockerProject(
      "assets:\n  payments-api: { use: http-mock, with: { strict: false } }\n",
    );
    await box.ok("up");
    const base = (await box.ok("outputs", "payments-api", "baseUrl")).stdout.trim();
    expect(await send(`${base}/anything`)).toMatchObject({ status: 200, text: "" });
    const { stdout } = await box.ok("mock", "requests", "payments-api", "--unmatched");
    expect(stdout).toContain("/anything");
  });

  it("AC-07.6, AC-07.12: a description from a URL answers offline, checked and with new data", async () => {
    const documents: Record<string, string> = {
      "/petstore.yaml": `openapi: 3.0.3
info: { title: Petstore, version: 1.0.0 }
paths:
  /pets:
    get:
      parameters: [{ name: limit, in: query, schema: { type: integer } }]
      responses:
        "200":
          description: All pets
          content:
            application/json:
              schema: { type: array, minItems: 1, items: { $ref: "schemas/pet.yaml" } }
`,
      "/schemas/pet.yaml": `type: object
required: [id, name, owner]
properties:
  id: { type: integer }
  name: { type: string }
  owner: { $ref: "people/owner.yaml#/Owner" }
`,
      "/schemas/people/owner.yaml":
        "Owner: { type: object, required: [email], properties: { email: { type: string, format: email } } }\n",
    };
    const upstream = await api(({ url }, response) => response.end(documents[url!]));
    const instance = (options: string) =>
      `{ use: openapi-mock, with: { spec: "${upstream.url}/petstore.yaml"${options} } }`;
    const box = await dockerProject(
      `assets:\n  pets: ${instance("")}\n  loose: ${instance(", dynamic: true, validateRequests: false")}\n`,
    );
    await box.ok("install");
    await upstream.close();
    await box.ok("up");
    await box.ok("down");
    await box.ok("up", "--offline");
    const urlOf = async (name: string) => (await box.ok("outputs", name, "baseUrl")).stdout.trim();
    const pets = `${await urlOf("pets")}/pets`;
    const { status, text } = await send(pets);
    expect(status).toBe(200);
    const pet = {
      id: expect.any(Number) as number,
      name: expect.any(String) as string,
      owner: { email: expect.stringContaining("@") as string },
    };
    expect((JSON.parse(text) as unknown[])[0]).toMatchObject(pet);
    expect((await send(`${pets}?limit=many`)).status).toBe(422);

    const loose = `${await urlOf("loose")}/pets?limit=many`;
    const answers = await Promise.all([1, 2, 3].map(() => send(loose)));
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect((JSON.parse(answer.text) as unknown[])[0]).toMatchObject(pet);
    }
    expect(new Set(answers.map((answer) => answer.text)).size).toBeGreaterThan(1);
  });
});
