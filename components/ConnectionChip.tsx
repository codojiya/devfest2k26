"use client";

export function ConnectionChip({ connected }: { connected: boolean }) {
  return (
    <div className="inline-flex items-center gap-1.5 rounded-full bg-black/25 px-3 py-1 text-xs font-semibold text-white backdrop-blur-sm">
      <span
        className={`h-2.5 w-2.5 rounded-full ${
          connected ? "bg-emerald-400" : "bg-amber-400 animate-pulse"
        }`}
      />
      <span>{connected ? "Live" : "Reconnecting..."}</span>
    </div>
  );
}
