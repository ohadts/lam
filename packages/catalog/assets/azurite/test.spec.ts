import { TableClient } from "@azure/data-tables";
import { BlobServiceClient } from "@azure/storage-blob";
import { QueueClient } from "@azure/storage-queue";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

const blobOf = ({ outputs }: Started) =>
  BlobServiceClient.fromConnectionString(outputs.connectionString!)
    .getContainerClient("invoices")
    .getBlockBlobClient("2026/1.txt");
const queueOf = ({ outputs }: Started) => new QueueClient(outputs.connectionString!, "jobs");
const tableOf = ({ outputs }: Started) =>
  TableClient.fromConnectionString(outputs.connectionString!, "orders", {
    allowInsecureConnection: true,
  });

describeAsset(import.meta.url, {
  params: { containers: ["invoices", "logs"], queues: ["jobs"], tables: ["orders"] },
  async use(started) {
    await blobOf(started).upload("paid", 4);
    expect(String(await blobOf(started).downloadToBuffer())).toBe("paid");
  },
  checks: {
    async "AC-08.6: a blob goes into a container from the parameters and comes back"(started) {
      await blobOf(started).upload("paid", 4);
      expect(String(await blobOf(started).downloadToBuffer())).toBe("paid");
    },
    async "AC-08.13: queues and tables from the parameters can be used"(started) {
      const queue = queueOf(started);
      await queue.sendMessage("ship it");
      const { receivedMessageItems } = await queue.receiveMessages({ visibilityTimeout: 1 });
      expect(receivedMessageItems.map(({ messageText }) => messageText)).toEqual(["ship it"]);
      const table = tableOf(started);
      await table.createEntity({ partitionKey: "2026", rowKey: "1", total: 42 });
      expect(await table.getEntity("2026", "1")).toMatchObject({ total: 42 });
    },
    async "another container reaches it by the name of the instance"(started) {
      expect(started.internal.blobEndpoint).toBe("http://it-main:10000/devstoreaccount1");
      const script = `fetch("${started.internal.blobEndpoint}?comp=list").then((r) => console.log(r.headers.get("server")))`;
      expect(await started.exec(["node", "-e", script], { instance: "other" })).toMatch(
        /Azurite-Blob/,
      );
    },
  },
  others: { other: { use: "azurite" } },
  seed: { inapplicable: "containers, queues and tables come from the parameters" },
  data: {
    async persists(started) {
      expect(String(await blobOf(started).downloadToBuffer())).toBe("paid");
      expect(await tableOf(started).getEntity("2026", "1")).toMatchObject({ total: 42 });
    },
    async destroy(started) {
      await blobOf(started).delete();
      await tableOf(started).deleteEntity("2026", "1");
    },
  },
});
