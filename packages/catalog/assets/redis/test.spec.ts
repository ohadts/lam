import { Redis } from "ioredis";
import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";

async function withClient(url: string, use: (client: Redis) => Promise<void>): Promise<void> {
  const client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await client.connect();
    await use(client);
  } finally {
    client.disconnect();
  }
}

const read = ({ outputs }: Started) =>
  withClient(outputs.url!, async (client) => {
    expect(await client.get("note")).toBe("kept");
  });

describeAsset(import.meta.url, {
  params: { password: 'p@ss "w:rd', persistence: "aof" },
  // Without a line break at the end.
  files: { "seed.redis": 'SET seeded "from the seed"\r\nRPUSH list a b' },
  seed: {
    sources: { commands: "./seed.redis" },
    loaded: ({ outputs }) =>
      withClient(outputs.url!, async (client) => {
        expect(await client.get("seeded")).toBe("from the seed");
        expect(await client.lrange("list", 0, -1)).toEqual(["a", "b"]);
      }),
  },
  others: { open: { use: "redis" } },
  async use(started) {
    await withClient(started.outputs.url!, async (client) => {
      await client.set("note", "kept");
    });
    await read(started);
    // Without a password.
    const answer = await started.exec(["redis-cli", "ping"], { instance: "open" });
    expect(answer.trim()).toBe("PONG");
    // This client is strict about the user in the URL.
    for (const [instance, url] of [
      ["it", started.internal.url!],
      ["open", "redis://default:@127.0.0.1:6379"],
    ] as const) {
      const pong = await started.exec(["redis-cli", "-u", url, "ping"], { instance });
      expect(pong).toContain("PONG");
      expect(pong).not.toMatch(/WRONGPASS|NOAUTH/);
    }
  },
  data: {
    persists: read,
    destroy: ({ outputs }) =>
      withClient(outputs.url!, async (client) => {
        await client.flushall();
      }),
  },
});
