import { mkdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  HELPER_IMAGE,
  ImageCache,
  type ImageRecord,
  type ImageTools,
  LamError,
  type LockFile,
  type LockResult,
  ManifestCache,
  NetworkGate,
  Resolver,
  StateStore,
  type WantedImage,
  bundledImages,
  cacheAssets,
  canonicalPath,
  checkArchive,
  finishTemporary,
  helperImage,
  importArchive,
  lamHome,
  loadProjectsRegistry,
  openBundle,
  parseMachineFile,
  pathKind,
  prepareImages,
  readRecord,
  renderLock,
  specsDirOf,
  stageBundle,
  removeAbandoned,
  temporaryPath,
  verifyImageArchive,
  verifyLock,
  withProjectLock,
  writeBundle,
  variantFor,
} from "@lam/core";
import { confirm } from "../confirm.js";
import {
  type Context,
  type Project,
  type Toolbox,
  createToolbox,
  findProjectDir,
  lamYamlPath,
  lockPath,
  openProject,
  readLock,
  readProject,
  recoverState,
} from "../context.js";
import { requireLicenses } from "../licenses.js";
import { table } from "../reporter.js";
import { lock, saveProject, selectAll } from "./install.js";
import { eventPrinter, rememberProject } from "./lifecycle.js";

/** Machines a bundle can be made for: PCs, and Macs with Apple silicon. */
const ALL_PLATFORMS = ["linux/amd64", "linux/arm64"];

interface Prepared {
  project: Project;
  toolbox: Toolbox;
  result: LockResult;
  platforms: string[];
  images: WantedImage[];
  /** Images that do not exist for a platform. */
  unsupported: { instance: string; image: string; platform: string }[];
  tools: ImageTools;
}

/** Lock the project and list every image it can need. Requires the project lock. */
async function prepareProject(
  context: Context,
  dir: string,
  { allPlatforms = false }: { allPlatforms?: boolean | undefined } = {},
): Promise<Prepared> {
  const { reporter } = context;
  const project = await readProject(dir);
  const toolbox = await createToolbox(context, project);
  const { platform } = await toolbox.runtime.detect();
  const result = await lock(context, project, toolbox, platform);
  const names = selectAll(result.project, result.instances, []);
  await requireLicenses(context, result, names, toolbox);
  await saveProject(project, project.doc, renderLock(result.lock));
  await cacheAssets(toolbox.cache, result.instances);
  const state = await recoverState(context, project);
  await new StateStore(dir).write(state);
  await rememberProject(context, state);

  const platforms = allPlatforms ? [...new Set([platform, ...ALL_PLATFORMS])] : [platform];
  const images = new Map<string, WantedImage>();
  const unsupported: Prepared["unsupported"] = [];
  for (const target of platforms) {
    const helper = helperImage(target);
    images.set(helper.digest, { ...helper, platform: target });
    for (const instance of names) {
      for (const { ref, digests } of Object.values(result.lock.assets[instance]!.images)) {
        if (digests[target] === undefined) {
          unsupported.push({ instance, image: ref, platform: target });
        }
        const variant = variantFor(digests, target);
        if (variant) images.set(variant.digest, { ref, ...variant });
      }
    }
  }
  for (const { instance, image, platform: missing } of unsupported) {
    const variant = variantFor(
      Object.values(result.lock.assets[instance]!.images).find(({ ref }) => ref === image)!.digests,
      missing,
    );
    const outcome = variant ? "Docker emulates it there" : "it is left out";
    reporter.warn(`${instance}: ${image} does not exist for ${missing}; ${outcome}`);
  }
  const { runtime, gate } = toolbox;
  const tools = { runtime, gate, emit: eventPrinter(reporter) };
  return { project, toolbox, result, platforms, images: [...images.values()], unsupported, tools };
}

export async function pull(context: Context, options: { allPlatforms?: boolean }): Promise<void> {
  const { reporter } = context;
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const { images, unsupported, platforms, tools } = await prepareProject(context, dir, options);
    await prepareImages(tools, images);
    reporter.success(
      `${images.length} images are ready for ${platforms.join(" and ")}; lamctl up works offline now`,
    );
    reporter.result({ platforms, images, unsupported }, "");
  });
}

export async function bundle(
  context: Context,
  { output = "lam-bundle.tar", ...options }: { output?: string; allPlatforms?: boolean },
): Promise<void> {
  const { reporter } = context;
  const path = resolve(context.cwd, output);
  if ((await pathKind(path)) === "directory") {
    throw new LamError("LAM_E_USAGE", `${output} is a folder`, {
      hint: "name a file, such as -o lam-bundle.tar",
    });
  }
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const prepared = await prepareProject(context, dir, options);
    const { project, result, platforms, images, unsupported, tools } = prepared;
    await writeBundle(
      tools,
      {
        project: project.model.name,
        specsDir: specsDirOf(dir),
        lockText: renderLock(result.lock),
        platforms,
        images,
        assets: [...result.instances.values()].map(({ asset }) => asset),
        specs: Object.values(result.lock.assets).flatMap(({ specs = [] }) =>
          specs.map(({ digest }) => digest),
        ),
      },
      path,
    );
    const { size } = await stat(path);
    reporter.success(`wrote ${path} (${bytes(size)}) for ${platforms.join(" and ")}`);
    reporter.notice("copy it to the other machine and run: lamctl bundle load <file>");
    reporter.result({ path, size, platforms, images, unsupported }, "");
  });
}

/** Everything is checked before anything is imported (specs/03 §6). */
export async function bundleLoad(context: Context, file: string): Promise<void> {
  const { reporter, services } = context;
  const path = resolve(context.cwd, file);
  await requireFile(path);
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const toolbox = await createToolbox(context, project);
    const previous = await readLock(dir);
    if (!previous) {
      throw new LamError("LAM_E_LOCK_MISMATCH", "the project has no lam.lock", {
        hint: "a bundle belongs to a checkout with the lam.lock it was made from",
      });
    }
    const { platform } = await toolbox.runtime.detect();
    await removeAbandoned(toolbox.settings.cacheDir);
    const work = temporaryPath(join(toolbox.settings.cacheDir, "bundle"));
    await mkdir(work, { recursive: true });
    try {
      const opened = await openBundle(path, work);
      const { model } = parseMachineFile("lock", opened.lockText, "lam.lock in the bundle");
      if (!model || renderLock(model) !== renderLock(previous)) {
        throw new LamError("LAM_E_LOCK_MISMATCH", "the bundle was made from another lam.lock", {
          hint: "check out the version of the project it was made from, or create a new bundle",
        });
      }
      const staged = {
        cache: new ManifestCache(join(work, "cache")),
        specsDir: join(work, "specs"),
      };
      await stageBundle(opened, staged);
      const { catalogDir, releaseIndex } = services;
      const result = await verifyLock({
        doc: project.doc,
        project: project.model,
        previous,
        resolver: new Resolver({
          projectDir: dir,
          catalogDir,
          releaseIndex,
          ...staged,
          gate: new NetworkGate({
            offline: true,
            hint: "the bundle is incomplete; create it again",
          }),
        }),
        platform,
      });
      const names = selectAll(result.project, result.instances, []);
      const images = bundledImages(opened.bundle, previous, { names, platform });
      const { runtime } = toolbox;
      for (const record of opened.bundle.images) {
        const name = runtime.images.archiveName(record.ref, record.digest);
        await verifyImageArchive(opened.imagePath(record.digest), record, name);
      }
      await requireLicenses(context, result, names, toolbox);

      await cacheAssets(toolbox.cache, result.instances);
      await stageBundle(
        { ...opened, bundle: { ...opened.bundle, assets: [] } },
        { cache: toolbox.cache, specsDir: specsDirOf(dir) },
      );
      for (const record of images) {
        reporter.notice(`loading ${record.ref}`);
        await importArchive(runtime, opened.imagePath(record.digest), record);
      }
      const state = await recoverState(context, project);
      await new StateStore(dir).write(state);
      await rememberProject(context, state);
      reporter.success(`loaded ${images.length} images; run lamctl up --offline`);
      reporter.result({ images: images.map(described) }, "");
    } finally {
      await rm(work, { recursive: true, force: true });
      finishTemporary(work);
    }
  });
}

const described = ({ ref, digest, platform }: WantedImage): WantedImage => ({
  ref,
  digest,
  platform,
});

async function requireFile(path: string): Promise<void> {
  if ((await pathKind(path)) === "file") return;
  throw new LamError("LAM_E_FILE_UNREADABLE", `there is no file ${path}`);
}

export async function cacheSave(context: Context): Promise<void> {
  const { reporter } = context;
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const { images, tools, toolbox } = await prepareProject(context, dir);
    const cache = new ImageCache(toolbox.settings.cacheDir);
    const saved: WantedImage[] = [];
    for (const image of images) {
      if (!(await cache.save(tools, image))) continue;
      saved.push(image);
      reporter.notice(`saved ${image.ref}`);
    }
    const kept = images.length - saved.length;
    reporter.success(
      `saved ${saved.length} images${kept > 0 ? `; ${kept} were there already` : ""}`,
    );
    reporter.result({ saved, alreadySaved: kept }, "");
  });
}

/** Import cached archives of the project, or one archive that was copied from another cache. */
export async function cacheLoad(context: Context, file: string | undefined): Promise<void> {
  const { reporter } = context;
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const toolbox = await createToolbox(context, project);
    const { runtime, settings } = toolbox;
    const cache = new ImageCache(settings.cacheDir);
    const { platform } = await runtime.detect();
    const result = await verifyLock({
      doc: project.doc,
      project: project.model,
      previous: await readLock(dir),
      resolver: toolbox.resolver,
      platform,
    });
    const names = selectAll(result.project, result.instances, []);
    const wanted = new Map<string, string>([[helperImage(platform).digest, HELPER_IMAGE.ref]]);
    for (const name of names) {
      for (const { ref, digests } of Object.values(result.lock.assets[name]!.images)) {
        wanted.set(variantFor(digests, platform)!.digest, ref);
      }
    }
    const archives: { path: string; record: ImageRecord }[] = [];
    const missing: string[] = [];
    if (file === undefined) {
      for (const [digest, ref] of wanted) {
        const path = cache.pathOf(digest);
        if ((await pathKind(path)) === "file") {
          archives.push({ path, record: await recordOf(path, digest) });
        } else if ((await runtime.images.locate(ref, digest)).status === "missing") {
          missing.push(ref);
        }
      }
    } else {
      const path = resolve(context.cwd, file);
      await requireFile(path);
      const record = await recordOf(path);
      if (!wanted.has(record.digest)) {
        throw new LamError(
          "LAM_E_LOCK_MISMATCH",
          `${file} contains ${record.ref} for ${record.platform}, which this project does not use here`,
          { hint: "lamctl cache load without a file loads what the project needs" },
        );
      }
      archives.push({ path, record });
    }
    if (missing.length > 0) {
      throw new LamError("LAM_E_OFFLINE_REQUIRED", `not in the cache: ${missing.join(", ")}`, {
        hint: "run lamctl cache save on a machine that has them, or lamctl pull while online",
      });
    }
    // All of them first, so that a damaged one leaves everything as it was.
    for (const { path, record } of archives) await checkArchive(runtime, path, record);
    await requireLicenses(context, result, names, toolbox);
    for (const { path, record } of archives) await importArchive(runtime, path, record);
    reporter.success(
      archives.length === 0
        ? "Docker has every image already"
        : `loaded ${archives.map(({ record }) => record.ref).join(", ")}`,
    );
    reporter.result({ loaded: archives.map(({ record }) => described(record)) }, "");
  });
}

async function recordOf(path: string, digest?: string): Promise<ImageRecord> {
  const record = await readRecord(path, digest);
  if (record) return record;
  throw new LamError(
    "LAM_E_ARCHIVE_INVALID",
    `the description next to ${path} is missing or damaged`,
    {
      hint: "copy the .json file together with the .tar file, or run lamctl cache save again",
    },
  );
}

/** Projects by image digest, from the locks of every project on this machine. */
async function imageUsers(context: Context): Promise<Map<string, string[]>> {
  const { projects } = await loadProjectsRegistry(lamHome(context.env));
  const current = await findProjectDir(context.cwd);
  const dirs = new Set(Object.values(projects).map(({ path }) => path));
  // The registry has canonical paths. A link or a short Windows name must not count twice.
  if (current !== undefined) dirs.add(await canonicalPath(current));
  const users = new Map<string, string[]>();
  for (const dir of dirs) {
    if ((await pathKind(lamYamlPath(dir))) !== "file") continue;
    let file: LockFile | undefined;
    try {
      file = await readLock(dir);
    } catch (cause) {
      // Without it, images that are in use would look unused.
      throw new LamError("LAM_E_FILE_UNREADABLE", `cannot read ${lockPath(dir)}`, {
        hint: "correct it or restore it from version control, then run the command again",
        cause,
      });
    }
    const images = Object.values(file?.assets ?? {}).flatMap((entry) =>
      Object.values(entry.images),
    );
    for (const digest of new Set(images.flatMap(({ digests }) => Object.values(digests)))) {
      users.set(digest, [...(users.get(digest) ?? []), dir]);
    }
  }
  return users;
}

const isHelper = (digest: string): boolean => Object.values(HELPER_IMAGE.digests).includes(digest);

async function openCache(context: Context) {
  const dir = await findProjectDir(context.cwd);
  const project = dir === undefined ? undefined : await readProject(dir);
  const { settings } = await createToolbox(context, project);
  return new ImageCache(settings.cacheDir);
}

export async function cacheList(context: Context): Promise<void> {
  const [cache, users] = await Promise.all([openCache(context), imageUsers(context)]);
  const images = (await cache.list()).map(({ digest, size, record }) => ({
    image: record?.ref ?? null,
    platform: record?.platform ?? null,
    digest,
    size,
    usedBy: users.get(digest) ?? [],
  }));
  const rows = images.map(({ image, platform, digest, size, usedBy }) => [
    image ?? "(damaged)",
    platform ?? "-",
    bytes(size),
    digest.slice(0, "sha256:".length + 12),
    usedBy.length > 0 ? String(usedBy.length) : isHelper(digest) ? "snapshots" : "-",
  ]);
  context.reporter.result(
    { images },
    images.length === 0
      ? "The cache is empty; lamctl cache save fills it"
      : table(["image", "platform", "size", "digest", "projects"], rows),
  );
}

export async function cachePrune(context: Context): Promise<void> {
  const { reporter } = context;
  const [cache, users] = await Promise.all([openCache(context), imageUsers(context)]);
  const unused = (await cache.list()).filter(
    ({ digest }) => !users.has(digest) && !isHelper(digest),
  );
  const size = unused.reduce((sum, item) => sum + item.size, 0);
  const removed = unused.map(({ digest, record }) => ({ image: record?.ref ?? null, digest }));
  if (unused.length === 0) return reporter.result({ removed, size }, "Nothing to remove");
  const agreed = await confirm(
    context,
    "Delete these image archives, which no known project uses?",
    unused.map((item) => `${item.record?.ref ?? item.digest} (${bytes(item.size)})`),
  );
  if (!agreed) return;
  for (const { digest } of unused) await cache.remove(digest);
  reporter.success(`removed ${unused.length} archives, ${bytes(size)}`);
  reporter.result({ removed, size }, "");
}

export function bytes(size: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = size;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
