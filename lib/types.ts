export type SessionStatus = "open" | "ended";
export type GameStage = "lobby" | "A" | "B" | "C";
export type RoundStatus =
  | "pending"
  | "running"
  | "paused"
  | "matched"
  | "expired"
  | "skipped";
export type PrizeCode = "P1" | "P2" | "P3" | "P4" | "P5";

export const PRIZE_LABELS: Record<PrizeCode, string> = {
  P1: "First 5",
  P2: "Top Line",
  P3: "Middle Line",
  P4: "Bottom Line",
  P5: "Full Housie",
};

export type TicketGrid = (number | null)[][]; // 3 rows x 9 cols

export interface PublicState {
  serverNow: string;
  sessionId: string;
  sessionStatus: SessionStatus;
  version: number;
  stage: GameStage;
  round: {
    id: string;
    stage: "A" | "B";
    status: RoundStatus;
    endsAt: string | null;
    pausedRemainingMs: number | null;
    contestantName: string | null;
    contestantId: string | null;
  } | null;
  recentGuesses: Array<{
    id: string;
    guessText: string;
    isCorrect: boolean;
    seq: number;
    createdAt: string;
  }>;
  housie: {
    calledNumbers: number[];
    lastNumber: number | null;
    prizes: Array<{
      code: PrizeCode;
      label: string;
      winnerName: string | null;
    }>;
    ended: boolean;
  };
  participantCount: number;
}
