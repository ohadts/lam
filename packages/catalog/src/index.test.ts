import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { type AssetManifest, type ReleaseIndex, loadAssetManifest } from "@lam/core";
import { describe, expect, it } from "vitest";
import { checkImages, imagesOf } from "../scripts/images.js";
import { currentIndex } from "../scripts/releases.js";
import springLibraries from "../spring-properties.json" with { type: "json" };
import { BUILTIN_ASSETS, RELEASE_INDEX, catalogDir } from "./index.js";

const load = async (name: string): Promise<AssetManifest> =>
  (await loadAssetManifest(join(catalogDir(), name, "asset.lam.yaml"))).model!;

it("AC-05.1: has the core, mock and Azure assets, each with a conformance test", async () => {
  expect([...BUILTIN_ASSETS].sort()).toEqual(
    "azure-cosmos azure-event-hubs azure-service-bus azurite http-mock kafka keycloak mailpit minio mongo mysql openapi-mock postgres rabbitmq redis".split(
      " ",
    ),
  );
  expect((await readdir(catalogDir())).sort()).toEqual([...BUILTIN_ASSETS].sort());
  for (const name of BUILTIN_ASSETS) {
    expect(await readdir(join(catalogDir(), name))).toContain("test.spec.ts");
  }
});

describe.each(BUILTIN_ASSETS)("README of %s", (name) => {
  /** Text of each section by its heading. */
  async function sections(): Promise<Map<string, string>> {
    const text = await readFile(join(catalogDir(), name, "README.md"), "utf8");
    const parts = text.replaceAll("\r\n", "\n").split(/^## /m).slice(1);
    return new Map(
      parts.map((part): [string, string] => {
        const end = part.indexOf("\n");
        return [part.slice(0, end).trim(), part.slice(end).trim()];
      }),
    );
  }

  it("AC-05.7: has every section, and names what the manifest declares", async () => {
    const found = await sections();
    const { spec } = await load(name);
    const { common = {}, spring = {} } = spec.env;
    const expected: Record<string, string[]> = {
      Parameters: Object.keys(spec.parameters),
      Outputs: Object.keys(spec.outputs),
      "Env vars": ["dotenv", "Spring", ...Object.keys(common), ...Object.keys(spring)],
      Seed: Object.keys(spec.data.seed?.accepts ?? {}),
      Snapshot: [],
      Gotchas: [],
      "Upstream licence": [],
    };
    for (const [title, words] of Object.entries(expected)) {
      expect(found.get(title), title).toMatch(/\w/);
      for (const word of words) expect(found.get(title), title).toContain(word);
    }
    // The other direction: nothing that does not exist.
    const listed = [...found.get("Parameters")!.matchAll(/^\| `(\w+)`/gm)].map(([, key]) => key);
    expect(listed).toEqual(Object.keys(spec.parameters));
  });

  it("AC-05.16: says which telemetry and update checks remain", async () => {
    expect((await sections()).get("Gotchas")).toMatch(
      /^- Telemetry and update checks: (.* has none|none remain)\b/m,
    );
  });
});

describe.each(BUILTIN_ASSETS)("AC-05.13: %s", (name) => {
  it("pins its images and says which versions share data", async () => {
    const manifest = await load(name);
    const { services, data, platforms } = manifest.spec;
    // Upstream does not publish Prism and SQL Server for ARM.
    const arm = ["openapi-mock", "azure-service-bus"].includes(name) ? [] : ["linux/arm64"];
    expect(platforms).toEqual(["linux/amd64", ...arm]);
    for (const image of imagesOf(manifest)) expect(image).toMatch(/:[^:/]*\d[^:/]*$/);
    const keepsData = Object.values(services).some(({ volumes }) => volumes.length > 0);
    expect(data.compatibility !== undefined).toBe(keepsData);
  });

  it("uses property names that Spring has", async () => {
    const known = springLibraries.flatMap(({ properties }) => properties);
    const { spring = {} } = (await load(name)).spec.env;
    expect(Object.keys(spring).length).toBeGreaterThan(0);
    // Spring has nothing for the address of another API, so mocks use a prefix of lamctl.
    const names = Object.keys(spring).filter((key) => !key.startsWith("lam.mocks."));
    expect(known).toEqual(expect.arrayContaining(names));
  });
});

describe("AC-05.8: image check", () => {
  const manifestWith = async (platforms: string[]): Promise<AssetManifest> => {
    const manifest = await load("postgres");
    return { ...manifest, spec: { ...manifest.spec, platforms } };
  };
  const offering = (...platforms: string[]) =>
    Promise.resolve(Object.fromEntries(platforms.map((platform) => [platform, "sha256:0"])));

  it("covers every version an asset offers", async () => {
    expect(imagesOf(await load("postgres"))).toEqual(
      ["14", "15", "16", "17"].map((version) => `postgres:${version}-alpine`),
    );
  });

  it("accepts images for both platforms, and exceptions the manifest declares", async () => {
    const both = await checkImages([await manifestWith(["linux/amd64", "linux/arm64"])], () =>
      offering("linux/amd64", "linux/arm64", "linux/s390x"),
    );
    expect(both.map(({ problem }) => problem)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const single = await checkImages([await manifestWith(["linux/amd64"])], () =>
      offering("linux/amd64"),
    );
    expect(single[0]).toMatchObject({ platforms: ["linux/amd64"] });
    expect(single[0]).not.toHaveProperty("problem");
  });

  it("accepts a platform that only some images of an asset lack, but not one that all have", async () => {
    const manifest = await manifestWith(["linux/amd64"]);
    const mixed = await checkImages([manifest], (image) =>
      image.includes("14") ? offering("linux/amd64") : offering("linux/amd64", "linux/arm64"),
    );
    expect(mixed.filter(({ problem }) => problem !== undefined)).toEqual([]);
    const all = await checkImages([manifest], () => offering("linux/amd64", "linux/arm64"));
    expect(all[0]!.problem).toContain("linux/arm64");
  });

  it("reports what is missing", async () => {
    const [report] = await checkImages([await manifestWith(["linux/amd64", "linux/arm64"])], () =>
      offering("linux/amd64"),
    );
    expect(report!.problem).toContain("linux/arm64");
    const [unknown] = await checkImages([await manifestWith(["linux/amd64"])], () =>
      Promise.reject(new Error("no such tag")),
    );
    expect(unknown).toMatchObject({ platforms: undefined, problem: "no such tag" });
  });
});

describe("AC-05.17: release index", () => {
  it("is up to date: otherwise run pnpm generate", async () => {
    expect(RELEASE_INDEX).toEqual(await currentIndex(RELEASE_INDEX, BUILTIN_ASSETS));
    expect(RELEASE_INDEX.assets.rabbitmq!["1.0.0"]).toHaveProperty("generator");
  });

  it("never changes what an earlier CLI shipped", async () => {
    const shipped = structuredClone<ReleaseIndex>(RELEASE_INDEX);
    const next = { cliVersion: "9.0.0" };
    // Unchanged assets keep the version they were released with.
    expect(await currentIndex(shipped, BUILTIN_ASSETS, next)).toEqual(shipped);
    shipped.assets.rabbitmq!["1.0.0"]!.generator = `sha256:${"0".repeat(64)}`;
    await expect(currentIndex(shipped, ["rabbitmq"], next)).rejects.toThrow(
      /rabbitmq 1\.0\.0 was released with 1\.0\.0.*raise metadata\.version/,
    );
  });
});
