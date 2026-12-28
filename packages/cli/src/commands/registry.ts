import {
  LamError,
  editProjectFile,
  lamHome,
  loadGlobalConfig,
  parseAssetRef,
  parseProjectFile,
  parseRegistryLocator,
  setGlobalRegistry,
  suggestionHint,
  withProjectLock,
  writeFileAtomic,
} from "@lam/core";
import {
  type Context,
  createToolbox,
  findProjectDir,
  lamYamlPath,
  openProject,
  readProject,
  requireValid,
} from "../context.js";
import { table } from "../reporter.js";

export interface RegistryOptions {
  /** Work with ~/.lam/config.yaml instead of lam.yaml. */
  global?: boolean;
}

/** Accept what people copy from a browser or a package.json, besides the form in lam.yaml. */
function toLocator(address: string): string {
  const scp = /^([\w.-]+@[\w.-]+):(?!\/\/)(.+)$/.exec(address);
  const text = scp
    ? `git+ssh://${scp[1]}/${scp[2]}`
    : /^(https?|ssh|git|file):\/\//.test(address)
      ? `git+${address}`
      : address.startsWith("@")
        ? `npm:${address}`
        : address;
  parseRegistryLocator(text);
  return text;
}

async function registriesOf(
  context: Context,
  { global = false }: RegistryOptions,
): Promise<Readonly<Record<string, string>>> {
  if (global) return (await loadGlobalConfig(lamHome(context.env))).registries;
  if ((await findProjectDir(context.cwd)) === undefined) {
    throw new LamError("LAM_E_PROJECT_NOT_FOUND", `there is no lam.yaml in ${context.cwd}`, {
      hint: "use lamctl registry --global for the registries of all your projects",
    });
  }
  return (await openProject(context.cwd)).model.registries;
}

export async function registryAdd(
  context: Context,
  name: string,
  address: string,
  options: RegistryOptions,
): Promise<void> {
  const { reporter, env } = context;
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new LamError("LAM_E_USAGE", `"${name}" is not a name for a registry`, {
      hint: "use lowercase letters, digits and hyphens",
    });
  }
  const locator = toLocator(address);
  // Before anything is written, so that a typo in the address does not stay behind.
  const toolbox = await createToolbox(
    context,
    options.global ? undefined : await openProject(context.cwd),
    { registries: { [name]: locator } },
  );
  if (toolbox.gate.offline) reporter.notice("not checked, because lamctl is offline");
  else await toolbox.resolver.registries[0]!.sync();

  if (options.global) await setGlobalRegistry(lamHome(env), name, locator);
  else await editRegistries(context, { op: "set-registry", name, locator });
  reporter.success(
    `added the registry ${name}; install from it with lamctl install ${name}/<asset>`,
  );
  reporter.result({ name, locator, scope: options.global ? "global" : "project" }, "");
}

export async function registryRemove(
  context: Context,
  name: string,
  options: RegistryOptions,
): Promise<void> {
  const known = Object.keys(await registriesOf(context, options));
  if (!known.includes(name)) {
    throw new LamError("LAM_E_USAGE", `there is no registry named ${name}`, {
      hint: suggestionHint(name, known, "registries"),
    });
  }
  const { env, reporter } = context;
  if (options.global) await setGlobalRegistry(lamHome(env), name, undefined);
  else {
    const { model } = await openProject(context.cwd);
    const users = Object.entries(model.assets).flatMap(([instance, { use }]) => {
      const ref = parseAssetRef(use);
      return ref.kind === "named" && ref.registry === name ? [instance] : [];
    });
    const elsewhere = (await loadGlobalConfig(lamHome(env))).registries;
    if (users.length > 0 && !Object.hasOwn(elsewhere, name)) {
      throw new LamError(
        "LAM_E_REFERENCE_UNKNOWN",
        `cannot remove ${name}: still used in lam.yaml by ${users.join(", ")}`,
        { hint: "remove or change those instances first" },
      );
    }
    await editRegistries(context, { op: "remove-registry", name });
  }
  reporter.success(`removed the registry ${name}`);
  reporter.result({ name, scope: options.global ? "global" : "project" }, "");
}

async function editRegistries(
  context: Context,
  operation: Parameters<typeof editProjectFile>[1][number],
): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const { doc } = await readProject(dir);
    const edited = editProjectFile(doc, [operation]);
    requireValid(parseProjectFile(edited.text, edited.path));
    await writeFileAtomic(lamYamlPath(dir), edited.text);
  });
}

export async function registryList(context: Context, options: RegistryOptions): Promise<void> {
  const { reporter, env } = context;
  const registries = await registriesOf(context, options);
  const { resolver } = await createToolbox(context, undefined, { registries });
  const rows = await Promise.all(
    resolver.registries.map(async (registry) => ({
      name: registry.name,
      locator: registry.locator,
      ...(await registry.about()),
    })),
  );
  if (!options.global) {
    const others = Object.keys((await loadGlobalConfig(lamHome(env))).registries);
    const further = others.filter((name) => !Object.hasOwn(registries, name));
    if (further.length > 0) {
      reporter.notice(`also available: ${further.join(", ")} (see lamctl registry --global list)`);
    }
  }
  reporter.result(
    { scope: options.global ? "global" : "project", registries: rows },
    rows.length === 0
      ? "No registries. Add one with  lamctl registry add team https://github.com/acme/lam-assets.git"
      : table(
          ["name", "address", "description"],
          rows.map((row) => [row.name, row.locator, row.description ?? ""]),
        ),
  );
}

export async function registrySync(context: Context, options: RegistryOptions): Promise<void> {
  const { reporter } = context;
  const registries = await registriesOf(context, options);
  const { resolver, gate } = await createToolbox(context, undefined, { registries });
  if (gate.offline) {
    throw new LamError("LAM_E_OFFLINE_REQUIRED", "cannot get registries while offline", {
      hint: "assets that are installed already keep working without them",
    });
  }
  // One that fails does not keep the others from being updated.
  const results = await Promise.allSettled(resolver.registries.map((registry) => registry.sync()));
  const failed = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [{ name: resolver.registries[index]!.name, reason: result.reason as unknown }]
      : [],
  );
  for (const { name } of resolver.registries) {
    if (!failed.some((item) => item.name === name)) reporter.success(`${name} is up to date`);
  }
  for (const { name, reason } of failed.slice(1)) {
    reporter.warn(`${name}: ${reason instanceof Error ? reason.message : String(reason)}`);
  }
  if (failed[0]) throw failed[0].reason;
  reporter.result(
    { synced: resolver.registries.map(({ name }) => name) },
    resolver.registries.length === 0 ? "No registries" : "",
  );
}
