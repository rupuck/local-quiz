import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { io, type Socket } from "socket.io-client";
import {
  NICKNAME_MAX_LENGTH,
  ROOM_CODE_LENGTH,
  SESSION_STORAGE_KEY,
  parseReconnect,
  type ClientToServerEvents,
  type ReconnectPayload,
  type RoomSnapshot,
  type ServerToClientEvents,
} from "../../shared/protocol";

type PlayerSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function loadSession(): ReconnectPayload | null {
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = parseReconnect(JSON.parse(raw));
    return parsed.ok ? parsed.value : null;
  } catch {
    return null;
  }
}

function saveSession(session: ReconnectPayload): void {
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Storage can be unavailable (private mode); the player just cannot resume after refresh.
  }
}

function clearSession(): void {
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function Player() {
  const socketRef = useRef<PlayerSocket | null>(null);
  const [status, setStatus] = useState("Connecting...");
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [roomCode, setRoomCode] = useState("");
  const [nickname, setNickname] = useState("");

  const resume = useCallback((socket: PlayerSocket) => {
    const session = loadSession();
    if (!session) return;
    setStatus("Resuming...");
    socket.emit("player:reconnect", session, (res) => {
      if (res.ok) {
        setPlayerId(res.playerId);
        setSnapshot(res.snapshot);
        setStatus("Resumed your seat.");
      } else {
        if (res.error.code === "INVALID_TOKEN" || res.error.code === "ROOM_NOT_FOUND") clearSession();
        setPlayerId(null);
        setSnapshot(null);
        setStatus(`Could not resume: ${res.error.message}`);
      }
    });
  }, []);

  useEffect(() => {
    const socket: PlayerSocket = io();
    socketRef.current = socket;
    socket.on("connect", () => {
      setStatus("Connected.");
      resume(socket);
    });
    socket.on("disconnect", () => setStatus("Disconnected. Retrying..."));
    socket.on("room:snapshot", (snap) => setSnapshot(snap));
    return () => {
      socket.close();
    };
  }, [resume]);

  const join = (e: FormEvent) => {
    e.preventDefault();
    const socket = socketRef.current;
    if (!socket) return;
    socket.emit("player:join", { roomCode, nickname }, (res) => {
      if (res.ok) {
        saveSession({ roomCode: res.roomCode, token: res.token });
        setPlayerId(res.playerId);
        setSnapshot(res.snapshot);
        setStatus("Joined.");
      } else {
        setStatus(res.error.message);
      }
    });
  };

  const leave = () => {
    clearSession();
    window.location.reload();
  };

  return (
    <main>
      <h1>QuizLAN Player</h1>
      <p data-testid="player-ok">Connected to the host at {window.location.host}.</p>
      <p data-testid="player-status">{status}</p>
      {snapshot && playerId ? (
        <section>
          <p>
            Room <strong data-testid="room-code">{snapshot.roomCode}</strong>. Your player ID: <code data-testid="player-id">{playerId}</code>
          </p>
          <ul data-testid="roster">
            {snapshot.players.map((p) => (
              <li key={p.id}>
                {p.nickname}
                {p.id === playerId ? " (you)" : ""}
                {p.connected ? "" : " - offline"}
              </li>
            ))}
          </ul>
          <button type="button" onClick={leave}>
            Forget this session
          </button>
        </section>
      ) : (
        <form onSubmit={join}>
          <p>
            <label>
              Room code <input value={roomCode} onChange={(e) => setRoomCode(e.target.value.replace(/\D/g, ""))} maxLength={ROOM_CODE_LENGTH} inputMode="numeric" autoComplete="off" />
            </label>
          </p>
          <p>
            <label>
              Nickname <input value={nickname} onChange={(e) => setNickname(e.target.value)} maxLength={NICKNAME_MAX_LENGTH * 2} autoComplete="off" />
            </label>
          </p>
          <button type="submit">Join</button>
        </form>
      )}
    </main>
  );
}
