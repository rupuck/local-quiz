import { useEffect, useState } from "react";

interface LaunchConfig {
  port: number;
  address: string | null;
  source: "override" | "auto" | "none";
  playerUrl: string;
  candidates: { name: string; address: string }[];
  warning: string | null;
}

export function Host() {
  const [config, setConfig] = useState<LaunchConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/config", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setConfig)
      .catch((e: Error) => setError(e.message));
  }, []);

  return (
    <main>
      <h1>QuizLAN Host</h1>
      {error && <p className="warn">Could not load launch config: {error}</p>}
      {!config && !error && <p className="muted">Loading...</p>}
      {config && (
        <>
          <p>Players open this address in a phone browser on the same Wi-Fi:</p>
          <code className="url" data-testid="player-url">{config.playerUrl}</code>
          {config.warning && <p className="warn">{config.warning}</p>}
          <p className="muted">
            Address source: {config.source === "override" ? "QUIZLAN_HOST_IP override" : config.source === "auto" ? "auto-detected private IPv4" : "none found (localhost only)"}
            {" "}| Port: {config.port}
          </p>
          {config.candidates.length > 1 && (
            <>
              <p className="muted">Other addresses on this machine (set QUIZLAN_HOST_IP to use one):</p>
              <ul>
                {config.candidates.map((c) => (
                  <li key={c.name + c.address}>{c.address} ({c.name})</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </main>
  );
}
