"use client";

import type { TicketGrid } from "@/lib/types";

export function HousieTicket({
  grid,
  calledNumbers,
  compact = false,
}: {
  grid: TicketGrid;
  calledNumbers: number[];
  compact?: boolean;
}) {
  const calledSet = new Set(calledNumbers);

  return (
    <div className="w-full overflow-hidden rounded-xl border-2 border-slate-900 bg-slate-50">
      <div className="grid grid-cols-9 divide-x divide-y divide-slate-300">
        {grid.map((row, rIdx) =>
          row.map((cell, cIdx) => {
            const isMarked = cell !== null && calledSet.has(cell);
            return (
              <div
                key={`${rIdx}-${cIdx}`}
                className={`flex items-center justify-center font-bold select-none ${
                  compact ? "h-8 text-xs" : "h-11 sm:h-12 text-sm sm:text-base"
                } ${
                  cell === null
                    ? "bg-slate-200/70 text-transparent"
                    : isMarked
                    ? "bg-emerald-600 text-white"
                    : "bg-white text-slate-900"
                }`}
              >
                {cell ?? ""}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
