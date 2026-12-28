import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { LamError, parseProjectFile, pathKind, writeFileAtomic } from "@lam/core";
import { stringify } from "yaml";
import { type Context, createToolbox, lamYamlPath, requireValid } from "../context.js";
import { appendLines } from "../env-files.js";
import { type ProjectType, readHints } from "../import/hints.js";

const IGNORED = [".lam/", ".env.lam"];
const ATTRIBUTES = ["lam/** text eol=lf"];
const SPRING_FILE = "src/main/resources/application-lam.yml";

/** Folder name as a project name: lower case, with hyphens for everything unusual. */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 63)
    .replace(/^-+|-+$/g, "");
  return slug || "project";
}

interface NewProject {
  name: string;
  /** Assets to start with, each as an instance of the same name. */
  assets?: readonly string[];
  type?: ProjectType | undefined;
}

/** Content of a new lam.yaml. */
export function projectFile({ name, assets = [], type }: NewProject): string {
  const outputs = [
    { format: "dotenv", path: ".env.lam" },
    ...(type === "spring" ? [{ format: "spring-yaml", path: SPRING_FILE }] : []),
    ...(type === "dotnet" ? [{ format: "dotnet-json", path: "appsettings.Lam.json" }] : []),
  ];
  const parts: object[] = [
    { lamVersion: 1, name },
    ...(assets.length > 0
      ? [{ assets: Object.fromEntries(assets.map((asset) => [asset, { use: asset }])) }]
      : []),
    {
      env: {
        outputs,
        // Loads the file above when the service is started with lamctl run.
        ...(type === "spring" ? { vars: { SPRING_PROFILES_ACTIVE: "lam" } } : {}),
        ...(type === "dotnet" ? { vars: { DOTNET_ENVIRONMENT: "Lam" } } : {}),
      },
    },
  ];
  return parts.map((part) => stringify(part)).join("\n");
}

/** Write lam.yaml and what belongs to it. */
export async function writeProject(dir: string, text: string): Promise<void> {
  await mkdir(join(dir, "lam"), { recursive: true });
  await appendLines(join(dir, ".gitignore"), IGNORED);
  await appendLines(join(dir, ".gitattributes"), ATTRIBUTES);
  // Last, so that an interrupted init can simply be repeated.
  await writeFileAtomic(lamYamlPath(dir), text);
}

export interface InitOptions {
  name?: string;
  force?: boolean;
  interactive?: boolean;
}

export async function init(context: Context, options: InitOptions): Promise<void> {
  const { cwd, reporter } = context;
  const path = lamYamlPath(cwd);
  if (!options.force && (await pathKind(path)) !== undefined) {
    throw new LamError("LAM_E_PROJECT_EXISTS", `${path} already exists`);
  }
  const name = options.name ?? slugify(basename(cwd));
  const chosen = options.interactive ? await chooseAssets(context) : { assets: [] };
  if (!chosen) return reporter.notice("cancelled");
  const text = projectFile({ name, ...chosen });
  requireValid(parseProjectFile(text, "lam.yaml"));
  await writeProject(cwd, text);
  reporter.success(`created lam.yaml for project ${name}`);
  const { assets } = chosen;
  reporter.result(
    { project: { name, dir: cwd }, assets },
    assets.length > 0
      ? "Start everything with  lamctl up"
      : "Add your first asset with  lamctl install postgres",
  );
}

/** Offer the built-in assets, with those selected that the project seems to use. */
async function chooseAssets(
  context: Context,
): Promise<{ assets: string[]; type: ProjectType | undefined } | undefined> {
  const { cwd, flags, services, reporter } = context;
  const { choose } = services;
  if (!choose || flags.json) {
    throw new LamError("LAM_E_CONFIRMATION_REQUIRED", "--interactive needs a terminal", {
      hint: "run lamctl init, and then lamctl install with the assets you need",
    });
  }
  const { type, assets: found } = await readHints(cwd);
  const { resolver } = await createToolbox({ ...context, flags: { ...flags, offline: true } });
  const catalog = (await resolver.search()).filter(({ registry }) => registry === "builtin");
  for (const [asset, file] of found) reporter.detail(`${file} mentions ${asset}`);
  const assets = await choose(
    "What does your project need? (space to select, enter to continue)",
    catalog
      .map(({ name, description = "" }) => ({
        value: name,
        hint: found.has(name) ? `used in ${found.get(name)!}` : description,
        selected: found.has(name),
      }))
      .sort((a, b) => Number(b.selected) - Number(a.selected)),
  );
  return assets && { assets, type };
}
