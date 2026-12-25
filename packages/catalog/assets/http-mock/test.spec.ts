import { expect } from "vitest";
import { describeAsset } from "../../src/conformance.test-support.js";
import { httpJson } from "../../src/http.test-support.js";

const FILES = {
  "lam/mocks/it/mappings/get-customer.json": JSON.stringify({
    request: { method: "GET", url: "/customers/1" },
    response: { status: 200, bodyFileName: "ann.json" },
  }),
  "lam/mocks/it/mappings/greet.json": JSON.stringify({
    request: { method: "GET", urlPath: "/greet" },
    response: { status: 200, body: '{"hello":"{{request.query.name}}"}' },
  }),
  "lam/mocks/it/__files/ann.json": '{"name":"Ann"}',
};

describeAsset(import.meta.url, {
  params: { globalResponseTemplating: true, latency: 300 },
  files: FILES,
  seed: { inapplicable: "its files are mounted from the project" },
  data: { inapplicable: "it only answers from the files of the project" },
  async use({ outputs }) {
    const known = await httpJson(`${outputs.baseUrl}/customers/1`);
    expect(known).toEqual({ status: 200, body: { name: "Ann" } });
  },
  checks: {
    "AC-07.13: an unmatched request gets 404 and appears in the journal": async ({ outputs }) => {
      await expect(httpJson(`${outputs.baseUrl}/customers/2`)).rejects.toThrow(/not matched/);
      const { body } = await httpJson(`${outputs.adminUrl}/requests/unmatched`);
      expect(body).toMatchObject({ requests: [{ url: "/customers/2" }] });
    },
    "AC-07.12: templating and latency follow the parameters": async ({ outputs }) => {
      const start = performance.now();
      const { body } = await httpJson(`${outputs.baseUrl}/greet?name=Bob`);
      expect(body).toEqual({ hello: "Bob" });
      expect(performance.now() - start).toBeGreaterThan(290);
    },
  },
});
