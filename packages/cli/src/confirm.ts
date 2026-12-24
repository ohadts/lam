import { createInterface } from "node:readline";
import { LamError } from "@lam/core";
import type { Context } from "./context.js";
import type { Output } from "./reporter.js";

/**
 * Ask before something that cannot be undone, naming what it affects (specs/02). Without a
 * terminal the user has to say --yes beforehand.
 */
export async function confirm(
  { flags, services, reporter }: Context,
  question: string,
  affected: readonly string[],
): Promise<boolean> {
  if (flags.yes) return true;
  const list = affected.map((item) => `  ${item}`).join("\n");
  if (!services.ask || flags.json) {
    throw new LamError("LAM_E_CONFIRMATION_REQUIRED", `${question}\n${list}`);
  }
  const agreed = /^y(es)?$/i.test((await services.ask(`${question}\n${list}\n[y/N] `)).trim());
  if (!agreed) reporter.notice("cancelled");
  return agreed;
}

export function terminalPrompt(
  stdin: NodeJS.ReadStream,
  stderr: Output,
  signal: AbortSignal | undefined,
): ((question: string) => Promise<string>) | undefined {
  if (!stdin.isTTY || !stderr.isTTY) return undefined;
  return (question) =>
    new Promise((resolve, reject) => {
      // Readline would echo into the output, so the question is written separately.
      stderr.write(question);
      const prompt = createInterface({ input: stdin });
      let answer = "";
      const cancel = (): void => {
        reject(new LamError("LAM_E_INTERRUPTED", "interrupted"));
        prompt.close();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      prompt.once("line", (line) => {
        answer = line;
        prompt.close();
      });
      // Also when the input ends, which counts as no.
      prompt.once("close", () => {
        signal?.removeEventListener("abort", cancel);
        resolve(answer);
      });
    });
}
