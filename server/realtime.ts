import type { IncomingMessage, Server as HttpServer } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Server, type Socket } from "socket.io";
import { Game, GameError } from "./game";
import type { HostAction } from "../shared/game";
import type { QuizCatalog } from "./quiz-catalog";
import {
  parseBuzz,
  parseBuzzerControl,
  parseCreateRoom,
  parseEmptyPayload,
  parseHostAuthorize,
  parseJoin,
  parseReconnect,
  type Ack,
  type ClientToServerEvents,
  type ParseResult,
  type ServerToClientEvents,
} from "../shared/protocol";
import { ProtocolError, RoomStore } from "./rooms";

interface SocketData {
  isHost?: boolean;
  authFailures?: number;
  hostRoom?: string;
  roomCode?: string;
  playerId?: string;
  joinWindow?: number;
  joinAttempts?: number;
  answerWindow?: number;
  answerAttempts?: number;
}

const MAX_AUTH_FAILURES = 5;
const HOST_ACTIONS: readonly HostAction[] = ["start", "pause", "resume", "skip", "next", "end"];
const channel = (code: string): string => `room:${code}`;
const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

export function resolveHostKey(configured: string | undefined): string {
  if (configured === undefined || configured === "") return randomBytes(24).toString("base64url");
  if (configured.length < 16 || configured.length > 256) {
    throw new Error("QUIZLAN_HOST_KEY must be 16-256 characters.");
  }
  return configured;
}

export function isLocalHostRequest(req: IncomingMessage): boolean {
  const addr = req.socket.remoteAddress ?? "";
  const loopback = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  const hostHeader = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? "");
  return loopback && hostHeader;
}

function must<T>(parsed: ParseResult<T>): T {
  if (!parsed.ok) throw new ProtocolError("INVALID_PAYLOAD", parsed.message);
  return parsed.value;
}

async function respond<R extends object>(ack: unknown, work: () => R | Promise<R>): Promise<void> {
  const reply = typeof ack === "function" ? (ack as (r: Ack<R>) => void) : () => undefined;
  try {
    reply({ ok: true, ...await work() });
  } catch (err) {
    if (err instanceof ProtocolError) {
      reply({ ok: false, error: { code: err.code, message: err.message } });
    } else if (err instanceof GameError) {
      reply({ ok: false, error: { code: "INVALID_ACTION", message: err.message } });
    } else {
      console.error("Realtime handler failed:", err instanceof Error ? err.message : err);
      reply({ ok: false, error: { code: "INTERNAL", message: "Internal error." } });
    }
  }
}

export function attachRealtime(httpServer: HttpServer, options: { hostKey: string; catalog: QuizCatalog; store?: RoomStore }): Server {
  const store = options.store ?? new RoomStore();
  const hostKeyDigest = digest(options.hostKey);
  let active: { code: string; quizId: string; game: Game } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    serveClient: false,
    maxHttpBufferSize: 10_000,
    // Browsers must connect from the same origin as the page. Non-browser clients send no Origin.
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      if (!origin) return callback(null, true);
      try {
        callback(null, new URL(origin).origin === new URL("http://" + req.headers.host).origin);
      } catch {
        callback(null, false);
      }
    },
  });

  const broadcast = (code: string): void => {
    const snapshot = store.getSnapshot(code);
    if (snapshot) io.to(channel(code)).emit("room:snapshot", snapshot);
  };

  const publishGame = (): void => {
    if (!active) return;
    const { code, game } = active;
    const roomChannel = channel(code);
    io.to(roomChannel).emit("game:snapshot", game.view(Date.now(), store.isLocked(code)));
    for (const id of io.sockets.adapter.rooms.get(roomChannel) ?? []) {
      const player = io.sockets.sockets.get(id);
      const playerId = (player?.data as SocketData | undefined)?.playerId;
      if (playerId) player?.emit("game:player", game.playerView(playerId));
    }
    clearTimeout(timer);
    const deadline = game.runningDeadline;
    if (deadline !== null) timer = setTimeout(() => {
      if (active?.game === game) {
        game.advanceClock(Date.now());
        publishGame();
      }
    }, Math.max(1, deadline - Date.now()));
  };

  const requireHost = (data: SocketData): void => {
    if (!data.isHost) throw new ProtocolError("UNAUTHORIZED", "Host authorization required.");
  };

  const hostGame = (data: SocketData): { code: string; game: Game } => {
    requireHost(data);
    if (!active || data.hostRoom !== active.code) throw new GameError("Open the room first.");
    return active;
  };

  const playerGame = (data: SocketData, now: number): { code: string; playerId: string; game: Game } => {
    if (!active || !data.playerId || data.roomCode !== active.code) throw new GameError("Join the game first.");
    if (data.answerWindow === undefined || now - data.answerWindow >= 1000) {
      data.answerWindow = now;
      data.answerAttempts = 0;
    }
    data.answerAttempts = (data.answerAttempts ?? 0) + 1;
    if (data.answerAttempts > 10) throw new GameError("Please wait before trying again.");
    return { code: active.code, playerId: data.playerId, game: active.game };
  };

  io.on("connection", (socket: Socket<ClientToServerEvents, ServerToClientEvents>) => {
    const data = socket.data as SocketData;

    const attachHost = (): ReturnType<RoomStore["getSnapshot"]> => {
      if (!active) return null;
      data.hostRoom = active.code;
      void socket.join(channel(active.code));
      publishGame();
      return store.getSnapshot(active.code);
    };

    socket.on("host:authorize", (payload, ack) => {
      respond(ack, () => {
        if ((data.authFailures ?? 0) >= MAX_AUTH_FAILURES) throw new ProtocolError("UNAUTHORIZED", "Too many failed attempts.");
        const { hostKey } = must(parseHostAuthorize(payload));
        if (!timingSafeEqual(digest(hostKey), hostKeyDigest)) {
          data.authFailures = (data.authFailures ?? 0) + 1;
          throw new ProtocolError("UNAUTHORIZED", "Host key rejected.");
        }
        data.isHost = true;
        return {};
      });
    });

    socket.on("quiz:list", (payload, ack) => {
      void respond(ack, () => {
        requireHost(data);
        must(parseEmptyPayload(payload));
        return options.catalog.list();
      });
    });

    socket.on("room:create", (payload, ack) => {
      void respond(ack, async () => {
        requireHost(data);
        const { quizId } = must(parseCreateRoom(payload));
        const selectedId = quizId ?? options.catalog.defaultId;
        const findExisting = () => {
          if (active && quizId !== undefined && active.quizId !== quizId) {
            throw new GameError("A lobby is already open with another quiz. Refresh to reopen it.");
          }
          const snapshot = attachHost();
          return snapshot && { roomCode: snapshot.roomCode, snapshot };
        };
        const existing = findExisting();
        if (existing) return existing;

        const selected = await options.catalog.load(selectedId);
        if (!socket.connected) throw new GameError("The host disconnected before the lobby opened.");
        // Another host tab may have opened a lobby while this file was being read.
        const concurrent = findExisting();
        if (concurrent) return concurrent;
        if (!selected.ok) throw new ProtocolError("QUIZ_UNAVAILABLE", selected.message);
        const snapshot = store.createRoom();
        active = { code: snapshot.roomCode, quizId: selectedId, game: new Game(selected.value) };
        attachHost();
        return { roomCode: snapshot.roomCode, snapshot };
      });
    });

    socket.on("room:current", (payload, ack) => {
      respond(ack, () => {
        requireHost(data);
        must(parseEmptyPayload(payload));
        return { snapshot: attachHost() };
      });
    });

    socket.on("lobby:lock", (payload, ack) => {
      respond(ack, () => {
        const { code, game } = hostGame(data);
        if (game.currentPhase !== "lobby") throw new GameError("The game has already started.");
        const locked = (payload as { locked?: unknown } | null)?.locked;
        if (typeof locked !== "boolean") throw new GameError("Set the room lock to on or off.");
        store.setLocked(code, locked);
        publishGame();
        return {};
      });
    });

    socket.on("lobby:kick", (payload, ack) => {
      respond(ack, () => {
        const { code, game } = hostGame(data);
        if (game.currentPhase !== "lobby") throw new GameError("Players can only be removed from the lobby.");
        const playerId = (payload as { playerId?: unknown } | null)?.playerId;
        if (typeof playerId !== "string" || playerId.length > 64) throw new GameError("Choose a player.");
        const socketId = store.remove(code, playerId);
        const removed = socketId ? io.sockets.sockets.get(socketId) : undefined;
        if (removed) {
          removed.emit("room:ended", "removed");
          delete removed.data.playerId;
          delete removed.data.roomCode;
          void removed.leave(channel(code));
        }
        broadcast(code);
        return {};
      });
    });

    socket.on("game:control", (payload, ack) => {
      respond(ack, () => {
        const { code, game } = hostGame(data);
        const action = (payload as { action?: HostAction } | null)?.action;
        if (!action || !HOST_ACTIONS.includes(action)) throw new GameError("Choose a game action.");
        const now = Date.now();
        if (game.advanceClock(now)) publishGame();
        game.control(action, now, store.getSnapshot(code)?.players ?? []);
        if (action === "start") store.setLocked(code, true);
        publishGame();
        return {};
      });
    });

    socket.on("game:answer", (payload, ack) => {
      respond(ack, () => {
        const now = Date.now();
        const { playerId, game } = playerGame(data, now);
        const { roundId, choice } = (payload ?? {}) as { roundId?: unknown; choice?: unknown };
        if (typeof roundId !== "number" || typeof choice !== "number") throw new GameError("Choose an answer for this question.");
        if (game.advanceClock(now)) publishGame();
        const answer = game.answer(playerId, roundId, choice, now);
        publishGame();
        return answer;
      });
    });

    socket.on("game:buzz", (payload, ack) => {
      void respond(ack, () => {
        const { code, playerId, game } = playerGame(data, Date.now());
        const { roundId, windowId } = must(parseBuzz(payload));
        game.buzz(playerId, roundId, windowId);
        publishGame();
        io.to(channel(code)).emit("game:buzzer-cue", "buzz");
        return {};
      });
    });

    socket.on("game:buzzer-control", (payload, ack) => {
      void respond(ack, () => {
        const { code, game } = hostGame(data);
        const { roundId, windowId, action } = must(parseBuzzerControl(payload));
        game.controlBuzzer(roundId, windowId, action);
        publishGame();
        if (action === "correct" || action === "incorrect") io.to(channel(code)).emit("game:buzzer-cue", action);
        return {};
      });
    });

    socket.on("room:close", (payload, ack) => {
      respond(ack, () => {
        must(parseEmptyPayload(payload));
        const { code, game } = hostGame(data);
        if (game.currentPhase !== "finished") throw new GameError("End the quiz before closing this room.");
        const roomChannel = channel(code);
        const members = io.sockets.adapter.rooms.get(roomChannel);
        io.to(roomChannel).emit("room:ended", "closed");
        for (const id of members ?? []) {
          const member = io.sockets.sockets.get(id);
          if (member) {
            delete member.data.playerId;
            delete member.data.roomCode;
            delete member.data.hostRoom;
          }
        }
        io.in(roomChannel).socketsLeave(roomChannel);
        store.close(code);
        active = null;
        clearTimeout(timer);
        return {};
      });
    });

    socket.on("player:join", (payload, ack) => {
      respond(ack, () => {
        const now = Date.now();
        if (data.joinWindow === undefined || now - data.joinWindow >= 10_000) {
          data.joinWindow = now;
          data.joinAttempts = 0;
        }
        data.joinAttempts = (data.joinAttempts ?? 0) + 1;
        if (data.joinAttempts > 10) throw new GameError("Please wait before trying to join again.");
        const { roomCode, nickname } = must(parseJoin(payload));
        if (data.playerId) throw new ProtocolError("ALREADY_JOINED", "This connection already joined a room.");
        const joined = store.join(roomCode, nickname, socket.id);
        data.roomCode = roomCode;
        data.playerId = joined.playerId;
        void socket.join(channel(roomCode));
        broadcast(roomCode);
        publishGame();
        return { roomCode, playerId: joined.playerId, token: joined.token, snapshot: joined.snapshot };
      });
    });

    socket.on("player:reconnect", (payload, ack) => {
      respond(ack, () => {
        const { roomCode, token } = must(parseReconnect(payload));
        const resumed = store.resume(roomCode, token, socket.id, data.playerId);
        if (resumed.previousSocketId && resumed.previousSocketId !== socket.id) {
          const old = io.sockets.sockets.get(resumed.previousSocketId);
          if (old) {
            old.emit("room:ended", "moved");
            void old.leave(channel(roomCode));
            (old.data as SocketData).playerId = undefined;
            (old.data as SocketData).roomCode = undefined;
          }
        }
        data.roomCode = roomCode;
        data.playerId = resumed.playerId;
        void socket.join(channel(roomCode));
        broadcast(roomCode);
        publishGame();
        return { roomCode, playerId: resumed.playerId, snapshot: resumed.snapshot };
      });
    });

    socket.on("disconnect", () => {
      if (!data.roomCode || !data.playerId) return;
      const snapshot = store.markDisconnected(data.roomCode, data.playerId, socket.id);
      if (snapshot) io.to(channel(snapshot.roomCode)).emit("room:snapshot", snapshot);
    });
  });

  return io;
}
