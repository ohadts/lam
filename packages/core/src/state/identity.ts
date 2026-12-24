import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { parseMachineFile } from "../load.js";
import { type ProjectsRegistry, type StateFile, StateFileSchema } from "../schema/machine-files.js";
import { canonicalPath, pathKind, readTextIfExists } from "../util/files.js";
import { StateStore } from "./state-store.js";

/** Known projects by ID. A damaged file counts as empty; whoever writes it backs it up. */
export async function loadProjectsRegistry(home: string): Promise<ProjectsRegistry> {
  const path = join(home, "projects.json");
  const text = await readTextIfExists(path);
  const model = text === undefined ? undefined : parseMachineFile("projects", text, path).model;
  return model ?? { projectsVersion: 1, projects: {} };
}

function projectIdFor(name: string, path: string): string {
  return `${name}-${createHash("sha256").update(path).digest("hex").slice(0, 6)}`;
}

/** Whether the project with this ID lives in `dir`, according to its own state file. */
async function holdsProject(dir: string, projectId: string): Promise<boolean> {
  if ((await pathKind(join(dir, "lam.yaml"))) !== "file") return false;
  const inspection = await new StateStore(dir).inspect();
  return inspection.status === "ok" && inspection.state.projectId === projectId;
}

export interface IdentifiedProject {
  state: StateFile;
  notice?: string;
}

/**
 * Find out which project a directory is (specs/03 §4). A moved project keeps its ID, a copy gets
 * a new one with fresh state, and a project without state gets its earlier ID back when it can be
 * recognised. Changes nothing on disk.
 */
export async function identifyProject(input: {
  dir: string;
  name: string;
  state: StateFile | undefined;
  registry: ProjectsRegistry;
}): Promise<IdentifiedProject> {
  const { name, state, registry } = input;
  const path = await canonicalPath(input.dir);
  if (state) {
    const recorded = await canonicalPath(state.projectPath);
    if (recorded === path) return { state: { ...state, projectPath: path } };
    if (!(await holdsProject(recorded, state.projectId))) {
      return {
        state: { ...state, projectPath: path },
        notice: `the project was moved from ${state.projectPath}; it keeps its data`,
      };
    }
    return {
      state: freshState(await unusedId(name, path, registry, state.projectId), path),
      notice: `this is a copy of the project in ${state.projectPath}; it gets its own containers and data`,
    };
  }
  const known = Object.entries(registry.projects).find(([, entry]) => entry.path === path);
  return { state: freshState(known?.[0] ?? (await unusedId(name, path, registry)), path) };
}

/** The ID derived from the path, unless it still belongs to a project that moved elsewhere. */
async function unusedId(
  name: string,
  path: string,
  registry: ProjectsRegistry,
  taken?: string,
): Promise<string> {
  const derived = projectIdFor(name, path);
  const owner = registry.projects[derived]?.path;
  const moved = owner !== undefined && owner !== path && (await holdsProject(owner, derived));
  if (derived !== taken && !moved) return derived;
  return `${name}-${randomBytes(4).toString("hex")}`;
}

function freshState(projectId: string, projectPath: string): StateFile {
  return StateFileSchema.parse({ stateVersion: 1, projectId, projectPath });
}
