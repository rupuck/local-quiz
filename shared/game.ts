export const CHOICE_MARKS = [
  { letter: "A", shape: "▲", color: "red" },
  { letter: "B", shape: "◆", color: "blue" },
  { letter: "C", shape: "●", color: "amber" },
  { letter: "D", shape: "■", color: "green" },
] as const;

export type GamePhase = "lobby" | "question" | "paused" | "reveal" | "standings" | "finished";
export type HostAction = "start" | "pause" | "resume" | "skip" | "next" | "end";

export interface Standing {
  id: string;
  nickname: string;
  score: number;
  rank: number;
}

export interface RoundView {
  id: number;
  text: string;
  section?: string;
  choices: readonly string[];
  remainingMs: number;
  durationMs: number;
  answered: number;
  participants: number;
  correctChoice?: number;
  counts?: number[];
}

export interface GameView {
  phase: GamePhase;
  title: string;
  total: number;
  locked: boolean;
  skipped: boolean;
  round: RoundView | null;
  standings: Standing[];
}

export interface AnswerReceipt {
  roundId: number;
  choice: number;
}

export interface PlayerGameView {
  answer: AnswerReceipt | null;
  result: { correct: boolean | null; points: number } | null;
  standing: Standing | null;
}
