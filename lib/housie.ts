import crypto from "crypto";
import type { PrizeCode, TicketGrid } from "./types";

export const PRIZE_ORDER: PrizeCode[] = ["P1", "P2", "P3", "P4", "P5"];

export function getColumnRange(col: number): [number, number] {
  if (col === 0) return [1, 9];
  if (col === 8) return [80, 90];
  return [col * 10, col * 10 + 9];
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function isValidTicket(grid: TicketGrid): boolean {
  if (!Array.isArray(grid) || grid.length !== 3) return false;
  const seen = new Set<number>();

  for (let r = 0; r < 3; r++) {
    if (!Array.isArray(grid[r]) || grid[r].length !== 9) return false;
    let rowCount = 0;
    for (let c = 0; c < 9; c++) {
      const val = grid[r][c];
      if (val !== null) {
        if (!Number.isInteger(val)) return false;
        const [min, max] = getColumnRange(c);
        if (val < min || val > max) return false;
        if (seen.has(val)) return false;
        seen.add(val);
        rowCount++;
      }
    }
    if (rowCount !== 5) return false;
  }

  if (seen.size !== 15) return false;

  for (let c = 0; c < 9; c++) {
    const colVals: number[] = [];
    for (let r = 0; r < 3; r++) {
      const v = grid[r][c];
      if (v !== null) colVals.push(v);
    }
    if (colVals.length < 1) return false;
    for (let i = 1; i < colVals.length; i++) {
      if (colVals[i] <= colVals[i - 1]) return false;
    }
  }

  return true;
}

export function countMarked(grid: TicketGrid, calledSet: Set<number>): number {
  let count = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 9; c++) {
      const v = grid[r][c];
      if (v !== null && calledSet.has(v)) {
        count++;
      }
    }
  }
  return count;
}

export function evaluateTicketPrizes(
  grid: TicketGrid,
  calledSet: Set<number>
): PrizeCode[] {
  const won: PrizeCode[] = [];
  let totalMarked = 0;
  const rowMarked = [0, 0, 0];

  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 9; c++) {
      const v = grid[r][c];
      if (v !== null && calledSet.has(v)) {
        totalMarked++;
        rowMarked[r]++;
      }
    }
  }

  if (totalMarked >= 5) won.push("P1");
  if (rowMarked[0] === 5) won.push("P2");
  if (rowMarked[1] === 5) won.push("P3");
  if (rowMarked[2] === 5) won.push("P4");
  if (totalMarked === 15) won.push("P5");

  return won;
}

export function ticketSignature(grid: TicketGrid): string {
  const canonical = grid.flat().map((n) => (n === null ? 0 : n)).join(",");
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

function generateBaseLayout(calledSet?: Set<number>): number[][] {
  // Returns 3x9 boolean-like matrix (0 or 1) with 5 per row and >=1 per col
  const uncalledPerCol = new Array(9).fill(10);
  if (calledSet && calledSet.size > 0) {
    for (let c = 0; c < 9; c++) {
      const [min, max] = getColumnRange(c);
      let cnt = 0;
      for (let n = min; n <= max; n++) {
        if (!calledSet.has(n)) cnt++;
      }
      uncalledPerCol[c] = cnt;
    }
  }

  for (let attempt = 0; attempt < 50; attempt++) {
    const colCounts = new Array(9).fill(1);
    let remaining = 6;
    while (remaining > 0) {
      // Prefer columns that have enough uncalled numbers for another slot
      const eligible = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter(
        (c) => colCounts[c] < 3 && uncalledPerCol[c] > colCounts[c]
      );
      const fallback = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter(
        (c) => colCounts[c] < 3
      );
      const pool = eligible.length > 0 ? eligible : fallback;
      const c = pool[Math.floor(Math.random() * pool.length)];
      colCounts[c]++;
      remaining--;
    }

    const layout = [
      new Array(9).fill(0),
      new Array(9).fill(0),
      new Array(9).fill(0),
    ];
    const rowCounts = [0, 0, 0];

    // Assign columns with largest counts first
    const colsByCount = [0, 1, 2, 3, 4, 5, 6, 7, 8].sort(
      (a, b) => colCounts[b] - colCounts[a] || Math.random() - 0.5
    );

    let ok = true;
    for (const c of colsByCount) {
      const need = colCounts[c];
      if (need === 3) {
        if (rowCounts[0] >= 5 || rowCounts[1] >= 5 || rowCounts[2] >= 5) {
          ok = false;
          break;
        }
        layout[0][c] = 1;
        layout[1][c] = 1;
        layout[2][c] = 1;
        rowCounts[0]++;
        rowCounts[1]++;
        rowCounts[2]++;
      } else {
        // Pick `need` rows with smallest current rowCounts
        const availableRows = shuffle([0, 1, 2])
          .filter((r) => rowCounts[r] < 5)
          .sort((a, b) => rowCounts[a] - rowCounts[b]);
        if (availableRows.length < need) {
          ok = false;
          break;
        }
        for (let i = 0; i < need; i++) {
          const r = availableRows[i];
          layout[r][c] = 1;
          rowCounts[r]++;
        }
      }
    }

    if (ok && rowCounts[0] === 5 && rowCounts[1] === 5 && rowCounts[2] === 5) {
      return layout;
    }
  }

  throw new Error("Failed to generate valid Tambola layout");
}

function generateRawTicket(calledSet: Set<number>): TicketGrid {
  const layout = generateBaseLayout(calledSet);
  const grid: TicketGrid = [
    new Array(9).fill(null),
    new Array(9).fill(null),
    new Array(9).fill(null),
  ];

  for (let c = 0; c < 9; c++) {
    const [min, max] = getColumnRange(c);
    const uncalled: number[] = [];
    const called: number[] = [];
    for (let n = min; n <= max; n++) {
      if (calledSet.has(n)) called.push(n);
      else uncalled.push(n);
    }
    const rows: number[] = [];
    for (let r = 0; r < 3; r++) {
      if (layout[r][c] === 1) rows.push(r);
    }
    // Prefer uncalled numbers first so we start with <= target premarked
    const combined = [...shuffle(uncalled), ...shuffle(called)];
    const chosen = combined.slice(0, rows.length).sort((a, b) => a - b);
    for (let i = 0; i < rows.length; i++) {
      grid[rows[i]][c] = chosen[i];
    }
  }

  return grid;
}

function sortColumnInPlace(grid: TicketGrid, col: number): void {
  const rows: number[] = [];
  const vals: number[] = [];
  for (let r = 0; r < 3; r++) {
    const v = grid[r][col];
    if (v !== null) {
      rows.push(r);
      vals.push(v);
    }
  }
  vals.sort((a, b) => a - b);
  for (let i = 0; i < rows.length; i++) {
    grid[rows[i]][col] = vals[i];
  }
}

/**
 * Generates a valid 90-number Tambola ticket.
 * For late joiners, swaps numbers within columns so that:
 * - premarkedCount === Math.min(4, calledNumbers.size)
 * - No prize is already completed
 * - Grid remains 100% valid
 */
export function generateTicket(calledNumbers: number[] | Set<number> = []): {
  grid: TicketGrid;
  premarkedCount: number;
  signature: string;
} {
  const calledSet =
    calledNumbers instanceof Set ? calledNumbers : new Set(calledNumbers);
  const target = Math.min(4, calledSet.size);

  for (let attempt = 0; attempt < 200; attempt++) {
    const grid = generateRawTicket(calledSet);

    if (calledSet.size > 0) {
      let current = countMarked(grid, calledSet);
      let safety = 0;

      while (current !== target && safety < 100) {
        safety++;
        const wantMore = current < target;
        const candidateCols = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8]);
        let swapped = false;

        for (const c of candidateCols) {
          const [min, max] = getColumnRange(c);
          const onTicket = new Set<number>();
          const rowsInCol: number[] = [];
          for (let r = 0; r < 3; r++) {
            const v = grid[r][c];
            if (v !== null) {
              onTicket.add(v);
              rowsInCol.push(r);
            }
          }

          if (wantMore) {
            // Find an uncalled number on ticket and a called number not on ticket in this column
            const replaceableRows = rowsInCol.filter(
              (r) => !calledSet.has(grid[r][c]!)
            );
            const availableCalled: number[] = [];
            for (let n = min; n <= max; n++) {
              if (calledSet.has(n) && !onTicket.has(n)) availableCalled.push(n);
            }
            if (replaceableRows.length > 0 && availableCalled.length > 0) {
              const r = pickRandom(replaceableRows);
              grid[r][c] = pickRandom(availableCalled);
              sortColumnInPlace(grid, c);
              current++;
              swapped = true;
              break;
            }
          } else {
            // Find a called number on ticket and an uncalled number not on ticket in this column
            const replaceableRows = rowsInCol.filter((r) =>
              calledSet.has(grid[r][c]!)
            );
            const availableUncalled: number[] = [];
            for (let n = min; n <= max; n++) {
              if (!calledSet.has(n) && !onTicket.has(n)) {
                availableUncalled.push(n);
              }
            }
            if (replaceableRows.length > 0 && availableUncalled.length > 0) {
              const r = pickRandom(replaceableRows);
              grid[r][c] = pickRandom(availableUncalled);
              sortColumnInPlace(grid, c);
              current--;
              swapped = true;
              break;
            }
          }
        }

        if (!swapped) break;
      }
    }

    const premarkedCount = countMarked(grid, calledSet);
    if (
      premarkedCount === target &&
      premarkedCount <= 4 &&
      isValidTicket(grid) &&
      evaluateTicketPrizes(grid, calledSet).length === 0
    ) {
      return {
        grid,
        premarkedCount,
        signature: ticketSignature(grid),
      };
    }
  }

  throw new Error("Could not generate late-joiner ticket within attempt limit");
}
