import { useCallback, useEffect, useRef, useState } from "react";
import type { BuzzerCue } from "../../shared/game";
import buzzSound from "./audio/buzzer-buzz.wav?url";
import countdownSound from "./audio/buzzer-countdown.wav?url";
import correctSound from "./audio/buzzer-correct.wav?url";
import incorrectSound from "./audio/buzzer-incorrect.wav?url";

type HostCue = BuzzerCue | "countdown";
const cues = ["buzz", "countdown", "correct", "incorrect"] as const;
const assets: Record<HostCue, string> = { buzz: buzzSound, countdown: countdownSound, correct: correctSound, incorrect: incorrectSound };

interface CueBank {
  context: AudioContext;
  volume: GainNode;
  clips: Partial<Record<HostCue, AudioBuffer>>;
  loading?: Promise<void>;
  current?: AudioBufferSourceNode;
}

export function useBuzzerAudio() {
  const active = useRef<CueBank | null>(null);
  const [enabled, setEnabled] = useState(false);

  useEffect(() => () => {
    const bank = active.current;
    active.current = null;
    if (bank) void bank.context.close();
  }, []);

  function enable() {
    try {
      if (!active.current) {
        const context = new AudioContext();
        const volume = context.createGain();
        volume.gain.value = 0.55;
        volume.connect(context.destination);
        active.current = { context, volume, clips: {} };
      }
      const bank = active.current;
      // Resume in the host's click so a later socket event can play immediately.
      const resumed = bank.context.resume();
      bank.loading ??= Promise.all(cues.map(async (cue) => {
        if (bank.clips[cue]) return;
        const response = await fetch(assets[cue]);
        if (!response.ok) throw new Error("Buzzer cue unavailable");
        bank.clips[cue] = await bank.context.decodeAudioData(await response.arrayBuffer());
      })).then(() => undefined).catch((error: unknown) => {
        bank.loading = undefined;
        throw error;
      });
      void Promise.all([resumed, bank.loading]).then(() => {
        if (active.current === bank) setEnabled(true);
      }).catch(() => {
        if (active.current === bank) setEnabled(false);
      });
    } catch {
      setEnabled(false);
    }
  }

  const play = useCallback((cue: HostCue) => {
    const bank = active.current;
    const clip = bank?.clips[cue];
    if (!bank || !clip || bank.context.state !== "running") return;
    bank.current?.stop();
    const source = bank.context.createBufferSource();
    source.buffer = clip;
    source.connect(bank.volume);
    bank.current = source;
    source.onended = () => {
      source.disconnect();
      if (bank.current === source) bank.current = undefined;
    };
    source.start();
  }, []);

  return { enabled, enable, play };
}
