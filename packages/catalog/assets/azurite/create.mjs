// Creates containers, queues and tables. Runs inside the Azurite container, which has Node.js.
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request } from "node:http";

const ACCOUNT = "devstoreaccount1";
// The key of the development account is the same everywhere and published by Microsoft.
const KEY =
  "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";
const VERSION = "2021-12-02";

const sign = (text) =>
  createHmac("sha256", Buffer.from(KEY, "base64")).update(text, "utf8").digest("base64");

function send(port, method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const options = { host: "127.0.0.1", port, method, path, headers, timeout: 10_000 };
    const call = request(options, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => resolve({ status: response.statusCode, text }));
    });
    call.on("error", reject);
    call.on("timeout", () => call.destroy(new Error("no answer")));
    call.end(body);
  });
}

/** Containers and queues are created by a PUT without a body. */
function put(port, name, query = "", signedQuery = "") {
  const date = new Date().toUTCString();
  const headers = `x-ms-date:${date}\nx-ms-version:${VERSION}\n`;
  const resource = `/${ACCOUNT}/${ACCOUNT}/${name}${signedQuery}`;
  const signature = sign(`PUT${"\n".repeat(12)}${headers}${resource}`);
  return send(port, "PUT", `/${ACCOUNT}/${name}${query}`, {
    "x-ms-date": date,
    "x-ms-version": VERSION,
    "content-length": 0,
    authorization: `SharedKey ${ACCOUNT}:${signature}`,
  });
}

function table(name) {
  const date = new Date().toUTCString();
  const body = JSON.stringify({ TableName: name });
  const signature = sign(`${date}\n/${ACCOUNT}/${ACCOUNT}/Tables`);
  const headers = {
    "x-ms-date": date,
    "x-ms-version": "2019-02-02",
    accept: "application/json;odata=nometadata",
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    authorization: `SharedKeyLite ${ACCOUNT}:${signature}`,
  };
  return send(10002, "POST", `/${ACCOUNT}/Tables`, headers, body);
}

/** @type {{ containers: string[], queues: string[], tables: string[] }} */
const names = JSON.parse(await readFile(new URL("./names.json", import.meta.url), "utf8"));
const steps = [
  ...names.containers.map((name) => [
    `container ${name}`,
    () => put(10000, name, "?restype=container", "\nrestype:container"),
  ]),
  ...names.queues.map((name) => [`queue ${name}`, () => put(10001, name)]),
  ...names.tables.map((name) => [`table ${name}`, () => table(name)]),
];
for (const [title, create] of steps) {
  const { status, text } = await create();
  // 409: it exists, which is fine whenever the asset starts again.
  if (![201, 204, 409].includes(status)) {
    throw new Error(`${title}: status ${status}\n${text}`);
  }
  console.log(`${title}: ${status}`);
}
