"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { ConnectionChip } from "./ConnectionChip";
import { HousieTicket } from "./HousieTicket";
import { Logo } from "./Logo";
import { pickPaletteColor } from "@/lib/palette";
import type { PrizeCode, PublicState, TicketGrid } from "@/lib/types";

const TOKEN_STORAGE_KEY = "gs_participant_token";
const NAME_STORAGE_KEY = "gs_participant_name";
const SESSION_STORAGE_KEY = "gs_session_id";

interface MeData {
  participantId: string;
  name: string;
  joinSeq: number;
  sessionId: string;
  ticket: {
    id: string;
    grid: TicketGrid;
    premarkedCount: number;
  } | null;
  wonPrize: { code: PrizeCode; label: string } | null;
}

interface MeRoundData {
  roundId: string | null;
  stage?: "A" | "B";
  status?: string;
  isContestant: boolean;
  word: string | null;
  meaning: string | null;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function AudienceGame() {
  const [bgColor, setBgColor] = useState<string>("#0F62FE");
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<MeData | null>(null);
  const [meRound, setMeRound] = useState<MeRoundData | null>(null);
  const [state, setState] = useState<PublicState | null>(null);
  const [lastSuccessAt, setLastSuccessAt] = useState<number>(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);

  // Desktop & orientation gate
  const [isDesktop, setIsDesktop] = useState(false);
  const [allowDesktop, setAllowDesktop] = useState(false);
  const [isPortrait, setIsPortrait] = useState(true);
  const [desktopQrUrl, setDesktopQrUrl] = useState<string | null>(null);

  // Join form
  const [nameInput, setNameInput] = useState("");
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Guess form
  const [guessInput, setGuessInput] = useState("");
  const [guessLoading, setGuessLoading] = useState(false);
  const [guessFeedback, setGuessFeedback] = useState<{
    type: "wrong" | "won" | "late" | "closed" | "error";
    text: string;
  } | null>(null);

  // Housie ticket generation UX (3s fake spinner) + audio
  const [generatingTicket, setGeneratingTicket] = useState(false);
  const generatingTicketRef = useRef(false);
  const [muted, setMuted] = useState(false);
  const userInteractedRef = useRef(false);
  const celebratedPrizeRef = useRef<string | null>(null);

  const lastVersionRef = useRef<number>(-1);
  const lastSessionIdRef = useRef<string | null>(null);
  const lastRoundIdRef = useRef<string | null>(null);
  const lastStageRef = useRef<string | null>(null);
  const backoffRef = useRef<number>(0);

  // Initial palette + desktop check + stored token load
  useEffect(() => {
    setBgColor(pickPaletteColor());
    const checkViewport = () => {
      setIsDesktop(
        window.innerWidth >= 1024 ||
          (window.innerWidth >= 768 && window.innerHeight >= 600)
      );
      setIsPortrait(window.innerHeight > window.innerWidth);
    };
    checkViewport();
    window.addEventListener("resize", checkViewport);

    const savedToken = window.localStorage.getItem(TOKEN_STORAGE_KEY);
    const savedName = window.localStorage.getItem(NAME_STORAGE_KEY);
    if (savedName) setNameInput(savedName);
    if (savedToken) setToken(savedToken);

    const joinUrl =
      process.env.NEXT_PUBLIC_JOIN_URL || window.location.origin;
    QRCode.toDataURL(joinUrl, { width: 512, margin: 2 })
      .then(setDesktopQrUrl)
      .catch(() => {});

    const markInteracted = () => {
      userInteractedRef.current = true;
    };
    window.addEventListener("pointerdown", markInteracted, { passive: true });
    return () => {
      window.removeEventListener("resize", checkViewport);
      window.removeEventListener("pointerdown", markInteracted);
    };
  }, []);

  // Tick local clock every 250ms for smooth countdown
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  const fetchMe = useCallback(async (authToken: string) => {
    try {
      const res = await fetch("/api/me", {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        window.localStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken(null);
        setMe(null);
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as MeData;
        setMe(data);
      }
    } catch {
      // keep last known me
    }
  }, []);

  const fetchMeRound = useCallback(async (authToken: string) => {
    try {
      const res = await fetch("/api/me/round", {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as MeRoundData;
        setMeRound(data);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  // Load /api/me on token ready
  useEffect(() => {
    if (token) {
      fetchMe(token);
      fetchMeRound(token);
    }
  }, [token, fetchMe, fetchMeRound]);

  // Poll /api/state every 3s + 0..1000ms jitter
  useEffect(() => {
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await fetch("/api/state", { cache: "no-store" });
        if (!res.ok) throw new Error("State fetch failed");
        const data = (await res.json()) as PublicState;
        if (cancelled) return;

        setLastSuccessAt(Date.now());
        backoffRef.current = 0;

        // Compute server clock offset
        const serverMs = new Date(data.serverNow).getTime();
        if (Number.isFinite(serverMs)) {
          setClockOffsetMs(serverMs - Date.now());
        }

        const sessionChanged =
          lastSessionIdRef.current !== null &&
          lastSessionIdRef.current !== data.sessionId;

        if (sessionChanged) {
          // New game session started by admin: clear old token
          window.localStorage.removeItem(TOKEN_STORAGE_KEY);
          window.localStorage.removeItem(SESSION_STORAGE_KEY);
          setToken(null);
          setMe(null);
          setMeRound(null);
          lastVersionRef.current = -1;
          lastRoundIdRef.current = null;
        }

        lastSessionIdRef.current = data.sessionId;

        // Never move state backwards
        if (data.version >= lastVersionRef.current || sessionChanged) {
          const prevVersion = lastVersionRef.current;
          const prevRoundId = lastRoundIdRef.current;
          const prevStage = lastStageRef.current;

          lastVersionRef.current = data.version;
          lastRoundIdRef.current = data.round?.id ?? null;
          lastStageRef.current = data.stage;
          setState(data);

          if (prevStage !== null && prevStage !== data.stage) {
            setBgColor((prev) => pickPaletteColor(prev));
            setGuessFeedback(null);
          }

          const activeToken = window.localStorage.getItem(TOKEN_STORAGE_KEY);
          if (
            activeToken &&
            (data.version !== prevVersion ||
              (data.round?.id ?? null) !== prevRoundId)
          ) {
            if (prevRoundId !== (data.round?.id ?? null)) {
              setGuessFeedback(null);
            }
            if (data.stage === "A" || data.stage === "B") {
              fetchMeRound(activeToken);
            }
            if (data.stage === "C") {
              fetchMe(activeToken);
            }
          }
        }
      } catch {
        backoffRef.current = Math.min(8000, (backoffRef.current || 1000) * 2);
      }

      if (!cancelled) {
        const jitter = Math.floor(Math.random() * 1000);
        const delay = backoffRef.current > 0 ? backoffRef.current : 3000 + jitter;
        timerId = setTimeout(poll, delay);
      }
    };

    poll();
    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [fetchMe, fetchMeRound]);

  const currentStage = state?.stage ?? null;

  // Auto-generate Housie ticket when entering Part C
  useEffect(() => {
    if (!token || !me || currentStage !== "C") return;
    if (me.ticket || generatingTicketRef.current) return;

    generatingTicketRef.current = true;
    setGeneratingTicket(true);

    const run = async () => {
      const start = Date.now();
      try {
        const res = await fetch("/api/ticket", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const ticket = await res.json();
          const elapsed = Date.now() - start;
          const wait = Math.max(0, 3000 - elapsed);
          await new Promise((r) => setTimeout(r, wait));
          setMe((prev) => (prev ? { ...prev, ticket } : prev));
        }
      } finally {
        generatingTicketRef.current = false;
        setGeneratingTicket(false);
      }
    };

    run();
  }, [token, me, currentStage]);

  // Play win chime when participant wins a Housie prize
  useEffect(() => {
    if (!me?.wonPrize || muted || !userInteractedRef.current) return;
    if (celebratedPrizeRef.current === me.wonPrize.code) return;
    celebratedPrizeRef.current = me.wonPrize.code;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.15, ctx.currentTime + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(
          0.001,
          ctx.currentTime + i * 0.12 + 0.35
        );
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.12);
        osc.stop(ctx.currentTime + i * 0.12 + 0.35);
      });
    } catch {
      // ignore audio errors
    }
  }, [me?.wonPrize, muted]);

  const connected = lastSuccessAt > 0 && nowMs - lastSuccessAt <= 8000;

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

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    userInteractedRef.current = true;
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setJoinError("Please enter your name");
      return;
    }
    setJoinLoading(true);
    setJoinError(null);
    try {
      const res = await fetch("/api/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        setJoinError(data.error || "Could not join");
        return;
      }
      window.localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
      window.localStorage.setItem(NAME_STORAGE_KEY, data.name);
      window.localStorage.setItem(SESSION_STORAGE_KEY, data.sessionId);
      setToken(data.token);
      setBgColor((prev) => pickPaletteColor(prev));
    } catch {
      setJoinError("Network error. Please try again.");
    } finally {
      setJoinLoading(false);
    }
  };

  const handleGuess = async (e: React.FormEvent) => {
    e.preventDefault();
    userInteractedRef.current = true;
    if (!token || !state?.round) return;
    const trimmed = guessInput.trim();
    if (!trimmed) return;

    setGuessLoading(true);
    try {
      const res = await fetch("/api/guess", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ roundId: state.round.id, guess: trimmed }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGuessFeedback({
          type: "error",
          text: data.error || "Could not submit guess",
        });
        return;
      }
      if (data.result === "correct_and_won") {
        setGuessFeedback({ type: "won", text: "Correct! You won this round!" });
        setGuessInput("");
      } else if (data.result === "correct_but_late") {
        setGuessFeedback({
          type: "late",
          text: "Correct, but someone else matched it first!",
        });
      } else if (data.result === "closed") {
        setGuessFeedback({ type: "closed", text: "Round is closed." });
      } else {
        setGuessFeedback({ type: "wrong", text: "Not a match — try again!" });
        setGuessInput("");
      }
    } catch {
      setGuessFeedback({ type: "error", text: "Network error, try again." });
    } finally {
      setGuessLoading(false);
    }
  };

  if (isDesktop && !allowDesktop) {
    const joinUrl =
      process.env.NEXT_PUBLIC_JOIN_URL ||
      (typeof window !== "undefined" ? window.location.origin : "");
    return (
      <main
        className="min-h-screen w-full flex flex-col items-center justify-center p-6 transition-colors duration-500"
        style={{ backgroundColor: bgColor }}
      >
        <div className="mb-6">
          <Logo size="lg" />
        </div>
        <div className="w-full max-w-md rounded-3xl bg-white p-8 shadow-2xl text-center space-y-5">
          <h1 className="text-2xl font-extrabold text-slate-900">
            Please open on your phone
          </h1>
          <p className="text-slate-600 text-base">
            This live game is designed for mobile phones. Scan or visit this
            link on your phone:
          </p>
          {desktopQrUrl && (
            <div className="flex justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={desktopQrUrl}
                alt="Scan to join on your phone"
                className="h-56 w-56 rounded-2xl border-2 border-slate-200 p-2 bg-white"
              />
            </div>
          )}
          <div className="rounded-xl bg-slate-100 p-3 font-mono text-sm font-bold text-slate-800 break-all">
            {joinUrl}
          </div>
          <button
            type="button"
            onClick={() => setAllowDesktop(true)}
            className="w-full min-h-[48px] rounded-2xl bg-slate-900 px-6 py-3 text-base font-bold text-white hover:bg-slate-800 active:scale-[0.99]"
          >
            Continue on this screen
          </button>
        </div>
      </main>
    );
  }

  // Not joined yet -> Join screen
  if (!token) {
    return (
      <main
        className="min-h-screen w-full flex flex-col items-center justify-between p-5 transition-colors duration-500"
        style={{ backgroundColor: bgColor }}
      >
        <div className="w-full max-w-md flex items-center justify-between pt-2">
          <div className="w-20" />
          <Logo />
          <div className="w-20 flex justify-end">
            <ConnectionChip connected={connected} />
          </div>
        </div>

        <form
          onSubmit={handleJoin}
          className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl space-y-5 my-auto"
        >
          <h1 className="text-2xl font-extrabold text-center text-slate-900">
            Join Live Game
          </h1>
          <div>
            <input
              type="text"
              maxLength={30}
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Enter your name"
              autoFocus
              className="w-full min-h-[52px] rounded-2xl border-2 border-slate-300 px-4 text-lg font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          {joinError && (
            <p className="text-sm font-semibold text-red-600 text-center">
              {joinError}
            </p>
          )}
          <button
            type="submit"
            disabled={joinLoading}
            className="w-full min-h-[54px] rounded-2xl bg-slate-900 px-6 py-3 text-lg font-extrabold text-white hover:bg-slate-800 active:scale-[0.99] disabled:opacity-60"
          >
            {joinLoading ? "Joining..." : "Join"}
          </button>
        </form>

        <div className="h-4" />
      </main>
    );
  }

  const stage = state?.stage ?? "lobby";
  const round = state?.round ?? null;
  const isContestant = Boolean(
    me && round?.contestantId && me.participantId === round.contestantId
  );

  return (
    <main
      className="min-h-screen w-full flex flex-col items-center justify-between p-4 sm:p-6 transition-colors duration-500"
      style={{ backgroundColor: bgColor }}
    >
      <div
        className={`w-full ${
          stage === "C" ? "max-w-2xl" : "max-w-md"
        } flex items-center justify-between pt-1`}
      >
        <span className="text-xs font-bold text-white/90 truncate max-w-[110px]">
          {me?.name || "Player"}
        </span>
        <Logo />
        <ConnectionChip connected={connected} />
      </div>

      <div
        className={`w-full ${
          stage === "C" ? "max-w-2xl p-4 sm:p-6" : "max-w-md p-6"
        } rounded-3xl bg-white shadow-2xl my-auto space-y-5`}
      >
        {stage === "lobby" && (
          <div className="text-center space-y-4 py-4">
            <h1 className="text-2xl font-extrabold text-slate-900">
              Waiting for the game to start
            </h1>
            <p className="text-slate-600 text-base">
              You are in! Keep your phone open — the host will start soon.
            </p>
          </div>
        )}

        {stage === "A" && (
          <div className="space-y-4 text-center">
            <div className="flex items-center justify-between text-sm font-bold text-slate-500">
              <span>PART A: EXPLAIN</span>
              <span className="rounded-full bg-slate-900 px-3 py-1 text-white font-mono text-base">
                {formatCountdown(remainingMs)}
              </span>
            </div>

            {!round ? (
              <p className="py-6 text-lg font-semibold text-slate-600">
                Waiting for the next round...
              </p>
            ) : (
              <>
                <p className="text-sm font-semibold text-slate-600">
                  On mic:{" "}
                  <span className="text-slate-900 font-bold">
                    {round.contestantName || "Picking contestant..."}
                  </span>
                </p>

                {isContestant ? (
                  <div className="rounded-2xl bg-slate-100 p-5 space-y-2 border-2 border-slate-900">
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Explain this without saying it
                    </div>
                    <div className="text-3xl font-black text-slate-900">
                      {meRound?.word || "Loading..."}
                    </div>
                    <div className="text-sm font-medium text-slate-700">
                      {meRound?.meaning || ""}
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleGuess} className="space-y-4">
                    <div className="text-lg font-extrabold text-slate-900">
                      Guess the tech
                    </div>
                    <input
                      type="text"
                      value={guessInput}
                      onChange={(e) => setGuessInput(e.target.value)}
                      placeholder="Type your guess..."
                      disabled={round.status !== "running"}
                      className="w-full min-h-[52px] rounded-2xl border-2 border-slate-300 px-4 text-lg font-semibold text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                    />
                    <button
                      type="submit"
                      disabled={guessLoading || round.status !== "running"}
                      className="w-full min-h-[54px] rounded-2xl bg-slate-900 px-6 py-3 text-lg font-extrabold text-white hover:bg-slate-800 active:scale-[0.99] disabled:opacity-50"
                    >
                      {round.status === "matched"
                        ? "Round Matched!"
                        : round.status === "expired"
                        ? "Time Up"
                        : round.status === "paused"
                        ? "Paused"
                        : round.status === "pending"
                        ? "Get Ready..."
                        : guessLoading
                        ? "Checking..."
                        : "Match"}
                    </button>
                    {guessFeedback && (
                      <div
                        className={`rounded-xl p-3 text-sm font-bold ${
                          guessFeedback.type === "won"
                            ? "bg-emerald-100 text-emerald-900"
                            : guessFeedback.type === "late"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-slate-100 text-slate-800"
                        }`}
                      >
                        {guessFeedback.text}
                      </div>
                    )}
                  </form>
                )}
              </>
            )}
          </div>
        )}

        {stage === "B" && (
          <div className="space-y-4 text-center">
            <div className="flex items-center justify-between text-sm font-bold text-slate-500">
              <span>PART B: GUESS</span>
              <span className="rounded-full bg-slate-900 px-3 py-1 text-white font-mono text-base">
                {formatCountdown(remainingMs)}
              </span>
            </div>

            {!round ? (
              <p className="py-6 text-lg font-semibold text-slate-600">
                Waiting for the next round...
              </p>
            ) : (
              <>
                <p className="text-sm font-semibold text-slate-600">
                  Player on stage:{" "}
                  <span className="text-slate-900 font-bold">
                    {round.contestantName || "Picking player..."}
                  </span>
                </p>

                {isContestant ? (
                  <form onSubmit={handleGuess} className="space-y-4">
                    <div className="text-lg font-extrabold text-slate-900">
                      Listen to hints &amp; guess!
                    </div>
                    <input
                      type="text"
                      value={guessInput}
                      onChange={(e) => setGuessInput(e.target.value)}
                      placeholder="Type your guess..."
                      disabled={round.status !== "running"}
                      className="w-full min-h-[52px] rounded-2xl border-2 border-slate-300 px-4 text-lg font-semibold text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100"
                    />
                    <button
                      type="submit"
                      disabled={guessLoading || round.status !== "running"}
                      className="w-full min-h-[54px] rounded-2xl bg-slate-900 px-6 py-3 text-lg font-extrabold text-white hover:bg-slate-800 active:scale-[0.99] disabled:opacity-50"
                    >
                      {round.status === "matched"
                        ? "You Got It!"
                        : round.status === "running"
                        ? "Match"
                        : round.status.toUpperCase()}
                    </button>
                    {guessFeedback && (
                      <div className="rounded-xl bg-slate-100 p-3 text-sm font-bold text-slate-800">
                        {guessFeedback.text}
                      </div>
                    )}
                  </form>
                ) : (
                  <div className="space-y-4">
                    <div className="rounded-2xl bg-slate-100 p-4 space-y-1.5 border-2 border-slate-900">
                      <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Give hints out loud!
                      </div>
                      <div className="text-2xl font-black text-slate-900">
                        {meRound?.word || "Loading..."}
                      </div>
                      <div className="text-sm font-medium text-slate-700">
                        {meRound?.meaning || ""}
                      </div>
                    </div>

                    <div className="text-left space-y-1.5">
                      <div className="text-xs font-bold uppercase text-slate-500">
                        Player&apos;s live guesses
                      </div>
                      <div className="max-h-36 overflow-y-auto space-y-1 rounded-xl bg-slate-50 p-2 border border-slate-200">
                        {(state?.recentGuesses ?? []).length === 0 ? (
                          <div className="text-xs text-slate-400 text-center py-2">
                            No guesses yet
                          </div>
                        ) : (
                          state?.recentGuesses.map((g) => (
                            <div
                              key={g.id}
                              className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-sm font-semibold ${
                                g.isCorrect
                                  ? "bg-emerald-100 text-emerald-900"
                                  : "bg-white text-slate-800"
                              }`}
                            >
                              <span>{g.guessText}</span>
                              <span>{g.isCorrect ? "MATCH!" : "×"}</span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {stage === "C" && state && (
          <div className="space-y-4 text-center">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-slate-500">
                PART C: HOUSIE
              </span>
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700"
              >
                {muted ? "Sound Off" : "Sound On"}
              </button>
            </div>

            {isPortrait && (
              <div className="rounded-xl bg-indigo-50 border border-indigo-200 px-3 py-2 text-xs font-bold text-indigo-900">
                📱 Rotate your phone to landscape mode for a bigger ticket!
              </div>
            )}

            {me?.wonPrize && (
              <div className="rounded-2xl bg-emerald-600 p-4 text-white font-black text-lg shadow-lg animate-bounce">
                🎉 You won {me.wonPrize.label}!
              </div>
            )}

            <div className="flex items-center justify-center gap-4">
              <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-slate-900 text-4xl font-black text-white shadow">
                {state.housie.lastNumber ?? "--"}
              </div>
              <div className="flex-1 text-left">
                <div className="text-xs font-bold uppercase text-slate-500">
                  Recent Numbers
                </div>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {state.housie.calledNumbers
                    .slice(-6)
                    .reverse()
                    .map((n) => (
                      <span
                        key={n}
                        className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-bold text-slate-800"
                      >
                        {n}
                      </span>
                    ))}
                </div>
              </div>
            </div>

            {generatingTicket || !me?.ticket ? (
              <div className="py-8 space-y-3">
                <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-slate-200 border-t-slate-900" />
                <div className="text-base font-bold text-slate-800">
                  Generating your ticket...
                </div>
              </div>
            ) : (
              <HousieTicket
                grid={me.ticket.grid}
                calledNumbers={state.housie.calledNumbers}
                interactive
                ticketId={me.ticket.id}
              />
            )}

            <div className="space-y-1 text-left">
              {state.housie.prizes
                .filter((p) => p.winnerName)
                .map((p) => (
                  <div
                    key={p.code}
                    className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-bold text-amber-900"
                  >
                    🏆 {p.label} won by {p.winnerName}
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>

      <div className="h-3" />
    </main>
  );
}
