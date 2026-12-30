// src/hooks/useAudioEngine.js
// Native HTML5 Audio Clock + Tone.js Transport & Meyda Spectral Analysis
// Exports every field App.jsx destructures

import { useState, useRef, useEffect, useCallback } from 'react';
import * as Tone from 'tone';
import Meyda from 'meyda';
import { useTransportClock } from './useTransportClock';
import { REVERB_PRESETS, DEFAULT_REVERB_WET } from '../constants/reverbPresets';
import { createProceduralAudioTrack } from '../constants/initialMedia';

const MEYDA_BUFFER_SIZE = 512;

// ── Waveform peak extraction for timeline visualisation (cached & deduplicated) ──
const peaksCache = new Map();
const inFlightDecodes = new Map();

async function decodeWaveformPeaks(fileOrUrl, sampleCount = 200) {
  try {
    const cacheKey = typeof fileOrUrl === 'string' ? fileOrUrl : (fileOrUrl?.name || null);
    if (cacheKey && peaksCache.has(cacheKey)) {
      return peaksCache.get(cacheKey);
    }
    if (cacheKey && inFlightDecodes.has(cacheKey)) {
      return await inFlightDecodes.get(cacheKey);
    }

    const decodePromise = (async () => {
      let arrayBuffer;
      if (typeof fileOrUrl === 'string') {
        const resp = await fetch(fileOrUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        arrayBuffer = await resp.arrayBuffer();
      } else if (fileOrUrl?.arrayBuffer) {
        arrayBuffer = await fileOrUrl.arrayBuffer();
      } else {
        return [];
      }
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      await ctx.close().catch(() => {});

      const ch = decoded.getChannelData(0);
      const blockSize = Math.floor(ch.length / sampleCount);
      const peaks = [];
      for (let i = 0; i < sampleCount; i++) {
        let sum = 0;
        const start = i * blockSize;
        for (let j = 0; j < blockSize; j++) sum += Math.abs(ch[start + j] || 0);
        peaks.push(sum / blockSize);
      }
      const max = Math.max(...peaks, 0.001);
      const result = peaks.map((p) => p / max);
      if (cacheKey) {
        // Cap cache size to prevent unbounded memory growth across long sessions
        if (peaksCache.size >= 10) {
          const oldestKey = peaksCache.keys().next().value;
          if (oldestKey) peaksCache.delete(oldestKey);
        }
        peaksCache.set(cacheKey, result);
      }
      return result;
    })();

    if (cacheKey) inFlightDecodes.set(cacheKey, decodePromise);
    const res = await decodePromise;
    if (cacheKey) inFlightDecodes.delete(cacheKey);
    return res;
  } catch (err) {
    console.warn('[useAudioEngine] decodeWaveformPeaks fallback:', err);
    return Array.from({ length: sampleCount }, (_, i) => 0.2 + 0.25 * Math.sin(i * 0.1));
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// HOOK
// ═══════════════════════════════════════════════════════════════════════════
export function useAudioEngine(sensitivity = 1.0, bpm = 120) {
  // ── Core playback state ────────────────────────────────────────────────
  const [isPlaying, setIsPlaying]             = useState(false);
  const [currentTime, setCurrentTime]         = useState(0);
  const [duration, setDuration]               = useState(32); // default so counter shows 00:32
  const [waveformPeaks, setWaveformPeaks]     = useState([]);
  const [transientMarkers, setTransientMarkers] = useState([]);
  const [isAudioUnlocked, setIsAudioUnlocked] = useState(false);

  // ── Spectral / audio-reactive signals ──────────────────────────────────
  const [audioSignals, setAudioSignals] = useState({
    bass: 0, mid: 0, treble: 0, rawVolume: 0,
    spectralFlux: 0, spectralCentroid: 0,
    rms: 0, energy: 0, vocalEnergy: 0,
    isTransient: false, isPlaying: false, transientCount: 0,
  });
  const zeroSignals = () => ({
    bass: 0, mid: 0, treble: 0, rawVolume: 0,
    spectralFlux: 0, spectralCentroid: 0,
    rms: 0, energy: 0, vocalEnergy: 0,
    isTransient: false, isPlaying: false, transientCount: 0,
  });

  // ── Reverb state ───────────────────────────────────────────────────────
  const [reverbPreset, setReverbPreset] = useState('vintage_plate');
  const [reverbWet, setReverbWet]       = useState(DEFAULT_REVERB_WET);

  // ── A/B Loop state ─────────────────────────────────────────────────────
  const [isLooping, setIsLooping] = useState(false);
  const [loopStart, setLoopStart] = useState(0);
  const [loopEnd, setLoopEnd]     = useState(16);

  const isLoopingRef = useRef(false);
  const loopStartRef = useRef(0);
  const loopEndRef   = useRef(16);
  useEffect(() => { isLoopingRef.current = isLooping; }, [isLooping]);
  useEffect(() => { loopStartRef.current = loopStart; }, [loopStart]);
  useEffect(() => { loopEndRef.current   = loopEnd;   }, [loopEnd]);

  const setLoopPoints = useCallback((start, end) => {
    setLoopStart(start);
    setLoopEnd(end);
  }, []);

  // ── Refs ────────────────────────────────────────────────────────────────
  const audioRef            = useRef(null);
  const rafRef              = useRef(null);
  const audioContextRef     = useRef(null);
  const analyserRef         = useRef(null);
  const masterGainRef       = useRef(null);
  const audioDestinationRef = useRef(null);
  const sourceNodeRef       = useRef(null);
  const meydaAnalyzerRef    = useRef(null);
  const reverbRef           = useRef(null);
  const dataArrayRef        = useRef(null);
  const sensitivityRef      = useRef(sensitivity);
  useEffect(() => { sensitivityRef.current = sensitivity; }, [sensitivity]);

  const lastTransientTime = useRef(0);
  const transientCountRef = useRef(0);
  const fluxHistoryRef    = useRef([]);
  const latestMeyda       = useRef({
    spectralFlux: 0, spectralCentroid: 0, rms: 0, energy: 0, vocalEnergy: 0, rawFlux: 0,
  });

  // ── Tone Transport Clock ───────────────────────────────────────────────
  const transportClock = useTransportClock({
    bpm, isPlaying, currentTime,
    isLooping, loopStart, loopEnd,
  });

  // ── Create native Audio element once ───────────────────────────────────
  useEffect(() => {
    if (!audioRef.current) {
      const el = new Audio();
      el.crossOrigin = 'anonymous';
      el.preload     = 'metadata';
      audioRef.current = el;

      // Duration discovery
      const syncDuration = () => {
        if (el.duration && isFinite(el.duration) && el.duration > 0) {
          setDuration(el.duration);
        }
      };
      el.addEventListener('loadedmetadata', syncDuration);
      el.addEventListener('durationchange', syncDuration);
      el.addEventListener('canplay', syncDuration);

      // Native timeupdate with A/B loop enforcement
      el.addEventListener('timeupdate', () => {
        if (el && !el.paused) {
          const t = el.currentTime || 0;
          if (isLoopingRef.current && loopEndRef.current > loopStartRef.current && t >= loopEndRef.current) {
            el.currentTime = loopStartRef.current;
            setCurrentTime(loopStartRef.current);
            transportClock.seekTransport(loopStartRef.current);
          } else {
            setCurrentTime(t);
          }
        }
      });

      // End handling (loop or stop)
      el.addEventListener('ended', () => {
        if (isLoopingRef.current && loopEndRef.current > loopStartRef.current) {
          el.currentTime = loopStartRef.current;
          setCurrentTime(loopStartRef.current);
          transportClock.seekTransport(loopStartRef.current);
          el.play().catch(() => {});
          return;
        }
        setIsPlaying(false);
        setCurrentTime(0);
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        if (meydaAnalyzerRef.current) try { meydaAnalyzerRef.current.stop(); } catch (_) {}
        setAudioSignals(zeroSignals());
        transportClock.resetClock();
      });
    }

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Web Audio graph (for Meyda spectral analysis + reverb) ─────────────
  const ensureAudioGraph = useCallback(() => {
    const el = audioRef.current;
    if (!el || audioContextRef.current) return;

    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      audioContextRef.current = ctx;

      const source = ctx.createMediaElementSource(el);
      sourceNodeRef.current = source;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyserRef.current = analyser;
      dataArrayRef.current = new Uint8Array(analyser.frequencyBinCount);

      const dest = ctx.createMediaStreamDestination();
      audioDestinationRef.current = dest;

      // Master Gain Node for bulletproof Web Audio mute + volume control
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(isMuted ? 0 : volume, ctx.currentTime);
      masterGainRef.current = masterGain;

      // Chain: source → analyser → masterGain → destination + speakers
      source.connect(analyser);
      analyser.connect(masterGain);
      masterGain.connect(ctx.destination);
      masterGain.connect(dest);

      // Meyda
      try {
        const meyda = Meyda.createMeydaAnalyzer({
          audioContext: ctx,
          source: analyser,
          bufferSize: MEYDA_BUFFER_SIZE,
          featureExtractors: ['rms', 'energy', 'spectralFlux', 'spectralCentroid'],
          callback: (features) => {
            if (!features) return;
            const s = sensitivityRef.current;
            latestMeyda.current = {
              spectralFlux:    (features.spectralFlux || 0) * s,
              spectralCentroid: features.spectralCentroid || 0,
              rms:             (features.rms || 0) * s,
              energy:          (features.energy || 0) * s,
              vocalEnergy:     0,
              rawFlux:         features.spectralFlux || 0,
            };
          },
        });
        meydaAnalyzerRef.current = meyda;
      } catch (meydaErr) {
        console.warn('[useAudioEngine] Meyda init warning:', meydaErr);
      }
    } catch (err) {
      console.warn('[useAudioEngine] Web Audio graph init warning:', err);
    }
  }, []);

  // ── RAF-based signal extractor (runs while playing) ────────────────────
  const startClockAndAnalysis = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);

    // Previous FFT frame for spectral flux computation
    let prevFrame = null;

    const tick = () => {
      const el       = audioRef.current;
      const analyser = analyserRef.current;
      const data     = dataArrayRef.current;

      if (el && !el.paused) {
        setCurrentTime(el.currentTime);

        if (analyser && data) {
          analyser.getByteFrequencyData(data);
          const len = data.length;
          const s   = sensitivityRef.current;

          // ── Band energy ──
          let bassSum = 0, midSum = 0, trebleSum = 0, totalSum = 0;
          const bassEnd = Math.floor(len * 0.08);
          const midEnd  = Math.floor(len * 0.40);
          for (let i = 0; i < len; i++) {
            const v = data[i] / 255;
            totalSum += v;
            if (i < bassEnd)       bassSum   += v;
            else if (i < midEnd)   midSum    += v;
            else                   trebleSum += v;
          }
          const bass   = (bassSum   / Math.max(bassEnd, 1)) * s;
          const mid    = (midSum    / Math.max(midEnd - bassEnd, 1)) * s;
          const treble = (trebleSum / Math.max(len - midEnd, 1)) * s;
          const raw    = (totalSum  / len) * s;
          const rms    = Math.sqrt(totalSum / len) * s; // simple RMS approx

          // ── Spectral flux: L1 diff between this frame and previous ──
          let flux = 0;
          if (prevFrame) {
            for (let i = 0; i < len; i++) {
              const diff = (data[i] - prevFrame[i]) / 255;
              if (diff > 0) flux += diff; // half-wave rectified (onsets only)
            }
            flux /= len; // normalize to [0, ~0.1] range
          }
          // Save a copy of current frame for next tick
          if (!prevFrame || prevFrame.length !== len) prevFrame = new Uint8Array(len);
          prevFrame.set(data);

          // ── Transient detection with time-bounded flux history (~700ms) ──
          const now = performance.now() / 1000;
          fluxHistoryRef.current.push({ time: now, flux });
          while (fluxHistoryRef.current.length > 0 && (now - fluxHistoryRef.current[0].time) > 0.70) {
            fluxHistoryRef.current.shift();
          }
          const avgFlux = fluxHistoryRef.current.reduce((a, b) => a + b.flux, 0) / Math.max(1, fluxHistoryRef.current.length);

          // Transient fires when flux spikes above average or on heavy bass kicks, scaled by sensitivity
          const threshMultiplier = Math.max(1.15, 1.95 - (s - 1.0) * 0.45);
          const minFluxThresh = 0.0014 / Math.max(0.4, s);
          const timeSinceLast = now - lastTransientTime.current;
          const isNewTransient = ((flux > avgFlux * threshMultiplier && flux > minFluxThresh) || (bass > 0.72 && flux > avgFlux * 1.05) || (flux > 0.032)) && timeSinceLast > 0.11;
          if (isNewTransient) {
            lastTransientTime.current = now;
            transientCountRef.current = (transientCountRef.current + 1) | 0;
          }
          // Hold isTransient for 80ms (~5 frames at 60fps) so CSS filters and video recorders capture it cleanly
          const isTransient = (now - lastTransientTime.current) < 0.080;

          // Also grab any Meyda data if it happened to fire (optional enhancement)
          const m = latestMeyda.current;

          setAudioSignals({
            bass, mid, treble, rawVolume: raw,
            rms:             m.rms > 0 ? m.rms : rms,
            energy:          m.energy || raw,
            spectralFlux:    flux,
            spectralCentroid: m.spectralCentroid || 0,
            vocalEnergy:     m.vocalEnergy || 0,
            isTransient,
            transientCount:  transientCountRef.current,
            isPlaying: true,
          });
        }

        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, []);

  // ── Spacebar play/pause ────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e) => {
      if (e.code === 'Space' && !e.target.closest('input, textarea, select, [contenteditable]')) {
        e.preventDefault();
        togglePlayRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ── Audio unlock (first user gesture) ──────────────────────────────────
  const unlockAudio = useCallback(async () => {
    try {
      if (Tone.getContext().state !== 'running') await Tone.start();
      if (audioContextRef.current?.state === 'suspended') await audioContextRef.current.resume();
      setIsAudioUnlocked(true);
    } catch (e) {
      console.warn('[useAudioEngine] Audio unlock warning:', e);
    }
  }, []);

  useEffect(() => {
    const gesture = () => unlockAudio();
    window.addEventListener('pointerdown', gesture, { once: true });
    window.addEventListener('keydown', gesture, { once: true });
    return () => {
      window.removeEventListener('pointerdown', gesture);
      window.removeEventListener('keydown', gesture);
    };
  }, [unlockAudio]);

  const isPurgedRef = useRef(false);

  // ── clearAudioTrack ─────────────────────────────────────────────────────
  const clearAudioTrack = useCallback(() => {
    isPurgedRef.current = true;
    const el = audioRef.current;
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.src = '';
      try { el.load(); } catch (_) {}
    }
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setWaveformPeaks([]);
    setTransientMarkers([]);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (meydaAnalyzerRef.current) try { meydaAnalyzerRef.current.stop(); } catch (_) {}
    setAudioSignals(zeroSignals());
  }, []);

  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolumeState] = useState(1.0);

  const setVolume = useCallback((v) => {
    const clamped = Math.max(0, Math.min(1, v));
    setVolumeState(clamped);
    if (audioRef.current) {
      audioRef.current.volume = clamped;
    }
    if (masterGainRef.current && audioContextRef.current) {
      try {
        masterGainRef.current.gain.setValueAtTime(isMuted ? 0 : clamped, audioContextRef.current.currentTime);
      } catch (_) {}
    }
  }, [isMuted]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      if (audioRef.current) {
        audioRef.current.muted = next;
      }
      if (masterGainRef.current && audioContextRef.current) {
        try {
          masterGainRef.current.gain.setValueAtTime(next ? 0 : volume, audioContextRef.current.currentTime);
        } catch (_) {}
      }
      return next;
    });
  }, [volume]);

  // Global hotkey 'M' for mute
  useEffect(() => {
    const onKey = (e) => {
      if ((e.key === 'm' || e.key === 'M') && !e.target.closest('input, textarea, select, [contenteditable]')) {
        e.preventDefault();
        toggleMute();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleMute]);

  // ── loadAudioTrack ─────────────────────────────────────────────────────
  const lastBlobUrlRef = useRef(null);
  const loadAudioTrack = useCallback((fileOrUrl, autoPlay = false) => {
    isPurgedRef.current = false;
    const el = audioRef.current;
    if (!el) return;

    el.pause();
    setIsPlaying(false);
    setCurrentTime(0);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (meydaAnalyzerRef.current) try { meydaAnalyzerRef.current.stop(); } catch (_) {}

    // Reset transient detector state cleanly so Song 2/3/4 chop & flash identically to Song 1
    fluxHistoryRef.current = [];
    lastTransientTime.current = 0;

    // Revoke any previously created local blob URL to avoid memory leaks
    if (lastBlobUrlRef.current) {
      try { URL.revokeObjectURL(lastBlobUrlRef.current); } catch (_) {}
      lastBlobUrlRef.current = null;
    }

    let url;
    if (typeof fileOrUrl === 'string') {
      url = fileOrUrl;
    } else {
      url = URL.createObjectURL(fileOrUrl);
      lastBlobUrlRef.current = url;
    }

    el.src = url;
    el.preload = autoPlay ? 'auto' : 'metadata';
    el.muted = isMuted;
    el.volume = volume;
    el.load();

    setWaveformPeaks([]);
    setTransientMarkers([]);

    if (autoPlay) {
      ensureAudioGraph();
      unlockAudio().then(async () => {
        if (audioContextRef.current?.state === 'suspended') {
          try { await audioContextRef.current.resume(); } catch (_) {}
        }
        try {
          await el.play();
          setIsPlaying(true);
          // CRITICAL: Restart Meyda + FFT RAF clock loop so beat-reactive chopping & flashing
          // keep firing on Song 2, Song 3, Song 4, and auto-advance!
          if (meydaAnalyzerRef.current) try { meydaAnalyzerRef.current.start(); } catch (_) {}
          startClockAndAnalysis();
        } catch (err) {
          console.warn('[AudioEngine] Autoplay failed:', err);
        }
      });
    }

    // Defer waveform peak decode so browser finishes DOM paint and layout first
    setTimeout(() => {
      decodeWaveformPeaks(fileOrUrl).then(setWaveformPeaks);
    }, 150);
  }, [isMuted, volume, unlockAudio, ensureAudioGraph, startClockAndAnalysis]);

  // ── togglePlay ─────────────────────────────────────────────────────────
  const togglePlay = useCallback(async () => {
    const el = audioRef.current;
    if (!el) return;

    // Check if source loaded
    if (!el.src || el.src === window.location.href || el.src === '' || isPurgedRef.current) {
      try {
        const procUrl = createProceduralAudioTrack(64, bpm || 120);
        if (procUrl) {
          el.src = procUrl;
          el.loop = true;
          isPurgedRef.current = false;
          el.preload = 'auto';
          el.load();
        } else {
          el.src = './assets-bg/excavating-neverland.mp3';
          isPurgedRef.current = false;
          el.preload = 'auto';
          el.load();
        }
      } catch (_) {
        el.src = './assets-bg/excavating-neverland.mp3';
        isPurgedRef.current = false;
        el.preload = 'auto';
        el.load();
      }
    } else {
      el.preload = 'auto';
    }

    ensureAudioGraph();
    await unlockAudio();

    if (audioContextRef.current?.state === 'suspended') {
      try { await audioContextRef.current.resume(); } catch (_) {}
    }

    if (!el.paused) {
      // PAUSE
      el.pause();
      setIsPlaying(false);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (meydaAnalyzerRef.current) try { meydaAnalyzerRef.current.stop(); } catch (_) {}
      setAudioSignals(zeroSignals());
    } else {
      // PLAY
      try {
        await el.play();
        setIsPlaying(true);
        if (meydaAnalyzerRef.current) try { meydaAnalyzerRef.current.start(); } catch (_) {}
        startClockAndAnalysis();
      } catch (err) {
        console.error('[useAudioEngine] Audio playback error:', err);
        // Fallback: If track fails (404/decode), load guaranteed local track so engine never hangs
        if (el.src && !el.src.includes('excavating-neverland')) {
          console.warn('[useAudioEngine] Falling back to default track excavating-neverland.mp3');
          el.src = './assets-bg/excavating-neverland.mp3';
          el.load();
          try {
            await el.play();
            setIsPlaying(true);
            if (meydaAnalyzerRef.current) try { meydaAnalyzerRef.current.start(); } catch (_) {}
            startClockAndAnalysis();
          } catch (retryErr) {
            console.error('[useAudioEngine] Fallback play error:', retryErr);
          }
        }
      }
    }
  }, [ensureAudioGraph, unlockAudio, startClockAndAnalysis, bpm]);

  // Stable ref for spacebar handler
  const togglePlayRef = useRef(togglePlay);
  useEffect(() => { togglePlayRef.current = togglePlay; }, [togglePlay]);

  // ── stopEngine ─────────────────────────────────────────────────────────
  const stopEngine = useCallback(() => {
    const el = audioRef.current;
    if (el) { el.pause(); el.currentTime = 0; }
    setIsPlaying(false);
    setCurrentTime(0);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (meydaAnalyzerRef.current) try { meydaAnalyzerRef.current.stop(); } catch (_) {}
    transportClock.resetClock();
    setAudioSignals(zeroSignals());
    setTransientMarkers([]);
  }, [transportClock]);

  // ── seekTo ─────────────────────────────────────────────────────────────
  const seekTo = useCallback((time) => {
    const el = audioRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(time, el.duration || duration || 0));
    el.currentTime = clamped;
    setCurrentTime(clamped);
    transportClock.seekTransport(clamped);
  }, [duration, transportClock]);

  // ═════════════════════════════════════════════════════════════════════════
  // RETURN — every field App.jsx destructures
  // ═════════════════════════════════════════════════════════════════════════
  return {
    // Playback
    isPlaying,
    currentTime,
    duration,
    waveformPeaks,
    transientMarkers,
    audioSignals,
    isAudioUnlocked,
    isMuted,
    toggleMute,
    volume,
    setVolume,

    // Methods
    loadAudioTrack,
    clearAudioTrack,
    togglePlay,
    stopEngine,
    seekTo,
    unlockAudio,

    // Aliases (backward compat)
    loadTrack: loadAudioTrack,
    seek: seekTo,
    audioElRef: audioRef,
    audioElement: audioRef.current,

    // Reverb
    reverbPreset,
    setReverbPreset,
    reverbWet,
    setReverbWet,

    // A/B Looping
    isLooping,
    setIsLooping,
    loopStart,
    setLoopStart,
    loopEnd,
    setLoopEnd,
    setLoopPoints,

    // Transport clock subdivision data
    transportClock,

    // Recording destination
    audioDestinationRef,
  };
}