"use client";

import { useEffect, useState } from "react";
import type { TicketGrid } from "@/lib/types";

export function HousieTicket({
  grid,
  calledNumbers,
  compact = false,
  interactive = false,
  ticketId,
}: {
  grid: TicketGrid;
  calledNumbers: number[];
  compact?: boolean;
  interactive?: boolean;
  ticketId?: string;
}) {
  const calledSet = new Set(calledNumbers);
  const [manualMarks, setManualMarks] = useState<Set<number>>(new Set());
  const [autoMark, setAutoMark] = useState(false);
  const [rejectedCell, setRejectedCell] = useState<number | null>(null);

  useEffect(() => {
    if (!interactive || !ticketId) return;
    try {
      const saved = window.localStorage.getItem(`gs_housie_marks_${ticketId}`);
      if (saved) {
        const parsed = JSON.parse(saved) as number[];
        if (Array.isArray(parsed)) {
          setManualMarks(new Set(parsed));
        }
      }
    } catch {
      // ignore storage errors
    }
  }, [interactive, ticketId]);

  const persistMarks = (next: Set<number>) => {
    if (!ticketId) return;
    try {
      window.localStorage.setItem(
        `gs_housie_marks_${ticketId}`,
        JSON.stringify(Array.from(next))
      );
    } catch {
      // ignore storage errors
    }
  };

  const handleCellTap = (cell: number | null) => {
    if (!interactive || cell === null || autoMark) return;
    if (!calledSet.has(cell)) {
      setRejectedCell(cell);
      setTimeout(() => {
        setRejectedCell((curr) => (curr === cell ? null : curr));
      }, 900);
      return;
    }

    setManualMarks((prev) => {
      const next = new Set(prev);
      if (next.has(cell)) {
        next.delete(cell);
      } else {
        next.add(cell);
      }
      persistMarks(next);
      return next;
    });
  };

  return (
    <div className="w-full space-y-2">
      {interactive && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-bold text-slate-600">
            {rejectedCell !== null ? (
              <span className="text-red-600">
                {rejectedCell} hasn&apos;t been called yet!
              </span>
            ) : autoMark ? (
              "Auto-marking called numbers"
            ) : (
              "Tap called numbers to mark them"
            )}
          </span>
          <button
            type="button"
            onClick={() => setAutoMark((v) => !v)}
            className={`rounded-full px-3 py-1 font-bold transition ${
              autoMark
                ? "bg-emerald-600 text-white"
                : "bg-slate-200 text-slate-800"
            }`}
          >
            Auto-mark: {autoMark ? "On" : "Off"}
          </button>
        </div>
      )}

      <div className="w-full overflow-hidden rounded-2xl border-2 border-slate-900 bg-slate-50 shadow-sm">
        <div className="grid grid-cols-9 divide-x divide-y divide-slate-300">
          {grid.map((row, rIdx) =>
            row.map((cell, cIdx) => {
              const isCalled = cell !== null && calledSet.has(cell);
              const isMarked =
                cell !== null &&
                (interactive && !autoMark
                  ? manualMarks.has(cell) && isCalled
                  : isCalled);
              const isRejected = cell !== null && rejectedCell === cell;

              if (interactive && cell !== null) {
                return (
                  <button
                    key={`${rIdx}-${cIdx}`}
                    type="button"
                    onClick={() => handleCellTap(cell)}
                    className={`flex items-center justify-center font-black select-none transition active:scale-95 h-14 sm:h-16 md:h-20 text-lg sm:text-2xl ${
                      isMarked
                        ? "bg-emerald-600 text-white"
                        : isRejected
                        ? "bg-red-100 text-red-700"
                        : "bg-white text-slate-900 hover:bg-slate-100"
                    }`}
                  >
                    {cell}
                  </button>
                );
              }

              return (
                <div
                  key={`${rIdx}-${cIdx}`}
                  className={`flex items-center justify-center font-bold select-none ${
                    compact
                      ? "h-8 text-xs"
                      : "h-14 sm:h-16 md:h-20 text-lg sm:text-2xl font-black"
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
    </div>
  );
}
