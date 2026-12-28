import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { LamError } from "../errors/lam-error.js";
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
  /** Projects found on labels of containers and volumes, when the state is missing. */
  labelled?: readonly { id: string; path: string }[];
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
  if (known) return { state: freshState(known[0], path) };
  // Labels keep the path from when a resource was created, so a project that moved away since
  // does not count.
  const candidates = new Set<string>();
  for (const { id, path: labelledPath } of input.labelled ?? []) {
    if (labelledPath === path && !(await livesElsewhere(id, path, registry))) candidates.add(id);
  }
  if (candidates.size > 1) {
    throw new LamError(
      "LAM_E_IDENTITY_AMBIGUOUS",
      `containers or volumes of several projects belong to ${path}: ${[...candidates].join(", ")}`,
    );
  }
  const [recovered] = candidates;
  if (recovered !== undefined) {
    return {
      state: freshState(recovered, path),
      notice: `recovered the project ${recovered} from its containers and volumes`,
    };
  }
  return { state: freshState(await unusedId(name, path, registry), path) };
}

/** The ID derived from the path, unless it still belongs to a project that moved elsewhere. */
async function unusedId(
  name: string,
  path: string,
  registry: ProjectsRegistry,
  taken?: string,
): Promise<string> {
  const derived = projectIdFor(name, path);
  const moved = await livesElsewhere(derived, path, registry);
  if (derived !== taken && !moved) return derived;
  return `${name}-${randomBytes(4).toString("hex")}`;
}

/** Whether the registry knows a project with this ID in another folder that still has it. */
async function livesElsewhere(
  id: string,
  path: string,
  registry: ProjectsRegistry,
): Promise<boolean> {
  const owner = registry.projects[id]?.path;
  if (owner === undefined || owner === path) return false;
  if ((await pathKind(join(owner, "lam.yaml"))) !== "file") return false;
  const inspection = await new StateStore(owner).inspect();
  // Without a usable state file the registry is the best evidence there is.
  return inspection.status !== "ok" || inspection.state.projectId === id;
}

function freshState(projectId: string, projectPath: string): StateFile {
  return StateFileSchema.parse({ stateVersion: 1, projectId, projectPath });
}
