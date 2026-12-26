import { readFile } from "node:fs/promises";

interface QuestionBase {
  text: string;
  section?: string;
  points: number;
}

export interface ChoiceQuestion extends QuestionBase {
  mode?: "choices";
  choices: string[];
  answer: number;
  timeLimit: number;
}

export interface BuzzerQuestion extends QuestionBase {
  mode: "buzzer";
  answer: string;
}

export type Question = ChoiceQuestion | BuzzerQuestion;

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
  const questions: Question[] = [];

  function addQuestions(items: unknown, path: string, section?: string, mode?: "buzzer"): void {
    if (!Array.isArray(items) || items.length < 1 || items.length > 100) {
      throw new Error(path + " must contain 1–100 questions.");
    }
    if (questions.length + items.length > 100) throw new Error("The quiz can contain up to 100 questions in total.");
    for (const [index, item] of items.entries()) {
      const field = `${path}[${index + 1}]`;
      const question = object(item, field);
      const prompt = {
        text: text(question.text, field + ".text", 240),
        ...(section === undefined ? {} : { section }),
        points: number(question.points ?? basePoints, field + ".points", 1, 10_000, true),
      };
      if (mode === "buzzer") {
        questions.push({ ...prompt, mode, answer: text(question.answer, `${field}.answer`, 240) });
        continue;
      }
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
      questions.push({
        ...prompt,
        choices: options,
        answer: number(question.answer, field + ".answer (zero-based choice)", 0, options.length - 1, true),
        timeLimit: number(question.timeLimit ?? defaultTime, field + ".timeLimit", 1, 120, true),
      });
    }
  }

  if (source.sections === undefined) {
    addQuestions(source.questions, "questions");
  } else {
    if (source.questions !== undefined) throw new Error("Use either questions or sections at the top level.");
    if (!Array.isArray(source.sections) || source.sections.length < 1 || source.sections.length > 100) {
      throw new Error("sections must contain 1–100 sections.");
    }
    for (const [index, item] of source.sections.entries()) {
      const path = `sections[${index + 1}]`;
      const section = object(item, path);
      const mode = section.mode;
      if (mode !== undefined && mode !== "buzzer") throw new Error(`${path}.mode must be buzzer when provided.`);
      addQuestions(section.questions, `${path}.questions`, text(section.title, `${path}.title`, 100), mode);
    }
  }

  return {
    title: text(source.title, "title", 100),
    scoring: {
      speedBonus: number(scoring.speedBonus ?? 0.3, "scoring.speedBonus", 0, 1),
      streakBonus: number(scoring.streakBonus ?? 0.1, "scoring.streakBonus", 0, 1),
      streakCap: number(scoring.streakCap ?? 3, "scoring.streakCap", 0, 10, true),
    },
    questions,
  };
}

export async function loadQuiz(path: string | URL, label = String(path)): Promise<Quiz> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(`${label}: ${missing ? "File is missing." : "Could not read the file."}`);
  }
  try {
    return parseQuiz(JSON.parse(source));
  } catch (error) {
    throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
