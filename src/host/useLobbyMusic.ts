import { useEffect, useState } from "react";
import lobbyTrack from "./audio/soft-launch.mp3?url";

export function useLobbyMusic(inLobby: boolean) {
  const [context, setContext] = useState<AudioContext | null>(null);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState("");
  const enabled = Boolean(context && !muted && !error);

  function enable() {
    try {
      const audio = context ?? new AudioContext();
      setContext(audio);
      setMuted(false);
      setError("");
      // Resume during the click, before the server acknowledges a new lobby.
      void audio.resume().catch(() => setError("Could not start lobby music."));
    } catch {
      setError("Could not start lobby music.");
    }
  }

  useEffect(() => () => {
    if (context) void context.close();
  }, [context]);

  useEffect(() => {
    if (!inLobby || !context || !enabled) return;
    const request = new AbortController();
    const volume = context.createGain();
    volume.gain.value = 0.25;
    volume.connect(context.destination);
    let source: AudioBufferSourceNode | undefined;

    async function play(audio: AudioContext) {
      const response = await fetch(lobbyTrack, { signal: request.signal });
      if (!response.ok) throw new Error("Lobby track unavailable");
      const buffer = await audio.decodeAudioData(await response.arrayBuffer());
      if (request.signal.aborted) return;

      const loop = audio.createBufferSource();
      loop.buffer = buffer;
      loop.loop = true;
      loop.connect(volume);
      loop.start();
      source = loop;
    }

    void play(context).catch(() => {
      if (!request.signal.aborted) setError("Could not play lobby music.");
    });
    return () => {
      request.abort();
      source?.stop();
      source?.disconnect();
      volume.disconnect();
    };
  }, [context, enabled, inLobby]);

  return {
    enabled,
    error,
    onLobbyOpen: () => { if (!muted) enable(); },
    toggle: () => { if (enabled) setMuted(true); else enable(); },
  };
}
