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
import { CHOICE_MARKS, type GameView, type PlayerGameView } from "../../shared/game";
import { Avatar, ChoiceMark, Clock } from "../game-ui";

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

function pointChange(points: number): string {
  const sign = points > 0 ? "+" : points < 0 ? "−" : "";
  return `${sign}${Math.abs(points).toLocaleString("en")} points`;
}

export function Player() {
  const socketRef = useRef<PlayerSocket | null>(null);
  const [status, setStatus] = useState("Connecting...");
  const [connected, setConnected] = useState(false);
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [game, setGame] = useState<GameView | null>(null);
  const [own, setOwn] = useState<PlayerGameView | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [roomCode, setRoomCode] = useState(() => {
    const room = new URLSearchParams(window.location.search).get("room");
    return room && /^\d{6}$/.test(room) ? room : "";
  });
  const [nickname, setNickname] = useState("");

  const resume = useCallback((socket: PlayerSocket) => {
    const session = loadSession();
    if (!session) return;
    setStatus("Resuming...");
    socket.emit("player:reconnect", session, (res) => {
      if (res.ok) {
        setPlayerId(res.playerId);
        setSnapshot(res.snapshot);
        setStatus("");
      } else {
        if (res.error.code === "INVALID_TOKEN" || res.error.code === "ROOM_NOT_FOUND") clearSession();
        setPlayerId(null);
        setSnapshot(null);
        setGame(null);
        setOwn(null);
        setStatus(res.error.code === "ROOM_NOT_FOUND" ? "Session ended. Enter the new room code to join." : `Could not resume: ${res.error.message}`);
      }
    });
  }, []);

  useEffect(() => {
    const socket: PlayerSocket = io();
    socketRef.current = socket;
    socket.on("connect", () => {
      setConnected(true);
      setPending(false);
      setStatus("");
      resume(socket);
    });
    socket.on("disconnect", () => {
      setConnected(false);
      setPending(false);
      setStatus("Reconnecting…");
    });
    socket.on("room:snapshot", (snap) => setSnapshot(snap));
    socket.on("game:snapshot", setGame);
    socket.on("game:player", setOwn);
    socket.on("room:ended", (reason) => {
      if (reason !== "moved") clearSession();
      setPlayerId(null);
      setSnapshot(null);
      setGame(null);
      setOwn(null);
      setPending(false);
      setStatus(reason === "removed" ? "The host removed you from the lobby." : reason === "moved" ? "Your seat moved to another tab." : "Session ended.");
    });
    return () => {
      socket.close();
    };
  }, [resume]);

  const join = (e: FormEvent) => {
    e.preventDefault();
    const socket = socketRef.current;
    if (!socket?.connected || pending) return;
    setPending(true);
    socket.timeout(5000).emit("player:join", { roomCode, nickname }, (error, res) => {
      setPending(false);
      if (error) { setStatus("No reply. Try again."); return; }
      if (res.ok) {
        saveSession({ roomCode: res.roomCode, token: res.token });
        setPlayerId(res.playerId);
        setSnapshot(res.snapshot);
        setStatus("");
      } else {
        setStatus(res.error.message);
      }
    });
  };

  const round = game?.round;
  const buzzerRound = round?.mode === "buzzer" ? round : null;
  const buzzer = buzzerRound?.buzzer;
  const attempted = Boolean(playerId && buzzerRound?.attemptedPlayerIds.includes(playerId));
  const selected = round && own?.answer?.roundId === round.id ? own.answer.choice : null;
  const answer = (choice: number) => {
    const socket = socketRef.current;
    if (!socket?.connected || !round || round.mode === "buzzer" || game?.phase !== "question" || selected !== null || pending) return;
    setPending(true);
    socket.timeout(5000).emit("game:answer", { roundId: round.id, choice }, (error, res) => {
      setPending(false);
      if (error) { setStatus("No reply. Your answer may have been saved."); return; }
      if (res.ok) {
        setStatus("");
        setOwn((value) => ({ answer: { roundId: res.roundId, choice: res.choice }, result: value?.result ?? null, standing: value?.standing ?? null }));
      } else setStatus(res.error.message);
    });
  };

  const buzz = () => {
    const socket = socketRef.current;
    if (!socket?.connected || !buzzerRound || buzzerRound.buzzer.state !== "open" || attempted || pending) return;
    setPending(true);
    setStatus("");
    const { id: roundId, windowId } = buzzerRound;
    socket.timeout(5000).emit("game:buzz", { roundId, windowId }, (error, result) => {
      setPending(false);
      if (error) setStatus("No reply from the buzzer. Check the shared screen.");
      else if (!result.ok && result.error.code !== "INVALID_ACTION") setStatus(result.error.message);
    });
  };

  return (
    <main className="player-shell">
      <header className="masthead">
        <h1>Quiz<span>LAN</span><span className="sr-only"> Player</span></h1>
        {snapshot && <span className="room-pill">Room {snapshot.roomCode}</span>}
      </header>
      <p className="sr-only" data-testid="player-ok">QuizLAN Player</p>
      {status && <p className="notice" data-testid="player-status" role="status">{status}</p>}
      {snapshot && playerId ? (
        <div className="player-content" data-testid="player-id" data-player-id={playerId}>
          {(!game || game.phase === "lobby") && (
            <section className="player-panel">
              <h2>You’re in</h2>
              <p className="muted">Look at the shared screen. The host will start the quiz.</p>
              <ul className="roster" data-testid="roster">
                {snapshot.players.map((p) => (
                  <li key={p.id}><Avatar name={p.nickname} /><strong className="nickname">{p.nickname}{p.id === playerId ? " (you)" : ""}</strong>{!p.connected && <span className="muted">Offline</span>}</li>
                ))}
              </ul>
            </section>
          )}
          {game && buzzerRound && buzzer && game.phase === "question" && (
            <section className="player-round">
              <div className="round-meta"><span>Question {buzzerRound.id} of {game.total}</span><Clock game={game} /></div>
              {buzzerRound.section && <h2>{buzzerRound.section}</h2>}
              <p className="muted" role="status">
                {buzzer.state === "answering"
                  ? buzzer.playerId === playerId ? "You’re up. Answer out loud." : `${buzzer.nickname} buzzed in.`
                  : attempted ? "You’ve had your turn for this question." : buzzer.state === "open" ? "Buzz when you know the answer." : "Get ready to buzz."}
              </p>
              <button type="button" className="primary buzz-button" disabled={!connected || pending || attempted || buzzer.state !== "open"} onClick={buzz}>Buzz</button>
              {attempted && own?.result && <p>{own.result.correct === null ? "Passed" : pointChange(own.result.points)}</p>}
            </section>
          )}
          {game && round && round.mode !== "buzzer" && (game.phase === "question" || game.phase === "paused") && (
            <section className="player-round">
              <div className="round-meta"><span>Question {round.id} of {game.total}</span><Clock game={game} /></div>
              <p className="muted">{selected !== null ? "Answer locked in" : "Match your answer to the shared screen"}</p>
              <div className="choices" aria-label="Answer choices">
                {round.choices.map((_, index) => (
                  <button key={index} type="button" aria-label={"Answer " + CHOICE_MARKS[index].letter} aria-pressed={selected === index}
                    className={"choice " + CHOICE_MARKS[index].color + (selected === index ? " selected" : "")}
                    disabled={!connected || pending || selected !== null || game.phase !== "question"} onClick={() => answer(index)}>
                    <ChoiceMark index={index} />{selected === index && <span aria-hidden="true">✓</span>}
                  </button>
                ))}
              </div>
            </section>
          )}
          {game && (game.phase === "reveal" || game.phase === "standings" || game.phase === "finished") && (
            <section className="player-panel player-results">
              <h2>{game.phase === "finished" ? "Final score" : game.skipped ? "Question skipped" : !own?.result || own.result.correct === null ? "No answer" : own.result.correct ? "Correct!" : "Incorrect"}</h2>
              {game.phase !== "finished" && own?.result && <p>{pointChange(own.result.points)}</p>}
              {own?.standing && <p className="player-total">{own.standing.score.toLocaleString("en")} pts <span>Rank #{own.standing.rank}</span></p>}
            </section>
          )}
        </div>
      ) : (
        <form className="player-panel join-form" onSubmit={join}>
          <h2>Join the quiz</h2>
          <label>
            Room code <input value={roomCode} onChange={(e) => setRoomCode(e.target.value.replace(/\D/g, ""))} maxLength={ROOM_CODE_LENGTH} inputMode="numeric" autoComplete="off" required />
          </label>
          <label>
            Nickname <input value={nickname} onChange={(e) => setNickname(Array.from(e.target.value).slice(0, NICKNAME_MAX_LENGTH).join(""))} autoComplete="off" required />
          </label>
          <button type="submit" className="primary" disabled={!connected || pending || roomCode.length !== ROOM_CODE_LENGTH || !nickname.trim()}>Join</button>
        </form>
      )}
    </main>
  );
}
