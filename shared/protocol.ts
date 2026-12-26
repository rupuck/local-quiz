// Shared QuizLAN room/identity contract. Used by the server, the player page and tests.
import { BUZZER_ACTIONS, type AnswerReceipt, type BuzzerAction, type BuzzerCue, type GameView, type PlayerGameView } from "./game";

export const ROOM_CODE_ALPHABET = "0123456789";
export const ROOM_CODE_LENGTH = 6;
export const NICKNAME_MAX_LENGTH = 16;
export const SESSION_STORAGE_KEY = "quizlan.session.v1";

const ROOM_CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);
// 32 random bytes, base64url without padding.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

export type ErrorCode =
  | "INVALID_PAYLOAD"
  | "UNAUTHORIZED"
  | "ROOM_NOT_FOUND"
  | "NICKNAME_TAKEN"
  | "INVALID_TOKEN"
  | "ALREADY_JOINED"
  | "ROOM_FULL"
  | "SERVER_FULL"
  | "ROOM_LOCKED"
  | "QUIZ_UNAVAILABLE"
  | "INVALID_ACTION"
  | "INTERNAL";

export interface RosterEntry {
  id: string;
  nickname: string;
  connected: boolean;
}

export interface RoomSnapshot {
  roomCode: string;
  phase: "lobby";
  revision: number;
  players: RosterEntry[];
}

export type Ack<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; error: { code: ErrorCode; message: string } };

export interface HostAuthorizePayload {
  hostKey: string;
}
export interface QuizOption {
  id: string;
  title: string;
  filename: string;
  questionCount: number;
}

export interface QuizList {
  defaultId: string;
  quizzes: QuizOption[];
  issues: Array<{ filename: string; message: string }>;
}

export interface CreateRoomPayload {
  quizId?: string;
}
export interface JoinPayload {
  roomCode: string;
  nickname: string;
}
export interface ReconnectPayload {
  roomCode: string;
  token: string;
}

export interface BuzzerTarget {
  roundId: number;
  windowId: number;
}

export interface BuzzerControlPayload extends BuzzerTarget {
  action: BuzzerAction;
}

export type AuthorizeResult = Ack;
export type CreateRoomResult = Ack<{ roomCode: string; snapshot: RoomSnapshot }>;
export type JoinResult = Ack<{ roomCode: string; playerId: string; token: string; snapshot: RoomSnapshot }>;
export type ReconnectResult = Ack<{ roomCode: string; playerId: string; snapshot: RoomSnapshot }>;

// Server handlers receive `unknown` payloads and must validate them with the parsers below.
export interface ClientToServerEvents {
  "host:authorize": (payload: unknown, ack: (result: AuthorizeResult) => void) => void;
  "quiz:list": (payload: unknown, ack: (result: Ack<QuizList>) => void) => void;
  "room:create": (payload: unknown, ack: (result: CreateRoomResult) => void) => void;
  "room:current": (payload: unknown, ack: (result: Ack<{ snapshot: RoomSnapshot | null }>) => void) => void;
  "room:close": (payload: unknown, ack: (result: Ack) => void) => void;
  "lobby:lock": (payload: unknown, ack: (result: Ack) => void) => void;
  "lobby:kick": (payload: unknown, ack: (result: Ack) => void) => void;
  "player:join": (payload: unknown, ack: (result: JoinResult) => void) => void;
  "player:reconnect": (payload: unknown, ack: (result: ReconnectResult) => void) => void;
  "game:control": (payload: unknown, ack: (result: Ack) => void) => void;
  "game:answer": (payload: unknown, ack: (result: Ack<AnswerReceipt>) => void) => void;
  "game:buzz": (payload: unknown, ack: (result: Ack) => void) => void;
  "game:buzzer-control": (payload: unknown, ack: (result: Ack) => void) => void;
}

export interface ServerToClientEvents {
  "room:snapshot": (snapshot: RoomSnapshot) => void;
  "room:ended": (reason: "removed" | "closed" | "moved") => void;
  "game:snapshot": (game: GameView) => void;
  "game:player": (state: PlayerGameView) => void;
  "game:buzzer-cue": (cue: BuzzerCue) => void;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; message: string };

const bad = (message: string): { ok: false; message: string } => ({ ok: false, message });

function exactObject(input: unknown, keys: readonly string[]): Record<string, unknown> | string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return "Payload must be an object.";
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return "Payload must be a plain object.";
  const obj = input as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!keys.includes(key)) return "Payload has an unexpected field.";
  }
  return obj;
}

function buzzerTargetOf(input: Record<string, unknown>): ParseResult<BuzzerTarget> {
  const { roundId, windowId } = input;
  if (typeof roundId !== "number" || !Number.isSafeInteger(roundId) || roundId < 1 ||
      typeof windowId !== "number" || !Number.isSafeInteger(windowId) || windowId < 1) {
    return bad("Choose a valid buzz window.");
  }
  return { ok: true, value: { roundId, windowId } };
}

export function parseBuzz(input: unknown): ParseResult<BuzzerTarget> {
  const obj = exactObject(input, ["roundId", "windowId"]);
  return typeof obj === "string" ? bad(obj) : buzzerTargetOf(obj);
}

export function parseBuzzerControl(input: unknown): ParseResult<BuzzerControlPayload> {
  const obj = exactObject(input, ["roundId", "windowId", "action"]);
  if (typeof obj === "string") return bad(obj);
  const target = buzzerTargetOf(obj);
  if (!target.ok) return target;
  const action = BUZZER_ACTIONS.find((value) => value === obj.action);
  if (!action) return bad("Choose how to resolve the buzzer turn.");
  return { ok: true, value: { ...target.value, action } };
}

function roomCodeOf(v: unknown): ParseResult<string> {
  if (typeof v !== "string") return bad("roomCode must be a string.");
  const code = v.trim();
  return ROOM_CODE_PATTERN.test(code) ? { ok: true, value: code } : bad("roomCode is not a valid room code.");
}

function nicknameOf(v: unknown): ParseResult<string> {
  if (typeof v !== "string") return bad("nickname must be a string.");
  const nick = v.normalize("NFC").trim();
  const length = Array.from(nick).length;
  if (length < 1 || length > NICKNAME_MAX_LENGTH) return bad(`nickname must be 1-${NICKNAME_MAX_LENGTH} characters.`);
  if (CONTROL_CHARS.test(nick)) return bad("nickname contains control characters.");
  if (/\b(fuck|shit|bitch|cunt|asshole)\b/i.test(nick)) return bad("Choose a different nickname.");
  return { ok: true, value: nick };
}

function tokenOf(v: unknown): ParseResult<string> {
  return typeof v === "string" && TOKEN_PATTERN.test(v) ? { ok: true, value: v } : bad("token is malformed.");
}

export function parseHostAuthorize(input: unknown): ParseResult<HostAuthorizePayload> {
  const obj = exactObject(input, ["hostKey"]);
  if (typeof obj === "string") return bad(obj);
  const key = obj.hostKey;
  if (typeof key !== "string" || key.length < 1 || key.length > 256) return bad("hostKey must be a string of 1-256 characters.");
  return { ok: true, value: { hostKey: key } };
}

export function parseEmptyPayload(input: unknown): ParseResult<Record<string, never>> {
  const obj = exactObject(input, []);
  if (typeof obj === "string") return bad(obj);
  return { ok: true, value: {} };
}

export function parseCreateRoom(input: unknown): ParseResult<CreateRoomPayload> {
  const obj = exactObject(input, ["quizId"]);
  if (typeof obj === "string") return bad(obj);
  const { quizId } = obj;
  if (quizId === undefined) return { ok: true, value: {} };
  if (typeof quizId !== "string" || !quizId || quizId.length > 255 || /[/\\]/.test(quizId) || CONTROL_CHARS.test(quizId)) {
    return bad("Choose a quiz from the list.");
  }
  return { ok: true, value: { quizId } };
}

export function parseJoin(input: unknown): ParseResult<JoinPayload> {
  const obj = exactObject(input, ["roomCode", "nickname"]);
  if (typeof obj === "string") return bad(obj);
  const roomCode = roomCodeOf(obj.roomCode);
  if (!roomCode.ok) return roomCode;
  const nickname = nicknameOf(obj.nickname);
  if (!nickname.ok) return nickname;
  return { ok: true, value: { roomCode: roomCode.value, nickname: nickname.value } };
}

export function parseReconnect(input: unknown): ParseResult<ReconnectPayload> {
  const obj = exactObject(input, ["roomCode", "token"]);
  if (typeof obj === "string") return bad(obj);
  const roomCode = roomCodeOf(obj.roomCode);
  if (!roomCode.ok) return roomCode;
  const token = tokenOf(obj.token);
  if (!token.ok) return token;
  return { ok: true, value: { roomCode: roomCode.value, token: token.value } };
}
