import { describe, expect, it } from "vitest";
import { isGuessCorrect, normalizeGuess } from "@/lib/rounds";

describe("Guess normalization and matching", () => {
  it("normalizes case, punctuation, extra whitespace, and hyphens", () => {
    expect(normalizeGuess("  Next.js!!  ")).toBe("next js");
    expect(isGuessCorrect("  next.js! ", "Next.js", ["NextJS", "Next"])).toBe(
      true
    );
    expect(isGuessCorrect("NEXTJS", "Next.js", ["NextJS"])).toBe(true);
    expect(isGuessCorrect("k8s", "Kubernetes", ["k8s"])).toBe(true);
    expect(
      isGuessCorrect("blue-green deployment", "Blue Green Deployment", [
        "Blue-Green Deployment",
      ])
    ).toBe(true);
    expect(
      isGuessCorrect("bluegreendeployment", "Blue Green Deployment")
    ).toBe(true);
  });

  it("allows edit distance 1 ONLY for targets >= 8 chars long", () => {
    // "typescript" (10 chars) -> 1 typo allowed
    expect(isGuessCorrect("typescrip", "TypeScript", ["TS"])).toBe(true);
    expect(isGuessCorrect("typescrpt", "TypeScript", ["TS"])).toBe(true);
    // 2 typos rejected
    expect(isGuessCorrect("typexcrpt", "TypeScript", ["TS"])).toBe(false);

    // "react" (5 chars) -> 1 typo NOT allowed
    expect(isGuessCorrect("reac", "React", ["ReactJS"])).toBe(false);
    expect(isGuessCorrect("reakt", "React", ["ReactJS"])).toBe(false);
    // "git" (3 chars) -> 1 typo NOT allowed
    expect(isGuessCorrect("got", "Git")).toBe(false);
  });

  it("rejects empty or unrelated guesses", () => {
    expect(isGuessCorrect("", "Python", ["Py"])).toBe(false);
    expect(isGuessCorrect("   ...  ", "Python", ["Py"])).toBe(false);
    expect(isGuessCorrect("Java", "JavaScript", ["JS"])).toBe(false);
  });
});
