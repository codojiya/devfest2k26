"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { HousieTicket } from "./HousieTicket";
import { Logo } from "./Logo";
import { pickPaletteColor } from "@/lib/palette";
import type { GameStage, PrizeCode, TicketGrid } from "@/lib/types";

interface AdminOverview {
  serverNow: string;
  sessionId: string;
  sessionStatus: string;
  stage: GameStage;
  version: number;
  participantCount: number;
  participants: Array<{
    id: string;
    name: string;
    joinSeq: number;
    joinedAt: string;
    hasTicket: boolean;
    markedCount: number;
  }>;
  round: {
    id: string;
    stage: "A" | "B";
    status: string;
    term: string;
    meaning: string;
    aliases: string[];
    contestantId: string | null;
    contestantName: string | null;
    startedAt: string | null;
    endsAt: string | null;
    pausedRemainingMs: number | null;
    durationMs: number;
    guessCount: number;
    winner: {
      name: string;
      guessText: string;
      guessedAt: string;
    } | null;
    recentGuesses: Array<{
      id: string;
      participantName: string;
      guessText: string;
      isCorrect: boolean;
      createdAt: string;
    }>;
  } | null;
  housie: {
    calledNumbers: number[];
    lastNumber: number | null;
    prizes: Array<{
      code: PrizeCode;
      label: string;
      winnerName: string | null;
      grid: TicketGrid | null;
    }>;
    ended: boolean;
  };
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function AdminDashboard() {
  const [bgColor] = useState(() => pickPaletteColor());
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginLoading, setLoginLoading] = useState(false);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [activeTab, setActiveTab] = useState<"A" | "B" | "C">("A");
  const [search, setSearch] = useState("");
  const [manualNumber, setManualNumber] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmNewGame, setConfirmNewGame] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [clockOffsetMs, setClockOffsetMs] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const joinUrl =
      process.env.NEXT_PUBLIC_JOIN_URL ||
      (typeof window !== "undefined" ? window.location.origin : "");
    if (!joinUrl) return;
    QRCode.toDataURL(joinUrl, { width: 512, margin: 2 })
      .then(setQrDataUrl)
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/admin/login")
      .then((r) => r.json())
      .then((d) => setAuthenticated(Boolean(d.authenticated)))
      .catch(() => setAuthenticated(false));
  }, []);

  const fetchOverview = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/overview", { cache: "no-store" });
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as AdminOverview;
      setOverview(data);
      const serverMs = new Date(data.serverNow).getTime();
      if (Number.isFinite(serverMs)) {
        setClockOffsetMs(serverMs - Date.now());
      }
    } catch {
      // ignore transient poll error
    }
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    fetchOverview();
    const id = setInterval(fetchOverview, 2000);
    return () => clearInterval(id);
  }, [authenticated, fetchOverview]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginLoading(true);
    setLoginError(null);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLoginError(data.error || "Invalid password");
        return;
      }
      setAuthenticated(true);
      setPassword("");
    } catch {
      setLoginError("Network error");
    } finally {
      setLoginLoading(false);
    }
  };

  const runAction = async (payload: Record<string, unknown>) => {
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await fetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.error || "Action failed");
      } else {
        await fetchOverview();
      }
    } catch {
      setActionError("Network error");
    } finally {
      setActionBusy(false);
    }
  };

  const filteredParticipants = useMemo(() => {
    const list = overview?.participants ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((p) => p.name.toLowerCase().includes(q));
  }, [overview?.participants, search]);

  const remainingMs = useMemo(() => {
    const r = overview?.round;
    if (!r) return 0;
    if (r.status === "paused") return r.pausedRemainingMs ?? 0;
    if (r.status === "running" && r.endsAt) {
      return Math.max(0, new Date(r.endsAt).getTime() - (nowMs + clockOffsetMs));
    }
    if (r.status === "pending") return r.durationMs;
    return 0;
  }, [overview?.round, nowMs, clockOffsetMs]);

  if (authenticated === null) {
    return (
      <main
        className="min-h-screen w-full flex flex-col items-center justify-center p-6"
        style={{ backgroundColor: bgColor }}
      >
        <Logo size="lg" />
      </main>
    );
  }

  if (!authenticated) {
    return (
      <main
        className="min-h-screen w-full flex flex-col items-center justify-between p-5"
        style={{ backgroundColor: bgColor }}
      >
        <div className="pt-2">
          <Logo />
        </div>
        <form
          onSubmit={handleLogin}
          className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl space-y-5 my-auto"
        >
          <h1 className="text-2xl font-extrabold text-center text-slate-900">
            Admin Control Room
          </h1>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter admin password"
            autoFocus
            className="w-full min-h-[52px] rounded-2xl border-2 border-slate-300 px-4 text-lg font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
          />
          {loginError && (
            <p className="text-sm font-semibold text-red-600 text-center">
              {loginError}
            </p>
          )}
          <button
            type="submit"
            disabled={loginLoading}
            className="w-full min-h-[52px] rounded-2xl bg-slate-900 px-6 py-3 text-lg font-extrabold text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {loginLoading ? "Checking..." : "Unlock"}
          </button>
        </form>
        <div className="h-4" />
      </main>
    );
  }

  const round = overview?.round ?? null;

  return (
    <main
      className="min-h-screen w-full flex flex-col items-center p-3 sm:p-6 space-y-4"
      style={{ backgroundColor: bgColor }}
    >
      <div className="w-full max-w-2xl flex items-center justify-between">
        <Logo />
        <div className="rounded-full bg-white px-4 py-1.5 text-sm font-extrabold text-slate-900 shadow">
          {overview?.participantCount ?? 0} Joined
        </div>
      </div>

      <div className="w-full max-w-2xl rounded-3xl bg-white p-4 sm:p-6 shadow-2xl space-y-5">
        {actionError && (
          <div className="rounded-xl bg-red-100 p-3 text-sm font-bold text-red-900">
            {actionError}
          </div>
        )}

        {/* Stage Switcher */}
        <div className="grid grid-cols-4 gap-2">
          {(["lobby", "A", "B", "C"] as GameStage[]).map((st) => (
            <button
              key={st}
              type="button"
              disabled={actionBusy}
              onClick={() => {
                runAction({ action: "setStage", stage: st });
                if (st === "A" || st === "B" || st === "C") {
                  setActiveTab(st);
                }
              }}
              className={`min-h-[48px] rounded-xl font-extrabold text-sm sm:text-base transition ${
                overview?.stage === st
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-800 hover:bg-slate-200"
              }`}
            >
              {st === "lobby" ? "Lobby" : `Part ${st}`}
            </button>
          ))}
        </div>

        {/* Control Tabs */}
        <div className="flex border-b border-slate-200">
          {(["A", "B", "C"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`flex-1 py-2.5 text-sm font-extrabold border-b-2 ${
                activeTab === tab
                  ? "border-slate-900 text-slate-900"
                  : "border-transparent text-slate-400"
              }`}
            >
              Part {tab} Controls
            </button>
          ))}
        </div>

        {/* Part A & B Controls */}
        {(activeTab === "A" || activeTab === "B") && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  runAction({ action: "startRound", stage: activeTab })
                }
                className="flex-1 min-h-[48px] rounded-xl bg-slate-900 px-4 font-extrabold text-white"
              >
                {round && round.stage === activeTab
                  ? `Next Part ${activeTab} Round`
                  : `Start Part ${activeTab} Round`}
              </button>
              {round && round.stage === activeTab && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() =>
                    runAction({ action: "endRound", roundId: round.id })
                  }
                  className="min-h-[48px] rounded-xl bg-slate-200 px-4 font-bold text-slate-900"
                >
                  Skip Round
                </button>
              )}
            </div>

            {round && round.stage === activeTab && (
              <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase text-slate-500">
                    Status: {round.status.toUpperCase()}
                  </span>
                  <span className="font-mono text-xl font-black text-slate-900">
                    {formatCountdown(remainingMs)}
                  </span>
                </div>

                <div>
                  <div className="text-2xl font-black text-slate-900">
                    {round.term}
                  </div>
                  <div className="text-sm text-slate-700">{round.meaning}</div>
                </div>

                <div className="text-sm font-semibold text-slate-700">
                  {activeTab === "A" ? "Contestant" : "Player"}:{" "}
                  <span className="font-bold text-slate-900">
                    {round.contestantName || "None assigned"}
                  </span>
                </div>

                {round.winner && (
                  <div className="rounded-xl bg-emerald-100 p-3 text-sm font-bold text-emerald-900">
                    🏆 Winner: {round.winner.name} (&quot;{round.winner.guessText}&quot;) — {round.guessCount} total guesses
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    disabled={actionBusy || round.status === "running"}
                    onClick={() =>
                      runAction({
                        action:
                          round.status === "paused" ? "resumeTimer" : "startTimer",
                        roundId: round.id,
                      })
                    }
                    className="min-h-[48px] rounded-xl bg-emerald-600 font-bold text-white disabled:opacity-40"
                  >
                    {round.status === "paused" ? "Resume" : "Start Timer"}
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy || round.status !== "running"}
                    onClick={() =>
                      runAction({ action: "pauseTimer", roundId: round.id })
                    }
                    className="min-h-[48px] rounded-xl bg-amber-500 font-bold text-white disabled:opacity-40"
                  >
                    Pause
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() =>
                      runAction({ action: "restartTimer", roundId: round.id })
                    }
                    className="min-h-[48px] rounded-xl bg-slate-800 font-bold text-white disabled:opacity-40"
                  >
                    Restart 5m
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() =>
                      runAction({
                        action: "changeWord",
                        roundId: round.id,
                        mode: "keepTimer",
                      })
                    }
                    className="min-h-[48px] rounded-xl bg-slate-200 font-bold text-slate-900 text-xs"
                  >
                    New Word (Keep Timer)
                  </button>
                </div>

                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() =>
                    runAction({
                      action: "changeWord",
                      roundId: round.id,
                      mode: "restartTimer",
                    })
                  }
                  className="w-full min-h-[48px] rounded-xl bg-slate-200 font-bold text-slate-900 text-sm"
                >
                  New Word + Restart 5m Timer
                </button>
              </div>
            )}
          </div>
        )}

        {/* Part C Housie Controls */}
        {activeTab === "C" && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-slate-900 text-3xl font-black text-white">
                {overview?.housie.lastNumber ?? "--"}
              </div>
              <button
                type="button"
                disabled={actionBusy || overview?.housie.ended}
                onClick={() => runAction({ action: "callNumber" })}
                className="flex-1 min-h-[56px] rounded-2xl bg-slate-900 px-4 text-lg font-extrabold text-white disabled:opacity-50"
              >
                {overview?.housie.ended ? "Full Housie Awarded" : "Call Next Number"}
              </button>
            </div>

            <div className="flex gap-2">
              <input
                type="number"
                min={1}
                max={90}
                value={manualNumber}
                onChange={(e) => setManualNumber(e.target.value)}
                placeholder="Manual 1-90"
                className="w-32 min-h-[48px] rounded-xl border border-slate-300 px-3 font-bold"
              />
              <button
                type="button"
                disabled={actionBusy || !manualNumber || overview?.housie.ended}
                onClick={() => {
                  const n = Number(manualNumber);
                  if (n >= 1 && n <= 90) {
                    runAction({ action: "callNumber", number: n });
                    setManualNumber("");
                  }
                }}
                className="min-h-[48px] rounded-xl bg-slate-200 px-4 font-bold text-slate-900"
              >
                Call Specific
              </button>
              <button
                type="button"
                disabled={
                  actionBusy || (overview?.housie.calledNumbers.length ?? 0) === 0
                }
                onClick={() => runAction({ action: "undoNumber" })}
                className="ml-auto min-h-[48px] rounded-xl bg-red-100 px-4 font-bold text-red-900 disabled:opacity-40"
              >
                Undo Last
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold uppercase text-slate-500">
                Prizes ({overview?.housie.calledNumbers.length ?? 0}/90 called)
              </div>
              {overview?.housie.prizes.map((p) => (
                <div
                  key={p.code}
                  className="rounded-xl border border-slate-200 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between text-sm font-bold">
                    <span>
                      {p.code}: {p.label}
                    </span>
                    <span
                      className={
                        p.winnerName ? "text-emerald-700" : "text-slate-400"
                      }
                    >
                      {p.winnerName || "Open"}
                    </span>
                  </div>
                  {p.grid && (
                    <HousieTicket
                      grid={p.grid}
                      calledNumbers={overview.housie.calledNumbers}
                      compact
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Participant List with Search */}
        <div className="space-y-2 pt-2 border-t border-slate-200">
          <div className="flex items-center justify-between">
            <span className="text-sm font-extrabold text-slate-900">
              Participants ({overview?.participantCount ?? 0})
            </span>
          </div>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search participants..."
            className="w-full min-h-[48px] rounded-xl border border-slate-300 px-3 text-sm font-semibold"
          />
          <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200">
            {filteredParticipants.length === 0 ? (
              <div className="p-4 text-center text-sm text-slate-400">
                No participants yet
              </div>
            ) : (
              filteredParticipants.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-2 p-2.5 text-sm"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 truncate">
                      #{p.joinSeq} {p.name}
                    </div>
                    <div className="text-xs text-slate-500">
                      {p.hasTicket ? `Ticket: ${p.markedCount}/15` : "No ticket"}
                    </div>
                  </div>
                  {round && (activeTab === "A" || activeTab === "B") && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() =>
                        runAction({
                          action: "assignContestant",
                          roundId: round.id,
                          participantId: p.id,
                        })
                      }
                      className={`min-h-[40px] shrink-0 rounded-lg px-3 text-xs font-extrabold ${
                        round.contestantId === p.id
                          ? "bg-emerald-600 text-white"
                          : "bg-slate-900 text-white"
                      }`}
                    >
                      {round.contestantId === p.id
                        ? "Assigned"
                        : "Set as contestant"}
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* QR & New Game Footer */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-200">
          {qrDataUrl && (
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qrDataUrl}
                alt="Join QR"
                className="h-28 w-28 rounded-xl border border-slate-200"
              />
              <div className="text-xs text-slate-500">
                Audience Join QR
                <br />
                <a
                  href="/screen"
                  target="_blank"
                  rel="noreferrer"
                  className="font-bold text-slate-900 underline"
                >
                  Open /screen
                </a>
              </div>
            </div>
          )}

          {!confirmNewGame ? (
            <button
              type="button"
              onClick={() => setConfirmNewGame(true)}
              className="min-h-[48px] rounded-xl bg-red-600 px-4 text-sm font-extrabold text-white"
            >
              New Game / Reset
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => {
                  runAction({ action: "newGame" });
                  setConfirmNewGame(false);
                }}
                className="min-h-[48px] rounded-xl bg-red-700 px-4 text-sm font-extrabold text-white"
              >
                Confirm Reset
              </button>
              <button
                type="button"
                onClick={() => setConfirmNewGame(false)}
                className="min-h-[48px] rounded-xl bg-slate-200 px-3 text-sm font-bold text-slate-800"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
