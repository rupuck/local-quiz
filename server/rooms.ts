import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, type ErrorCode, type RoomSnapshot } from "../shared/protocol";

export const MAX_ROOMS = 50;
export const MAX_PLAYERS_PER_ROOM = 100;

export class ProtocolError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

// Private server state. Never serialize these records; use toSnapshot().
interface PlayerRecord {
  id: string;
  nickname: string;
  nicknameKey: string;
  tokenHash: Buffer;
  connected: boolean;
  socketId: string | null;
}

interface RoomRecord {
  code: string;
  locked: boolean;
  revision: number;
  players: Map<string, PlayerRecord>;
}

const hashToken = (token: string): Buffer => createHash("sha256").update(token).digest();

function toSnapshot(room: RoomRecord): RoomSnapshot {
  return {
    roomCode: room.code,
    phase: "lobby",
    revision: room.revision,
    players: [...room.players.values()].map((p) => ({ id: p.id, nickname: p.nickname, connected: p.connected })),
  };
}

export class RoomStore {
  private rooms = new Map<string, RoomRecord>();

  createRoom(): RoomSnapshot {
    if (this.rooms.size >= MAX_ROOMS) throw new ProtocolError("SERVER_FULL", "Too many rooms are open.");
    let code = "";
    for (let i = 0; i < 100; i++) {
      const candidate = Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]).join("");
      if (!this.rooms.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) throw new ProtocolError("SERVER_FULL", "Could not allocate a room code.");
    const room: RoomRecord = { code, locked: false, revision: 1, players: new Map() };
    this.rooms.set(code, room);
    return toSnapshot(room);
  }

  getSnapshot(code: string): RoomSnapshot | null {
    const room = this.rooms.get(code);
    return room ? toSnapshot(room) : null;
  }

  isLocked(code: string): boolean {
    return this.requireRoom(code).locked;
  }

  setLocked(code: string, locked: boolean): void {
    this.requireRoom(code).locked = locked;
  }

  remove(code: string, playerId: string): string | null {
    const room = this.requireRoom(code);
    const player = room.players.get(playerId);
    if (!player) throw new ProtocolError("INVALID_PAYLOAD", "Player not found.");
    room.players.delete(playerId);
    room.revision++;
    return player.socketId;
  }

  close(code: string): void {
    this.rooms.delete(code);
  }

  join(code: string, nickname: string, socketId: string): { playerId: string; token: string; snapshot: RoomSnapshot } {
    const room = this.requireRoom(code);
    if (room.locked) throw new ProtocolError("ROOM_LOCKED", "This room is locked for new players.");
    if (room.players.size >= MAX_PLAYERS_PER_ROOM) throw new ProtocolError("ROOM_FULL", "This room is full.");
    const nicknameKey = nickname.toLocaleLowerCase("en-US");
    for (const p of room.players.values()) {
      if (p.nicknameKey === nicknameKey) throw new ProtocolError("NICKNAME_TAKEN", "That nickname is already used in this room.");
    }
    const token = randomBytes(32).toString("base64url");
    const player: PlayerRecord = {
      id: randomUUID(),
      nickname,
      nicknameKey,
      tokenHash: hashToken(token),
      connected: true,
      socketId,
    };
    room.players.set(player.id, player);
    room.revision++;
    return { playerId: player.id, token, snapshot: toSnapshot(room) };
  }

  resume(code: string, token: string, socketId: string, boundPlayerId?: string): { playerId: string; previousSocketId: string | null; snapshot: RoomSnapshot } {
    const room = this.requireRoom(code);
    const wanted = hashToken(token);
    let found: PlayerRecord | null = null;
    for (const p of room.players.values()) {
      if (timingSafeEqual(p.tokenHash, wanted)) found = p;
    }
    if (!found) throw new ProtocolError("INVALID_TOKEN", "Session token is not valid for this room.");
    if (boundPlayerId && boundPlayerId !== found.id) throw new ProtocolError("ALREADY_JOINED", "This connection already joined a room.");
    const previousSocketId = found.socketId;
    if (!found.connected) room.revision++;
    found.connected = true;
    found.socketId = socketId;
    return { playerId: found.id, previousSocketId, snapshot: toSnapshot(room) };
  }

  // Returns a fresh snapshot only if this socket still owned the player entry.
  markDisconnected(code: string, playerId: string, socketId: string): RoomSnapshot | null {
    const room = this.rooms.get(code);
    const player = room?.players.get(playerId);
    if (!room || !player || player.socketId !== socketId) return null;
    player.connected = false;
    player.socketId = null;
    room.revision++;
    return toSnapshot(room);
  }

  private requireRoom(code: string): RoomRecord {
    const room = this.rooms.get(code);
    if (!room) throw new ProtocolError("ROOM_NOT_FOUND", "No room with that code.");
    return room;
  }
}
