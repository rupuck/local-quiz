export const CHOICE_MARKS = [
  { letter: "A", shape: "▲", color: "red" },
  { letter: "B", shape: "◆", color: "blue" },
  { letter: "C", shape: "●", color: "amber" },
  { letter: "D", shape: "■", color: "green" },
] as const;

export type GamePhase = "lobby" | "question" | "paused" | "reveal" | "standings" | "finished";
export type HostAction = "start" | "pause" | "resume" | "skip" | "next" | "end";
export const BUZZER_ACTIONS = ["correct", "incorrect", "pass", "reveal"] as const;
export type BuzzerAction = typeof BUZZER_ACTIONS[number];
export type BuzzerCue = "buzz" | "correct" | "incorrect";
export const BUZZER_COUNTDOWN_MS = 3000;

export interface Standing {
  id: string;
  nickname: string;
  score: number;
  rank: number;
}

interface RoundHeader {
  id: number;
  text: string;
  section?: string;
}

export interface ChoiceRoundView extends RoundHeader {
  mode?: "choices";
  choices: readonly string[];
  remainingMs: number;
  durationMs: number;
  answered: number;
  participants: number;
  correctChoice?: number;
  counts?: number[];
}

export interface BuzzerRoundView extends RoundHeader {
  mode: "buzzer";
  points: number;
  windowId: number;
  attemptedPlayerIds: readonly string[];
  buzzer:
    | { state: "countdown"; remainingMs: number }
    | { state: "open" }
    | { state: "answering"; playerId: string; nickname: string }
    | { state: "revealed"; answer: string };
}

export type RoundView = ChoiceRoundView | BuzzerRoundView;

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
