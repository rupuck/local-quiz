export function Player() {
  return (
    <main>
      <h1>QuizLAN Player</h1>
      <p data-testid="player-ok">Connected to the host at {window.location.host}.</p>
      <p className="muted">Joining a game will be added in a later step.</p>
    </main>
  );
}
