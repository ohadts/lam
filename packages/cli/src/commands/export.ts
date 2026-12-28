import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  LamError,
  checkMounts,
  createPlan,
  fileBytes,
  lockProject,
  pathKind,
  plannedServices,
  selectInstances,
} from "@lam/core";
import { exportCompose } from "@lam/runtime-docker";
import { confirm } from "../confirm.js";
import { type Context, createToolbox, openProject, previewState, readLock } from "../context.js";

/** Write a Compose file that starts the project without lamctl (specs/02). Needs no Docker. */
export async function exportToCompose(
  context: Context,
  { output }: { output?: string },
): Promise<void> {
  const project = await openProject(context.cwd);
  const { reporter, services, env, flags } = context;
  const { resolver, gate, settings, runtime, generatorApprovals } = await createToolbox(
    context,
    project,
    {
      forceOffline: true,
    },
  );
  const { model, doc, dir } = project;
  const { platform } = services;
  const { instances, project: complete } = await lockProject({
    doc,
    project: model,
    previous: await readLock(dir),
    resolver,
    images: runtime.images,
    gate,
    platform,
  });
  const state = await previewState(context, project);
  const { plan } = await createPlan({
    project: complete,
    projectDir: dir,
    projectId: state.projectId,
    instances,
    selection: selectInstances(complete, { profile: flags.profile }, instances),
    generatorApprovals,
    allocatedPorts: state.ports,
    settings,
    platform,
    hostEnv: env,
    probe: services.probe,
  });
  await checkMounts(plan);

  const path = output === undefined ? undefined : resolve(context.cwd, output);
  const folder = path === undefined ? "files" : `${basename(path, extname(path))}-files`;
  const { text, sidecars } = exportCompose(plan, folder);
  if (path === undefined) {
    if (sidecars.length > 0) {
      throw new LamError("LAM_E_USAGE", "the services need files next to the Compose file", {
        hint: "name the file with -o docker-compose.yaml",
      });
    }
    reporter.warn("the output contains the credentials of the project");
    reporter.result({ compose: text }, text.trimEnd());
    return;
  }

  const root = dirname(path);
  const existing = [path, join(root, folder)];
  const replaced = (await Promise.all(existing.map((item) => pathKind(item))))
    .map((kind, index) => (kind === undefined ? undefined : existing[index]!))
    .filter((item) => item !== undefined);
  if (replaced.length > 0 && !(await confirm(context, "Overwrite these files?", replaced))) return;
  const files = new Map(plannedServices(plan).map((service) => [service.key, service.files]));
  for (const { path: relativePath, from } of sidecars) {
    const target = join(root, relativePath);
    if (from.kind === "project") {
      await copyTree(join(dir, from.path), target);
      continue;
    }
    const mount = files.get(from.key)![from.mount]!;
    if (mount.directory) await mkdir(target, { recursive: true });
    for (const entry of mount.entries) {
      const file = `${target}${entry.path.slice(mount.path.length)}`;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, fileBytes(entry));
    }
  }
  await mkdir(root, { recursive: true });
  await writeFile(path, text, { mode: 0o600 });
  reporter.warn(`${path} contains the credentials of the project`);
  reporter.success(`exported ${plan.instances.map(({ name }) => name).join(", ")} to ${path}`);
  reporter.result({ path, files: sidecars.map((sidecar) => sidecar.path) }, "");
}

async function copyTree(source: string, target: string): Promise<void> {
  if ((await pathKind(source)) === "file") {
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
    return;
  }
  await mkdir(target, { recursive: true });
  // Folders lamctl creates for the user may not be there yet.
  if ((await pathKind(source)) === undefined) return;
  for (const name of await readdir(source)) await copyTree(join(source, name), join(target, name));
}
