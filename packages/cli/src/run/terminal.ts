import { multiselect, isCancel } from "@clack/prompts";
import type { Services } from "../context.js";

/** Checkboxes in the terminal. Resolves to undefined when the user cancels. */
export const terminalChoice =
  (input: NodeJS.ReadStream, output: NodeJS.WriteStream): NonNullable<Services["choose"]> =>
  async (message, options) => {
    const chosen = await multiselect({
      message,
      options: options.map(({ value, hint }) => ({ value, label: value, hint })),
      initialValues: options.filter(({ selected }) => selected).map(({ value }) => value),
      required: false,
      maxItems: 16,
      input,
      output,
    });
    return isCancel(chosen) ? undefined : chosen;
  };
