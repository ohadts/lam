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

async function contentOf(started: Started, bucket: string, name: string): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of await clientOf(started).getObject(bucket, name)) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString();
}

async function read(started: Started): Promise<void> {
  expect(await contentOf(started, "invoices", "a/note.txt")).toBe("kept");
}

describeAsset(import.meta.url, {
  params: { secretKey: 'p@ss "w:rd/$1', buckets: ["app", "invoices"] },
  files: { "seed/2026/first.txt": "from the seed" },
  seed: {
    sources: { files: "./seed" },
    async loaded(started) {
      expect(await contentOf(started, "app", "2026/first.txt")).toBe("from the seed");
    },
  },
  async use(started) {
    const buckets = await clientOf(started).listBuckets();
    expect(buckets.map(({ name }) => name).sort()).toEqual(["app", "invoices"]);
    await clientOf(started).putObject("invoices", "a/note.txt", "kept");
    await read(started);
  },
  data: {
    persists: read,
    destroy: (started) => clientOf(started).removeObject("invoices", "a/note.txt"),
  },
});
