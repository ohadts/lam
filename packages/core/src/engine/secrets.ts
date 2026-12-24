import { MASK } from "../plan/plan.js";
import { isRecord } from "../util/data.js";

/** Shorter values would hide unrelated text without protecting anything. */
const MIN_LENGTH = 4;

/** Every secret text in some data, longest first. */
function secretTexts(data: unknown): string[] {
  const found = new Set<string>();
  const visit = (value: unknown, secret: boolean): void => {
    if (Array.isArray(value)) value.forEach((item) => visit(item, secret));
    else if (isRecord(value)) {
      const evaluated = typeof value.secret === "boolean" && Object.hasOwn(value, "value");
      if (evaluated) visit(value.value, secret || value.secret === true);
      else Object.values(value).forEach((item) => visit(item, secret));
    } else if (secret && (typeof value === "string" || typeof value === "number")) {
      if (String(value).length >= MIN_LENGTH) found.add(String(value));
    }
  };
  visit(data, false);
  return [...found].sort((a, b) => b.length - a.length);
}

/** A function that hides the secrets of a plan in text that comes from containers. */
export function secretMasker(data: unknown): (text: string) => string {
  const secrets = secretTexts(data);
  return (text) => secrets.reduce((result, secret) => result.replaceAll(secret, MASK), text);
}
