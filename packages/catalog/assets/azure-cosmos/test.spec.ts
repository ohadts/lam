import { CosmosClient } from "@azure/cosmos";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

const ordersOf = ({ outputs }: Started) =>
  new CosmosClient({
    endpoint: outputs.endpoint!,
    key: outputs.key!,
    connectionPolicy: { enableEndpointDiscovery: false },
  })
    .database("shop")
    .container("orders");

describeAsset(import.meta.url, {
  license: "azure-cosmos",
  params: {
    databases: [
      {
        name: "shop",
        containers: [{ name: "orders", partitionKey: "/customer" }, { name: "log" }],
      },
      { name: "empty" },
    ],
  },
  readyWithinMs: 180_000,
  async use(started) {
    const orders = ordersOf(started);
    await orders.items.create({ id: "1", customer: "ada", total: 42 });
    expect((await orders.item("1", "ada").read()).resource).toMatchObject({ total: 42 });
    const { resource } = await orders.read();
    expect(resource?.partitionKey?.paths).toEqual(["/customer"]);
  },
  checks: {
    async "AC-08.7: an item goes into a container from the parameters and can be read"(started) {
      const orders = ordersOf(started);
      await orders.items.create({ id: "7", customer: "bob", total: 7 });
      expect((await orders.item("7", "bob").read()).resource).toMatchObject({ total: 7 });
    },
  },
  seed: { inapplicable: "databases and containers come from the parameters" },
  data: {
    async persists(started) {
      const answer = await ordersOf(started).item("1", "ada").read();
      expect(answer.resource).toMatchObject({ total: 42 });
    },
    async destroy(started) {
      await ordersOf(started).item("1", "ada").delete();
    },
  },
});
