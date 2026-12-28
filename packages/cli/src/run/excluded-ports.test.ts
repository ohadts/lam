import { expect, it } from "vitest";
import { parseExcludedPorts, readExcludedPorts } from "./excluded-ports.js";

it("AC-02.5: reads the port ranges Windows keeps, whatever the language of the headings", () => {
  const output = `\r
Protokoll tcp Portausschlussbereiche\r
\r
Startport    Endport\r
----------    --------\r
      5357        5357\r
     50000       50059     *\r
\r
* - Verwaltete Portausschlüsse.\r
`;
  expect(parseExcludedPorts(output)).toEqual([
    [5357, 5357],
    [50000, 50059],
  ]);
  expect(parseExcludedPorts("")).toEqual([]);
});

it("asks nobody on other systems", async () => {
  expect(await readExcludedPorts("linux")).toEqual([]);
});
