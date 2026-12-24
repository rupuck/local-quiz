import { readdir } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { ParseResult, QuizList } from "../shared/protocol";
import { loadQuiz, type Quiz } from "./quiz";

export class QuizCatalog {
  readonly defaultId: string;

  constructor(private readonly directory: string, private readonly defaultPath: string) {
    this.defaultId = dirname(defaultPath) === directory && extname(defaultPath).toLowerCase() === ".json"
      ? basename(defaultPath)
      : "@default";
  }

  private async files(): Promise<Map<string, string>> {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const files = new Map<string, string>([[this.defaultId, this.defaultPath]]);
    for (const entry of entries) {
      if (entry.isFile() && extname(entry.name).toLowerCase() === ".json") {
        files.set(entry.name, join(this.directory, entry.name));
      }
    }
    return files;
  }

  async list(): Promise<QuizList> {
    const files = await this.files();
    const entries = await Promise.all(Array.from(files, async ([id, path]) => {
      const filename = basename(path);
      const result = await this.read(path);
      if (result.ok) {
        return { quiz: { id, filename, title: result.value.title, questionCount: result.value.questions.length } };
      }
      return { issue: { filename, message: result.message } };
    }));
    const list: QuizList = { defaultId: this.defaultId, quizzes: [], issues: [] };
    for (const entry of entries) {
      if (entry.quiz) list.quizzes.push(entry.quiz);
      else list.issues.push(entry.issue);
    }
    list.quizzes.sort((a, b) => a.title.localeCompare(b.title) || a.filename.localeCompare(b.filename));
    list.issues.sort((a, b) => a.filename.localeCompare(b.filename));
    return list;
  }

  async load(id: string): Promise<ParseResult<Quiz>> {
    const path = (await this.files()).get(id);
    if (!path) return { ok: false, message: "That quiz file is no longer available. Choose a quiz from the list." };
    return this.read(path);
  }

  private async read(path: string): Promise<ParseResult<Quiz>> {
    try {
      return { ok: true, value: await loadQuiz(path, basename(path)) };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "Could not load the quiz file." };
    }
  }
}
