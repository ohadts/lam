import { Client } from "minio";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

const clientOf = ({ outputs }: Started) =>
  new Client({
    endPoint: outputs.host!,
    port: Number(outputs.port),
    useSSL: false,
    accessKey: outputs.accessKey!,
    secretKey: outputs.secretKey!,
    region: outputs.region!,
  });

async function read(started: Started): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of await clientOf(started).getObject("invoices", "a/note.txt")) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  expect(Buffer.concat(chunks).toString()).toBe("kept");
}

describeAsset(import.meta.url, {
  params: { secretKey: 'p@ss "w:rd/$1', buckets: ["app", "invoices"] },
  async use(started) {
    const buckets = await clientOf(started).listBuckets();
    expect(buckets.map(({ name }) => name).sort()).toEqual(["app", "invoices"]);
    await clientOf(started).putObject("invoices", "a/note.txt", "kept");
    await read(started);
  },
  persists: read,
});
