import { useEffect, useState } from "react";
import { BUZZER_COUNTDOWN_MS, CHOICE_MARKS, type GameView, type Standing } from "../shared/game";

export function ChoiceMark({ index }: { index: number }) {
  const mark = CHOICE_MARKS[index];
  return <span className={"mark " + mark.color} aria-label={mark.letter}><span aria-hidden="true">{mark.shape}</span>{mark.letter}</span>;
}

export function Avatar({ name }: { name: string }) {
  const hue = [...name].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 360, 0);
  const initials = name.split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase();
  return <span className="avatar" style={{ backgroundColor: "hsl(" + hue + " 34% 34%)" }} aria-hidden="true">{initials}</span>;
}

export function Clock({ game }: { game: GameView }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    setElapsed(0);
    if (game.phase !== "question" || (game.round?.mode === "buzzer" && game.round.buzzer.state !== "countdown")) return;
    const start = performance.now();
    const interval = window.setInterval(() => setElapsed(performance.now() - start), 120);
    return () => window.clearInterval(interval);
  }, [game]);
  const round = game.round;
  if (!round) return null;
  if (round.mode === "buzzer") {
    if (round.buzzer.state !== "countdown") return null;
    const remaining = Math.max(0, round.buzzer.remainingMs - elapsed);
    return (
      <div className="timer">
        <strong>Buzz opens in {Math.max(1, Math.ceil(remaining / 1000))}</strong>
        <progress aria-label="Time until buzzers open" max={BUZZER_COUNTDOWN_MS} value={remaining} />
      </div>
    );
  }
  const remaining = Math.max(0, round.remainingMs - (game.phase === "question" ? elapsed : 0));
  return (
    <div className="timer">
      <strong>{game.phase === "paused" ? "Paused" : Math.ceil(remaining / 1000) + "s"}</strong>
      <progress aria-label="Time remaining" max={round.durationMs} value={remaining} />
    </div>
  );
}

export function Standings({ entries }: { entries: Standing[] }) {
  return <ol className="standings" aria-label="Standings">{entries.map((player) => (
    <li key={player.id}>
      <span className="rank">{player.rank}</span><Avatar name={player.nickname} />
      <strong className="nickname">{player.nickname}</strong><span>{player.score.toLocaleString("en")}</span>
    </li>
  ))}</ol>;
}
