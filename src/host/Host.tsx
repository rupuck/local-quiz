import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { io, type Socket } from "socket.io-client";
import { CHOICE_MARKS, type GameView, type HostAction } from "../../shared/game";
import type { ClientToServerEvents, RoomSnapshot, ServerToClientEvents } from "../../shared/protocol";
import { Avatar, ChoiceMark, Clock, Standings } from "../game-ui";

type HostSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

interface LaunchConfig {
  playerUrl: string;
  warning: string | null;
}

export function Host() {
  const [socket, setSocket] = useState<HostSocket | null>(null);
  const [ready, setReady] = useState(false);
  const [network, setNetwork] = useState<LaunchConfig | null>(null);
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [game, setGame] = useState<GameView | null>(null);
  const [error, setError] = useState("");
  const [qr, setQR] = useState("");
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const socket: HostSocket = io();
    const abort = new AbortController();
    setSocket(socket);
    const options = { cache: "no-store", signal: abort.signal } as const;
    fetch("/api/config", options).then((result) => {
      if (!result.ok) throw new Error("Could not read the LAN address.");
      return result.json();
    }).then(setNetwork).catch((error) => { if (!abort.signal.aborted) setError(String(error)); });

    socket.on("connect", () => {
      fetch("/api/host-key", options).then(async (result) => {
        if (!result.ok) throw new Error("Open the host screen on the MacBook at localhost.");
        const { hostKey } = await result.json() as { hostKey: string };
        if (abort.signal.aborted) return;
        socket.emit("host:authorize", { hostKey }, (response) => {
          if (!response.ok) {
            setError(response.error.message);
            return;
          }
          socket.emit("room:current", {}, (response) => {
            if (response.ok) {
              setRoom(response.snapshot);
              if (!response.snapshot) setGame(null);
              setError("");
              setReady(true);
            } else setError(response.error.message);
          });
        });
      }).catch((error) => { if (!abort.signal.aborted) setError(error.message); });
    });
    socket.on("disconnect", () => setReady(false));
    socket.on("room:snapshot", setRoom);
    socket.on("game:snapshot", setGame);
    socket.on("room:ended", () => { setRoom(null); setGame(null); });
    const onFullscreen = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      abort.abort();
      socket.close();
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, []);

  const roomCode = room?.roomCode;
  const playerUrl = roomCode && network?.playerUrl ? network.playerUrl + "?room=" + roomCode : "";
  useEffect(() => {
    let cancelled = false;
    setQR("");
    if (playerUrl) QRCode.toDataURL(playerUrl, { width: 400, margin: 3 })
      .then((value) => { if (!cancelled) setQR(value); })
      .catch(() => { if (!cancelled) setError("The QR code could not be displayed. Use the address below."); });
    return () => { cancelled = true; };
  }, [playerUrl]);

  function gameAction(action: HostAction) {
    setError("");
    socket?.emit("game:control", { action }, (result) => { if (!result.ok) setError(result.error.message); });
  }

  const round = game?.round;
  const inLobby = room && (!game || game.phase === "lobby");
  return (
    <main className="host-shell">
      <header className="masthead">
        <h1>Quiz<span>LAN</span><span className="sr-only"> Host</span></h1>
        <div className="mast-actions">
          {room && <span className="room-pill">Room {room.roomCode}</span>}
          <button className="quiet" type="button" onClick={() => {
            const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
            change?.catch(() => setError("Fullscreen is unavailable in this browser."));
          }}>{fullscreen ? "Exit fullscreen" : "Fullscreen"}</button>
        </div>
      </header>

      <div className="host-content">
        {error && <p className="notice" role="alert">{error}</p>}
        {!ready && !error && <p className="notice" role="status">Connecting to the host server…</p>}
        {!room && (
          <section className="launch">
            <h2>Ready to play?</h2>
            <button type="button" className="primary" disabled={!ready} onClick={() => {
              setError("");
              socket?.emit("room:create", {}, (response) => {
                if (response.ok) setRoom(response.snapshot);
                else setError(response.error.message);
              });
            }}>Open lobby</button>
          </section>
        )}
        {inLobby && (
          <section className="lobby-grid">
            <div className="join-panel">
              <h2>{game?.title ?? "Join the quiz"}</h2>
              {qr && <img className="qr" src={qr} alt={"Join QuizLAN room " + room.roomCode} />}
              <p className="join-code">{room.roomCode}</p>
              <p className="join-url">{network?.playerUrl ?? "Finding the LAN address…"}</p>
              <p className="muted">Connect to the same Wi‑Fi, then scan or enter the address.</p>
              {network?.warning && <p className="notice">{network.warning}</p>}
            </div>
            <div className="roster-panel">
              <h2>Players <span className="count">{room.players.length}</span></h2>
              {!room.players.length && <p className="muted">Waiting for players to join.</p>}
              <ul className="roster">
                {room.players.map((player) => (
                  <li key={player.id}>
                    <Avatar name={player.nickname} /><strong className="nickname">{player.nickname}</strong>
                    {!player.connected && <span className="muted">Offline</span>}
                    <button type="button" className="quiet compact" disabled={!ready} aria-label={"Remove " + player.nickname} onClick={() => {
                      socket?.emit("lobby:kick", { playerId: player.id }, (res) => { if (!res.ok) setError(res.error.message); });
                    }}>Remove</button>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}
        {game && round && (
          <section className="round-screen">
            <div className="round-meta">
              <span>Question {round.id} of {game.total}</span>
              {game.phase === "reveal"
                ? <strong>Answer revealed</strong>
                : <><Clock game={game} /><span>{round.answered}/{round.participants} answered</span></>}
            </div>
            <h2>{round.text}</h2>
            <div className="choices">
              {round.choices.map((choice, index) => (
                <div key={choice} className={"choice " + CHOICE_MARKS[index].color + (round.correctChoice === index ? " correct" : "")}>
                  <ChoiceMark index={index} /><strong>{choice}</strong>
                  {round.counts && <span>{round.counts[index]} votes</span>}
                  {round.correctChoice === index && <span aria-label="Correct answer">✓</span>}
                </div>
              ))}
            </div>
          </section>
        )}
        {game && (game.phase === "standings" || game.phase === "finished") && (
          <section className="results">
            <h2>{game.phase === "finished" ? "Final results" : game.skipped ? "Question skipped" : "Standings"}</h2>
            {game.phase === "finished" && (
              <div className="podium">{game.standings.filter((p) => p.rank <= 3).map((p) => (
                <div key={p.id} className={"podium-place place-" + p.rank}><span>#{p.rank}</span><Avatar name={p.nickname} /><strong>{p.nickname}</strong><span>{p.score.toLocaleString("en")} pts</span></div>
              ))}</div>
            )}
            <Standings entries={game.standings} />
          </section>
        )}
      </div>

      {room && (
        <footer className="host-controls" aria-label="Host controls">
          {inLobby ? (
            <>
              <button type="button" className="quiet" disabled={!ready} onClick={() => socket?.emit("lobby:lock", { locked: !game?.locked }, (res) => {
                if (!res.ok) setError(res.error.message);
              })}>{game?.locked ? "Unlock lobby" : "Lock lobby"}</button>
              <button type="button" className="primary" disabled={!ready || !room.players.length} onClick={() => gameAction("start")}>Start quiz</button>
            </>
          ) : game?.phase === "finished" ? (
            <button type="button" className="quiet" disabled={!ready} onClick={() => socket?.emit("room:close", {}, (res) => {
              if (!res.ok) setError(res.error.message);
            })}>Close game</button>
          ) : (
            <>
              <button type="button" className="quiet" disabled={!ready} onClick={() => gameAction("end")}>End game</button>
              {(game?.phase === "question" || game?.phase === "paused") && <>
                <button type="button" className="quiet" disabled={!ready} onClick={() => gameAction("skip")}>Skip question</button>
                <button type="button" className="primary" disabled={!ready} onClick={() => gameAction(game.phase === "paused" ? "resume" : "pause")}>{game.phase === "paused" ? "Resume" : "Pause"}</button>
              </>}
              {(game?.phase === "reveal" || game?.phase === "standings") &&
                <button type="button" className="primary" disabled={!ready} onClick={() => gameAction("next")}>{game.phase === "reveal" ? "Show standings" : "Next"}</button>}
            </>
          )}
        </footer>
      )}
    </main>
  );
}
