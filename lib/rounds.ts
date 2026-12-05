/**
 * Guess normalization and matching for Part A & Part B.
 * Rules (Section 6):
 * - lowercase, trim, collapse spaces, strip punctuation
 * - compare also with spaces/hyphens removed
 * - match against term or any alias
 * - allow Levenshtein edit distance <= 1 only for targets >= 8 chars long
 */

export function normalizeGuess(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function compactGuess(input: string): string {
  return normalizeGuess(input).replace(/[\s-]+/g, "");
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + cost
      );
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }

  return prev[b.length];
}

export function isGuessCorrect(
  guessText: string,
  term: string,
  aliases: string[] = []
): boolean {
  const normGuess = normalizeGuess(guessText);
  const compGuess = compactGuess(guessText);
  if (!normGuess || !compGuess) return false;

  const targets = [term, ...aliases];
  for (const target of targets) {
    const normTarget = normalizeGuess(target);
    const compTarget = compactGuess(target);
    if (!normTarget || !compTarget) continue;

    if (normGuess === normTarget || compGuess === compTarget) {
      return true;
    }

    if (compTarget.length >= 8 && Math.abs(compGuess.length - compTarget.length) <= 1) {
      if (levenshtein(compGuess, compTarget) <= 1) {
        return true;
      }
    }
  }

  return false;
}
