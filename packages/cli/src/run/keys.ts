import type { Services } from "../context.js";

/** Report single keys until the returned function is called. Ctrl-C arrives as a key too. */
export const terminalKeys =
  (input: NodeJS.ReadStream): NonNullable<Services["keys"]> =>
  (onKey) => {
    const listen = (data: Buffer): void => {
      const text = data.toString("utf8");
      const name = { "\u001B[A": "up", "\u001B[B": "down", "\u0003": "ctrl-c", "\u001B": "escape" }[
        text
      ];
      if (name !== undefined) onKey(name);
      else for (const key of text) onKey(key);
    };
    input.setRawMode(true);
    input.on("data", listen);
    input.resume();
    return () => {
      input.off("data", listen);
      input.setRawMode(false);
      input.pause();
    };
  };
