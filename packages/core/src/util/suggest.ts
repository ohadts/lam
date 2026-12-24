/** Levenshtein distance between two strings. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min(substitution, previous[j]! + 1, current[j - 1]! + 1));
    }
    previous = current;
  }
  return previous[b.length]!;
}

const MAX_DISTANCE = 2;

/** The closest candidate within two edits, or undefined when nothing is similar. */
export function closest(input: string, candidates: Iterable<string>): string | undefined {
  let best: { name: string; distance: number } | undefined;
  for (const name of candidates) {
    const distance = editDistance(input.toLowerCase(), name.toLowerCase());
    // For very short words two edits would match anything.
    if (distance > MAX_DISTANCE || distance >= Math.min(input.length, name.length)) continue;
    if (!best || distance < best.distance) best = { name, distance };
  }
  return best?.name;
}

/** "did you mean `x`?", falling back to the list of valid names. */
export function suggestionHint(input: string, candidates: Iterable<string>, what: string): string {
  const names = [...candidates];
  const match = closest(input, names);
  if (match !== undefined) return `did you mean \`${match}\`?`;
  return names.length > 0 ? `valid ${what}: ${names.join(", ")}` : `there are no ${what} here`;
}
