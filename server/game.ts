import type { AnswerReceipt, GamePhase, GameView, HostAction, PlayerGameView, RoundView, Standing } from "../shared/game";
import type { Question, Quiz } from "./quiz";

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

export class GameError extends Error {}

export function correctAnswerPoints(question: Question, scoring: Quiz["scoring"], remainingMs: number, previousStreak: number): number {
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

  constructor(readonly quiz: Quiz) {}

  get currentPhase(): GamePhase { return this.phase; }
  get runningDeadline(): number | null { return this.phase === "question" ? this.deadline : null; }

  advanceClock(now: number): boolean {
    if (this.phase !== "question" || now < this.deadline) return false;
    const question = this.quiz.questions[this.roundIndex];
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
    } else if (action === "pause" && this.phase === "question") {
      this.pausedFor = this.deadline - now;
      this.phase = "paused";
    } else if (action === "resume" && this.phase === "paused") {
      this.deadline = now + this.pausedFor;
      this.phase = "question";
    } else if (action === "skip" && (this.phase === "question" || this.phase === "paused")) {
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
    const accepted = this.answers.get(playerId);
    if (accepted) return { roundId, choice: accepted.choice };
    if (this.phase === "paused") throw new GameError("The game is paused.");
    if (this.phase !== "question" || now >= this.deadline) throw new GameError("Answers are closed.");
    if (!Number.isInteger(choice) || choice < 0 || choice >= this.quiz.questions[this.roundIndex].choices.length) {
      throw new GameError("Choose a listed answer.");
    }
    this.answers.set(playerId, { choice, remainingMs: this.deadline - now });
    return { roundId, choice };
  }

  view(now: number, locked: boolean): GameView {
    let round: RoundView | null = null;
    if (this.roundIndex >= 0 && (this.phase === "question" || this.phase === "paused" || this.phase === "reveal")) {
      const q = this.quiz.questions[this.roundIndex];
      round = {
        id: this.roundIndex + 1,
        text: q.text,
        choices: q.choices,
        durationMs: q.timeLimit * 1000,
        remainingMs: this.phase === "paused" ? this.pausedFor : this.phase === "question" ? Math.max(0, this.deadline - now) : 0,
        answered: this.answers.size,
        participants: this.scores.size,
      };
      if (q.section !== undefined) round.section = q.section;
      if (this.phase === "reveal") {
        round.correctChoice = q.answer;
        round.counts = this.counts;
      }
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

  private openRound(index: number, now: number): void {
    this.roundIndex = index;
    this.deadline = now + this.quiz.questions[index].timeLimit * 1000;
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
