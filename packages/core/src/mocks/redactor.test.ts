import { describe, expect, it } from "vitest";
import { editJson } from "./json-text.js";
import { REDACTED, Redactor } from "./redactor.js";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N";

describe("editJson", () => {
  it("keeps every byte it does not replace", () => {
    const text = '{ "a" : 1.0, "b":[1e3 , {"c":"x\\u00e9\\"}"}],\n"a":12345678901234567890 }';
    expect(editJson(text, () => undefined)).toBe(text);
    const edited = editJson(text, ({ path }) => (path.join(".") === "b.1.c" ? '"y"' : undefined));
    expect(edited).toBe(text.replace('"x\\u00e9\\"}"', '"y"'));
  });

  it("replaces whole objects and lists", () => {
    const edit = (text: string) =>
      editJson(text, ({ path }) => (path[0] === "x" ? "null" : undefined));
    expect(edit('{"x":{"y":[1,2]},"z":[]}')).toBe('{"x":null,"z":[]}');
    expect(edit('{"x":[],"z":{}}')).toBe('{"x":null,"z":{}}');
  });
});

describe("Redactor", () => {
  const redactor = () => new Redactor(["x-tenant", "^iban$"]);

  it.each([
    ["Authorization", true],
    ["X-Api-Key", true],
    ["apiKey", true],
    ["access_token", true],
    ["accessToken", true],
    ["client_secret", true],
    ["password", true],
    ["Set-Cookie", true],
    ["session_id", true],
    ["X-Tenant-Id", true],
    ["IBAN", true],
    ["max_tokens", false],
    ["total_tokens", false],
    ["token_type", false],
    ["author", false],
    ["secretary", false],
    ["key", false],
    ["amount", false],
  ])("AC-07.10: knows whether %s is secret", (name, expected) => {
    expect(redactor().isSensitive(name)).toBe(expected);
  });

  it("AC-07.10: hides fields, nested text and copies, and keeps the types", () => {
    const text = JSON.stringify({
      user: "ann",
      password: "hunter2hunter2",
      pin: 1234,
      session_key: true,
      credentials: { a: "alpha-secret", b: ["beta-secret"] },
      note: "her password is hunter2hunter2",
      nested: JSON.stringify({ token: "nested-token-value" }),
      list: [{ name: "api_key", value: "pair-secret" }],
      amount: 5.5,
    });
    const cleaned = redactor().json(text);
    expect(cleaned).not.toMatch(/hunter2|alpha|beta|nested-token|pair-secret|1234/);
    expect(JSON.parse(cleaned)).toMatchObject({
      user: "ann",
      password: REDACTED,
      pin: 0,
      session_key: false,
      credentials: { a: REDACTED, b: [REDACTED] },
      amount: 5.5,
    });
  });

  it.each([
    `Bearer abcdef123456`,
    `Basic ${Buffer.from("ann:geheim99").toString("base64")}`,
    `see ${JWT}`,
    "https://ann:geheim99@example.com/x",
    "password=geheim99&x=1",
    '{"password": "geheim99"',
    "api_key: geheim99",
  ])("AC-07.10: hides credentials in the text %s", (text) => {
    const cleaned = redactor().text(text);
    expect(cleaned).toContain(REDACTED);
    expect(cleaned).not.toMatch(/geheim99|abcdef123456|dozjg/);
  });

  it.each(["Basic access is included", "the bearer market", "a: b", "tokens used: 5"])(
    "leaves the text %s alone",
    (text) => {
      expect(redactor().text(text)).toBe(text);
    },
  );

  it("AC-07.10: finds the password of a Basic header elsewhere", () => {
    const all = redactor();
    all.named("Authorization", `Basic ${Buffer.from("ann:geheim99").toString("base64")}`);
    expect(all.text("welcome geheim99")).toBe(`welcome ${REDACTED}`);
  });

  it("AC-07.10: hides query parameters and form fields", () => {
    expect(redactor().url("/v1/x?key=abc123&page=2&access_token=a%20b")).toBe(
      `/v1/x?key=${REDACTED}&page=2&access_token=${REDACTED}`,
    );
    expect(redactor().form("user=ann&password=p%40ss")).toBe(`user=ann&password=${REDACTED}`);
  });

  it.each([
    ["{broken", "application/json"],
    ["<a><password>x</password></a>", "application/xml"],
    ["name,password\nann,x", "text/csv"],
    ["password: x", "application/yaml"],
    ["whatever", "application/zip"],
  ])("AC-07.10: refuses %s as %s", (text, type) => {
    expect(() => redactor().body(text, type)).toThrow(
      expect.objectContaining({ code: "LAM_E_RECORDING_UNSAFE" }),
    );
  });

  it("AC-07.10: handles each line of a stream", () => {
    const text = 'data: {"token":"stream-secret","n":1.0}\n\ndata: [DONE]\n';
    expect(redactor().body(text, "text/event-stream")).toBe(
      `data: {"token":"${REDACTED}","n":1.0}\n\ndata: [DONE]\n`,
    );
  });
});
