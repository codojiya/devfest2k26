import { describe, expect, it } from "vitest";
import { SEED_WORDS } from "@/lib/seed-words";

function containsWholeTermOrAlias(meaning: string, candidate: string): boolean {
  const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i");
  return regex.test(meaning);
}

describe("Tech word bank", () => {
  it("has at least 100 unique terms", () => {
    expect(SEED_WORDS.length).toBeGreaterThanOrEqual(100);
    const terms = new Set(SEED_WORDS.map((w) => w.term.toLowerCase()));
    expect(terms.size).toBe(SEED_WORDS.length);
  });

  it("no meaning contains its own term or aliases", () => {
    const leaks: string[] = [];
    for (const w of SEED_WORDS) {
      if (containsWholeTermOrAlias(w.meaning, w.term)) {
        leaks.push(`${w.term}: meaning contains term "${w.term}"`);
      }
      for (const alias of w.aliases) {
        if (containsWholeTermOrAlias(w.meaning, alias)) {
          leaks.push(`${w.term}: meaning contains alias "${alias}"`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });
});
