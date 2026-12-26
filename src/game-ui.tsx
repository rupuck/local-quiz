import { useEffect, useRef, useState } from "react";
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

export function Clock({ game, onCountdownTick }: { game: GameView; onCountdownTick?: () => void }) {
  const [clock, setClock] = useState<{ snapshot: GameView; elapsed: number } | null>(null);
  const lastTick = useRef<{ roundId: number; second: number } | null>(null);
  useEffect(() => {
    if (game.phase !== "question" || (game.round?.mode === "buzzer" && game.round.buzzer.state !== "countdown")) return;
    const start = performance.now();
    const interval = window.setInterval(() => setClock({ snapshot: game, elapsed: performance.now() - start }), 120);
    return () => window.clearInterval(interval);
  }, [game]);
  const round = game.round;
  const roundId = round?.id;
  const elapsed = clock?.snapshot === game ? clock.elapsed : 0;
  const countdown = round?.mode === "buzzer" && round.buzzer.state === "countdown" ? round.buzzer : null;
  const countdownRemaining = countdown ? Math.max(0, countdown.remainingMs - elapsed) : 0;
  const countdownNumber = Math.ceil(countdownRemaining / 1000);

  useEffect(() => {
    if (!onCountdownTick || roundId === undefined || countdownNumber === 0) return;
    // Reconnects can send another snapshot for the same countdown number.
    if (lastTick.current?.roundId === roundId && lastTick.current.second <= countdownNumber) return;
    lastTick.current = { roundId, second: countdownNumber };
    onCountdownTick();
  }, [countdownNumber, onCountdownTick, roundId]);

  if (!round) return null;
  if (round.mode === "buzzer") {
    if (!countdown) return null;
    return (
      <div className="timer">
        <strong>Buzz opens in {Math.max(1, countdownNumber)}</strong>
        <progress aria-label="Time until buzzers open" max={BUZZER_COUNTDOWN_MS} value={countdownRemaining} />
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
