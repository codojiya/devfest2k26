"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { Logo } from "@/components/Logo";
import { pickPaletteColor } from "@/lib/palette";
import type { PublicState } from "@/lib/types";

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default function StageScreenPage() {
  const [bgColor, setBgColor] = useState("#0F62FE");
  const [state, setState] = useState<PublicState | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [joinUrl, setJoinUrl] = useState<string>("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const lastStageRef = useRef<string | null>(null);
  const lastVersionRef = useRef<number>(-1);

  useEffect(() => {
    setBgColor(pickPaletteColor());
    const url =
      process.env.NEXT_PUBLIC_JOIN_URL || window.location.origin;
    setJoinUrl(url);
    QRCode.toDataURL(url, { width: 512, margin: 2 })
      .then(setQrUrl)
      .catch(() => {});

    const tick = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const res = await fetch("/api/state", { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as PublicState;
          if (!cancelled && data.version >= lastVersionRef.current) {
            const serverMs = new Date(data.serverNow).getTime();
            if (Number.isFinite(serverMs)) {
              setClockOffsetMs(serverMs - Date.now());
            }
            if (lastStageRef.current !== null && lastStageRef.current !== data.stage) {
              setBgColor((prev) => pickPaletteColor(prev));
            }
            lastStageRef.current = data.stage;
            lastVersionRef.current = data.version;
            setState(data);
          }
        }
      } catch {
        // keep last known state
      }
      if (!cancelled) {
        timerId = setTimeout(poll, 3000 + Math.floor(Math.random() * 500));
      }
    };

    poll();
    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, []);

  const remainingMs = useMemo(() => {
    const r = state?.round;
    if (!r) return 0;
    if (r.status === "paused") return r.pausedRemainingMs ?? 0;
    if (r.status === "running" && r.endsAt) {
      return Math.max(0, new Date(r.endsAt).getTime() - (nowMs + clockOffsetMs));
    }
    if (r.status === "pending") return 300_000;
    return 0;
  }, [state?.round, nowMs, clockOffsetMs]);

  const stage = state?.stage ?? "lobby";

  return (
    <main
      className="min-h-screen w-full flex flex-col items-center justify-between p-6 sm:p-10 transition-colors duration-500 relative"
      style={{ backgroundColor: bgColor }}
    >
      <div className="w-full flex items-center justify-between">
        <Logo size="lg" />
        <div className="rounded-full bg-white/95 px-5 py-2 text-lg font-black text-slate-900 shadow-lg">
          {state?.participantCount ?? 0} Players Joined
        </div>
      </div>

      <div className="w-full max-w-3xl rounded-3xl bg-white p-8 sm:p-12 shadow-2xl text-center space-y-6 my-auto">
        {stage === "lobby" && (
          <>
            <h1 className="text-4xl sm:text-5xl font-black text-slate-900">
              Growsphere Live Game Night
            </h1>
            <p className="text-xl sm:text-2xl font-semibold text-slate-600">
              Scan the QR code to join on your phone!
            </p>
            {qrUrl && (
              <div className="flex justify-center pt-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={qrUrl}
                  alt="Join QR Code"
                  className="h-64 w-64 sm:h-72 sm:w-72 rounded-2xl border-2 border-slate-200 p-2 bg-white shadow-md"
                />
              </div>
            )}
          </>
        )}

        {(stage === "A" || stage === "B") && (
          <>
            <div className="text-lg font-extrabold uppercase tracking-widest text-slate-500">
              {stage === "A"
                ? "Part A: Explain the Tech"
                : "Part B: Guess the Tech"}
            </div>
            <div className="font-mono text-7xl sm:text-8xl font-black text-slate-900">
              {state?.round ? formatCountdown(remainingMs) : "5:00"}
            </div>
            <div className="text-2xl sm:text-3xl font-extrabold text-slate-800">
              {stage === "A" ? "On Mic: " : "Player: "}
              <span className="text-slate-900">
                {state?.round?.contestantName || "Selecting..."}
              </span>
            </div>
            {state?.round?.status === "matched" && (
              <div className="rounded-2xl bg-emerald-100 p-4 text-2xl font-black text-emerald-900">
                Round Matched!
              </div>
            )}
          </>
        )}

        {stage === "C" && state && (
          <>
            <div className="text-lg font-extrabold uppercase tracking-widest text-slate-500">
              Part C: Housie
            </div>
            <div className="mx-auto flex h-36 w-36 items-center justify-center rounded-3xl bg-slate-900 text-7xl font-black text-white shadow-xl">
              {state.housie.lastNumber ?? "--"}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {state.housie.calledNumbers
                .slice(-10)
                .reverse()
                .map((n) => (
                  <span
                    key={n}
                    className="rounded-xl bg-slate-100 px-3.5 py-2 text-xl font-black text-slate-900"
                  >
                    {n}
                  </span>
                ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-left pt-2">
              {state.housie.prizes.map((p) => (
                <div
                  key={p.code}
                  className={`rounded-xl px-4 py-2.5 text-base font-bold ${
                    p.winnerName
                      ? "bg-emerald-100 text-emerald-900"
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {p.label}: {p.winnerName || "Open"}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="w-full flex items-end justify-between">
        <div className="text-base sm:text-lg font-bold text-white/95">{joinUrl}</div>
        {qrUrl && stage !== "lobby" && (
          <div className="rounded-2xl bg-white p-3 shadow-xl text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrUrl} alt="Join QR Code" className="h-36 w-36 sm:h-44 sm:w-44" />
            <div className="text-xs font-extrabold text-slate-900 mt-1">
              SCAN TO JOIN
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
