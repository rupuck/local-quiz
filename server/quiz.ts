import { readFile } from "node:fs/promises";

export interface Question {
  text: string;
  choices: string[];
  answer: number;
  timeLimit: number;
  points: number;
}

export interface Quiz {
  title: string;
  scoring: {
    speedBonus: number;
    streakBonus: number;
    streakCap: number;
  };
  questions: Question[];
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(field + " must be an object.");
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new Error(field + " must contain 1–" + max + " characters.");
  }
  return value.trim();
}

function number(value: unknown, field: string, min: number, max: number, whole = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value))) {
    throw new Error(field + " must be " + (whole ? "a whole number" : "a number") + " from " + min + " to " + max + ".");
  }
  return value;
}

export function parseQuiz(value: unknown): Quiz {
  const source = object(value, "Quiz");
  const scoring = object(source.scoring ?? {}, "scoring");
  const basePoints = number(scoring.basePoints ?? 1000, "scoring.basePoints", 1, 10_000, true);
  const defaultTime = number(scoring.timeLimit ?? 20, "scoring.timeLimit", 1, 120, true);
  if (!Array.isArray(source.questions) || source.questions.length < 1 || source.questions.length > 100) {
    throw new Error("questions must contain 1–100 questions.");
  }
  return {
    title: text(source.title, "title", 100),
    scoring: {
      speedBonus: number(scoring.speedBonus ?? 0.3, "scoring.speedBonus", 0, 1),
      streakBonus: number(scoring.streakBonus ?? 0.1, "scoring.streakBonus", 0, 1),
      streakCap: number(scoring.streakCap ?? 3, "scoring.streakCap", 0, 10, true),
    },
    questions: source.questions.map((item: unknown, index: number) => {
      const field = "questions[" + (index + 1) + "]";
      const question = object(item, field);
      const type = question.type ?? "multiple_choice";
      if (type !== "multiple_choice" && type !== "true_false") throw new Error(field + ".type must be multiple_choice or true_false.");
      const choices = question.options ?? (type === "true_false" ? ["True", "False"] : undefined);
      if (!Array.isArray(choices) || choices.length < 2 || choices.length > 4 || (type === "true_false" && choices.length !== 2)) {
        throw new Error(field + ".options must contain " + (type === "true_false" ? "two" : "two to four") + " choices.");
      }
      const options = choices.map((choice, choiceIndex) => text(choice, field + ".options[" + (choiceIndex + 1) + "]", 120));
      if (new Set(options.map((choice) => choice.toLowerCase())).size !== options.length) {
        throw new Error(field + ".options must contain distinct choices.");
      }
      return {
        text: text(question.text, field + ".text", 240),
        choices: options,
        answer: number(question.answer, field + ".answer (zero-based choice)", 0, options.length - 1, true),
        timeLimit: number(question.timeLimit ?? defaultTime, field + ".timeLimit", 1, 120, true),
        points: number(question.points ?? basePoints, field + ".points", 1, 10_000, true),
      };
    }),
  };
}

export async function loadQuiz(path: string | URL): Promise<Quiz> {
  try {
    return parseQuiz(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    throw new Error("Quiz file " + String(path) + ": " + (error instanceof Error ? error.message : String(error)));
  }
}
