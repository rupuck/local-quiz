import { BUZZER_COUNTDOWN_MS, type AnswerReceipt, type BuzzerAction, type BuzzerRoundView, type ChoiceRoundView, type GamePhase, type GameView, type HostAction, type PlayerGameView, type RoundView, type Standing } from "../shared/game";
import type { BuzzerQuestion, ChoiceQuestion, Quiz } from "./quiz";

interface Score {
  id: string;
  nickname: string;
  score: number;
  streak: number;
}

interface Answer {
  choice: number;
  remainingMs: number;
}

interface BuzzerRound {
  opensAt: number | null;
  windowId: number;
  winner: Score | null;
  attempted: Set<string>;
}

export class GameError extends Error {}

export function correctAnswerPoints(question: ChoiceQuestion, scoring: Quiz["scoring"], remainingMs: number, previousStreak: number): number {
  const fraction = Math.max(0, Math.min(1, remainingMs / (question.timeLimit * 1000)));
  return Math.round(question.points * (1 + scoring.speedBonus * fraction + scoring.streakBonus * Math.min(previousStreak, scoring.streakCap)));
}

export class Game {
  private phase: GamePhase = "lobby";
  private roundIndex = -1;
  private deadline = 0;
  private pausedFor = 0;
  private skipped = false;
  private scores = new Map<string, Score>();
  private answers = new Map<string, Answer>();
  private results = new Map<string, { correct: boolean | null; points: number }>();
  private counts: number[] = [];
  private buzzer: BuzzerRound | null = null;

  constructor(readonly quiz: Quiz) {}

  get currentPhase(): GamePhase { return this.phase; }
  get runningDeadline(): number | null {
    if (this.phase !== "question") return null;
    return this.buzzer ? this.buzzer.opensAt : this.deadline;
  }

  advanceClock(now: number): boolean {
    const deadline = this.runningDeadline;
    if (deadline === null || now < deadline) return false;
    if (this.buzzer) {
      this.buzzer.opensAt = null;
      return true;
    }
    const question = this.quiz.questions[this.roundIndex];
    if (question.mode === "buzzer") return false;
    this.counts = question.choices.map(() => 0);
    for (const score of this.scores.values()) {
      const answer = this.answers.get(score.id);
      const correct = answer ? answer.choice === question.answer : null;
      if (answer) this.counts[answer.choice]++;
      const points = correct ? correctAnswerPoints(question, this.quiz.scoring, answer!.remainingMs, score.streak) : 0;
      score.score += points;
      score.streak = correct ? score.streak + 1 : 0;
      this.results.set(score.id, { correct, points });
    }
    this.phase = "reveal";
    return true;
  }

  control(action: HostAction, now: number, players: readonly { id: string; nickname: string }[]): void {
    if (action === "start" && this.phase === "lobby") {
      if (!players.length) throw new GameError("Wait for a player to join.");
      this.scores = new Map(players.map((p) => [p.id, { ...p, score: 0, streak: 0 }]));
      this.openRound(0, now);
    } else if (action === "pause" && this.phase === "question" && !this.buzzer) {
      this.pausedFor = this.deadline - now;
      this.phase = "paused";
    } else if (action === "resume" && this.phase === "paused") {
      this.deadline = now + this.pausedFor;
      this.phase = "question";
    } else if (action === "skip" && (this.phase === "question" || this.phase === "paused") && !this.buzzer) {
      this.skipped = true;
      this.phase = "standings";
    } else if (action === "next" && this.phase === "reveal") {
      this.phase = "standings";
    } else if (action === "next" && this.phase === "standings") {
      if (this.roundIndex + 1 < this.quiz.questions.length) this.openRound(this.roundIndex + 1, now);
      else this.phase = "finished";
    } else if (action === "end" && this.phase !== "lobby" && this.phase !== "finished") {
      this.phase = "finished";
    } else {
      throw new GameError("That action is unavailable in this phase.");
    }
  }

  answer(playerId: string, roundId: number, choice: number, now: number): AnswerReceipt {
    if (!this.scores.has(playerId)) throw new GameError("You are not in this game.");
    if (roundId !== this.roundIndex + 1 || this.roundIndex < 0) throw new GameError("That question has changed.");
    const question = this.quiz.questions[this.roundIndex];
    if (question.mode === "buzzer") throw new GameError("Use the buzzer for this question.");
    const accepted = this.answers.get(playerId);
    if (accepted) return { roundId, choice: accepted.choice };
    if (this.phase === "paused") throw new GameError("The game is paused.");
    if (this.phase !== "question" || now >= this.deadline) throw new GameError("Answers are closed.");
    if (!Number.isInteger(choice) || choice < 0 || choice >= question.choices.length) {
      throw new GameError("Choose a listed answer.");
    }
    this.answers.set(playerId, { choice, remainingMs: this.deadline - now });
    return { roundId, choice };
  }

  buzz(playerId: string, roundId: number, windowId: number): void {
    const { round } = this.activeBuzzer(roundId, windowId);
    const player = this.scores.get(playerId);
    if (!player) throw new GameError("You are not in this game.");
    if (round.opensAt !== null) throw new GameError("Wait for the countdown to finish.");
    if (round.winner) throw new GameError("A player already buzzed in.");
    if (round.attempted.has(playerId)) throw new GameError("You already had a turn on this question.");
    round.winner = player;
  }

  controlBuzzer(roundId: number, windowId: number, action: BuzzerAction): void {
    const { question, round } = this.activeBuzzer(roundId, windowId);
    const winner = round.winner;
    if (action === "reveal") {
      if (winner) throw new GameError("Mark the current player’s answer first.");
      this.phase = "reveal";
      return;
    }
    if (!winner) throw new GameError("Wait for a player to buzz in.");
    const correct = action === "correct" ? true : action === "incorrect" ? false : null;
    const points = correct === null ? 0 : correct ? question.points : -question.points / 2;
    winner.score += points;
    this.results.set(winner.id, { correct, points });
    round.attempted.add(winner.id);
    round.winner = null;
    if (correct || round.attempted.size === this.scores.size) this.phase = "reveal";
    else round.windowId++;
  }

  private activeBuzzer(roundId: number, windowId: number): { question: BuzzerQuestion; round: BuzzerRound } {
    const question = this.quiz.questions[this.roundIndex];
    const round = this.buzzer;
    if (roundId !== this.roundIndex + 1 || !round || question?.mode !== "buzzer" || this.phase !== "question" || windowId !== round.windowId) {
      throw new GameError("This buzz window has closed.");
    }
    return { question, round };
  }

  view(now: number, locked: boolean): GameView {
    let round: RoundView | null = null;
    if (this.roundIndex >= 0 && (this.phase === "question" || this.phase === "paused" || this.phase === "reveal")) {
      const question = this.quiz.questions[this.roundIndex];
      if (question.mode === "buzzer") round = this.buzzerView(question, now);
      else round = this.choiceView(question, now);
    }
    return {
      phase: this.phase, title: this.quiz.title, total: this.quiz.questions.length, locked,
      skipped: this.skipped, round, standings: this.standings(),
    };
  }

  playerView(id: string): PlayerGameView {
    const answer = this.answers.get(id);
    return {
      answer: answer ? { roundId: this.roundIndex + 1, choice: answer.choice } : null,
      result: this.results.get(id) ?? null,
      standing: this.standings().find((player) => player.id === id) ?? null,
    };
  }

  private choiceView(question: ChoiceQuestion, now: number): ChoiceRoundView {
    const round: ChoiceRoundView = {
      id: this.roundIndex + 1,
      text: question.text,
      section: question.section,
      choices: question.choices,
      durationMs: question.timeLimit * 1000,
      remainingMs: this.phase === "paused" ? this.pausedFor : this.phase === "question" ? Math.max(0, this.deadline - now) : 0,
      answered: this.answers.size,
      participants: this.scores.size,
    };
    if (this.phase === "reveal") {
      round.correctChoice = question.answer;
      round.counts = this.counts;
    }
    return round;
  }

  private buzzerView(question: BuzzerQuestion, now: number): BuzzerRoundView | null {
    const round = this.buzzer;
    if (!round) return null;
    let buzzer: BuzzerRoundView["buzzer"];
    if (this.phase === "reveal") buzzer = { state: "revealed", answer: question.answer };
    else if (round.winner) buzzer = { state: "answering", playerId: round.winner.id, nickname: round.winner.nickname };
    else if (round.opensAt !== null) buzzer = { state: "countdown", remainingMs: Math.max(0, round.opensAt - now) };
    else buzzer = { state: "open" };
    return {
      id: this.roundIndex + 1,
      text: question.text,
      section: question.section,
      mode: "buzzer",
      points: question.points,
      windowId: round.windowId,
      attemptedPlayerIds: [...round.attempted],
      buzzer,
    };
  }

  private openRound(index: number, now: number): void {
    this.roundIndex = index;
    const question = this.quiz.questions[index];
    this.buzzer = null;
    if (question.mode === "buzzer") this.buzzer = { opensAt: now + BUZZER_COUNTDOWN_MS, windowId: 1, winner: null, attempted: new Set() };
    else this.deadline = now + question.timeLimit * 1000;
    this.phase = "question";
    this.skipped = false;
    this.answers.clear();
    this.results.clear();
    this.counts = [];
  }

  private standings(): Standing[] {
    const sorted = [...this.scores.values()].sort((a, b) => b.score - a.score);
    let rank = 1;
    return sorted.map(({ id, nickname, score }, index) => {
      if (index && sorted[index - 1].score !== score) rank = index + 1;
      return { id, nickname, score, rank };
    });
  }
}
