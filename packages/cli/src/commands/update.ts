import {
  type AssetChanges,
  LamError,
  type LockEntry,
  type LockFile,
  type Resolver,
  cacheAssets,
  compareAssets,
  lockProject,
  renderLock,
  suggestionHint,
  withProjectLock,
  variantFor,
} from "@lam/core";
import { confirm } from "../confirm.js";
import {
  type Context,
  createToolbox,
  openProject,
  ownerNames,
  readLock,
  readProject,
} from "../context.js";
import { newApprovals, saveApprovals } from "../generators.js";
import { requireLicenses } from "../licenses.js";
import { checkPlans, fetchImages, saveProject, selectAll } from "./install.js";

export interface UpdateOptions {
  allowGenerators?: boolean;
}

/** `major` is only set when nobody asked for that version in lam.yaml. */
interface AssetUpdate extends AssetChanges {
  instance: string;
  asset: string;
  from: string;
  to: string;
  /** Whether the old manifest was at hand. */
  compared: boolean;
}

/**
 * Move instances to the newest versions their references allow, and accept changed content of
 * remote assets, image tags and API descriptions. Nothing is written until everything is checked.
 */
export async function update(
  context: Context,
  names: readonly string[],
  { allowGenerators = false }: UpdateOptions = {},
): Promise<void> {
  const { reporter } = context;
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
    const toolbox = await createToolbox(context, project);
    const { resolver, gate, runtime, cache } = toolbox;
    const targets = new Set(names.length > 0 ? names : known);
    const previous = await readLock(dir);
    const updates = await findUpdates(resolver, previous, targets, (name) => {
      return project.model.assets[name]?.use;
    });
    for (const item of updates) reporter.notice(describeUpdate(item));
    const major = updates.filter((item) => item.major);
    if (major.length > 0) {
      const affected = major.flatMap(({ instance, from, to, compared, interface: lines }) => [
        `${instance}: ${from} → ${to}`,
        ...(compared ? lines : ["the earlier manifest is not available for a comparison"]).map(
          (line) => `  ${line}`,
        ),
      ]);
      const question = "update to a new major version, which may need changes to your project?";
      if (!(await confirm(context, question, affected))) return;
    }

    const { platform } = await runtime.detect();
    const result = await lockProject({
      doc: project.doc,
      project: project.model,
      previous,
      resolver,
      images: runtime.images,
      gate,
      platform,
      refresh: targets,
    });
    const enabled = selectAll(result.project, result.instances, []);
    await requireLicenses(context, result, enabled, toolbox);
    const approvals = allowGenerators
      ? await newApprovals(project, result.instances, enabled, toolbox.generatorApprovals)
      : [];
    toolbox.generatorApprovals = [...toolbox.generatorApprovals, ...approvals];
    await checkPlans(context, project, result, toolbox, platform, []);
    await fetchImages(context, project, result, toolbox, platform, []);
    await cacheAssets(cache, result.instances);
    await saveApprovals(context, approvals);
    const lockChanged = await saveProject(project, project.doc, renderLock(result.lock));

    const updated = Object.entries(result.lock.assets).flatMap(([name, entry]) => {
      const before = previous?.assets[name];
      if (before && !hasChanged(before, entry)) return [];
      for (const [service, { ref, digests }] of Object.entries(entry.images)) {
        const old = before?.images[service];
        if (
          old?.ref !== ref ||
          variantFor(old.digests, platform)?.digest === variantFor(digests, platform)?.digest
        )
          continue;
        reporter.notice(`${name}: ${ref} has a newer build`);
      }
      return [name];
    });
    if (updated.length > 0) reporter.success(`updated ${updated.join(", ")}; run lamctl up`);
    else reporter.success("everything is up to date");
    reporter.result({ updated, lockChanged, changes: updates }, "");
  });
}

const hasChanged = (before: LockEntry, after: LockEntry): boolean =>
  renderLock({ lockVersion: 1, assets: { item: before } }) !==
  renderLock({ lockVersion: 1, assets: { item: after } });

/** Compare the locked assets with what their references give now. */
async function findUpdates(
  resolver: Resolver,
  previous: LockFile | undefined,
  targets: ReadonlySet<string>,
  useOf: (instance: string) => string | undefined,
): Promise<AssetUpdate[]> {
  const updates: AssetUpdate[] = [];
  for (const [instance, entry] of Object.entries(previous?.assets ?? {})) {
    if (!ownerNames(previous, instance).some((name) => targets.has(name))) continue;
    const use = entry.managedBy === undefined ? useOf(instance) : entry.ref;
    if (use === undefined) continue;
    const asset = await resolver.resolve(use);
    const { name, version, digest } = entry.manifest;
    const isSame =
      asset.manifestDigest === digest && compareAssets(entry, undefined, asset).files.length === 0;
    if (isSame) continue;
    // The content of a local file is gone, and that of a repository may be too.
    const before =
      entry.source === "file"
        ? undefined
        : await resolver.locked(entry, { fetch: true }).catch((error: unknown) => {
            if (error instanceof LamError) return undefined;
            throw error;
          });
    const { metadata } = asset.manifest;
    const changes = compareAssets(entry, before, asset);
    // A new range or tag is a decision. For built-ins only @manifest: chooses the manifest.
    const chosen = entry.ref !== use && (entry.source !== "builtin" || use.includes("@manifest:"));
    updates.push({
      ...changes,
      instance,
      asset: metadata.name,
      from: metadata.name === name ? version : `${name} ${version}`,
      to: metadata.version,
      major: entry.source !== "file" && !chosen && changes.major,
      compared: before !== undefined,
    });
  }
  return updates;
}

function describeUpdate({ instance, asset, from, to, manifest, files }: AssetUpdate): string {
  const versions = from === to ? `${to}, with other content` : `${from} → ${to}`;
  const lines = [
    `${instance}: ${asset} ${versions}`,
    ...manifest.map((line) => `  ${line}`),
    ...(files.length > 0 ? ["  files:", ...files.map((line) => `    ${line}`)] : []),
  ];
  return lines.join("\n");
}
