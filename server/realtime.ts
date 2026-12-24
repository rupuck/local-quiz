import type { IncomingMessage, Server as HttpServer } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Server, type Socket } from "socket.io";
import {
  parseCreateRoom,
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
}

const MAX_AUTH_FAILURES = 5;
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

function respond<R extends object>(ack: unknown, work: () => R): void {
  const reply = typeof ack === "function" ? (ack as (r: Ack<R>) => void) : () => undefined;
  try {
    reply({ ok: true, ...work() });
  } catch (err) {
    if (err instanceof ProtocolError) {
      reply({ ok: false, error: { code: err.code, message: err.message } });
    } else {
      console.error("Realtime handler failed:", err instanceof Error ? err.message : err);
      reply({ ok: false, error: { code: "INTERNAL", message: "Internal error." } });
    }
  }
}

export function attachRealtime(httpServer: HttpServer, options: { hostKey: string; store?: RoomStore }): Server {
  const store = options.store ?? new RoomStore();
  const hostKeyDigest = digest(options.hostKey);

  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    serveClient: false,
    maxHttpBufferSize: 10_000,
    // Browsers must connect from the same origin as the page. Non-browser clients send no Origin.
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      if (!origin) return callback(null, true);
      try {
        callback(null, new URL(origin).host === req.headers.host);
      } catch {
        callback(null, false);
      }
    },
  });

  const broadcast = (code: string): void => {
    const snapshot = store.getSnapshot(code);
    if (snapshot) io.to(channel(code)).emit("room:snapshot", snapshot);
  };

  io.on("connection", (socket: Socket<ClientToServerEvents, ServerToClientEvents>) => {
    const data = socket.data as SocketData;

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

    socket.on("room:create", (payload, ack) => {
      respond(ack, () => {
        if (!data.isHost) throw new ProtocolError("UNAUTHORIZED", "Host authorization required.");
        must(parseCreateRoom(payload));
        const existing = data.hostRoom ? store.getSnapshot(data.hostRoom) : null;
        if (existing) return { roomCode: existing.roomCode, snapshot: existing };
        const snapshot = store.createRoom();
        data.hostRoom = snapshot.roomCode;
        void socket.join(channel(snapshot.roomCode));
        return { roomCode: snapshot.roomCode, snapshot };
      });
    });

    socket.on("player:join", (payload, ack) => {
      respond(ack, () => {
        const { roomCode, nickname } = must(parseJoin(payload));
        if (data.playerId) throw new ProtocolError("ALREADY_JOINED", "This connection already joined a room.");
        const joined = store.join(roomCode, nickname, socket.id);
        data.roomCode = roomCode;
        data.playerId = joined.playerId;
        void socket.join(channel(roomCode));
        broadcast(roomCode);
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
            void old.leave(channel(roomCode));
            (old.data as SocketData).playerId = undefined;
            (old.data as SocketData).roomCode = undefined;
          }
        }
        data.roomCode = roomCode;
        data.playerId = resumed.playerId;
        void socket.join(channel(roomCode));
        broadcast(roomCode);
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
