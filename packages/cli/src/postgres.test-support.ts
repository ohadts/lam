import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { dockerProject, statusOf } from "./docker-sandbox.test-support.js";
import type { Sandbox } from "./sandbox.test-support.js";

export const repo = fileURLToPath(new URL("../../..", import.meta.url));

/** Run statements in the container of `db`, and return the rows. */
export async function sql(box: Sandbox, database: string, statements: string): Promise<string[]> {
  const id = (await statusOf(box))["db/main"]!.containerId!;
  const script = `psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d ${database} -Atq`;
  const { stdout } = await execa("docker", ["exec", "-i", id, "sh", "-c", script], {
    input: statements,
  });
  return stdout.split("\n").filter((line) => line !== "");
}

export const volumesOf = async (box: Sandbox): Promise<string[]> => {
  const { projectId } = JSON.parse(await box.read(".lam/state.json")) as { projectId: string };
  const label = `label=dev.lam.project=${projectId}`;
  const { stdout } = await execa("docker", ["volume", "ls", "-q", "--filter", label]);
  return stdout.split("\n").filter((line) => line !== "");
};

export const postgresProject = (
  // Test files run at the same time, so each one has a port of its own.
  port: number,
  user: string,
  use = "postgres@16",
  seed = "",
) =>
  dockerProject(
    `assets:\n  db:\n    use: ${use}\n    ports: { postgres: ${port} }\n    with: { databases: [orders, orders_test], user: ${user}, password: app }\n${seed}`,
  );

export const SEED = "    seed: { sql: ./lam/db/init }\n";
