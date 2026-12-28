import {
  type Observation,
  StateStore,
  instanceOfKey,
  lamHome,
  loadProjectsRegistry,
  pathKind,
  updateProjectsRegistry,
} from "@lam/core";
import { confirm } from "../confirm.js";
import {
  type Context,
  createToolbox,
  findProjectDir,
  lamYamlPath,
  ownerOf,
  readLock,
  readProject,
} from "../context.js";
import { table } from "../reporter.js";

interface Candidate {
  kind: "container" | "network";
  /** Container ID or network name. */
  id: string;
  name: string;
  project: string;
  reason: string;
}

/** Whether the folder is there, and whether it still holds the project. */
async function placeOf(path: string, id: string): Promise<"gone" | "ours" | "unclear"> {
  if ((await pathKind(path)) === undefined) return "gone";
  if ((await pathKind(lamYamlPath(path))) !== "file") return "unclear";
  const inspection = await new StateStore(path).inspect();
  return inspection.status === "ok" && inspection.state.projectId === id ? "ours" : "unclear";
}

/**
 * Remove containers and networks nothing uses any more: those of projects whose folder is gone,
 * and of instances that left this project's lam.yaml. Data and anything doubtful stays.
 */
export async function clean(context: Context): Promise<void> {
  const { reporter } = context;
  const { runtime } = await createToolbox(context);
  await runtime.detect();
  const home = lamHome(context.env);
  const [observed, registry] = await Promise.all([runtime.observe(), loadProjectsRegistry(home)]);

  const dir = await findProjectDir(context.cwd);
  const current = dir === undefined ? undefined : await readProject(dir);
  const inspection = dir === undefined ? undefined : await new StateStore(dir).inspect();
  const currentId = inspection?.status === "ok" ? inspection.state.projectId : undefined;

  const lock = dir === undefined ? undefined : await readLock(dir);
  const candidates: Candidate[] = [];
  const kept: { project: string; path: string | null; reason: string }[] = [];
  const abandoned: string[] = [];
  for (const id of projectIds(observed)) {
    const services = observed.services.filter((item) => item.projectId === id);
    const networks = observed.networks.filter((item) => item.projectId === id);
    if (services.length + networks.length === 0) continue;
    // The registry knows where a project moved to. Labels only know where it was.
    const paths = new Set(
      registry.projects[id]
        ? [registry.projects[id].path]
        : [...services, ...networks].flatMap(({ projectPath }) => projectPath ?? []),
    );
    const places = await Promise.all([...paths].map((path) => placeOf(path, id)));
    const isCurrent = id === currentId && dir !== undefined;
    if (!isCurrent && paths.size > 0 && places.every((place) => place === "gone")) {
      const reason = `${[...paths].join(", ")} no longer exists`;
      abandoned.push(id);
      for (const { containerId, containerName: name } of services) {
        candidates.push({ kind: "container", id: containerId, name, project: id, reason });
      }
      for (const { name } of networks) {
        candidates.push({ kind: "network", id: name, name, project: id, reason });
      }
      continue;
    }
    if (isCurrent && current) {
      for (const { key, containerId, containerName: name } of services) {
        const declared = current.model.assets[ownerOf(lock, instanceOfKey(key))];
        if (declared?.enabled) continue;
        const reason = declared ? "disabled in lam.yaml" : "no longer in lam.yaml";
        candidates.push({ kind: "container", id: containerId, name, project: id, reason });
      }
    } else if (!places.includes("ours")) {
      const [path] = paths;
      kept.push({ project: id, path: path ?? null, reason: "its owner is not certain" });
    }
  }
  for (const name of observed.unknown) {
    kept.push({ project: name, path: null, reason: "its labels are incomplete" });
  }

  const shown = candidates.map(({ kind, name, project, reason }) => ({
    kind,
    name,
    project,
    reason,
  }));
  for (const { project, reason } of kept) reporter.notice(`keeping ${project}: ${reason}`);
  if (candidates.length === 0) {
    reporter.result({ removed: [], kept }, "Nothing to clean");
    return;
  }
  const rows = shown.map(({ kind, name, reason }) => [kind, name, reason]);
  const agreed = await confirm(
    context,
    "Remove these containers and networks? Data in volumes is kept.",
    table(["kind", "name", "reason"], rows).split("\n"),
  );
  if (!agreed) return;
  const ids = (kind: Candidate["kind"]) =>
    candidates.filter((item) => item.kind === kind).map(({ id }) => id);
  const containers = ids("container");
  if (containers.length > 0) {
    await runtime.stop(containers);
    await runtime.remove(containers);
  }
  await runtime.removeNetworks(ids("network"));
  const forgotten = abandoned.filter((id) => registry.projects[id] !== undefined);
  // An entry whose volumes remain still says to whom they belong.
  const withData = new Set(observed.volumes.map(({ projectId }) => projectId));
  const entries = forgotten.filter((id) => !withData.has(id));
  if (entries.length > 0) {
    await updateProjectsRegistry(home, (file) => {
      for (const id of entries) delete file.projects[id];
    });
  }
  reporter.success(`removed ${shown.map(({ name }) => name).join(", ")}`);
  reporter.result({ removed: shown, kept }, "");
}

function projectIds({ services, networks }: Observation): string[] {
  return [...new Set([...services, ...networks].map(({ projectId }) => projectId))].sort();
}
