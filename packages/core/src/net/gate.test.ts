import { createServer } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import { LamError } from "../errors/lam-error.js";
import { NetworkGate } from "./gate.js";
import { canConnect, endpointOf } from "./reachability.js";

const failed = () => Promise.reject(new LamError("LAM_E_FETCH_FAILED", "no luck"));

describe("AC-09.4: an unreachable network", () => {
  /** A gate whose tests of hosts give `answer`, and what was tested. */
  function gate(answer: boolean, offline = false) {
    const tested: string[] = [];
    const reachable = (host: string, port: number) => {
      tested.push(`${host}:${port}`);
      return Promise.resolve(answer);
    };
    return { tested, gate: new NetworkGate({ offline, reachable }) };
  }

  it("turns a failed download into a missing requirement", async () => {
    const { gate: network, tested } = gate(false);
    const attempt = network.request("pull the image redis:7", failed, "redis:7");
    await expect(attempt).rejects.toMatchObject({
      code: "LAM_E_OFFLINE_REQUIRED",
      message: "cannot pull the image redis:7: registry-1.docker.io cannot be reached",
      hint: "run lamctl pull while online",
    });
    await expect(network.request("again", failed, "redis:8")).rejects.toThrow("cannot be reached");
    expect(tested).toEqual(["registry-1.docker.io:443"]);
  });

  it("keeps the error when the host answers, and errors of another kind", async () => {
    const online = gate(true);
    await expect(online.gate.request("pull", failed, "redis:7")).rejects.toThrow("no luck");
    const { gate: network, tested } = gate(false);
    const other = () => Promise.reject(new LamError("LAM_E_DIGEST_MISMATCH", "changed"));
    await expect(network.request("pull", other, "redis:7")).rejects.toThrow("changed");
    expect(tested).toEqual([]);
  });

  it("cancels a download that never starts, and no other", async () => {
    let cancelled = false;
    const started = Date.now();
    const hang = gate(false).gate.request(
      "pull the image redis:7",
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            cancelled = true;
            reject(new Error("cancelled"));
          });
        }),
      "redis:7",
    );
    const slow = gate(false).gate.request(
      "pull",
      ({ progress }) => {
        progress();
        return new Promise((resolve) => setTimeout(() => resolve("done"), 2_500));
      },
      "redis:7",
    );
    await expect(hang).rejects.toMatchObject({ code: "LAM_E_OFFLINE_REQUIRED" });
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(cancelled).toBe(true);
    expect(await slow).toBe("done");
  });

  it("AC-09.10: tests nothing while offline, and nothing for a quick success", async () => {
    const offline = gate(true, true);
    await expect(offline.gate.request("pull", failed, "redis:7")).rejects.toThrow("while offline");
    const online = gate(true);
    expect(await online.gate.request("pull", () => Promise.resolve(1), "redis:7")).toBe(1);
    expect([...offline.tested, ...online.tested]).toEqual([]);
  });
});

it("finds the host behind a URL, an image or a proxy", () => {
  const at = (target: string, env = {}) => {
    const { host, port } = endpointOf(target, env);
    return `${host}:${port}`;
  };
  expect(at("postgres:16-alpine")).toBe("registry-1.docker.io:443");
  expect(at("docker.io/library/redis:7")).toBe("registry-1.docker.io:443");
  expect(at("wiremock/wiremock:3")).toBe("registry-1.docker.io:443");
  expect(at("quay.io/keycloak/keycloak:26")).toBe("quay.io:443");
  expect(at("localhost:5000/team/app:1")).toBe("localhost:5000");
  expect(at("http://example.com/api.json")).toBe("example.com:80");
  expect(at("https://example.com:8443/api.json")).toBe("example.com:8443");
  const env = { HTTPS_PROXY: "http://proxy.corp:3128", NO_PROXY: "localhost,.corp" };
  expect(at("postgres:16", env)).toBe("proxy.corp:3128");
  expect(at("registry.corp/app:1", env)).toBe("registry.corp:443");
  expect(at("localhost:5000/app:1", env)).toBe("localhost:5000");
  expect(at("http://example.com/api.json", env)).toBe("example.com:80");
});

it("connects without sending anything", async () => {
  let received = "";
  const server = createServer((socket) => socket.on("data", (data) => (received += String(data))));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  const { port } = server.address() as { port: number };
  expect(await canConnect("127.0.0.1", port)).toBe(true);
  expect(received).toBe("");
  server.close();
  expect(await canConnect("127.0.0.1", port)).toBe(false);
});
