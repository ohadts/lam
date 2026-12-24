import { expect, it } from "vitest";
import { tempDir } from "../test-support.js";
import { loadProjectsRegistry } from "./identity.js";
import { updateProjectsRegistry } from "./registry.js";

it("AC-03.29: no update is lost when many processes write at once", async () => {
  for (let round = 0; round < 10; round++) {
    const home = await tempDir();
    const names = Array.from({ length: 10 }, (_, index) => `p-${index}`);
    await Promise.all(
      names.map((name) =>
        updateProjectsRegistry(home, (registry) => {
          registry.projects[name] = { path: `/work/${name}` };
        }),
      ),
    );
    expect(Object.keys((await loadProjectsRegistry(home)).projects).sort()).toEqual(names);
  }
}, 30_000);
