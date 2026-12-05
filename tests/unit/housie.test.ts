import { describe, expect, it } from "vitest";
import {
  countMarked,
  evaluateTicketPrizes,
  generateTicket,
  getColumnRange,
  isValidTicket,
} from "@/lib/housie";
import type { TicketGrid } from "@/lib/types";

describe("Housie ticket generator & prize evaluator", () => {
  it("generates 10,000 valid tickets across random called sets with <= 4 premarked and no instant prize", () => {
    const allNumbers = Array.from({ length: 90 }, (_, i) => i + 1);

    for (let i = 0; i < 10_000; i++) {
      // Vary called count from 0 to 70 (realistic Housie range where >=20 uncalled exist)
      const calledCount = i % 71;
      const called = new Set<number>();
      while (called.size < calledCount) {
        called.add(allNumbers[Math.floor(Math.random() * 90)]);
      }

      const { grid, premarkedCount, signature } = generateTicket(called);

      expect(isValidTicket(grid)).toBe(true);
      expect(signature.length).toBeGreaterThan(0);

      // Verify 3x9, 5 per row, 15 total, column ranges, sorted columns
      let total = 0;
      const seen = new Set<number>();
      for (let r = 0; r < 3; r++) {
        let rowCount = 0;
        for (let c = 0; c < 9; c++) {
          const val = grid[r][c];
          if (val !== null) {
            rowCount++;
            total++;
            seen.add(val);
            const [min, max] = getColumnRange(c);
            expect(val).toBeGreaterThanOrEqual(min);
            expect(val).toBeLessThanOrEqual(max);
          }
        }
        expect(rowCount).toBe(5);
      }
      expect(total).toBe(15);
      expect(seen.size).toBe(15);

      for (let c = 0; c < 9; c++) {
        const colNums: number[] = [];
        for (let r = 0; r < 3; r++) {
          if (grid[r][c] !== null) colNums.push(grid[r][c]!);
        }
        expect(colNums.length).toBeGreaterThanOrEqual(1);
        for (let k = 1; k < colNums.length; k++) {
          expect(colNums[k]).toBeGreaterThan(colNums[k - 1]);
        }
      }

      const actualMarked = countMarked(grid, called);
      expect(premarkedCount).toBe(actualMarked);
      expect(premarkedCount).toBe(Math.min(4, calledCount));
      expect(premarkedCount).toBeLessThanOrEqual(4);
      expect(evaluateTicketPrizes(grid, called)).toEqual([]);
    }
  });

  it("evaluates P1, P2, P3, P4, P5 accurately including partial rows and null cells", () => {
    const grid: TicketGrid = [
      [1, 12, null, 34, null, 55, null, 71, null],
      [null, 15, 22, null, 41, null, 63, null, 82],
      [5, null, 28, null, 49, 59, null, null, 90],
    ];

    expect(isValidTicket(grid)).toBe(true);

    // 4 numbers marked -> no prize
    expect(evaluateTicketPrizes(grid, new Set([1, 12, 15, 5]))).toEqual([]);

    // 5 numbers across rows -> P1 only
    expect(evaluateTicketPrizes(grid, new Set([1, 12, 15, 5, 90]))).toEqual([
      "P1",
    ]);

    // Top line complete (1,12,34,55,71) -> P1 + P2
    expect(
      evaluateTicketPrizes(grid, new Set([1, 12, 34, 55, 71]))
    ).toEqual(["P1", "P2"]);

    // Middle line complete -> P1 + P3
    expect(
      evaluateTicketPrizes(grid, new Set([15, 22, 41, 63, 82]))
    ).toEqual(["P1", "P3"]);

    // Bottom line complete -> P1 + P4
    expect(
      evaluateTicketPrizes(grid, new Set([5, 28, 49, 59, 90]))
    ).toEqual(["P1", "P4"]);

    // All 15 -> P1, P2, P3, P4, P5
    const all15 = new Set([
      1, 12, 34, 55, 71, 15, 22, 41, 63, 82, 5, 28, 49, 59, 90,
    ]);
    expect(evaluateTicketPrizes(grid, all15)).toEqual([
      "P1",
      "P2",
      "P3",
      "P4",
      "P5",
    ]);
  });
});
