"use client";

import Image from "next/image";
import { Check, Link2, Pause, Play, RotateCcw } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { VOICE_STYLES, type VoiceRole } from "./voices";
import { cover } from "./excerpt-metadata";
import styles from "./excerpt.module.css";

const rates = [1, 1.25, 1.5, 1.75, 2, 0.75];

export interface Cue {
  start: number;
  voice: VoiceRole;
  text: string;
}

interface ExcerptProps {
  chapter: string;
  src: string;
  duration: number;
  paragraphs: Cue[][];
  peaks: number[];
  dialogueName?: string;
}

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

// RMS levels from this clip, colored by the voice at each bar's midpoint.
function bars(levels: number[], duration: number, cueAt: (time: number) => Cue) {
  return levels.map((peak, index) => {
    const height = peak < 4 ? 3 : Math.round(Math.sqrt(peak * 40));
    const cue = cueAt(((index + 0.5) / levels.length) * duration);
    return (
      <rect
        key={index} x={index * 4} y={(40 - height) / 2}
        width="2.55" height={height} rx="1.25"
        fill={VOICE_STYLES[cue.voice].color}
      />
    );
  });
}

function CopyLink() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2200);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    const url = window.location.origin + window.location.pathname;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      window.prompt("Copy this link", url);
    }
  }

  return (
    <button className={styles.copy} onClick={copy} aria-label={copied ? "Link copied" : "Copy link"} title="Copy link">
      {copied ? <Check size={16} /> : <Link2 size={16} />}
      <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
    </button>
  );
}

export default function ExcerptPlayer({
  chapter, src, duration, paragraphs, peaks, dialogueName,
}: ExcerptProps) {
  const total = Math.round(duration);
  const { cueAt, voices, dialogue, waveform, compactWaveform } = useMemo(() => {
    const cues = paragraphs.flat();
    const voices = [...new Set(cues.map((cue) => cue.voice))];
    const dialogue = cues.find((cue) => cue.voice !== "narrator");
    const latestFirst = cues.reverse();
    const cueAt = (seconds: number) =>
      latestFirst.find((cue) => cue.start <= seconds) ?? paragraphs[0][0];
    const compact = peaks.flatMap((peak, index) =>
      index % 2 === 0 ? [Math.max(peak, peaks[index + 1] ?? 0)] : [],
    );
    return {
      cueAt, voices, dialogue,
      waveform: bars(peaks, duration, cueAt),
      compactWaveform: bars(compact, duration, cueAt),
    };
  }, [paragraphs, peaks, duration]);

  function voiceLabel(voice: VoiceRole) {
    return voice === "male" && dialogueName ? dialogueName : VOICE_STYLES[voice].label;
  }

  const audio = useRef<HTMLAudioElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [rate, setRate] = useState(1);
  const [failed, setFailed] = useState(false);
  const ended = time >= duration;
  const active = ended || (!playing && time === 0) ? null : cueAt(time + 0.1);
  const position = Math.min(time / duration, 1);

  useEffect(() => {
    const line = current.current;
    if (!playing || !line || !controls.current) return;
    const { top, bottom } = line.getBoundingClientRect();
    if (top < controls.current.getBoundingClientRect().bottom + 12 || bottom > window.innerHeight - 24) {
      line.scrollIntoView({
        block: duration > 60 ? "center" : "nearest",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
    }
  }, [playing, active, duration]);

  function seek(seconds: number) {
    if (!audio.current) return;
    audio.current.currentTime = seconds;
    setTime(seconds);
  }

  async function play(start?: number) {
    const player = audio.current;
    if (!player) return;
    if (failed) {
      player.load();
      setFailed(false);
    }
    if (start !== undefined || ended) seek(start ?? 0);
    player.playbackRate = rate;
    try {
      await player.play();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setFailed(true);
    }
  }

  return (
    <main className={styles.page}>
      <audio
        ref={audio}
        src={src}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        onEnded={() => { setTime(duration); setPlaying(false); }}
        onError={() => { setPlaying(false); setFailed(true); }}
      />
      <header className={styles.header}>
        <div className={styles.row}>
          <Image src={cover} alt="" width={112} height={112} priority className={styles.cover} />
          <div>
            <p className={styles.brand}>Azalea Labs <span>·</span> Audio sample</p>
            <h1>Tally’s Corner</h1>
            <p className={styles.author}>by Elliot Liebow</p>
          </div>
          <CopyLink />
        </div>
      </header>
      <div ref={controls} className={styles.controls}>
        <div className={styles.row}>
          <button
            className={styles.play}
            aria-label={playing ? "Pause" : ended ? "Replay" : "Play"}
            onClick={() => playing ? audio.current?.pause() : play()}
          >
            {playing ? <Pause size={20} fill="currentColor" /> : ended ? <RotateCcw size={22} /> : <Play size={21} fill="currentColor" className="ml-0.5" />}
          </button>
          <span>{clock(ended ? total : time)}</span>
          <div className={styles.wave}>
            <svg viewBox={`0 0 ${peaks.length * 4} 40`} preserveAspectRatio="none" aria-hidden="true">
              <g className="hidden sm:block">{waveform}</g>
              <g className="sm:hidden" transform="scale(2 1)">{compactWaveform}</g>
            </svg>
            <div className={styles.playhead} style={{ left: position * 100 + "%" }} />
            <input
              type="range"
              aria-label="Seek through excerpt"
              min="0" max={duration} step="any"
              value={time}
              aria-valuetext={`${clock(ended ? total : time)} of ${clock(total)}`}
              onChange={(event) => seek(event.currentTarget.valueAsNumber)}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                  event.preventDefault();
                  seek(Math.max(0, Math.min(duration, time + (event.key === "ArrowRight" ? 1 : -1))));
                }
              }}
            />
          </div>
          <span>{clock(total)}</span>
          <button
            className={styles.speed}
            aria-label={`Playback speed ${rate} times`}
            onClick={() => {
              const next = rates[(rates.indexOf(rate) + 1) % rates.length];
              setRate(next);
              if (audio.current) audio.current.playbackRate = next;
            }}
          >{rate}×</button>
        </div>
        <div className={styles.key} aria-label="Voice colors">
          {voices.map((voice) => (
            <span key={voice} data-active={active?.voice === voice || undefined}>
              <i style={{ backgroundColor: VOICE_STYLES[voice].color }} />{voiceLabel(voice)}
            </span>
          ))}
          {dialogue && dialogue.start >= 60 && (
            <button
              className={styles.jump}
              onClick={() => play(dialogue.start - 0.08)}
            >
              Jump to dialogue · {clock(Math.round(dialogue.start))}
            </button>
          )}
        </div>
        {failed && <p role="alert">Audio couldn’t load. Press play to retry or <a href={src}>open the MP3</a>.</p>}
      </div>
      <section className={styles.transcript} aria-label="Transcript">
        <h2>{chapter}</h2>
        {paragraphs.map((paragraph) => (
          <p key={paragraph[0].start}>
            {paragraph.map((cue, index) => {
              const voice = VOICE_STYLES[cue.voice];
              const selected = active === cue;
              const playCue = () => play(Math.max(0, cue.start - 0.08));
              return (
                <Fragment key={cue.start}>
                  {index > 0 && " "}
                  <span
                    role="button"
                    tabIndex={0}
                    ref={selected ? current : undefined}
                    onClick={playCue}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        playCue();
                      }
                    }}
                    data-voice={cue.voice}
                    aria-label={voiceLabel(cue.voice) + ". " + cue.text}
                    aria-current={selected || undefined}
                    className={selected ? voice.active : voice.text}
                    title={`Play from ${clock(Math.round(cue.start))} · ${voiceLabel(cue.voice)}`}
                  >
                    {cue.text}
                  </span>
                </Fragment>
              );
            })}
          </p>
        ))}
      </section>
    </main>
  );
}
