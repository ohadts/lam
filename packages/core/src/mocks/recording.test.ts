import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { publishFixtures } from "./fixtures.js";
import { type Fixture, sanitizeRecording } from "./recording.js";
import { REDACTED } from "./redactor.js";

const RULES = { stripHeaders: ["X-Edge"], redact: ["iban"], captureHeaders: ["X-Tenant"] };

type Json = Record<string, unknown>;

const stub = (request: Json, response: Json): Json => ({
  id: "raw",
  uuid: "raw",
  name: "raw",
  request: { method: "GET", url: "/customers/1", ...request },
  response: { status: 200, ...response },
});

const POST = stub(
  {
    method: "POST",
    url: undefined,
    urlPath: "/login",
    queryParameters: {
      api_key: { hasExactly: [{ equalTo: "query-secret-1" }] },
      v: { hasExactly: [{ equalTo: "2" }] },
    },
    headers: {
      Authorization: { equalTo: "Bearer header-secret-1" },
      "X-Tenant": { equalTo: "north" },
      "Content-Type": { equalTo: "application/json" },
    },
    bodyPatterns: [
      {
        equalToJson: '{"user":"ann","password":"body-secret-1"}',
        ignoreArrayOrder: true,
        ignoreExtraElements: true,
      },
    ],
  },
  {
    headers: {
      "Content-Type": "application/json",
      Date: "Fri, 25 Dec 2026 10:00:00 GMT",
      "Set-Cookie": "sid=cookie-secret-1; HttpOnly",
      "X-Request-Id": "42",
      "X-Edge": "fra",
      "Cache-Control": "no-store",
    },
    body: '{"access_token":"answer-secret-1","price":1.10,"iban":"DE123456","echo":"body-secret-1"}',
  },
);

const everything = (fixtures: readonly Fixture[]): string =>
  fixtures
    .map(({ mapping, body }) => mapping + (body?.content.toString("latin1") ?? ""))
    .join("\n");

const only = (raw: Json): Json => {
  const { fixtures } = sanitizeRecording([raw], RULES);
  expect(fixtures).toHaveLength(1);
  return JSON.parse(fixtures[0]!.mapping) as Json;
};

describe("sanitizeRecording", () => {
  it("AC-07.3: saves no Authorization value and no Date header", () => {
    const text = everything(sanitizeRecording([POST], RULES).fixtures);
    expect(text).not.toContain("header-secret");
    expect(text).not.toMatch(/"Date"|X-Request-Id|X-Edge|Set-Cookie/);
    expect(text).toContain("Cache-Control");
  });

  it("AC-07.10: replaces secrets in headers, query and bodies, also custom ones", () => {
    const text = everything(sanitizeRecording([POST], RULES).fixtures);
    expect(text).not.toMatch(/-secret-1|DE123456/);
    const { request, response } = only(POST);
    expect(request).toEqual({
      method: "POST",
      urlPath: "/login",
      queryParameters: { api_key: { matches: "(?s).*" }, v: { equalTo: "2" } },
      headers: { Authorization: { matches: "(?s).*" }, "X-Tenant": { equalTo: "north" } },
      bodyPatterns: [
        {
          equalToJson: '{"user":"ann","password":"${json-unit.ignore}"}',
          ignoreArrayOrder: false,
          ignoreExtraElements: false,
        },
      ],
    });
    expect(response).toMatchObject({
      body: `{"access_token":"${REDACTED}","price":1.10,"iban":"${REDACTED}","echo":"${REDACTED}"}`,
    });
  });

  it("AC-07.10: also cleans bodies that get their own file", () => {
    const body = JSON.stringify({ token: "long-secret-1", text: "x".repeat(5000) });
    const { fixtures } = sanitizeRecording(
      [stub({}, { headers: { "Content-Type": "application/json" }, body })],
      RULES,
    );
    expect(fixtures[0]!.body!.file).toMatch(/^get-customers-1-[0-9a-f]{12}\.json$/);
    expect(everything(fixtures)).not.toContain("long-secret-1");
    expect(JSON.parse(fixtures[0]!.mapping)).toMatchObject({
      response: {
        bodyFileName: fixtures[0]!.body!.file,
        transformerParameters: { disableBodyFileTemplating: true },
      },
    });
  });

  it("AC-07.10: finds a secret of one request in the answer to an earlier one", () => {
    const early = stub(
      { url: "/echo" },
      { body: "hello body-secret-1", headers: { "Content-Type": "text/plain" } },
    );
    expect(everything(sanitizeRecording([POST, early], RULES).fixtures)).not.toContain("secret-1");
  });

  it("AC-07.10: turns a form with a password into field matchers", () => {
    const { request } = only(
      stub(
        {
          method: "POST",
          headers: { "Content-Type": { equalTo: "application/x-www-form-urlencoded" } },
          bodyPatterns: [{ equalTo: "user=ann&password=form-secret" }],
        },
        {},
      ),
    );
    expect(request).toEqual({
      method: "POST",
      url: "/customers/1",
      formParameters: { password: { matches: "(?s).*" }, user: { equalTo: "ann" } },
    });
  });

  it.each<[string, Json]>([
    ["a binary request", stub({ bodyPatterns: [{ binaryEqualTo: "AAEC" }] }, {})],
    ["an upload", stub({ bodyPatterns: [{ anything: "anything" }] }, {})],
    [
      "an archive",
      stub({}, { base64Body: "UEsDBAD/", headers: { "Content-Type": "application/zip" } }),
    ],
    ["a secret in the path", stub({ url: "/reset/token=abcdef99" }, {})],
    [
      "markup with a password",
      stub(
        {},
        { body: "<x><password>raw-secret</password></x>", headers: { "Content-Type": "text/xml" } },
      ),
    ],
    [
      "another character set",
      stub(
        {},
        { body: "caf\u00e9", headers: { "Content-Type": "text/plain; charset=iso-8859-1" } },
      ),
    ],
    ["an unknown matcher", stub({ clientIp: { equalTo: "1" } }, {})],
  ])("AC-07.10: refuses %s without naming the secret", (_, raw) => {
    let error: unknown;
    try {
      sanitizeRecording([raw], RULES);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toMatchObject({ code: "LAM_E_RECORDING_UNSAFE", exitCode: 3 });
    expect(String(error)).not.toMatch(/raw-secret|abcdef99/);
  });

  it("AC-07.4: the result does not depend on the time, identifiers or header order", () => {
    const { request, response } = POST as { request: Json; response: { headers: Json } };
    const again = {
      ...POST,
      id: "other",
      request: {
        ...request,
        headers: Object.fromEntries(Object.entries(request.headers as Json).reverse()),
      },
      response: {
        ...response,
        headers: {
          ...Object.fromEntries(Object.entries(response.headers).reverse()),
          Date: "later",
          "X-Request-Id": "43",
        },
      },
    };
    expect(sanitizeRecording([again], RULES)).toEqual(sanitizeRecording([POST], RULES));
  });

  it("AC-07.14: keeps the newest answer when only secrets told requests apart, and says so", () => {
    const login = (key: string, body: string) =>
      stub(
        { headers: { "X-Api-Key": { equalTo: key } } },
        { body, headers: { "Content-Type": "text/plain" } },
      );
    const { fixtures, warnings } = sanitizeRecording(
      [login("second-key-1", "new"), login("first-key-11", "old")],
      RULES,
    );
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]!.mapping).toContain('"body": "new"');
    expect(warnings).toEqual([expect.stringMatching(/requests 1 and 2 .*GET \/customers\/1/)]);
  });

  it("more specific stubs go first", () => {
    const plain = only(stub({}, {}));
    const specific = only(stub({ headers: { "X-Api-Key": { equalTo: "k-12345678" } } }, {}));
    expect(specific.priority).toBeLessThan(plain.priority as number);
    expect(specific.priority).toBeGreaterThan(5);
  });
});

describe("publishFixtures", () => {
  async function folder(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "lam-fixtures-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    return dir;
  }
  const big = (type: string, body: string) =>
    sanitizeRecording([stub({}, { headers: { "Content-Type": type }, body })], RULES).fixtures;

  it("AC-07.4: writes the same bytes again without touching a file", async () => {
    const dir = await folder();
    const { fixtures } = sanitizeRecording([POST], RULES);
    expect(await publishFixtures(dir, fixtures)).toEqual([`mappings/${fixtures[0]!.name}.json`]);
    const [file] = await readdir(join(dir, "mappings"));
    const before = await readFile(join(dir, "mappings", file!), "utf8");
    expect(await publishFixtures(dir, sanitizeRecording([POST], RULES).fixtures)).toEqual([]);
    expect(await readFile(join(dir, "mappings", file!), "utf8")).toBe(before);
  });

  it("removes a body file its stub no longer uses, and nothing else", async () => {
    const dir = await folder();
    await publishFixtures(dir, big("application/json", JSON.stringify(["x".repeat(3000)])));
    await writeFile(join(dir, "__files", "mine.json"), "{}");
    await publishFixtures(dir, big("text/plain", "y".repeat(3000)));
    const files = await readdir(join(dir, "__files"));
    expect(files.map((name) => name.replace(/^.*\./, "")).sort()).toEqual(["json", "txt"]);
    expect(files).toContain("mine.json");
  });

  it("AC-07.15: puts everything back when a file cannot be written", async () => {
    const dir = await folder();
    const fixtures = big("text/plain", "y".repeat(3000));
    // A folder in the place of the mapping.
    await mkdir(join(dir, "mappings", `${fixtures[0]!.name}.json`, "sub"), { recursive: true });
    await expect(publishFixtures(dir, fixtures)).rejects.toThrow();
    expect(await readdir(join(dir, "__files"))).toEqual([]);
  });
});
