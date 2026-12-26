import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { io, type Socket } from "socket.io-client";
import { CHOICE_MARKS, type BuzzerAction, type GameView, type HostAction } from "../../shared/game";
import type { ClientToServerEvents, QuizList, RoomSnapshot, ServerToClientEvents } from "../../shared/protocol";
import { Avatar, ChoiceMark, Clock, Standings } from "../game-ui";
import { useLobbyMusic } from "./useLobbyMusic";
import { useBuzzerAudio } from "./useBuzzerAudio";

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
  const [quizList, setQuizList] = useState<QuizList | null>(null);
  const [quizId, setQuizId] = useState("");
  const [quizRefresh, setQuizRefresh] = useState(0);
  const [loadingQuizzes, setLoadingQuizzes] = useState(false);
  const [openingLobby, setOpeningLobby] = useState(false);
  const [judging, setJudging] = useState(false);
  const buzzerAudio = useBuzzerAudio();
  const playBuzzerCue = buzzerAudio.play;
  const playCountdownTick = useCallback(() => playBuzzerCue("countdown"), [playBuzzerCue]);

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
    socket.on("game:buzzer-cue", playBuzzerCue);
    socket.on("room:ended", () => { setRoom(null); setGame(null); });
    const onFullscreen = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      abort.abort();
      socket.close();
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, [playBuzzerCue]);

  const roomOpen = Boolean(room);
  useEffect(() => {
    if (!ready || !socket || roomOpen) return;
    let cancelled = false;
    setLoadingQuizzes(true);
    socket.timeout(5000).emit("quiz:list", {}, (timeout, response) => {
      if (cancelled) return;
      setLoadingQuizzes(false);
      if (timeout || !response.ok) {
        setQuizList(null);
        setError(!timeout && !response.ok ? response.error.message : "Could not load the quiz sets. Try refreshing the list.");
        return;
      }
      setQuizList(response);
      setQuizId((current) => {
        const preferred = current || response.defaultId;
        return response.quizzes.some((quiz) => quiz.id === preferred) ? preferred : "";
      });
    });
    return () => { cancelled = true; };
  }, [ready, roomOpen, socket, quizRefresh]);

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
    if (action === "start") buzzerAudio.enable();
    socket?.emit("game:control", { action }, (result) => { if (!result.ok) setError(result.error.message); });
  }

  const round = game?.round;
  const buzzer = round?.mode === "buzzer" ? round.buzzer : null;
  const inLobby = Boolean(room && (!game || game.phase === "lobby"));
  const music = useLobbyMusic(inLobby);
  const chosenQuiz = quizList?.quizzes.find((quiz) => quiz.id === quizId);

  function buzzerAction(action: BuzzerAction) {
    if (!socket || !ready || judging || round?.mode !== "buzzer") return;
    setJudging(true);
    setError("");
    const { id: roundId, windowId } = round;
    socket.timeout(5000).emit("game:buzzer-control", { roundId, windowId, action }, (timeout, response) => {
      setJudging(false);
      if (timeout) setError("The server did not confirm the action. Check the current buzz window before trying again.");
      else if (!response.ok) setError(response.error.message);
    });
  }

  function openLobby() {
    if (!socket || !ready || !chosenQuiz || loadingQuizzes || openingLobby) return;
    setError("");
    setOpeningLobby(true);
    music.onLobbyOpen();
    buzzerAudio.enable();
    socket.timeout(5000).emit("room:create", { quizId: chosenQuiz.id }, (timeout, response) => {
      setOpeningLobby(false);
      if (timeout) {
        setError("The server did not confirm the lobby. Try opening it again.");
        return;
      }
      if (response.ok) setRoom(response.snapshot);
      else {
        setError(response.error.message);
        if (response.error.code === "QUIZ_UNAVAILABLE") setQuizRefresh((version) => version + 1);
      }
    });
  }

  return (
    <main className="host-shell">
      <header className="masthead">
        <h1>Quiz<span>LAN</span><span className="sr-only"> Host</span></h1>
        <div className="mast-actions">
          {room && <span className="room-pill">Room {room.roomCode}</span>}
          {inLobby && <button className="quiet" type="button" onClick={music.toggle}>
            {music.enabled ? "Mute music" : "Play music"}
          </button>}
          {room && !buzzerAudio.enabled && (
            <button className="quiet" type="button" onClick={buzzerAudio.enable}>Enable sound effects</button>
          )}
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
            <h2>Choose a quiz</h2>
            <div className="quiz-picker">
              <label htmlFor="quiz-set">Question set</label>
              <select id="quiz-set" value={chosenQuiz?.id ?? ""} disabled={!ready || loadingQuizzes || openingLobby || !quizList?.quizzes.length} onChange={(event) => {
                setError("");
                setQuizId(event.target.value);
              }}>
                <option value="" disabled>{loadingQuizzes ? "Loading quiz sets…" : "Select a question set"}</option>
                {quizList?.quizzes.map((quiz) => (
                  <option key={quiz.id} value={quiz.id}>
                    {quiz.title} · {quiz.questionCount} {quiz.questionCount === 1 ? "question" : "questions"} · {quiz.filename}
                  </option>
                ))}
              </select>
              {quizList && !quizList.quizzes.length && <p className="muted">Add a valid JSON quiz to the quizzes folder, then refresh the list.</p>}
              {!!quizList?.issues.length && (
                <ul className="notice quiz-issues" aria-label="Quiz files that need attention">
                  {quizList.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}
                </ul>
              )}
            </div>
            <div className="mast-actions">
              <button type="button" className="primary" disabled={!ready || !chosenQuiz || loadingQuizzes || openingLobby} onClick={openLobby}>
                {openingLobby ? "Opening lobby…" : "Open lobby"}
              </button>
              <button type="button" className="quiet" disabled={!ready || loadingQuizzes || openingLobby} onClick={() => {
                setError("");
                setQuizRefresh((version) => version + 1);
              }}>Refresh sets</button>
            </div>
          </section>
        )}
        {room && inLobby && (
          <section className="lobby-grid">
            <div className="join-panel">
              <h2>{game?.title ?? "Join the quiz"}</h2>
              {qr && <img className="qr" src={qr} alt={"Join QuizLAN room " + room.roomCode} />}
              <p className="join-code">{room.roomCode}</p>
              <p className="join-url">{network?.playerUrl ?? "Finding the LAN address…"}</p>
              <p className="muted">Connect to the same Wi‑Fi, then scan or enter the address.</p>
              {music.error && <p className="notice" role="status">{music.error}</p>}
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
                : round.mode === "buzzer"
                  ? <><Clock game={game} onCountdownTick={playCountdownTick} /><span>{round.points.toLocaleString("en")} points</span></>
                  : <><Clock game={game} /><span>{round.answered}/{round.participants} answered</span></>}
            </div>
            <div>
              {round.section && <p className="round-section">{round.section}</p>}
              <h2>{round.text}</h2>
            </div>
            {buzzer && (
              <div className="buzzer-panel" role="status">
                {buzzer.state === "countdown" && <p>Get ready to buzz</p>}
                {buzzer.state === "open" && <p>Buzzers open</p>}
                {buzzer.state === "answering" && <p><strong>{buzzer.nickname}</strong> buzzed in</p>}
                {buzzer.state === "revealed" && <p>Answer <strong>{buzzer.answer}</strong></p>}
              </div>
            )}
            {round.mode !== "buzzer" && <div className="choices">
              {round.choices.map((choice, index) => (
                <div key={choice} className={"choice " + CHOICE_MARKS[index].color + (round.correctChoice === index ? " correct" : "")}>
                  <ChoiceMark index={index} /><strong>{choice}</strong>
                  {round.counts && <span>{round.counts[index]} votes</span>}
                  {round.correctChoice === index && <span aria-label="Correct answer">✓</span>}
                </div>
              ))}
            </div>}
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
              {game?.phase === "question" && buzzer && (
                buzzer.state === "answering" ? <>
                  <button type="button" className="quiet" disabled={!ready || judging} onClick={() => buzzerAction("pass")}>Pass</button>
                  <button type="button" className="quiet" disabled={!ready || judging} onClick={() => buzzerAction("incorrect")}>Incorrect</button>
                  <button type="button" className="primary" disabled={!ready || judging} onClick={() => buzzerAction("correct")}>Correct</button>
                </> : <button type="button" className="primary" disabled={!ready || judging} onClick={() => buzzerAction("reveal")}>Reveal answer</button>
              )}
              {!buzzer && (game?.phase === "question" || game?.phase === "paused") && <>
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
