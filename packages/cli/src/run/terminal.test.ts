import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { terminalKeys } from "./keys.js";
import { terminalChoice } from "./terminal.js";

/** Stands for a terminal: both directions, with a size. */
function terminal() {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (value: boolean) => raw.push(value),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80, rows: 30 });
  let text = "";
  output.on("data", (chunk: Buffer) => (text += chunk.toString()));
  return {
    input: input as unknown as NodeJS.ReadStream,
    output: output as unknown as NodeJS.WriteStream,
    press: (keys: string) => input.write(keys),
    text: () => text,
    raw,
  };
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
const OPTIONS = [
  { value: "postgres", hint: "used in application.yml", selected: true },
  { value: "redis", hint: "a cache", selected: false },
];

it("shows a list with what is already selected, and returns the choice", async () => {
  const tty = terminal();
  const answer = terminalChoice(tty.input, tty.output)("What do you need?", OPTIONS);
  await pause();
  expect(tty.text()).toContain("What do you need?");
  expect(tty.text()).toContain("used in application.yml");
  for (const key of ["\u001B[B", " ", "\r"]) {
    tty.press(key);
    await pause();
  }
  expect((await answer)?.sort()).toEqual(["postgres", "redis"]);
});

it("returns nothing after Ctrl-C", async () => {
  const tty = terminal();
  const answer = terminalChoice(tty.input, tty.output)("What do you need?", OPTIONS);
  await pause();
  tty.press("\u0003");
  expect(await answer).toBeUndefined();
});

it("reports keys by name and gives the terminal back", async () => {
  const tty = terminal();
  const seen: string[] = [];
  const release = terminalKeys(tty.input)((key) => seen.push(key));
  for (const keys of ["l", "\u001B[A", "\u001B[B", "\u001B", "\u0003", "rq"]) {
    tty.press(keys);
    await pause();
  }
  expect(seen).toEqual(["l", "up", "down", "escape", "ctrl-c", "r", "q"]);
  release();
  tty.press("x");
  await pause();
  expect(seen).toHaveLength(7);
  expect(tty.raw).toEqual([true, false]);
});
