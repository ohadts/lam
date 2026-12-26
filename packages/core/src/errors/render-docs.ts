import { ERROR_CODES } from "./codes.js";

/** Content of docs/errors.md. */
export function renderErrorDocs(): string {
  const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("<", "&lt;");
  const rows = Object.entries(ERROR_CODES).map(
    ([code, info]) =>
      `| \`${code}\` | ${info.exitCode} | ${cell(info.description)} | ${cell(info.hint)} |`,
  );
  return [
    "# Error codes",
    "",
    "<!-- Generated from packages/core/src/errors/codes.ts by `pnpm generate`. Do not edit. -->",
    "",
    "Every error lamctl reports has a stable code. The exit code is what the `lamctl` process returns.",
    "",
    "| Code | Exit | Meaning | What to do |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}
