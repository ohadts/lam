import { mkdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  LamError,
  editProjectFile,
  findSelfReference,
  parseAssetManifest,
  parseProjectFile,
  pathKind,
  selfReferenceText,
  writeFileAtomic,
} from "@lam/core";
import { parseDocument, stringify } from "yaml";
import {
  type Context,
  createToolbox,
  findProjectDir,
  lamYamlPath,
  readProject,
  requireValid,
} from "../context.js";
import { confirm } from "../confirm.js";
import { importCompose } from "../import/compose.js";
import { table } from "../reporter.js";
import { SCHEMA_COMMENT } from "./asset.js";
import { projectFile, slugify, writeProject } from "./init.js";

/** Turn the services of a Compose file into instances of this project, or of a new one. */
export async function importFromCompose(context: Context, file: string): Promise<void> {
  const { cwd, reporter } = context;
  const path = resolve(cwd, file);
  const source = basename(path);
  let data: unknown;
  try {
    const document = parseDocument(await readFile(path, "utf8"), { merge: true });
    const [error] = document.errors;
    if (error) throw error;
    const alias = findSelfReference(document);
    if (alias) throw new Error(selfReferenceText(alias));
    data = document.toJS();
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).errno !== undefined;
    throw new LamError(
      missing ? "LAM_E_FILE_UNREADABLE" : "LAM_E_YAML_SYNTAX",
      `${file} cannot be read: ${(error as Error).message.split("\n")[0]}`,
    );
  }
  const existing = await findProjectDir(cwd);
  const project = existing === undefined ? undefined : await readProject(existing);
  const dir = existing ?? cwd;
  const { resolver } = await createToolbox(context, project);
  const { instances, notes } = await importCompose(data, {
    source,
    builtin: async (name) => (await resolver.resolve(name)).manifest,
  });
  if (instances.length === 0) {
    throw new LamError("LAM_E_USAGE", `${file} has no services that lamctl can use`, {
      hint: "pass a Compose file with a services: section",
    });
  }

  // Everything is checked before the first question.
  const declared = (data as { name?: unknown }).name;
  const name = typeof declared === "string" ? slugify(declared) : slugify(basename(dir));
  const start =
    project?.doc ?? requireValid(parseProjectFile(projectFile({ name }), "lam.yaml")).doc;
  const edited = editProjectFile(
    start,
    instances.map((instance) => ({
      op: "add-instance",
      name: instance.name,
      spec: instance.spec,
    })),
  );
  requireValid(parseProjectFile(edited.text, edited.path));
  const files: { path: string; text: string }[] = [];
  for (const { spec, manifest } of instances) {
    if (!manifest) continue;
    const target = join(dir, spec.use);
    const text = `${SCHEMA_COMMENT}\n${stringify(manifest, { lineWidth: 100 })}`;
    requireValid(parseAssetManifest(text, spec.use));
    if ((await pathKind(target)) !== undefined) {
      throw new LamError("LAM_E_PROJECT_EXISTS", `${spec.use} already exists`, {
        hint: "move it away, or remove the service from the Compose file",
      });
    }
    files.push({ path: target, text });
  }

  const rows = instances.map(({ name: instance, spec }) => [
    instance,
    spec.use,
    Object.entries(spec.ports ?? {})
      .map(([port, host]) => `${port}=${host}`)
      .join(", "),
  ]);
  reporter.notice(table(["instance", "use", "ports"], rows));
  if (notes.length > 0)
    reporter.notice(`\nDifferences:\n${notes.map((note) => `  ${note}`).join("\n")}`);
  const changed = [
    "lam.yaml",
    ...instances.flatMap((item) => (item.manifest ? [item.spec.use] : [])),
  ];
  const result = {
    instances: instances.map(({ name: instance, spec }) => ({ name: instance, ...spec })),
    notes,
    files: changed,
  };
  if (!(await confirm(context, `Write these files?`, changed))) {
    return reporter.result({ ...result, written: false }, "");
  }
  for (const { path: target, text } of files) {
    await mkdir(dirname(target), { recursive: true });
    await writeFileAtomic(target, text);
  }
  if (project) await writeFileAtomic(lamYamlPath(dir), edited.text);
  else await writeProject(dir, edited.text);
  reporter.success(`imported ${instances.length} instances from ${source}`);
  reporter.result({ ...result, written: true }, "Start them with  lamctl up");
}
