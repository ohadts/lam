import {
  LamError,
  cacheAssets,
  lockProject,
  renderLock,
  suggestionHint,
  withProjectLock,
  writeFileAtomic,
} from "@lam/core";
import {
  type Context,
  createToolbox,
  lockPath,
  openProject,
  readLock,
  readProject,
} from "../context.js";

/** Accept changed API descriptions. Newer versions of assets follow in stage 10. */
export async function update(context: Context, names: readonly string[]): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const known = Object.keys(project.model.assets);
    const unknown = names.find((name) => !known.includes(name));
    if (unknown !== undefined) {
      throw new LamError("LAM_E_SELECTION_INVALID", `there is no instance named \`${unknown}\``, {
        hint: suggestionHint(unknown, known, "instances"),
      });
    }
    const { resolver, gate, runtime, cache } = await createToolbox(context, project);
    const previous = await readLock(dir);
    const { lock, instances, notices } = await lockProject({
      doc: project.doc,
      project: project.model,
      previous,
      resolver,
      images: runtime.images,
      gate,
      platform: context.services.platform,
      refresh: new Set(names.length > 0 ? names : known),
    });
    for (const notice of notices) context.reporter.notice(notice);
    const text = renderLock(lock);
    const changed = !previous || renderLock(previous) !== text;
    if (changed) await writeFileAtomic(lockPath(dir), text);
    await cacheAssets(cache, instances);
    const updated = Object.entries(lock.assets).flatMap(([name, { specs = [] }]) => {
      const before = new Map(
        previous?.assets[name]?.specs?.map(({ url, digest }) => [url, digest]),
      );
      return specs.some(({ url, digest }) => before.get(url) !== digest) ? [name] : [];
    });
    if (updated.length > 0) context.reporter.success(`updated ${updated.join(", ")}; run lam up`);
    else context.reporter.success("everything is up to date");
    context.reporter.result({ updated, lockChanged: changed }, "");
  });
}
