import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useAppState } from '../AppContext';
// InterzoneBackground is now rendered in InterZoneFrame (outer layer)
// so cosmic particles NEVER enter #main-viewport
import { ERA_FILTER_MAP } from '../constants/eras';
import { getActiveClipsAtTime } from '../utils/timelineCrossfade';
import { useRubeGoldbergEngine } from '../hooks/useRubeGoldbergEngine';
import { RUBE_STAGE_NAMES, GENTLE_RUBES } from '../hooks/useRubeGoldbergChain';
import { GlitchLayer } from './GlitchLayer';
import { useCssEnvelope } from '../hooks/useCssEnvelope';
import { usePuppetEngine } from '../hooks/usePuppetEngine';

// ── PROCEDURAL SMPTE FALLBACK ───────────────────────────────────────────────
// Generates a high-contrast SMPTE color-bar canvas data URL (480×270) for
// immediate display when no asset URL is available or an image fails to load.
// Falls back to a 1×1 transparent PNG if canvas is unavailable (Firefox
// restricted environments, SSR, etc.) — never returns empty string.
const TRANSPARENT_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const SMPTE_FALLBACK_URL = TRANSPARENT_1PX;

// Explicit hardware video decoder release (prevents 6 GB VRAM saturation across song switches)
function releaseVideoElement(v) {
  if (!v) return;
  try {
    v.pause();
    v.removeAttribute('src');
    v.load();
  } catch (_) {}
}

// ── TIMELINE CLIP MEDIA ─────────────────────────────────────────────────────
// Renders one timeline clip and applies its edit flags:
//   • reversed  → video plays BACKWARDS (HTML video cannot natively, so we scrub
//                 currentTime from the timeline clock). Stills are mirrored instead,
//                 matching the ⇄ look of the timeline thumbnail.
//   • mirrored  → horizontal flip for any clip.
//   • inPoint   → trimmed-off head of a video clip is skipped.
// Video time is locked to the timeline clock so a clip always begins at its own
// in-point when the playhead enters it (instead of looping freely from page load).
function TimelineClipMedia({
  url,
  name,
  clip,
  localTime,
  isPlaying,
  isVideo,
  isOfflineRendering = false,
  mediaStyle,
  onError,
  audioSignals = {},
}) {
  const videoRef = useRef(null);
  const [metaReady, setMetaReady] = useState(false);

  // Release GPU hardware video decoder immediately when clip unmounts or URL changes
  useEffect(() => {
    setMetaReady(false);
    const v = videoRef.current;
    return () => {
      if (v) releaseVideoElement(v);
    };
  }, [url, isVideo]);

  useEffect(() => {
    const v = videoRef.current;
    if (!isVideo || !v || !metaReady || !v.duration || Number.isNaN(v.duration)) return;

    const dur = v.duration;
    const inPt = clip.inPoint || 0;
    const clipLocal = Math.max(0, Math.min(clip.duration, localTime));
    let target = clip.reversed ? inPt + clip.duration - clipLocal : inPt + clipLocal;
    target = ((target % dur) + dur) % dur;

    const circularDiff = () => {
      const d = Math.abs(v.currentTime - target);
      return Math.min(d, dur - d);
    };

    if (clip.reversed || !isPlaying || isOfflineRendering) {
      // Scrub / Offline Render: video must stay paused and seek precisely to target timestamp per frame
      if (!v.paused) v.pause();
      if (circularDiff() > 0.01) v.currentTime = target;
    } else {
      // Forward playback: smooth drift compensation to eliminate jarring seeks & catch-up speedups
      const diff = v.currentTime - target;
      const absDiff = circularDiff();
      if (absDiff > 1.2 && !v.seeking) {
        // Large seek jump (timeline scrub or loop boundary)
        v.currentTime = target;
        v.playbackRate = 1.0;
      } else if (absDiff > 0.08) {
        // Minor clock drift: gently micro-adjust playback rate (±4%) rather than dropping frames or seeking
        v.playbackRate = diff < 0 ? 1.04 : 0.96;
      } else {
        if (v.playbackRate !== 1.0) v.playbackRate = 1.0;
      }
      if (v.paused) v.play().catch(() => {});
    }
  }, [isVideo, metaReady, localTime, isPlaying, isOfflineRendering, clip.reversed, clip.inPoint, clip.duration]);

  const flip = clip.mirrored || (clip.reversed && !isVideo);

  // ── LIVING STILL & VIDEO ENGINE: Active Motion & Audio-Reactive Rhythm ──
  let finalMediaStyle = {
    ...mediaStyle,
    objectFit: 'cover',
  };

  const bass = Number(audioSignals?.bass) || 0;
  const mid  = Number(audioSignals?.mid)  || 0;
  const isTransient = Boolean(audioSignals?.isTransient);
  const beatFrac = isPlaying ? ((localTime * 2) % 1) : 0;
  const beatSnap = Math.exp(-beatFrac * 5);

  if (!isVideo) {
    const progress = clip.duration > 0 ? Math.max(0, Math.min(1, localTime / clip.duration)) : 0;
    const hash = (clip.id || '').split('').reduce((acc, c) => acc + c.charCodeAt(0), 0);
    const mode = Math.abs(hash) % 4;

    // Cinematic Ken Burns ranges (zoom between 1.05 and 1.20)
    let baseScale = 1.08;
    let panX = 0;
    let panY = 0;
    let rot = 0;

    if (mode === 0) {
      // Push-in + Slow pan right
      baseScale = 1.05 + progress * 0.15;
      panX = -3.5 + progress * 7.0;
      panY = Math.sin(progress * Math.PI) * 2.0;
    } else if (mode === 1) {
      // Pull-out + Slow pan left
      baseScale = 1.20 - progress * 0.14;
      panX = 3.5 - progress * 7.0;
      panY = -Math.sin(progress * Math.PI) * 2.0;
    } else if (mode === 2) {
      // Diagonal rostrum drift + subtle roll
      baseScale = 1.07 + progress * 0.12;
      panX = Math.sin(progress * Math.PI * 0.8) * 4.5;
      panY = -2.5 + progress * 5.0;
      rot = (progress - 0.5) * 1.5;
    } else {
      // Wide cinematic sweep + push
      baseScale = 1.06 + Math.sin(progress * Math.PI) * 0.14;
      panX = (progress - 0.5) * 8.0;
      panY = Math.cos(progress * Math.PI) * 2.5;
    }

    // Audio-reactive punch & rhythm drift
    const bassPulse = isPlaying ? (bass * 0.08 + (isTransient ? 0.045 : 0) + beatSnap * 0.02) : 0;
    const totalScale = (baseScale + bassPulse).toFixed(4);
    const audioDriftX = isPlaying ? (Math.sin(localTime * 1.8) * 1.2 * mid) : 0;
    const audioDriftY = isPlaying ? (Math.cos(localTime * 1.4) * 0.8 * bass) : 0;
    const totalPanX = (panX + audioDriftX).toFixed(2);
    const totalPanY = (panY + audioDriftY).toFixed(2);

    finalMediaStyle = {
      ...mediaStyle,
      objectFit: 'cover',
      transform: `${mediaStyle.transform || ''} translate3d(${totalPanX}%, ${totalPanY}%, 0) scale(${totalScale}) rotate(${rot.toFixed(2)}deg)`.trim(),
      transformOrigin: 'center center',
      transition: !isPlaying ? 'none' : 'transform 0.08s ease-out, filter 0.12s ease-out',
      filter: `${mediaStyle.filter || 'none'} ${isTransient ? 'brightness(1.12)' : (bass > 0.5 ? 'brightness(1.06)' : '')}`.trim() || 'none',
      willChange: 'transform, filter',
    };
  } else {
    // Videos: subtle beat pulse on strong bass transients
    const bassPulse = isPlaying && bass > 0.35 ? (bass - 0.35) * 0.06 : 0;
    const vidScale = 1.0 + bassPulse + (isTransient ? 0.025 : 0);

    finalMediaStyle = {
      ...mediaStyle,
      objectFit: 'cover',
      transform: vidScale > 1.005 ? `${mediaStyle.transform || ''} scale(${vidScale.toFixed(4)})`.trim() : (mediaStyle.transform || 'none'),
      filter: mediaStyle.filter || 'none',
      transition: !isPlaying ? 'none' : 'transform 0.08s ease-out',
      willChange: 'transform',
    };
  }

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        transform: flip ? 'scaleX(-1)' : 'none',
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    >
      {isVideo ? (
        <video
          ref={videoRef}
          src={url}
          crossOrigin="anonymous"
          playsInline
          muted
          loop
          preload={isPlaying ? 'auto' : 'metadata'}
          style={finalMediaStyle}
          onLoadedMetadata={() => setMetaReady(true)}
          onError={onError}
        />
      ) : (
        <img src={url} alt={name} style={finalMediaStyle} onError={onError} />
      )}
    </div>
  );
}



// ── BURROUGHS CUT-UP TEXT ENGINE ────────────────────────────────────────────
// Spliced fragments from Naked Lunch, The Soft Machine, and Nova Express.
// STRICTLY scoped to selectedStyle === 'third_mind'.
const BURROUGHS_PHRASES = [
  // Naked Lunch
  "WOULDN'T YOU?",
  "STAND NAKED /// OBJURGATED",
  "WORD FALLING /// PHOTO FALLING",
  "HASSAN I SABBAH /// NOTHING IS TRUE",
  "THE ALGEBRA OF NEED",
  "A FROZEN MOMENT /// WHEN EVERYONE SEES WHAT IS ON THE END OF EVERY FORK",
  "DISPLACED PERSONS SPEAK ONLY TO THEIR OWN KIND",
  "THE HEAT CLOSES IN",
  "BENWAY ENTERS THROUGH THE WALL",
  "INTERZONE CITY OF THE GREY AREA",
  "CUT THE WORD LINES",
  // The Soft Machine
  "SOFT MACHINE /// SCANNING PATTERNS",
  "SCRAMBLE ALL TAPE RECORDINGS",
  "I HAVE JUST SEEN THE THIRD MIND",
  "THE DOOR TO THE LEFT /// THE DOOR TO THE RIGHT",
  "IMAGE TRACK JAMMED",
  "NEWSREEL OF THE FUTURE ROLLING BACK",
  "PLAY IT BACK /// PLAY IT FORWARD",
  "SILENCE TO ALL TAPE PROGRAMS",
  "THE SOFT MACHINE /// REPLICATE",
  // Nova Express
  "COORDINATES LOST",
  "NOVA HEAT CLOSING IN",
  "WORD VIRUS DETECTED",
  "BOARD BOOKS SEIZED",
  "INSPECTOR LEE /// REPORTS FROM THE NOVA POLICE",
  "BIOLOGICAL COPY WITHDRAWN",
  "SILENCE /// BRING IN THE SILENCE",
  "THE REWRITE SQUAD MOVING IN",
  "DISMANTLE THE CONTROL MACHINE",
  "FOLD IN THE NEWSPAPER /// FOLD IN THE UNIVERSE",
  "WRITING IS FIFTY YEARS BEHIND PAINTING",
  "SHOW YOUR TICKET /// END OF THE LINE",
];

// ── LYNCH / INTERZONE OVERLAY PHRASES ──────────────────────────────────
// Scoped to lynch_* / interzone / avant-garde director styles ONLY.
// Does NOT appear during third_mind (Burroughs) mode.
const LYNCH_PHRASES = [
  "PIGEONS SPREAD DISEASES AND MESS UP THE PLACE...",
  "LISTEN TO THE DEEP SOUND COMING DOWN...",
  "THEY'RE WATCHING YOU FROM THE SHADOWS...",
  "THAT'S BOBBY PERU /// HE LIKES TO HELP PEOPLE",
  "YOU EVER GET THE FEELING YOU'RE LIVING IN A DREAM?",
  "IT'S KIND OF HALF-NIGHT, YOU KNOW?",
  "THERE'S SOMETHING BEHIND THIS PLACE...",
  "EVERYTHING IS NORMAL /// DO NOT LOOK AT THE SKY",
  "NO HAY BANDA /// IT IS ALL AN ILLUSION",
  "THE LOG LADY SAYS NOTHING",
  "THE OWLS ARE NOT WHAT THEY SEEM",
  "FIRE WALK WITH ME",
  "THIS IS THE PLACE",
  "COOPER. COOP-ER. DO YOU READ ME.",
  "NOBODY OWNS THE INTERZONE",
  "TANGIER SIGNAL RECEIVED",
  "SILENCIO",
  "IT IS HAPPENING AGAIN",
  "ELECTRICITY",
  "NO HAY BANDA",
];

// Red Room / Twin Peaks — velvet, backward speech, doppelgänger dread
const LYNCH_REDROOM_PHRASES = [
  "SILENCIO",
  "IT IS HAPPENING AGAIN",
  "THE OWLS ARE NOT WHAT THEY SEEM",
  "THIS IS THE GIRL",
  "SHE IS FILLED WITH SECRETS",
  "DIANE...",
  "LELAND WANTS TO TALK",
  "THE DREAM OF THE RED ROOM",
  "NO HAY BANDA",
  "THIS IS NOT A DREAM",
  "MEANWHILE IN THE LODGE",
  "THE EVOLUTION OF THE ARM",
];

// Eraserhead / industrial — factory haze, grinding machinery, deep dread
const LYNCH_ERASERHEAD_PHRASES = [
  "IN HEAVEN EVERYTHING IS FINE",
  "ELECTRICITY",
  "THE RADIATOR HUMS",
  "HENRY DREAMS",
  "SOMETHING WRONG WITH THE BABY",
  "THE PENCIL FACTORY",
  "WORM LARVA",
  "BEAUTIFUL DAY",
  "THE MACHINE BREATHES",
  "ARE YOU SURE ABOUT THAT?",
  "PLEASE. KEEP IT SIMPLE.",
  "STATIC",
];

const DEREN_PHRASES   = ['SHE SEES HERSELF', 'THE KEY FALLS', 'MIRROR AND KNIFE', 'DREAM WITHIN DREAM', 'SHE RUNS FROM HERSELF', 'THE FIGURE ON THE STAIRS', 'SAND AND SILENCE', 'WOMAN IN THE LOOP'];
const MARKER_PHRASES  = ['THIS IS THE STORY OF A MAN', 'MARKED BY AN IMAGE', 'TIME TRAVEL', 'THE JETTY', 'A WORLD IN RUINS', 'MEMORY IS TREACHEROUS', 'SHE LOOKS BACK', 'THE END IS A BEGINNING'];
const ANGER_PHRASES   = ['LUCIFER RISING', 'SCORPIO', 'WALPURGISNACHT', 'INVOCATION', 'MOLOCH', 'THE MAGUS', 'REBEL REBEL', 'INVOCATION OF MY DEMON BROTHER'];
const DEBORD_PHRASES  = ['THE SPECTACLE IS CAPITAL', 'ALL THAT WAS DIRECTLY LIVED', 'BOREDOM IS ALWAYS COUNTER-REVOLUTIONARY', 'NEVER WORK', 'BENEATH THE PAVING STONES', 'SOCIETY OF THE SPECTACLE', 'THE DÉRIVE', 'DÉTOURNEMENT'];

export function CanvasWorkspace({
  assets: propsAssets,
  selectedAssetIndex = 0,
  audioSignals: propsAudioSignals,
  selectedEra: propsSelectedEra,
  selectedStyle: propsSelectedStyle,
  selectedRube: propsSelectedRube,
  rubeDecay = 800,
  chaosLevel = 0,
  chaosEnabled = false,
  isPlaying = false,
  moonVariant = 'classic_halo',
  moonFilter = 'silent_silver',
  lyricSegments = [],
  currentTime = 0,
  videoClips = [],
  lyricAlign = 'center',
  lyricSize = 1.4,
  lyricFont = 'space_mono',
  mouthClosedId,
  puppetSlots,
  puppetMode = '2',
  puppetEnabled = true,
  puppetDisplayMode = 'overlay',
  puppetActiveUrl: propsPuppetActiveUrl,
  puppetMask,
  setPuppetMask,
  onEraMutate,
  onRubeStageChange,
  // Phase 1: master BPM — live-bound to all beat-synced FX
  bpm = 120,
  // Phase 1.5: Adaptive theme sampling
  adaptiveTheme = false,
  // Phase 2: WebM Alpha Video Texture Overlay
  overlayTexture = null,
  overlayOpacity = 0.65,
  // Phase 2: CSS Automation Lane Effects
  cssEffectStyle = {},
  // Era Lock State & Cooldown
  isEraLocked = false,
  eraChangeCooldown = 8000,
  isOfflineRendering = false,
  // MilkDrop & Psychedelic MV Visual Tricks
  liquidWarpEnabled = false,
  liquidWarpIntensity = 0.7,
  kaleidoscopeMode = 'none',
  phosphorTrails = false,
  chromaticPunch = false,
  fractalMode = 'none',
  alienBeam = false,
  warpDrive = false,
  lyricAnim = 'pulse_slam',
  fxEnvelopeDepth = 1.0,
  noFlashing = false,
}) {
  const contextState = useAppState() || {};

  const audioSignals = propsAudioSignals !== undefined ? propsAudioSignals : contextState.audioSignals;
  const selectedEra = propsSelectedEra !== undefined ? propsSelectedEra : contextState.selectedEra;
  const selectedStyle = propsSelectedStyle !== undefined ? propsSelectedStyle : contextState.selectedStyle;
  const selectedRube = propsSelectedRube !== undefined ? propsSelectedRube : contextState.selectedRube;
  const assets = propsAssets !== undefined ? propsAssets : contextState.assets;

  const assetsRef = useRef(assets);
  useEffect(() => { assetsRef.current = assets; }, [assets]);

  const [slideIndex, setSlideIndex] = useState(0);
  const [, setAnimTick] = useState(0);
  const [failedUrls, setFailedUrls] = useState({});  // map of URL -> true if failed
  const [subliminal, setSubliminal] = useState({
    text: '',
    top: '50%',
    left: '50%',
    visible: false,
    scale: 1,
    rotation: 0,
  });

  const [webglStatus, setWebglStatus] = useState('ok');

  const previousTransientRef = useRef(false);
  const assetsLengthRef = useRef(0);
  const chopOrderRef = useRef([]);
  const chopPointerRef = useRef(0);
  const containerRef    = useRef(null);
  const webglCanvasRef  = useRef(null);
  const animFrameRef    = useRef(null);
  const webglLostRef    = useRef(false);
  // Video element pool — one <video> per unique asset URL
  const videoElemsRef   = useRef({});
  // Off-screen canvas for adaptive theme colour sampling
  const samplerCanvasRef = useRef(null);
  // Montage hold-state — keeps last Eisenstein snap visible for 130ms
  const montageSnapRef = useRef({ transform: 'none', until: 0 });
  // Beat flash overlay — white strobe punch driven by RAF decay
  const beatFlashRef   = useRef(null);
  const beatFlashRafRef = useRef(null);
  // Per-style minimum hold time between slide advances (ms). Chill styles use a long hold.
  const lastSlideAdvanceRef = useRef(0);

  // Drag handler for Synchro-Vox Mouth Mask positioning directly on canvas
  const isDraggingMouthRef = useRef(false);
  const dragStartPosRef = useRef({ clientX: 0, clientY: 0, initialPosX: 50, initialPosY: 22 });

  const handleMouthDragStart = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!containerRef.current || !setPuppetMask) return;
    isDraggingMouthRef.current = true;
    dragStartPosRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      initialPosX: puppetMask?.posX ?? 50,
      initialPosY: puppetMask?.posY ?? 22,
    };

    const onMouseMove = (ev) => {
      if (!isDraggingMouthRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const deltaX = ev.clientX - dragStartPosRef.current.clientX;
      const deltaY = ev.clientY - dragStartPosRef.current.clientY;

      const deltaPercentX = (deltaX / rect.width) * 100;
      // Note: posY is measured from the bottom, so moving mouse down (positive deltaY) decreases posY
      const deltaPercentY = (deltaY / rect.height) * 100;

      const newPosX = Math.max(5, Math.min(95, Math.round(dragStartPosRef.current.initialPosX + deltaPercentX)));
      const newPosY = Math.max(5, Math.min(95, Math.round(dragStartPosRef.current.initialPosY - deltaPercentY)));

      setPuppetMask((prev) => ({
        ...prev,
        posX: newPosX,
        posY: newPosY,
      }));
    };

    const onMouseUp = () => {
      isDraggingMouthRef.current = false;
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, [containerRef, puppetMask?.posX, puppetMask?.posY, setPuppetMask]);
  const lastTransientCountRef = useRef(-1);
  const currentTimeRef = useRef(currentTime);
  useEffect(() => { currentTimeRef.current = currentTime; }, [currentTime]);
  const selectedStyleRef = useRef(selectedStyle);
  useEffect(() => { selectedStyleRef.current = selectedStyle; }, [selectedStyle]);
  const bpmRef = useRef(bpm);
  useEffect(() => { bpmRef.current = bpm; }, [bpm]);


  const { stage: rubeStage, visuals: rubeVisuals } = useRubeGoldbergEngine({
    selectedRube,
    audioSignals,
    isPlaying,
    chaosLevel,
    rubeDecay,
    onEraMutate,
    isEraLocked,
    eraChangeCooldown,
    currentTime,
  });

  const activeEra = isEraLocked ? selectedEra : (rubeVisuals.eraOverride || selectedEra);

  // Dynamic GSAP contrast/brightness envelope
  const { filterString: envelopeFilter } = useCssEnvelope({
    audioSignals,
    isPlaying,
    envelopeDepth: fxEnvelopeDepth,
    targetRef: containerRef,
  });

  // Report stage changes up to App → FXConsole LED strip
  useEffect(() => {
    onRubeStageChange?.(rubeStage);
  }, [rubeStage, onRubeStageChange]);


  // Build shuffled chop order whenever asset list changes
  useEffect(() => {
    if (!assets || assets.length === 0) {
      assetsLengthRef.current = 0;
      chopOrderRef.current = [];
      chopPointerRef.current = 0;
      return;
    }

    assetsLengthRef.current = assets.length;
    const indices = assets.map((_, i) => i);
    // Fisher-Yates shuffle for full-array coverage
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    chopOrderRef.current = indices;
    chopPointerRef.current = 0;
  }, [assets]);

  // ── Video element factory (LRU-capped for 6 GB VRAM GPUs) ──────────────
  const MAX_POOLED_VIDEOS = 6;
  const getVideoElem = useCallback((url) => {
    const pool = videoElemsRef.current;
    if (pool[url]) {
      // Touch LRU order
      const existing = pool[url];
      delete pool[url];
      pool[url] = existing;
      return existing;
    }
    // Evict oldest decoders above VRAM cap
    const keys = Object.keys(pool);
    while (keys.length >= MAX_POOLED_VIDEOS) {
      const oldest = keys.shift();
      releaseVideoElement(pool[oldest]);
      delete pool[oldest];
    }
    const vid = document.createElement('video');
    vid.src           = url;
    vid.crossOrigin   = 'anonymous';
    vid.playsInline   = true;
    vid.muted         = true;
    vid.loop          = true;
    vid.preload       = 'metadata';
    vid.style.display = 'none';
    pool[url] = vid;
    vid.load();
    return vid;
  }, []);

  // Clean up stale video elements when asset list changes, on track switch, or unmount
  useEffect(() => {
    const activeUrls = new Set((assets || []).map((a) => a.url));
    Object.keys(videoElemsRef.current).forEach((url) => {
      if (!activeUrls.has(url)) {
        releaseVideoElement(videoElemsRef.current[url]);
        delete videoElemsRef.current[url];
      }
    });
  }, [assets]);

  useEffect(() => {
    const flushAllVideos = () => {
      Object.keys(videoElemsRef.current).forEach((url) => {
        releaseVideoElement(videoElemsRef.current[url]);
        delete videoElemsRef.current[url];
      });
      // Reset chop & flash timing refs so Song 2/3/4 fire identically to Song 1
      lastSlideAdvanceRef.current = 0;
      lastTransientCountRef.current = -1;
      previousTransientRef.current = false;
      setFailedUrls({});
    };
    window.addEventListener('keneticut:flush-vram', flushAllVideos);
    return () => {
      window.removeEventListener('keneticut:flush-vram', flushAllVideos);
      Object.keys(videoElemsRef.current).forEach((url) => {
        releaseVideoElement(videoElemsRef.current[url]);
        delete videoElemsRef.current[url];
      });
    };
  }, []);

  // Synchronize slideIndex immediately when user selects an asset in Media Bin
  useEffect(() => {
    if (selectedAssetIndex !== undefined && selectedAssetIndex >= 0 && assets && assets.length > 0) {
      const idx = selectedAssetIndex % assets.length;
      setSlideIndex(idx);
      if (chopOrderRef.current.length > 0) {
        const pos = chopOrderRef.current.indexOf(idx);
        if (pos >= 0) chopPointerRef.current = pos;
      }
    }
  }, [selectedAssetIndex, assets]);

  // ── Adaptive Theme Sampler ────────────────────────────────────────────────

  // Samples the current visible frame every ~1.5s, extracts dominant hue,
  // and maps it to CSS variables on document.documentElement.
  const sampleFrameColors = useCallback(() => {
    if (!adaptiveTheme || !containerRef.current) return;

    // Grab a reference element to sample (prefer video, fallback to img)
    const mediaEl =
      containerRef.current.querySelector('video') ||
      containerRef.current.querySelector('img');
    if (!mediaEl) return;

    // Create or reuse 32x18 offscreen canvas (16:9, tiny = fast)
    let c = samplerCanvasRef.current;
    if (!c) {
      c = document.createElement('canvas');
      c.width  = 32;
      c.height = 18;
      samplerCanvasRef.current = c;
    }
    const ctx = c.getContext('2d', { willReadFrequently: true });
    try {
      ctx.drawImage(mediaEl, 0, 0, 32, 18);
    } catch (_) {
      return; // cross-origin or not ready
    }

    const data = ctx.getImageData(0, 0, 32, 18).data;
    // Accumulate RGB across all pixels
    let rSum = 0, gSum = 0, bSum = 0, count = 0;
    for (let i = 0; i < data.length; i += 4) {
      rSum += data[i];   gSum += data[i + 1];   bSum += data[i + 2];
      count++;
    }
    const rA = rSum / count;
    const gA = gSum / count;
    const bA = bSum / count;

    // Convert avg RGB to HSL to find dominant hue
    const r1 = rA / 255, g1 = gA / 255, b1 = bA / 255;
    const max = Math.max(r1, g1, b1);
    const min = Math.min(r1, g1, b1);
    const delta = max - min;
    let hue = 0;
    if (delta > 0.01) {
      if (max === r1)      hue = 60 * (((g1 - b1) / delta) % 6);
      else if (max === g1) hue = 60 * ((b1 - r1) / delta + 2);
      else                 hue = 60 * ((r1 - g1) / delta + 4);
    }
    if (hue < 0) hue += 360;
    const lum = (max + min) / 2;

    // Map dominant hue to theme accent colours
    // Accent is a saturated version of the dominant hue
    const accentH  = Math.round(hue);
    const accentL  = Math.round(40 + lum * 20);
    // Complementary hue for secondary accent
    const compH    = (accentH + 180) % 360;

    // Build CSS colour strings
    const bgPrimary    = `hsl(${accentH}, 8%, 4%)`;
    const accentOrange = `hsl(${accentH}, 90%, ${accentL}%)`;
    const accentBlue   = `hsl(${compH}, 85%, 58%)`;

    const root = document.documentElement;
    root.style.setProperty('--bg-primary',    bgPrimary);
    root.style.setProperty('--bg-secondary',  `hsl(${accentH}, 8%, 6%)`);
    root.style.setProperty('--bg-panel',      `hsl(${accentH}, 8%, 7%)`);
    root.style.setProperty('--accent-orange', accentOrange);
    root.style.setProperty('--accent-orange-glow', `${accentOrange.replace(')', ', 0.55)')}`);
    root.style.setProperty('--accent-blue',   accentBlue);
    root.style.setProperty('--accent-blue-glow', `${accentBlue.replace('hsl', 'hsla').replace(')', ', 0.50)')}`);
  }, [adaptiveTheme]);

  // Run sampler every 1.5s while adaptive theme is on and playing
  useEffect(() => {
    if (!adaptiveTheme || !isPlaying) return;
    const id = setInterval(sampleFrameColors, 1500);
    return () => clearInterval(id);
  }, [adaptiveTheme, isPlaying, sampleFrameColors]);

  // Reset to data-theme variables when adaptive mode is turned off
  useEffect(() => {
    if (!adaptiveTheme) {
      ['--bg-primary','--bg-secondary','--bg-panel',
       '--accent-orange','--accent-orange-glow',
       '--accent-blue','--accent-blue-glow'].forEach((v) =>
        document.documentElement.style.removeProperty(v)
      );
    }
  }, [adaptiveTheme]);

  const advanceSlide = useCallback(() => {
    const allAssets = assetsRef.current || [];
    const len = allAssets.length;
    if (len === 0) return;

    const nowTime = currentTimeRef.current || 0;

    // ── Choreographed Cue Matching ──
    // If the song is currently inside a cued section, prioritize that reel
    const activeCuedIndices = [];
    for (let i = 0; i < len; i++) {
      const a = allAssets[i];
      if (a && a.cueStart != null && a.cueEnd != null) {
        if (nowTime >= a.cueStart && nowTime <= a.cueEnd) {
          activeCuedIndices.push(i);
        }
      }
    }

    if (activeCuedIndices.length > 0) {
      const cuedPointer = (chopPointerRef.current + 1) % activeCuedIndices.length;
      chopPointerRef.current = cuedPointer;
      setSlideIndex(activeCuedIndices[cuedPointer]);
      return;
    }

    // Default: cycle through general assets (excluding assets cued strictly for other times)
    const availableIndices = [];
    for (let i = 0; i < len; i++) {
      const a = allAssets[i];
      if (!a || a.cueStart == null || a.cueEnd == null) {
        availableIndices.push(i);
      }
    }

    const pool = availableIndices.length > 0 ? availableIndices : Array.from({ length: len }, (_, i) => i);
    const nextPointer = (chopPointerRef.current + 1) % pool.length;
    chopPointerRef.current = nextPointer;
    setSlideIndex(pool[nextPointer]);
  }, []);

  // ── Perchance / External Bridge Listeners ──
  useEffect(() => {
    const onManualChop = () => advanceSlide();
    const onSubliminal = (e) => {
      if (e.detail?.text) {
        setSubliminal({
          text: e.detail.text,
          top: `${30 + Math.random() * 40}%`,
          left: `${15 + Math.random() * 70}%`,
          visible: true,
          scale: 0.85 + Math.random() * 0.4,
          rotation: (Math.random() - 0.5) * 16,
        });
        const duration = e.detail.duration || Math.min(800, Math.max(200, Math.round(60000 / (bpm || 120))));
        setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), duration);
      }
    };
    window.addEventListener('keneticut:manual-chop', onManualChop);
    window.addEventListener('keneticut:subliminal', onSubliminal);
    return () => {
      window.removeEventListener('keneticut:manual-chop', onManualChop);
      window.removeEventListener('keneticut:subliminal', onSubliminal);
    };
  }, [advanceSlide, bpm]);

    // Era filter — applied at container level so it blankets ALL content in the viewport
  // Era filter — blankets ALL content in the viewport with smooth cross-dissolve
  const getEraFilter = () => {
    if (activeEra === '1902_melies') {
      // Dynamic Méliès Hand-Tint Bath Cycle:
      // Smoothly cycles every 15s through:
      // 1. Amber Sepia (Laboratory & Earth)
      // 2. Emerald Jade (Lunar Jungle & Alchemical Grove)
      // 3. Cobalt Cyan (Starlight & Selenite Night)
      // 4. Crimson Rose (Royal Palace & Solar Flare)
      const sec = Math.floor((currentTime || 0) / 15) % 4;
      const tints = [-15, 65, 165, 295];
      const hue = tints[sec];
      return `saturate(2.0) contrast(1.4) sepia(0.6) hue-rotate(${hue}deg) brightness(1.1)`;
    }
    return ERA_FILTER_MAP[activeEra] || ERA_FILTER_MAP.default;
  };

  // Image-level filter — envelope (beat-reactive contrast/brightness) + rube visual overrides
  // Era filter is NOT included here; it lives on the container div above
  const getImageFilter = () => {
    let parts = [envelopeFilter || ''];
    if (rubeVisuals.eraOverride && rubeStage >= 3) {
      parts.push(`hue-rotate(${rubeStage * 12}deg)`);
    }
    if (rubeVisuals.colorInvert || (rubeStage === 7 && !GENTLE_RUBES.has(selectedRube))) {
      parts.push('invert(1)');
    }
    if (rubeVisuals.flashInvert && !noFlashing && selectedStyle !== 'pure_kinetic' && selectedStyle !== 'film_flow') {
      parts.push('invert(0.85) brightness(1.4)');
    }
    // Signal dropout: desaturate + high contrast (VHS noise look)
    const drop = rubeVisuals.signalDrop || 0;
    if (drop > 0) {
      const contrast = (1 + drop * 5).toFixed(2);
      const sat = Math.max(0, 1 - drop * 0.8).toFixed(2);
      const bright = (1 - drop * 0.22).toFixed(2);
      parts.push(`contrast(${contrast}) saturate(${sat}) brightness(${bright})`);
    }
    return parts.filter(Boolean).join(' ').trim() || 'none';
  };


  const getRawStyleExtras = () => {
    // Always run when playing — audio signals default to 0 so baseline motion still works
    if (!isPlaying) return {};

    const bass = Number(audioSignals?.bass) || 0;
    const mid  = Number(audioSignals?.mid)  || 0;
    // Lock animation clock to the audio timeline timestamp so motion never speeds up during offline renders
    const t    = currentTime;

    // ── Beat math helpers ──
    const beatsPerSec   = bpm / 60;
    const secPerBeat    = 1 / beatsPerSec;
    const secPerQuarter = secPerBeat;

    const flux = Number(audioSignals?.spectralFlux) || 0;
    const rms  = Number(audioSignals?.rms) || 0;

    switch (selectedStyle) {

      // ── TIMELINE: Audio-reactive cut — punchy musical downbeat pop & transient snap ──
      case 'timeline': {
        const beatFrac = (currentTime * (bpm / 60)) % 1;
        const beatSnap = Math.exp(-beatFrac * 6);
        const bassKick = (bass > 0.3) ? (bass - 0.3) * 0.08 : 0;
        const transientPop = audioSignals?.isTransient ? 0.035 : 0;
        const scaleVal = 1.0 + beatSnap * 0.025 + bassKick + transientPop;
        return {
          transform: `scale(${scaleVal.toFixed(4)})`,
          filter: 'none',
          transition: 'transform 0.08s ease-out',
        };
      }

      // ── PURE KINETIC: The classic original KinetiCut montage — clean cuts, downbeat pop, ZERO strobe flashing ──
      case 'pure_kinetic': {
        const beatFrac = (currentTime * (bpm / 60)) % 1;
        const beatSnap = Math.exp(-beatFrac * 6.5);
        const bassKick = (bass > 0.25) ? (bass - 0.25) * 0.08 : 0;
        const popScale = 1.0 + beatSnap * 0.035 + bassKick;
        return {
          transform: `scale(${popScale.toFixed(4)})`,
          filter: 'none',
          transition: 'transform 0.06s ease-out',
        };
      }

      // ── FILM FLOW: Smooth cinematic cuts with gentle horizontal momentum — no flash ──
      case 'film_flow': {
        const panPhase = (currentTime / (4 * secPerBeat)) * Math.PI;
        const panX = Math.sin(panPhase) * 3.5;
        const zoom = 1.03 + bass * 0.05;
        return {
          transform: `scale(${zoom.toFixed(4)}) translateX(${panX.toFixed(2)}%)`,
          filter: 'contrast(1.1) saturate(1.15)',
          transition: 'transform 0.15s ease-out',
        };
      }

      // ── ANALOG GROOVE: Warm 16mm celluloid roll — gentle breathing, zero strobe ──
      case 'analog_groove': {
        const warmPulse = Math.sin(currentTime * 0.6) * 0.06;
        const zoom = 1.02 + bass * 0.04;
        return {
          transform: `scale(${zoom.toFixed(4)})`,
          filter: `sepia(0.2) contrast(1.15) saturate(${(1.1 + warmPulse).toFixed(2)})`,
          transition: 'transform 0.12s ease-out',
        };
      }

      // ── HYPNOTIC CLEAN: Harmonic slow hue breathing & downbeat flow — flicker-free ──
      case 'hypnotic_clean': {
        const breath = Math.sin(currentTime * 0.8) * 0.025;
        const scale = 1.02 + breath + bass * 0.04;
        const hueShift = Math.sin(currentTime * 0.1) * 16;
        return {
          transform: `scale(${scale.toFixed(4)})`,
          filter: `hue-rotate(${hueShift.toFixed(1)}deg)`,
          transition: 'transform 0.2s ease-out, filter 0.3s ease-out',
        };
      }

      // ── STAN BRAKHAGE: Celluloid gate hops + dye-shift from spectral flux ──
      case 'brakhage_emulsion': {
        const frameStep = Math.floor(currentTime * 24);
        const hopX = Math.sin(frameStep * 91.3) * 10 + bass * 8;
        const hopY = Math.cos(frameStep * 47.7) * 10 + mid * 6;
        const dyeSat = 1.0 + flux * 2.5 + rms * 1.2;
        const dyeContrast = 1.15 + (audioSignals?.isTransient ? 0.55 : 0) + bass * 0.35;
        return {
          transform: `translate(${hopX.toFixed(1)}px, ${hopY.toFixed(1)}px)`,
          filter: `saturate(${dyeSat.toFixed(2)}) contrast(${dyeContrast.toFixed(2)})`,
        };
      }

      // ── KEN BURNS: Slow rostrum pan/zoom — baseline always moving, audio boosts zoom ──
      case 'ken_burns': {
        const beatWindow = 16 * secPerBeat;
        const tNorm = Math.min((currentTime % beatWindow) / beatWindow, 1);
        const sCurve = tNorm * tNorm * (3 - 2 * tNorm);
        const scale  = 1 + sCurve * 0.25 + bass * 0.10;
        const panPhase = (currentTime / (8 * secPerBeat)) * Math.PI;
        return {
          transform: `scale(${scale.toFixed(4)}) translate(${(Math.sin(panPhase) * 8.0).toFixed(2)}%, ${(Math.cos(panPhase * 0.7) * 4.5).toFixed(2)}%)`,
        };
      }

      // ── FIONA VOYEUR: Handheld wander — large sinusoidal drift, audio amplifies ──
      case 'fiona_voyeur': {
        const wanderX = Math.sin(currentTime * 1.6) * 14 + Math.sin(currentTime * 3.8) * 5 + (mid - 0.5) * 32;
        const wanderY = Math.cos(currentTime * 1.2) * 10 + Math.cos(currentTime * 2.9) * 4 + bass * 22;
        const roll    = Math.sin(currentTime * 0.5) * 4.5 + (mid - 0.5) * 3.5;
        return {
          transform: `scale(1.12) translate(${wanderX.toFixed(1)}px, ${wanderY.toFixed(1)}px) rotate(${roll.toFixed(2)}deg)`,
          filter: `sepia(0.4) saturate(1.6) hue-rotate(-12deg) contrast(1.3)`,
        };
      }

      // ── APPLE KINETIC: 90° bar pivots + punchy scale pop ──
      case 'apple_kinetic': {
        const beatIndex = Math.floor(currentTime / secPerQuarter);
        const barIndex  = Math.floor(beatIndex / 4);
        const rotationAngle = (barIndex % 4) * 90;
        const beatFraction  = (currentTime % secPerQuarter) / secPerQuarter;
        const popScale = 1.0 + Math.max(0, 0.38 * Math.exp(-beatFraction * 8.0)) + bass * 0.12;
        return {
          transform: `rotate(${rotationAngle}deg) scale(${popScale.toFixed(3)})`,
          transition: 'transform 0.08s cubic-bezier(0.2, 0.9, 0.3, 1.2)',
        };
      }

      // ── NARRATIVE: Wide bass-driven pan + zoom baseline ──
      case 'narrative': {
        const panX = (mid - 0.5) * 42 + Math.sin(currentTime * 0.7) * 10;
        const zoom = 1.04 + bass * 0.20 + Math.sin(currentTime * 1.1) * 0.025;
        return { transform: `translateX(${panX.toFixed(2)}%) scale(${zoom.toFixed(3)})` };
      }

      // ── MONTAGE: Eisenstein collision — hold snap for 130ms with beat bounce ──
      case 'montage': {
        const now = isOfflineRendering ? (currentTime * 1000) : Date.now();
        const beatFrac = (currentTime * (bpm / 60)) % 1;
        const beatBounce = Math.exp(-beatFrac * 6) * 0.08 * bass;
        if (!audioSignals?.isTransient) {
          // Return held snap if within hold window
          if (now < montageSnapRef.current.until) {
            return { transform: montageSnapRef.current.transform, transition: 'none' };
          }
          return {
            transform: `scale(${(1.0 + beatBounce).toFixed(4)})`,
            transition: 'transform 0.08s ease-out',
          };
        }
        const dir = Math.random() > 0.5 ? 1 : -1;
        const jX  = dir * (18 + Math.random() * 28);
        const jY  = (Math.random() - 0.5) * 22;
        const sc  = 1.08 + Math.random() * 0.14 + bass * 0.12;
        const snap = `translate(${jX.toFixed(1)}px, ${jY.toFixed(1)}px) scale(${sc.toFixed(3)})`;
        montageSnapRef.current = { transform: snap, until: now + 130 };
        return { transform: snap, transition: 'none' };
      }

      // ── SURREAL: Blur driven by mid + sinusoidal drift, screen blend ──
      case 'surreal': {
        const blurAmt = Math.max(0, mid * 9 + Math.sin(currentTime * 0.8) * 2).toFixed(1);
        return { filter: `blur(${blurAmt}px)`, mixBlendMode: 'screen' };
      }

      // ── STROBE: Color-cycling invert on beat half-freq ──
      case 'strobe': {
        const strobeFreq = beatsPerSec * 0.5;
        const phase = Math.sin(t * strobeFreq * Math.PI * 2);
        const hueShift = (currentTime * 60) % 360;
        if (phase > 0) {
          return { filter: `invert(1) hue-rotate(${hueShift.toFixed(0)}deg) saturate(2.5) contrast(1.3)` };
        }
        return { filter: `saturate(${(1 + bass * 2.2).toFixed(2)}) contrast(${(1.25 + mid * 0.85).toFixed(2)})` };
      }

      // ── VENETIAN: Handled by renderVenetian() — return empty, routing is done in JSX ──
      case 'venetian':
        return {};

      // ── JITTER: Chaos-gated deterministic shake ──
      case 'jitter': {
        if (!chaosEnabled || chaosLevel <= 0) return {};
        const quarterIndex = Math.floor(currentTime / secPerQuarter);
        const seed = (quarterIndex * 1664525 + 1013904223) & 0xffffffff;
        const nx = ((seed >>> 16) / 0xffff) - 0.5;
        const ny = ((seed >>> 8 & 0xffff) / 0xffff) - 0.5;
        return {
          transform: `translate(${(nx * chaosLevel * 22).toFixed(2)}px, ${(ny * chaosLevel * 18).toFixed(2)}px)`,
        };
      }

      // ── SÉANCE DISSOLVE: ghost-double opacity oscillation + slow hue drift ──
      case 'seance_dissolve': {
        const ghostOpacity = 0.55 + Math.sin(currentTime * 0.9) * 0.30 + mid * 0.15;
        const hueDrift     = (currentTime * 18) % 360;
        const sat          = 1.25 + flux * 1.8;
        return {
          opacity:  Math.min(1, Math.max(0.25, ghostOpacity)).toFixed(3),
          filter:   `hue-rotate(${hueDrift.toFixed(1)}deg) saturate(${sat.toFixed(2)}) contrast(1.1)`,
          mixBlendMode: 'screen',
        };
      }

      // ── MAGNETIC TAPE: VHS horizontal slant shimmer + bass-dropout hop ──
      case 'magnetic_tape': {
        const slant     = Math.sin(currentTime * 2.3) * 1.8 + (mid - 0.5) * 3.5;
        const dropX     = audioSignals?.isTransient ? (Math.random() - 0.5) * 14 : 0;
        const dropY     = audioSignals?.isTransient ? (Math.random() - 0.5) * 6  : 0;
        const tapeSat   = 1.15 + bass * 0.6;
        const tapeWarm  = `sepia(0.28) saturate(${tapeSat.toFixed(2)}) contrast(1.08)`;
        return {
          transform: `skewY(${slant.toFixed(2)}deg) translate(${dropX.toFixed(1)}px, ${dropY.toFixed(1)}px)`,
          filter:    tapeWarm,
        };
      }

      // ── LIQUID GATE: wet-print halation — soft bloom breathing with mids ──
      case 'liquid_gate': {
        const bloom     = Math.max(0.4, mid * 6.5 + Math.sin(currentTime * 1.1) * 1.2);
        const warmth    = 0.18 + rms * 0.22;
        const glow      = `blur(${bloom.toFixed(1)}px) sepia(${warmth.toFixed(2)}) brightness(${(1.08 + mid * 0.18).toFixed(3)}) saturate(1.35)`;
        return {
          filter:      glow,
          mixBlendMode: 'lighten',
        };
      }

      // ── AMBIENT DRIFT: ultra-slow harmonic sine float — meditative, no cuts ──
      case 'ambient_drift': {
        // Very slow drift: period ~120s, barely perceptible movement
        const driftX = Math.sin(currentTime * 0.04) * 8 + Math.sin(currentTime * 0.027) * 4;
        const driftY = Math.cos(currentTime * 0.033) * 5 + Math.cos(currentTime * 0.019) * 3;
        const breathe = 1.0 + Math.sin(currentTime * 0.05) * 0.02 + rms * 0.015;
        return {
          transform: `translate(${driftX.toFixed(2)}px, ${driftY.toFixed(2)}px) scale(${breathe.toFixed(4)})`,
          transition: 'transform 2s ease-in-out',
        };
      }

      // ── LO-FI FLICKER: warm desaturation + slow brightness pulse ──
      case 'lo_fi_flicker': {
        // Slow primary wave (~0.5 cycles/s) + gentle secondary lilt (~0.64 cycles/s)
        // No fast flutter — keep it cozy and unhurried
        const flicker = 0.92 + Math.sin(currentTime * 3.14) * 0.06 + Math.sin(currentTime * 4.0) * 0.02;
        // Very slow warm grain-shift hue — barely perceptible colour drift
        const grainHue = Math.sin(currentTime * 0.3) * 4;
        const tapeSat = 0.68 + rms * 0.10 + bass * 0.06;
        return {
          filter: `sepia(0.55) saturate(${tapeSat.toFixed(2)}) brightness(${flicker.toFixed(3)}) hue-rotate(${grainHue.toFixed(1)}deg) contrast(1.03)`,
        };
      }

      // ── SLOW DISSOLVE: fade-in on transients, long 1.5s CSS transition ──
      case 'slow_dissolve': {
        // When a transient fires (in the useEffect below), advanceSlide() is called as normal.
        // Here we apply a long CSS opacity transition so the incoming image fades in slowly.
        const targetOpacity = audioSignals?.isTransient ? 0.60 : 1.0;
        // Gentle scale breathing — not static
        const gentleScale = 1.0 + Math.sin(currentTime * 0.08) * 0.015;
        return {
          opacity: targetOpacity,
          transform: `scale(${gentleScale.toFixed(4)})`,
          transition: 'opacity 1.5s ease-in-out, transform 3s ease-in-out',
        };
      }

      // ── DREAMSCAPE: slow pastel hue rotation + soft blur breathing ──
      case 'dreamscape': {
        const hue = (currentTime * 5) % 360;          // full hue cycle every 72s
        const blurBreath = 1.2 + Math.sin(currentTime * 0.12) * 0.8; // 1.2–2.0px soft blur
        const sat = 0.65 + Math.sin(currentTime * 0.09) * 0.15 + mid * 0.12;
        const opacity = 0.88 + Math.sin(currentTime * 0.07) * 0.07;
        return {
          opacity: Math.min(1, opacity).toFixed(3),
          filter: `hue-rotate(${hue.toFixed(1)}deg) saturate(${sat.toFixed(2)}) blur(${blurBreath.toFixed(1)}px) brightness(1.04)`,
          transition: 'filter 2s ease-in-out, opacity 2s ease-in-out',
        };
      }

      // ── MAYA DEREN: Dream logic mirror — slow grayscale with colour flash on transient ──
      case 'deren_meshes': {
        const mirrorX = Math.sin(t * 0.083) > 0 ? 1 : -1; // flips slowly ~12s
        const dreamBlur = 0.8 + Math.sin(t * 0.06) * 0.7;
        const gentleScale = 1.0 + Math.sin(t * 0.04) * 0.015;
        const derenGray = audioSignals?.isTransient ? 0.1 : 0.75;
        return {
          transform: `scaleX(${(mirrorX * gentleScale).toFixed(4)}) scaleY(${gentleScale.toFixed(4)})`,
          filter: `grayscale(${derenGray}) contrast(1.2) blur(${dreamBlur.toFixed(2)}px)`,
          transition: 'transform 4s ease-in-out, filter 3s ease-in-out',
        };
      }

      // ── KENNETH ANGER: Occult hypersaturation — ritualistic flash on transient ──
      case 'anger_scorpio': {
        const satPulse = 1.85 + Math.sin(t * 0.4) * 0.35 + rms * 0.6;
        const hueRitual = Math.sin(t * 0.22) * 8 - 4;
        const brightFlash = audioSignals?.isTransient ? 1.6 : (1.0 + rms * 0.3);
        return {
          filter: `saturate(${satPulse.toFixed(2)}) hue-rotate(${hueRitual.toFixed(1)}deg) contrast(1.25) brightness(${brightFlash.toFixed(2)})`,
          transition: 'filter 0.18s ease-in-out',
        };
      }

      // ── JONAS MEKAS: Handheld diary — warm overexposure + intimate jitter ──
      case 'mekas_diary': {
        const mekasBright = 1.12 + rms * 0.5 + Math.sin(t * 1.3) * 0.08;
        const jX = Math.sin(t * 7.3) * 3 + bass * 5;
        const jY = Math.cos(t * 5.1) * 3 + mid * 3;
        return {
          filter: `sepia(0.18) brightness(${mekasBright.toFixed(2)}) contrast(0.93) saturate(1.15)`,
          transform: `translate(${jX.toFixed(1)}px, ${jY.toFixed(1)}px)`,
          transition: 'transform 0.08s linear',
        };
      }

      // ── CHRIS MARKER: Memory stills — near-static B&W with blue-grey tint ──
      case 'marker_jetee': {
        const stillScale = 1.0 + Math.sin(t * 0.025) * 0.005;
        return {
          filter: 'grayscale(0.92) contrast(1.15) hue-rotate(205deg) saturate(0.25) brightness(0.95)',
          transform: `scale(${stillScale.toFixed(4)})`,
          transition: 'transform 8s ease-in-out, filter 5s ease-in-out',
        };
      }

      // ── ANDY WARHOL: Screen Test — confrontational B&W stillness, factory grain shimmer ──
      case 'warhol_screen': {
        const grainShimmer = Math.sin(t * 0.5) * 1.5;
        return {
          filter: `grayscale(1.0) contrast(1.08) hue-rotate(${grainShimmer.toFixed(1)}deg)`,
          transition: 'filter 6s ease-in-out',
        };
      }

      // ── DEREK JARMAN: Super8 punk — blown whites, raw contrast ──
      case 'jarman_super8': {
        const rawBright = 1.08 + rms * 0.4 + Math.sin(t * 2.1) * 0.07;
        const punkContrast = 1.45 + bass * 0.3;
        const punkSat = audioSignals?.isTransient ? 0.15 : (0.85 + rms * 0.4);
        return {
          filter: `contrast(${punkContrast.toFixed(2)}) brightness(${rawBright.toFixed(2)}) saturate(${punkSat.toFixed(2)})`,
          transition: 'filter 0.12s ease-in-out',
        };
      }

      // ── GUY DEBORD: Situationist détournement — harsh inversion, anti-image ──
      case 'debord_detourne': {
        const opPulse = 0.72 + Math.sin(t * 0.4) * 0.22;
        return {
          filter: `invert(0.88) contrast(1.65) grayscale(0.55) brightness(${(1.0 + rms * 0.2).toFixed(2)})`,
          opacity: opPulse.toFixed(3),
          transition: 'filter 0.45s ease-in-out, opacity 0.9s ease-in-out',
        };
      }

      // ── JACK SMITH: Flaming Creatures — tropical oversaturation, bloom, camp ecstasy ──
      case 'smith_flaming': {
        const tropSat = 2.15 + rms * 0.75 + Math.sin(t * 0.35) * 0.3;
        const tropHue = 15 + Math.sin(t * 0.28) * 8;
        const bloomBlur = 0.4 + Math.sin(t * 0.18) * 0.6;
        return {
          filter: `saturate(${tropSat.toFixed(2)}) hue-rotate(${tropHue.toFixed(1)}deg) blur(${bloomBlur.toFixed(2)}px) brightness(1.08)`,
          transition: 'filter 1.4s ease-in-out',
        };
      }

      // ── CAROLEE SCHNEEMANN: Fuses — painted emulsion, raw flux, body grain ──
      case 'schneemann_fuses': {
        const fuseHue = (t * 7.5) % 55;
        const fuseContrast = 1.28 + rms * 0.55;
        const fuseSat = 1.55 + bass * 1.1;
        const fuseJX = Math.sin(t * 9.1) * 5 + bass * 7;
        const fuseJY = Math.cos(t * 6.7) * 5 + mid * 4;
        return {
          filter: `saturate(${fuseSat.toFixed(2)}) contrast(${fuseContrast.toFixed(2)}) hue-rotate(${fuseHue.toFixed(1)}deg)`,
          transform: `translate(${fuseJX.toFixed(1)}px, ${fuseJY.toFixed(1)}px)`,
          transition: 'filter 0.35s ease-in-out',
        };
      }

      // ── DAVID LYNCH — Red Room (Twin Peaks): velvet crimson, slow mirror drift, electrical surge ──
      case 'lynch_redroom': {
        // Deep crimson saturation — like looking through red velvet
        const redSat = 1.6 + Math.sin(t * 0.11) * 0.25 + rms * 0.3;
        const redHue = Math.sin(t * 0.07) * 6 - 8; // slight warm red bias
        // Shadow crush: very high contrast, crushing the blacks
        const shadowContrast = 1.55 + bass * 0.25;
        // Electrical surge on transient — brief blinding brightness spike
        const surgeBright = audioSignals?.isTransient
          ? 1.9 + rms * 0.6
          : (1.0 + Math.sin(t * 0.13) * 0.04);
        // 12fps "shutter drag" — quantize pan to discrete stepped intervals
        const shutterT = Math.floor(t * 12) / 12;
        const slowPanX = Math.sin(shutterT * 0.028) * 14;
        const slowPanY = Math.cos(shutterT * 0.019) * 8;
        const velvetOpacity = 0.88 + Math.sin(t * 0.06) * 0.12;
        return {
          filter: `saturate(${redSat.toFixed(2)}) hue-rotate(${redHue.toFixed(1)}deg) contrast(${shadowContrast.toFixed(2)}) brightness(${surgeBright.toFixed(2)})`,
          transform: `translate(${slowPanX.toFixed(2)}px, ${slowPanY.toFixed(2)}px)`,
          opacity: velvetOpacity.toFixed(3),
          transition: audioSignals?.isTransient
            ? 'filter 0.05s, transform 0s'
            : 'filter 3s ease-in-out, transform 6s ease-in-out, opacity 4s ease-in-out',
        };
      }

      // ── DAVID LYNCH — Eraserhead: industrial monochrome, tungsten flicker, grinding machinery ──
      case 'lynch_eraserhead': {
        // Heavy monochrome with breathing grayscale — not fully B&W
        const industrialGray = 0.78 + Math.sin(t * 0.19) * 0.12;
        // Quantize to 12fps for the shutter drag / slow-motion interpolation feel
        const flickerT = Math.floor(t * 12) / 12;
        const tungstenBright = 0.82 + Math.sin(flickerT * 2.3) * 0.07 + Math.sin(flickerT * 5.7) * 0.04 + rms * 0.15;
        // Transient = blinding electrical flash (Eraserhead deploys this constantly)
        const eraseContrast = audioSignals?.isTransient
          ? 2.8
          : (1.65 + bass * 0.35 + Math.sin(flickerT * 1.1) * 0.15);
        const eraseBright = audioSignals?.isTransient ? 2.2 : tungstenBright;
        // Mechanical gate jitter — tiny industrial hops
        const gateX = Math.sin(flickerT * 3.7) * 2 + bass * 4;
        const gateY = Math.cos(flickerT * 2.9) * 2 + mid * 3;
        return {
          filter: `grayscale(${industrialGray.toFixed(2)}) contrast(${eraseContrast.toFixed(2)}) brightness(${eraseBright.toFixed(2)}) sepia(0.12)`,
          transform: `translate(${gateX.toFixed(1)}px, ${gateY.toFixed(1)}px)`,
          transition: audioSignals?.isTransient
            ? 'filter 0.04s, transform 0s'
            : 'filter 0.8s ease-in-out, transform 0.12s linear',
        };
      }

      // ── MV LONG CUT: ~5s hold, bass-reactive scale + brightness pulse during clip ──
      case 'mv_long_cut': {
        const mvBass = Number(audioSignals?.bass) || 0;
        const mvRms  = Number(audioSignals?.rms)  || 0;
        // Slow heartbeat scale: subtle pulse every beat, bigger on transients
        const beatPhase = (currentTime * (bpm / 60)) % 1;
        const beatPulse = Math.exp(-beatPhase * 5) * 0.045 * mvBass;
        const transientBump = audioSignals?.isTransient ? 0.06 : 0;
        const mvScale = 1.0 + beatPulse + transientBump;
        // Warm brightness lift on RMS, slight colour warmth
        const warmBright = 1.0 + mvRms * 0.18;
        const warmSat = 1.05 + mvRms * 0.22;
        return {
          transform: `scale(${mvScale.toFixed(4)})`,
          filter: `brightness(${warmBright.toFixed(3)}) saturate(${warmSat.toFixed(3)})`,
          transition: audioSignals?.isTransient ? 'transform 0.05s ease-out' : 'transform 0.35s ease-out, filter 0.25s ease-out',
        };
      }

      // ── MV SLOW BURN: ~10s hold, very gentle warmth swell + beat glow ──
      case 'mv_slow_burn': {
        const sbBass = Number(audioSignals?.bass) || 0;
        const sbRms  = Number(audioSignals?.rms)  || 0;
        const sbMid  = Number(audioSignals?.mid)  || 0;
        // Very subtle drift — barely noticeable, cinematic feel
        const slowDriftX = Math.sin(currentTime * 0.08) * 6 + sbMid * 4;
        const slowDriftY = Math.cos(currentTime * 0.06) * 4;
        const burnScale = 1.0 + Math.sin(currentTime * 0.05) * 0.012 + sbBass * 0.03;
        // Sepia-warm glow that swells on bass hits
        const sepiaAmt = 0.12 + sbRms * 0.18;
        const burnBright = 1.0 + sbRms * 0.12 + (audioSignals?.isTransient ? 0.15 : 0);
        return {
          transform: `translate(${slowDriftX.toFixed(2)}px, ${slowDriftY.toFixed(2)}px) scale(${burnScale.toFixed(4)})`,
          filter: `sepia(${sepiaAmt.toFixed(3)}) brightness(${burnBright.toFixed(3)}) saturate(1.12) contrast(1.05)`,
          transition: audioSignals?.isTransient
            ? 'filter 0.08s ease-out'
            : 'transform 3s ease-in-out, filter 0.8s ease-in-out',
        };
      }

      // ── MV FLASH CUT: 2-4 beat hold, white-flash punch on every transient ──
      case 'mv_flash_cut': {
        const fcBass = Number(audioSignals?.bass) || 0;
        const fcMid  = Number(audioSignals?.mid)  || 0;
        // Sharp scale pop on transient — fast decay back to 1.0
        const beatIndex = Math.floor(currentTime * (bpm / 60));
        const beatFrac  = (currentTime * (bpm / 60)) % 1;
        // Alternate slight zoom direction every 2 beats for kinetic feel
        const zoomDir = beatIndex % 2 === 0 ? 1 : -1;
        const zoomAmt = (1.0 + Math.max(0, (0.08 - beatFrac * 0.08)) * zoomDir * 0.5) + fcBass * 0.06;
        const flashBright = audioSignals?.isTransient ? 1.55 + fcBass * 0.4 : (1.0 + fcBass * 0.12);
        const flashSat    = audioSignals?.isTransient ? 0.0  : (1.0 + fcMid * 0.3);
        return {
          transform: `scale(${Math.max(0.94, Math.min(1.14, zoomAmt)).toFixed(4)})`,
          filter: `brightness(${flashBright.toFixed(3)}) saturate(${flashSat.toFixed(3)}) contrast(${(1.0 + fcBass * 0.2).toFixed(3)})`,
          transition: audioSignals?.isTransient ? 'none' : 'transform 0.12s ease-out, filter 0.18s ease-out',
        };
      }

      // ── MV CINEMATIC GLIDE: ~6s hold, smooth horizontal pan + bass swell ──
      case 'mv_cinematic_glide': {
        const panPhase = (currentTime * 0.15) * Math.PI;
        const panX = Math.sin(panPhase) * 6; // gentle 6% pan
        const glideBass = Number(audioSignals?.bass) || 0;
        const glideScale = 1.03 + Math.cos(panPhase * 0.7) * 0.02 + glideBass * 0.04;
        return {
          transform: `translate(${panX.toFixed(2)}%, 0) scale(${glideScale.toFixed(4)})`,
          transition: audioSignals?.isTransient ? 'transform 0.1s ease-out' : 'transform 2.5s ease-in-out',
        };
      }

      // ── MV HYPNOTIC DRIFT: ~8s hold, dreamy hue rotation + soft bloom ──
      case 'mv_hypnotic_drift': {
        const driftBass = Number(audioSignals?.bass) || 0;
        const driftMid  = Number(audioSignals?.mid)  || 0;
        const hue = (currentTime * 12) % 360;
        const bloom = 1.0 + (audioSignals?.isTransient ? 0.22 : 0) + driftBass * 0.12;
        const sat = 1.1 + driftMid * 0.25;
        const driftScale = 1.0 + Math.sin(currentTime * 0.1) * 0.015;
        return {
          transform: `scale(${driftScale.toFixed(4)})`,
          filter: `hue-rotate(${hue.toFixed(1)}deg) brightness(${bloom.toFixed(3)}) saturate(${sat.toFixed(3)})`,
          transition: audioSignals?.isTransient ? 'filter 0.06s ease-out' : 'transform 3s ease-in-out, filter 1.2s ease-in-out',
        };
      }

      // ── DMT HYPERSPACE BREAKTHROUGH: sacred geometry shift, hyperbolic zooming, transient solarize ──
      case 'dmt_breakthrough': {
        const dmtBass = Number(audioSignals?.bass) || 0;
        const dmtTreb = Number(audioSignals?.treble) || 0;
        const dmtRot  = Math.sin(t * 0.4) * (8 + dmtTreb * 22);
        const beatFrac = (currentTime * (bpm / 60)) % 1;
        const hyperZoom = 1.0 + Math.exp(-beatFrac * 4) * 0.12 * dmtBass + (audioSignals?.isTransient ? 0.18 : 0);
        const dmtHue = ((currentTime * 50) + dmtBass * 80) % 360;
        const dmtBright = audioSignals?.isTransient ? 1.7 : (1.0 + dmtBass * 0.25);
        const dmtSat = 2.4 + dmtTreb * 0.8;
        const dmtInvert = audioSignals?.isTransient ? 'invert(0.7) ' : '';
        return {
          transform: `scale(${hyperZoom.toFixed(4)}) rotate(${dmtRot.toFixed(2)}deg)`,
          filter: `${dmtInvert}hue-rotate(${dmtHue.toFixed(1)}deg) saturate(${dmtSat.toFixed(2)}) brightness(${dmtBright.toFixed(3)}) contrast(1.35)`,
          transition: audioSignals?.isTransient ? 'none' : 'transform 0.12s ease-out, filter 0.1s ease-out',
        };
      }

      // ── LSD ACID TRACERS: prismatic dispersion edge-melt, liquid undulating wave ──
      case 'lsd_acid_melt': {
        const acidBass = Number(audioSignals?.bass) || 0;
        const acidMid  = Number(audioSignals?.mid)  || 0;
        const waveX = Math.sin(t * 1.6) * 10 + Math.cos(t * 0.8) * 6;
        const waveY = Math.cos(t * 1.3) * 8 + Math.sin(t * 0.5) * 4;
        const acidScale = 1.02 + Math.sin(t * 1.1) * 0.04 + acidBass * 0.07;
        const acidHue = (currentTime * 24) % 360;
        const acidSat = 1.8 + acidMid * 0.6;
        const acidBright = 1.06 + acidBass * 0.18;
        return {
          transform: `translate(${waveX.toFixed(2)}px, ${waveY.toFixed(2)}px) scale(${acidScale.toFixed(4)})`,
          filter: `hue-rotate(${acidHue.toFixed(1)}deg) saturate(${acidSat.toFixed(2)}) brightness(${acidBright.toFixed(3)}) drop-shadow(-6px 0 10px rgba(255,0,128,0.65)) drop-shadow(6px 0 10px rgba(0,229,255,0.65))`,
          transition: audioSignals?.isTransient ? 'none' : 'transform 1.2s ease-in-out, filter 0.4s ease-out',
        };
      }

      // ── PSILOCYBIN BREATHING: deep organic breathing walls, warm earth saturation ──
      case 'psilocybin_breath': {
        const shroomBass = Number(audioSignals?.bass) || 0;
        const shroomRms  = Number(audioSignals?.rms)  || 0;
        const lungCycle = Math.sin(currentTime * 1.79);
        const breathScale = 1.0 + lungCycle * 0.055 + shroomBass * 0.08;
        const breathDriftY = Math.cos(currentTime * 0.8) * 4;
        const warmHue = Math.sin(currentTime * 0.3) * 16;
        const warmSat = 1.45 + lungCycle * 0.15 + shroomBass * 0.35;
        const warmBright = 1.02 + shroomRms * 0.14;
        return {
          transform: `translate(0, ${breathDriftY.toFixed(2)}px) scale(${breathScale.toFixed(4)})`,
          filter: `hue-rotate(${warmHue.toFixed(1)}deg) sepia(0.18) saturate(${warmSat.toFixed(3)}) brightness(${warmBright.toFixed(3)}) contrast(1.12)`,
          transition: 'transform 1.8s ease-in-out, filter 1.2s ease-in-out',
        };
      }

      // ── AYAHUASCA SHAMANIC: emerald/gold visionary snake, bio-geometric pulses ──
      case 'ayahuasca_vision': {
        const ayaBass = Number(audioSignals?.bass) || 0;
        const ayaMid  = Number(audioSignals?.mid)  || 0;
        const ayaSerpentX = Math.sin(currentTime * 1.5) * (12 + ayaBass * 10);
        const ayaSerpentY = Math.cos(currentTime * 0.9) * 7;
        const ayaScale = 1.01 + Math.sin(currentTime * 0.7) * 0.03 + ayaBass * 0.06;
        const ayaHue = 75 + Math.sin(currentTime * 0.6) * 40;
        const ayaBright = audioSignals?.isTransient ? 1.75 : (1.0 + ayaMid * 0.2);
        const ayaSat = 1.9 + ayaBass * 0.5;
        return {
          transform: `translate(${ayaSerpentX.toFixed(2)}px, ${ayaSerpentY.toFixed(2)}px) scale(${ayaScale.toFixed(4)})`,
          filter: `sepia(0.28) hue-rotate(${ayaHue.toFixed(1)}deg) saturate(${ayaSat.toFixed(2)}) brightness(${ayaBright.toFixed(3)}) contrast(1.22)`,
          transition: audioSignals?.isTransient ? 'none' : 'transform 2s ease-in-out, filter 0.6s ease-in-out',
        };
      }

      default: {
        const beatFrac = (currentTime * (bpm / 60)) % 1;
        const pulse = Math.exp(-beatFrac * 5) * 0.05 * bass;
        const bright = 1.0 + rms * 0.15 + (audioSignals?.isTransient ? 0.18 : 0);
        return {
          transform: `scale(${(1.0 + pulse).toFixed(4)})`,
          filter: `brightness(${bright.toFixed(3)})`,
          transition: audioSignals?.isTransient ? 'none' : 'transform 0.1s ease-out, filter 0.15s ease-out',
        };
      }
    }
  };

  const getStyleExtras = () => {
    const res = getRawStyleExtras();
    if (isOfflineRendering && res && typeof res === 'object') {
      return { ...res, transition: 'none' };
    }
    return res;
  };

  // Transient chop — only while playing
  // Text overlays are BPM-beat-synced: display duration = one beat at master BPM (clamped 120–600ms)
  useEffect(() => {
    if (!isPlaying || !assets || assets.length === 0) {
      previousTransientRef.current = false;
      return;
    }

    const currentCount = audioSignals?.transientCount;
    const isNewTransient = currentCount !== undefined && currentCount !== lastTransientCountRef.current;
    if (isNewTransient) {
      lastTransientCountRef.current = currentCount;
    }

    const isTransient = Boolean(audioSignals?.isTransient);
    const beatTriggered = isNewTransient || (isTransient && !previousTransientRef.current);

    if (beatTriggered) {
      // ── Per-style minimum hold between slide advances ──
      // High-energy styles chop fast on beat transients.
      // Chill and long-cut styles linger to let clips breathe.
      const CHILL_STYLES = new Set([
        'ambient_drift', 'lo_fi_flicker', 'slow_dissolve', 'dreamscape',
        'deren_meshes', 'marker_jetee', 'warhol_screen', 'debord_detourne',
        'lynch_redroom', 'lynch_eraserhead', 'mv_long_cut', 'mv_slow_burn',
        'mv_cinematic_glide', 'mv_hypnotic_drift'
      ]);

      const beatMs = Math.round(60000 / (bpm || 120));
      const CHILL_MIN_HOLD_MS = {
        // High-energy / Kinetic styles (fast beat chop)
        montage:          Math.max(260, Math.round(beatMs * 0.75)), // ~375ms at 120bpm — kinetic Eisenstein cuts on downbeats
        pure_kinetic:     Math.max(260, Math.round(beatMs * 0.75)), // ~375ms — clean cuts on beat downbeats (ZERO flash)
        apple_kinetic:    Math.max(300, Math.round(beatMs)),        // ~500ms — 1 beat pop
        third_mind:       Math.max(240, Math.round(beatMs * 0.6)),  // ~300ms — rapid Burroughs splicing
        strobe:           Math.max(200, Math.round(beatMs * 0.5)),  // ~250ms — strobe-cut
        brakhage_emulsion:Math.max(200, Math.round(beatMs * 0.5)),  // ~250ms — celluloid flash
        jitter:           Math.max(200, Math.round(beatMs * 0.5)),  // ~250ms
        venetian:         Math.max(350, Math.round(beatMs)),
        seance_dissolve:  Math.max(400, Math.round(beatMs)),
        magnetic_tape:    Math.max(300, Math.round(beatMs * 0.75)),
        liquid_gate:      Math.max(400, Math.round(beatMs)),
        dmt_breakthrough: Math.max(300, Math.round(beatMs * 0.75)), // rapid sacred geometry shift
        anger_scorpio:    Math.max(300, Math.round(beatMs * 0.75)),
        jarman_super8:    Math.max(280, Math.round(beatMs * 0.75)),
        schneemann_fuses: Math.max(280, Math.round(beatMs * 0.75)),
        smith_flaming:    Math.max(450, Math.round(beatMs)),
        mekas_diary:      Math.max(350, Math.round(beatMs)),
        mv_flash_cut:     Math.max(700, beatMs * 2),                // 2 beats feel (~1.0s)

        // Mid-tempo / narrative styles
        film_flow:        Math.max(600, Math.round(beatMs * 1.5)),  // ~1.2s — smooth photographic glide (ZERO flash)
        analog_groove:    Math.max(500, Math.round(beatMs * 1.25)), // ~1.0s — warm 16mm celluloid roll (ZERO flash)
        hypnotic_clean:   Math.max(700, Math.round(beatMs * 2)),    // ~1.5s — harmonic drift (ZERO flash)
        fiona_voyeur:     1800,
        narrative:        2200,
        ken_burns:        3000,
        lsd_acid_melt:    3000,
        psilocybin_breath:4000,
        ayahuasca_vision: 4000,
        mv_long_cut:      4500,

        // Chill / ambient styles (lingering duration)
        slow_dissolve:    2500,
        lo_fi_flicker:    2500,
        debord_detourne:  3000,
        lynch_eraserhead: 3500,
        deren_meshes:     5000,
        mv_cinematic_glide: 5000,
        dreamscape:       6000,
        marker_jetee:     6000,
        lynch_redroom:    6000,
        ambient_drift:    8000,
        mv_hypnotic_drift:8000,
        mv_slow_burn:     8000,
        warhol_screen:    10000,
      };

      const NO_FLASH_STYLES = new Set([
        'pure_kinetic', 'film_flow', 'analog_groove', 'hypnotic_clean',
        'ken_burns', 'fiona_voyeur', 'narrative'
      ]);

      const currentStyle = (selectedStyle || selectedEra || '').toLowerCase();
      // Default fallback hold: snappy ~375ms for kinetic editing
      const minHold = CHILL_MIN_HOLD_MS[currentStyle] ?? Math.max(320, Math.round(beatMs * 0.75));
      // In offline render mode, use song timeline milliseconds so cuts don't speed up with render loop
      const now = isOfflineRendering ? (currentTimeRef.current * 1000) : performance.now();
      const sinceLastAdvance = now - lastSlideAdvanceRef.current;

      // ── 1. Advance slide if minHold satisfied ──
      if (sinceLastAdvance >= minHold || sinceLastAdvance < 0) {
        advanceSlide();
        lastSlideAdvanceRef.current = now;
      }

      // ── 2. Beat flash: punchy strobe on EVERY transient kick (bypassed if noFlashing or clean style) ──
      const isFlashSuppressed = noFlashing || CHILL_STYLES.has(currentStyle) || NO_FLASH_STYLES.has(currentStyle);
      if (!isOfflineRendering && !isFlashSuppressed && beatFlashRef.current) {
        if (beatFlashRafRef.current) cancelAnimationFrame(beatFlashRafRef.current);
        const peakOpacity = (currentStyle === 'strobe' || currentStyle === 'mv_flash_cut') ? 0.88 : 0.75;
        beatFlashRef.current.style.opacity = String(peakOpacity);
        const flashStart = performance.now();
        const decayFlash = () => {
          const age = performance.now() - flashStart;
          const opacity = Math.max(0, peakOpacity * Math.pow(Math.max(0, 1 - age / 180), 1.4));
          if (beatFlashRef.current) beatFlashRef.current.style.opacity = String(opacity.toFixed(3));
          if (age < 180) beatFlashRafRef.current = requestAnimationFrame(decayFlash);
        };
        beatFlashRafRef.current = requestAnimationFrame(decayFlash);
      }



        // ── BURROUGHS CUT-UP: third_mind only ──
        if (currentStyle === 'third_mind') {
          const phrase = BURROUGHS_PHRASES[Math.floor(Math.random() * BURROUGHS_PHRASES.length)];
          // Beat-locked display: one beat interval at master BPM, clamped 120–600ms
          const beatMs = Math.min(600, Math.max(120, Math.round(60000 / bpm)));
          setSubliminal({
            text: phrase,
            top: `${30 + Math.random() * 40}%`,
            left: `${15 + Math.random() * 70}%`,
            visible: true,
            scale: 0.8 + Math.random() * 0.5,
            rotation: (Math.random() - 0.5) * 22,
          });
          setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), beatMs);

        // ── LYNCH RED ROOM: velvet Twin Peaks phrases, long hypnotic hold ──
        } else if (currentStyle === 'lynch_redroom') {
          const phrase = LYNCH_REDROOM_PHRASES[Math.floor(Math.random() * LYNCH_REDROOM_PHRASES.length)];
          const beatMs = Math.min(1400, Math.max(400, Math.round(60000 / bpm) * 1.5));
          setSubliminal({
            text: phrase,
            top: `${38 + Math.random() * 24}%`,
            left: `${22 + Math.random() * 56}%`,
            visible: true,
            scale: 0.7 + Math.random() * 0.35,
            rotation: (Math.random() - 0.5) * 4, // almost level — the Red Room is eerily still
          });
          setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), beatMs);

        // ── LYNCH ERASERHEAD: industrial factory phrases, sharp and dissonant ──
        } else if (currentStyle === 'lynch_eraserhead') {
          const phrase = LYNCH_ERASERHEAD_PHRASES[Math.floor(Math.random() * LYNCH_ERASERHEAD_PHRASES.length)];
          const beatMs = Math.min(500, Math.max(100, Math.round(60000 / bpm) * 0.6));
          setSubliminal({
            text: phrase,
            top: `${25 + Math.random() * 50}%`,
            left: `${10 + Math.random() * 80}%`,
            visible: true,
            scale: 0.9 + Math.random() * 0.55,
            rotation: (Math.random() - 0.5) * 6,
          });
          setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), beatMs);

        // ── INTERZONE / AVANT-GARDE / other Lynch-adjacent styles ──
        } else if (
          currentStyle.includes('lynch') ||
          currentStyle.includes('interzone') ||
          currentStyle.includes('avant')
        ) {
          const phrase = LYNCH_PHRASES[Math.floor(Math.random() * LYNCH_PHRASES.length)];
          const beatMs = Math.min(600, Math.max(120, Math.round(60000 / bpm)));
          setSubliminal({
            text: phrase,
            top: `${35 + Math.random() * 30}%`,
            left: `${20 + Math.random() * 60}%`,
            visible: true,
            scale: 0.85 + Math.random() * 0.4,
            rotation: (Math.random() - 0.5) * 16,
          });
          setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), beatMs);

        } else if (currentStyle === 'deren_meshes') {
          const phrase = DEREN_PHRASES[Math.floor(Math.random() * DEREN_PHRASES.length)];
          const beatMs = Math.min(800, Math.max(200, Math.round(60000 / bpm)));
          setSubliminal({ text: phrase, top: `${40 + Math.random() * 20}%`, left: `${25 + Math.random() * 50}%`, visible: true, scale: 0.7 + Math.random() * 0.4, rotation: (Math.random() - 0.5) * 8 });
          setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), beatMs);

        } else if (currentStyle === 'anger_scorpio') {
          const phrase = ANGER_PHRASES[Math.floor(Math.random() * ANGER_PHRASES.length)];
          const beatMs = Math.min(400, Math.max(100, Math.round(60000 / bpm)));
          setSubliminal({ text: phrase, top: `${20 + Math.random() * 60}%`, left: `${10 + Math.random() * 80}%`, visible: true, scale: 1.0 + Math.random() * 0.6, rotation: (Math.random() - 0.5) * 12 });
          setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), beatMs);

        } else if (currentStyle === 'marker_jetee') {
          const phrase = MARKER_PHRASES[Math.floor(Math.random() * MARKER_PHRASES.length)];
          const beatMs = Math.min(1200, Math.max(600, Math.round(60000 / bpm)));
          setSubliminal({ text: phrase, top: `${45 + Math.random() * 15}%`, left: `${20 + Math.random() * 60}%`, visible: true, scale: 0.9 + Math.random() * 0.3, rotation: 0 });
          setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), beatMs);

        } else if (currentStyle === 'debord_detourne') {
          const phrase = DEBORD_PHRASES[Math.floor(Math.random() * DEBORD_PHRASES.length)];
          const beatMs = Math.min(1000, Math.max(400, Math.round(60000 / bpm)));
          setSubliminal({ text: phrase, top: `${30 + Math.random() * 40}%`, left: `${5 + Math.random() * 85}%`, visible: true, scale: 0.8 + Math.random() * 0.5, rotation: 0 });
          setTimeout(() => setSubliminal((prev) => ({ ...prev, visible: false })), beatMs);
        }
      }
      previousTransientRef.current = isTransient;
    }, [audioSignals?.transientCount, audioSignals?.isTransient, assets, selectedStyle, selectedEra, isPlaying, bpm, advanceSlide, isOfflineRendering]);

  // Halt animation + reset when paused/stopped
  useEffect(() => {
    if (isPlaying) return;
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    if (beatFlashRafRef.current) cancelAnimationFrame(beatFlashRafRef.current);
    if (beatFlashRef.current) beatFlashRef.current.style.opacity = '0';
    setAnimTick(0);
    setSubliminal((prev) => ({ ...prev, visible: false }));
    previousTransientRef.current = false;
  }, [isPlaying]);

  // Live animation loop — only while playing
  useEffect(() => {
    // Styles that need a per-frame RAF tick for smooth animation
    // NOTE: 'montage' must be here so Eisenstein snap transforms are actually painted
    const ANIMATED_STYLES = new Set([
      'pure_kinetic', 'film_flow', 'analog_groove', 'hypnotic_clean',
      'ken_burns', 'fiona_voyeur', 'strobe', 'brakhage_emulsion',
      'apple_kinetic', 'narrative', 'surreal', 'jitter', 'venetian',
      'montage', 'seance_dissolve', 'magnetic_tape', 'liquid_gate',
      // Chill / ambient styles
      'ambient_drift', 'lo_fi_flicker', 'slow_dissolve', 'dreamscape',
      // Director tributes
      'deren_meshes', 'anger_scorpio', 'mekas_diary', 'marker_jetee',
      'warhol_screen', 'jarman_super8', 'debord_detourne', 'smith_flaming', 'schneemann_fuses',
      'lynch_redroom', 'lynch_eraserhead', 'mv_long_cut', 'mv_slow_burn', 'mv_flash_cut',
      'mv_cinematic_glide', 'mv_hypnotic_drift',
      'dmt_breakthrough', 'lsd_acid_melt', 'psilocybin_breath', 'ayahuasca_vision'
    ]);
    // Run 60fps animation loop for all styles during active playback so audio reactivity is always alive
    const needsAnimation = isPlaying && !isOfflineRendering;

    if (!needsAnimation) {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      return;
    }

    let lastTickMs = 0;
    const loop = (ts) => {
      // Cap React animTick reconciliation to ~30fps (33ms) to cut GPU/CPU overhead in half on 6 GB VRAM cards
      // while native <video> playback and direct-DOM beatFlashRef stay full 60fps
      if (ts - lastTickMs >= 33) {
        lastTickMs = ts;
        setAnimTick((t) => t + 1);
      }
      // Kinetic Auto-Advance Fallback:
      // Guarantees rapid cutting rhythm even during heavy recording load or quiet audio breakdowns
      const currentStyle = (selectedStyleRef.current || '').toLowerCase();
      const CHILL_STYLES = new Set([
        'ambient_drift', 'lo_fi_flicker', 'slow_dissolve', 'dreamscape',
        'deren_meshes', 'marker_jetee', 'warhol_screen', 'debord_detourne',
        'lynch_redroom', 'lynch_eraserhead', 'mv_long_cut', 'mv_slow_burn',
        'mv_cinematic_glide', 'mv_hypnotic_drift'
      ]);
      if (!CHILL_STYLES.has(currentStyle)) {
        const now = isOfflineRendering ? (currentTimeRef.current * 1000) : performance.now();
        const sinceLastAdvance = now - lastSlideAdvanceRef.current;
        const currentBpm = bpmRef.current || 120;
        const beatMs = Math.round(60000 / currentBpm);
        const maxKineticHold = Math.max(650, beatMs * 2);
        if (sinceLastAdvance >= maxKineticHold) {
          advanceSlide();
          lastSlideAdvanceRef.current = now;
        }
      }
      animFrameRef.current = requestAnimationFrame(loop);
    };
    animFrameRef.current = requestAnimationFrame(loop);
    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [isPlaying, isOfflineRendering]);

  // WebGL safety listeners on workspace canvas
  useEffect(() => {
    const canvas = webglCanvasRef.current;
    if (!canvas) return;

    let gl;
    try {
      gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    } catch {
      setWebglStatus('unsupported');
      return;
    }
    if (!gl) {
      setWebglStatus('unsupported');
      return;
    }

    const resize = () => {
      const parent = containerRef.current;
      if (!parent) return;
      canvas.width = parent.clientWidth;
      canvas.height = parent.clientHeight;
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    resize();

    const onLost = (e) => {
      e.preventDefault();
      webglLostRef.current = true;
      setWebglStatus('lost');
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };

    const onRestored = () => {
      webglLostRef.current = false;
      setWebglStatus('restored');
      resize();
      setTimeout(() => setWebglStatus('ok'), 1200);
    };

    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    const ro = new ResizeObserver(resize);
    if (containerRef.current) ro.observe(containerRef.current);

    return () => {
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      ro.disconnect();
    };
  }, []);

    const getTransform = () => {
    if (!isPlaying || !audioSignals) return 'none';

    const bass = Number(audioSignals.bass) || 0;
    const mid = Number(audioSignals.mid) || 0;
    // Smooth organic breathing sway instead of harsh white-noise jitter
    const t = Date.now() * 0.0018;
    const chaosDrift = chaosLevel > 0
      ? (Math.sin(t * 0.7) * 0.6 + Math.cos(t * 1.3) * 0.4) * (chaosLevel * 1.8)
      : 0;

    let scale = 1 + bass * 0.1 + (chaosLevel > 0 ? chaosLevel * 0.05 : 0);
    if (chromaticPunch && audioSignals?.isTransient && bass > 0.35) {
      scale *= 1.08;
    }
    let rotate = (mid - 0.5) * 1.8 + chaosDrift;
    let translateY = 0;

    if (rubeVisuals.tiltAngle) {
      rotate += rubeVisuals.tiltAngle;
    }
    if (rubeVisuals.gravityY) {
      translateY += rubeVisuals.gravityY;
    }
    if (rubeVisuals.dollyScale && rubeVisuals.dollyScale !== 1) {
      scale *= rubeVisuals.dollyScale;
    }
    if (rubeStage === 2) {
      rotate += Math.sin(Date.now() * 0.003) * 1.5;
    }
    if (rubeStage === 3) {
      rotate += Math.sin(Date.now() * 0.006) * 1.0;
    }

    const tvCollapse = rubeVisuals.tvCollapse || 0;
    const signalDrop = rubeVisuals.signalDrop || 0;

    // Signal dropout: high-freq horizontal jitter (VHS tracking error)
    let translateX = 0;
    if (signalDrop > 0) {
      const t = Date.now();
      translateX = Math.sin(t * 0.09) * signalDrop * 18 + Math.sin(t * 0.14) * signalDrop * 9;
    }

    // CRT cathode burn: compress scaleY without touching scaleX
    const scaleYFactor = tvCollapse > 0 ? Math.max(0.03, 1 - tvCollapse * 0.96) : 1;
    const hasXYSplit = tvCollapse > 0 || translateX !== 0;

    if (hasXYSplit) {
      return `scaleX(${scale.toFixed(3)}) scaleY(${(scale * scaleYFactor).toFixed(3)}) rotate(${rotate.toFixed(2)}deg) translate(${translateX.toFixed(1)}px, ${translateY.toFixed(1)}px)`;
    }
    return `scale(${scale.toFixed(3)}) rotate(${rotate.toFixed(2)}deg) translateY(${translateY.toFixed(1)}px)`;

  };


  const getAssetUrl = (index) => {
    if (!assets || assets.length === 0) return null;
    const asset = assets[index % assets.length];
    return typeof asset === 'string' ? asset : asset?.url;
  };

  const currentAssetUrl = getAssetUrl(slideIndex);

  // ── Synchro-Vox multi-sprite puppet engine ──
  // usePuppetEngine drives slot selection from Meyda audio signals.
  // When no puppet slots are assigned it returns activeUrl=null and we
  // fall through to the regular slide/asset display unchanged.
  const { activeSlot: _activeSlot, activeUrl: engineActiveUrl } = usePuppetEngine({
    puppetSlots: puppetSlots || {},
    puppetMode:  puppetMode  || '2',
    assets:      assets      || [],
    audioSignals,
    isPlaying:   isPlaying && puppetEnabled,
  });
  const puppetActiveUrl = propsPuppetActiveUrl ?? engineActiveUrl;

  // ── Synchro-Vox Display Resolution ──
  // Check if currently selected asset is one of the assigned puppet mouth sprites
  const isPuppetSlotSelected = puppetSlots && Object.values(puppetSlots).includes(assets?.[slideIndex]?.id);
  const hasPuppetAssignment = puppetSlots && Object.values(puppetSlots).some(Boolean);

  // In SWAP mode:
  //   If the user selected a puppet mouth sprite, swap to puppetActiveUrl on audio.
  //   If the user selected any other photo (character/scene), that photo stays in view!
  // In OVERLAY mode:
  //   The base image is ALWAYS currentAssetUrl (the photo the user clicked), and the mouth sprite
  //   animates on top (true Synchro-Vox character lip-sync!).
  const rawDisplayUrl = (isPlaying && puppetEnabled && hasPuppetAssignment && puppetActiveUrl && puppetDisplayMode === 'swap' && isPuppetSlotSelected)
    ? puppetActiveUrl
    : currentAssetUrl;

  // Fall back to first working image (or transparent 1px) if asset URL is missing or failed
  const firstWorkingUrl = assets?.find((a) => {
    const u = typeof a === 'string' ? a : a?.url;
    return u && !failedUrls[u] && u !== SMPTE_FALLBACK_URL;
  })?.url;
  const displayUrl = (rawDisplayUrl && !failedUrls[rawDisplayUrl] && rawDisplayUrl !== SMPTE_FALLBACK_URL)
    ? rawDisplayUrl
    : (firstWorkingUrl || TRANSPARENT_1PX);

  const renderBurroughsCutUp = () => {
    if (!assets || assets.length === 0) return null;
    const len = assets.length;
    const i0 = slideIndex % len;
    const i1 = (slideIndex + 1) % len;
    const i2 = (slideIndex + 2) % len;

    return (
      <div style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr 1fr',
        gap: '2px',
        width: '100%',
        height: '100%',
        backgroundColor: '#000',
        overflow: 'hidden',
        position: 'relative',
      }}>
        {[i0, i1, i2].map((idx, col) => {
          // Dynamic roving offsets (covering full X, Y in [0.0, 1.0] without top/bottom cropping)
          const roveX = Math.sin(currentTime * 0.45 + col * 1.8) * 12;
          const roveY = Math.cos(currentTime * 0.35 + col * 1.3) * 8;
          const transientHop = (audioSignals?.isTransient ? (Math.random() - 0.5) * 6 : 0);
          const colBaseOffset = col * 33.33;

          return (
            <div
              key={col}
              style={{
                overflow: 'hidden',
                position: 'relative',
                width: '100%',
                height: '100%',
                borderRight: col < 2 ? '1px solid rgba(6, 182, 212, 0.4)' : 'none',
              }}
            >
              <img
                src={getAssetUrl(idx) || SMPTE_FALLBACK_URL}
                alt={`Cut ${col + 1}`}
                style={{
                  width: '320%',
                  height: '115%',
                  objectFit: 'cover',
                  transform: `translateX(-${(colBaseOffset + roveX + transientHop).toFixed(2)}%) translateY(${roveY.toFixed(2)}%) scale(1.04)`,
                  filter: getImageFilter(),
                  opacity: rubeVisuals.opacityBleed,
                  transition: audioSignals?.isTransient ? 'none' : 'transform 0.08s ease-out',
                }}
              />
            </div>
          );
        })}
      </div>
    );
  };


  // ── VENETIAN BLINDS: Render separate slat divs, each with its own clip-path ──
  const renderVenetian = () => {
    const bass = Number(audioSignals?.bass) || 0;
    const mid  = Number(audioSignals?.mid)  || 0;
    const slats = 10;
    const bassScale = 1 + bass * 0.07;
    const midShift  = (mid - 0.5) * 18;
    const hueA = (currentTime * 25) % 360;
    const hueB = (hueA + 140) % 360;

    const slatEls = [];
    for (let i = 0; i < slats; i++) {
      const topPct    = (i / slats) * 100;
      const bottomPct = ((i + 1) / slats) * 100;
      const isEven = i % 2 === 0;

      slatEls.push(
        <div
          key={i}
          style={{
            position: 'absolute',
            inset: 0,
            clipPath: `polygon(0% ${topPct}%, 100% ${topPct}%, 100% ${bottomPct}%, 0% ${bottomPct}%)`,
            overflow: 'hidden',
          }}
        >
          <img
            src={displayUrl}
            alt={`slat-${i}`}
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              filter: isEven
                ? `hue-rotate(${hueA.toFixed(0)}deg) saturate(1.7) contrast(1.2)`
                : `hue-rotate(${hueB.toFixed(0)}deg) saturate(1.5) contrast(1.15)`,
              transform: isEven
                ? `translateX(${(-midShift).toFixed(1)}px) scale(${bassScale.toFixed(3)})`
                : `translateX(${midShift.toFixed(1)}px) scale(${bassScale.toFixed(3)})`,
            }}
          />
        </div>
      );
    }

    return (
      <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', backgroundColor: '#000' }}>
        {slatEls}
      </div>
    );
  };


  const renderMainImage = () => {
    // displayUrl is always non-null (SMPTE_FALLBACK_URL is the guaranteed minimum)
    const currentAsset = assets?.[slideIndex];
    const isVideo = !failedUrls[displayUrl] && (
      currentAsset?.url === displayUrl
        ? currentAsset?.mediaType === 'video'
        : assets?.find(a => a.url === displayUrl)?.mediaType === 'video'
    );
    const styleExtras   = getStyleExtras();
    const splitStyle = rubeVisuals.axisSplit
      ? {
          clipPath: rubeStage % 2 === 0
            ? 'polygon(0 0, 50% 0, 50% 100%, 0 100%)'
            : 'polygon(50% 0, 100% 0, 100% 100%, 50% 100%)',
        }
      : {};

    // Compose style-specific filter with image-level envelope/rube filter.
    // Era filter lives on the container div above — not here.
    const imgFilter = getImageFilter();
    const styleFilter = styleExtras.filter;
    const composedFilter = [styleFilter, (imgFilter !== 'none' ? imgFilter : '')].filter(Boolean).join(' ').trim() || 'none';

    const sharedStyle = {
      // Fill the full flex container — prevents the gray-bar collapse
      width: '100%',
      height: '100%',
      objectFit: 'contain',
      display: 'block',
      filter: composedFilter,
      opacity: rubeVisuals.opacityBleed,
      transition: !isPlaying ? 'none' : 'filter 0.15s ease',
      mixBlendMode: styleExtras.mixBlendMode,
      ...splitStyle,
      ...styleExtras,
    };

    // ── LIVING STILL IMAGE ENGINE: Organic Ken Burns & Audio-Reactive Motion ──
    let imageSharedStyle = sharedStyle;
    if (!isVideo) {
      const bass = Number(audioSignals?.bass) || 0;
      const isTransient = Boolean(audioSignals?.isTransient);
      const beatPulse = isTransient ? 0.05 : bass * 0.03;

      const t = currentTime;
      const scale = Number((1.08 + Math.sin(t * 0.35) * 0.06 + beatPulse).toFixed(3));
      const panX = (Math.sin(t * 0.25) * 3.5).toFixed(2);
      const panY = (Math.cos(t * 0.3) * 2.2).toFixed(2);
      const rot = (Math.sin(t * 0.8) * (0.4 + bass * 0.3)).toFixed(2);

      imageSharedStyle = {
        ...sharedStyle,
        objectFit: 'cover',
        transform: `${sharedStyle.transform || ''} translate3d(${panX}%, ${panY}%, 0) scale(${scale}) rotate(${rot}deg)`.trim(),
        transition: !isPlaying ? 'none' : 'transform 0.08s ease-out, filter 0.12s ease-out',
        filter: `${composedFilter} brightness(${1 + (isTransient ? 0.15 : 0) + bass * 0.06})`.trim(),
        willChange: 'transform, filter',
      };
    }

    return (
      <div style={{ position: 'relative', width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        {isVideo ? (
          <video
            key={displayUrl}
            src={displayUrl}
            crossOrigin="anonymous"
            playsInline
            muted
            loop
            autoPlay={isPlaying && !isOfflineRendering}
            style={sharedStyle}
            onLoadedMetadata={(e) => {
              if (isPlaying && !isOfflineRendering) {
                e.target.play().catch(() => {});
              } else if (isOfflineRendering && e.target.duration) {
                e.target.pause();
                e.target.currentTime = currentTime % e.target.duration;
              }
            }}
            onError={(e) => {
              console.warn('[CanvasWorkspace] video load error', e);
              if (displayUrl !== SMPTE_FALLBACK_URL) {
                setFailedUrls(prev => ({ ...prev, [displayUrl]: true }));
              }
            }}
          />
        ) : (
          <img
            key={displayUrl}
            src={displayUrl}
            alt="Asset Cut"
            style={imageSharedStyle}
            onError={() => {
              // Only trigger fallback if we were attempting a non-fallback URL
              if (displayUrl !== SMPTE_FALLBACK_URL) {
                setFailedUrls(prev => ({ ...prev, [displayUrl]: true }));
              }
            }}
          />
        )}

        {/* ── Synchro-Vox Mouth Overlay (Classic Clutch Cargo / Character Lip-Sync with Masking) ── */}
        {puppetEnabled && hasPuppetAssignment && puppetActiveUrl && puppetDisplayMode === 'overlay' && (() => {
          const mask = puppetMask || {
            posX: 50,
            posY: 22,
            scale: 1.0,
            width: 34,
            height: 22,
            shape: 'ellipse',
            feather: 22,
            cropZoom: 2.2,
            cropY: 62,
            showGuides: false,
          };

          const maskCss = mask.shape === 'ellipse'
            ? `radial-gradient(ellipse at 50% 50%, black ${Math.max(10, 100 - mask.feather * 2)}%, transparent 100%)`
            : mask.shape === 'circle'
              ? `radial-gradient(circle at 50% 50%, black ${Math.max(10, 100 - mask.feather * 2)}%, transparent 100%)`
              : mask.shape === 'feather_box'
                ? `linear-gradient(to right, transparent, black ${mask.feather}%, black ${100 - mask.feather}%, transparent), linear-gradient(to bottom, transparent, black ${mask.feather}%, black ${100 - mask.feather}%, transparent)`
                : 'none';

          const maskComposite = mask.shape === 'feather_box' ? 'destination-in' : undefined;
          const containerW = mask.width * (mask.scale || 1.0);
          const containerH = mask.height * (mask.scale || 1.0);

          return (
            <div
              style={{
                position: 'absolute',
                bottom: `${mask.posY}%`,
                left: `${mask.posX}%`,
                transform: 'translateX(-50%) translateY(50%)',
                width: `${containerW}%`,
                height: `${containerH}%`,
                zIndex: 6,
                pointerEvents: mask.showGuides ? 'auto' : 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {/* Masked Mouth Area with source lip zoom & feathering */}
              <div
                style={{
                  width: '100%',
                  height: '100%',
                  overflow: 'hidden',
                  position: 'relative',
                  WebkitMaskImage: maskCss !== 'none' ? maskCss : undefined,
                  maskImage: maskCss !== 'none' ? maskCss : undefined,
                  WebkitMaskComposite: maskComposite,
                  maskComposite: maskComposite,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <img
                  key={`synchro-vox-${puppetActiveUrl}`}
                  src={puppetActiveUrl}
                  alt="Synchro-Vox Lip-Sync"
                  style={{
                    position: 'absolute',
                    top: `${50 - ((mask.cropY || 62) - 50) * (mask.cropZoom || 2.2)}%`,
                    left: '50%',
                    transform: `translate(-50%, -50%) scale(${mask.cropZoom || 2.2})`,
                    maxWidth: 'none',
                    maxHeight: 'none',
                    width: '100%',
                    height: 'auto',
                    objectFit: 'contain',
                    filter: composedFilter,
                    opacity: rubeVisuals.opacityBleed,
                    pointerEvents: 'none',
                  }}
                />
              </div>

              {/* Interactive Visual Alignment Guide (when showGuides is active) */}
              {mask.showGuides && (
                <div
                  onMouseDown={handleMouthDragStart}
                  style={{
                    position: 'absolute',
                    inset: -4,
                    border: '2px dashed #00e5ff',
                    borderRadius: mask.shape === 'ellipse' || mask.shape === 'circle' ? '50%' : 4,
                    boxShadow: '0 0 10px rgba(0, 229, 255, 0.6), inset 0 0 8px rgba(0, 229, 255, 0.3)',
                    cursor: 'move',
                    pointerEvents: 'auto',
                    zIndex: 10,
                  }}
                  title="Drag to position mouth on face"
                >
                  {/* Center Reticle */}
                  <div style={{
                    position: 'absolute',
                    top: '50%',
                    left: '50%',
                    transform: 'translate(-50%, -50%)',
                    width: 14,
                    height: 14,
                    borderRadius: '50%',
                    border: '1.5px solid #ff6b00',
                    background: 'rgba(255, 107, 0, 0.4)',
                    pointerEvents: 'none',
                  }} />
                  {/* Label */}
                  <span style={{
                    position: 'absolute',
                    bottom: -18,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    background: 'rgba(0,0,0,0.85)',
                    color: '#00e5ff',
                    fontSize: 8,
                    fontWeight: 800,
                    padding: '1px 5px',
                    borderRadius: 2,
                    whiteSpace: 'nowrap',
                    fontFamily: 'monospace',
                    pointerEvents: 'none',
                  }}>
                    👄 MASK GUIDE: DRAG TO MOVE
                  </span>
                </div>
              )}
            </div>
          );
        })()}
      </div>
    );
  };

  // ── Chromatic Prism: RGB-split overlay when chromaOffset > 0 ──────────────
  // Three screen-blended copies of the image/video with R/G/B channel isolation
  // and lateral offset — produces classic chromatic aberration / prism fringe.
  const renderChromaOffset = () => {
    const currentAsset = assets?.[slideIndex];
    const isVideo = !failedUrls[displayUrl] && currentAsset?.mediaType === 'video';
    const offset = rubeVisuals.chromaOffset || 0;
    const mediaStyle = {
      position: 'absolute', inset: 0,
      width: '100%', height: '100%',
      objectFit: 'contain', display: 'block',
      mixBlendMode: 'screen',
      opacity: 0.85,
    };

    if (isVideo) {
      // Single-decoder RGB prism split via CSS drop-shadow (avoids 3x simultaneous hardware video decoders on 6 GB VRAM)
      return (
        <div style={{ position: 'relative', width: '100%', height: '100%' }}>
          <video
            src={displayUrl}
            muted loop autoPlay={isPlaying && !isOfflineRendering} playsInline preload="metadata"
            style={{
              ...mediaStyle,
              mixBlendMode: 'normal',
              opacity: 1,
              filter: `contrast(1.2) saturate(1.5) drop-shadow(-${offset}px 0 0 rgba(255,0,64,0.65)) drop-shadow(${offset}px 0 0 rgba(0,229,255,0.65))`,
            }}
          />
        </div>
      );
    }

    return (
      <div style={{ position: 'relative', width: '100%', height: '100%' }}>
        {/* Red channel — shift left */}
        <img src={displayUrl} alt="" style={{
          ...mediaStyle,
          filter: 'saturate(8) hue-rotate(0deg) contrast(1.8) brightness(0.9)',
          transform: `translateX(-${offset}px)`,
        }} />
        {/* Green channel — center (primary) */}
        <img src={displayUrl} alt="Asset Cut" style={{
          ...mediaStyle,
          filter: 'saturate(4) hue-rotate(120deg) contrast(1.4) brightness(0.85)',
          transform: 'none',
        }} />
        {/* Blue channel — shift right */}
        <img src={displayUrl} alt="" style={{
          ...mediaStyle,
          filter: 'saturate(8) hue-rotate(240deg) contrast(1.8) brightness(0.9)',
          transform: `translateX(${offset}px)`,
        }} />
      </div>
    );
  };


  const renderTimelineComposite = () => {
    const active = getActiveClipsAtTime(videoClips, currentTime);
    // Gap in the edit: black while playing (a real edit has gaps), selected media when paused
    if (active.length === 0) return isPlaying ? null : renderMainImage();

    return (
      <div style={{ position: 'relative', width: '100%', height: '100%' }}>
        {active.map(({ clip, opacity }) => {
          const asset = assets.find((a) => a.id === clip.assetId || (clip.assetUrl && a.url === clip.assetUrl)) || {
            id: clip.assetId,
            name: clip.assetName || clip.id,
            url: clip.assetUrl || clip.url,
            mediaType: clip.mediaType || (clip.assetUrl?.match(/\.(mp4|webm|mov)$/i) ? 'video' : 'image'),
          };
          const resolvedUrl = asset?.url || clip.assetUrl || clip.url;
          if (!resolvedUrl) return null;
          const styleExtras = getStyleExtras();
          const isVideo = (asset?.mediaType === 'video') || (clip.mediaType === 'video') || Boolean(resolvedUrl.match(/\.(mp4|webm|mov)$/i));
          const clipUrl = failedUrls[resolvedUrl] ? SMPTE_FALLBACK_URL : resolvedUrl;
          const imgFilter = getImageFilter();
          const composedClipFilter = [styleExtras.filter, imgFilter !== 'none' ? imgFilter : ''].filter(Boolean).join(' ').trim() || 'none';

          const sharedStyle = {
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            display: 'block',
            filter: composedClipFilter,
            opacity: opacity * rubeVisuals.opacityBleed,
            transition: 'opacity 0.05s linear',
            pointerEvents: 'none',
            mixBlendMode: styleExtras.mixBlendMode,
            ...styleExtras,
          };

          return (
            <TimelineClipMedia
              key={clip.id}
              url={clipUrl}
              name={asset.name || clip.assetName || clip.id}
              clip={clip}
              localTime={currentTime - clip.startTime}
              isPlaying={isPlaying}
              isVideo={isVideo}
              isOfflineRendering={isOfflineRendering}
              mediaStyle={sharedStyle}
              audioSignals={audioSignals}
              onError={() => {
                console.warn('[Timeline] clip load error', clip.id);
                if (clipUrl !== SMPTE_FALLBACK_URL) {
                  setFailedUrls(prev => ({ ...prev, [clipUrl]: true }));
                }
              }}
            />
          );
        })}
      </div>
    );
  };

  // Timeline composite is active whenever the "Timeline Edit" style is selected and clips exist —
  // playing OR paused — so scrubbing and every timeline edit previews live in the viewport.
  // Any other style shows the active Media Bin selection / montage / synchro-vox directly.
  const useTimelineView = selectedStyle === 'timeline' && videoClips.length > 0;

  // Active media renderer based on editing style
  const renderActiveMediaContent = () => {
    if (selectedStyle === 'third_mind') return renderBurroughsCutUp();
    if (selectedStyle === 'venetian') return renderVenetian();
    if (rubeVisuals.chromaOffset > 0) return renderChromaOffset();
    if (useTimelineView) return renderTimelineComposite();
    return renderMainImage();
  };

  // Kaleidoscope mandala wrapper (MilkDrop style radial mirror)
  const renderWithKaleidoscope = (child) => {
    if (kaleidoscopeMode === 'none') return child;
    const rot = (currentTime * 10 + (Number(audioSignals?.treble) || 0) * 16) % 360;
    const bassZoom = 1.04 + (Number(audioSignals?.bass) || 0) * 0.12;

    return (
      <div style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}>
        {/* 4-way mirrored quadrant mandala */}
        <div style={{
          position: 'absolute',
          top: '-50%',
          left: '-50%',
          width: '200%',
          height: '200%',
          transform: `rotate(${rot.toFixed(1)}deg) scale(${bassZoom.toFixed(3)})`,
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gridTemplateRows: '1fr 1fr',
          transformOrigin: 'center center',
          pointerEvents: 'none',
        }}>
          <div style={{ overflow: 'hidden', position: 'relative' }}>{child}</div>
          <div style={{ overflow: 'hidden', position: 'relative', transform: 'scaleX(-1)' }}>{child}</div>
          <div style={{ overflow: 'hidden', position: 'relative', transform: 'scaleY(-1)' }}>{child}</div>
          <div style={{ overflow: 'hidden', position: 'relative', transform: 'scale(-1, -1)' }}>{child}</div>
        </div>

        {/* 8-way: add diagonal cross layer */}
        {kaleidoscopeMode === '8way' && (
          <div style={{
            position: 'absolute',
            top: '-50%',
            left: '-50%',
            width: '200%',
            height: '200%',
            transform: `rotate(${(rot + 45).toFixed(1)}deg) scale(${bassZoom.toFixed(3)})`,
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gridTemplateRows: '1fr 1fr',
            transformOrigin: 'center center',
            mixBlendMode: 'difference',
            opacity: 0.65,
            pointerEvents: 'none',
          }}>
            <div style={{ overflow: 'hidden', position: 'relative' }}>{child}</div>
            <div style={{ overflow: 'hidden', position: 'relative', transform: 'scaleX(-1)' }}>{child}</div>
            <div style={{ overflow: 'hidden', position: 'relative', transform: 'scaleY(-1)' }}>{child}</div>
            <div style={{ overflow: 'hidden', position: 'relative', transform: 'scale(-1, -1)' }}>{child}</div>
          </div>
        )}
      </div>
    );
  };

  // Only display lyrics during active playback
  const activeLyric = isPlaying && lyricSegments.find(
    (seg) => currentTime >= seg.start && currentTime <= (seg.end || seg.start + 4)
  );

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        // Solid matte black — no cosmic bleed ever enters the video viewport
        backgroundColor: '#000000',
      }}
    >

      {/* Primary visualizer canvas */}
      <canvas
        ref={webglCanvasRef}
        id="kinetochop-visualizer-canvas"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 1,
          opacity: 0,
        }}
      />

      {webglStatus === 'lost' && (
        <div style={{
          position: 'absolute',
          top: 8,
          left: 8,
          zIndex: 20,
          background: 'rgba(220,38,38,0.85)',
          color: '#fff',
          fontSize: '10px',
          fontFamily: 'monospace',
          padding: '4px 8px',
          borderRadius: 4,
        }}>
          WebGL context lost — recovering…
        </div>
      )}

      {subliminal.visible && (
        <div style={{
          position: 'absolute',
          top: subliminal.top,
          left: subliminal.left,
          transform: `translate(-50%, -50%) scale(${subliminal.scale}) rotate(${subliminal.rotation}deg)`,
          color: 'rgba(255, 255, 255, 0.9)',
          fontFamily: 'monospace',
          fontWeight: 'bold',
          fontSize: '1.4rem',
          letterSpacing: '3px',
          textShadow: '0 0 10px rgba(249,115,22,0.8), 0 0 20px rgba(0,0,0,0.9)',
          pointerEvents: 'none',
          zIndex: 10,
        }}>
          {subliminal.text}
        </div>
      )}

      {/* Main media — strict flex centering with GlitchLayer */}
      <GlitchLayer
        audioSignals={audioSignals}
        isPlaying={isPlaying}
        intensity={chaosLevel > 0 ? chaosLevel : 0.15}
        glitchEnabled={
          // Rube chain has its own visual effects — don't layer glitch on top
          selectedRube === 'none' &&
          (selectedStyle === 'third_mind' || chaosLevel > 0.05)
        }
        chaosLevel={chaosLevel}
      >
          {/* Era filter wrapper — separate from transform div to avoid Firefox
              compositor bug where filter+transform on the same element inside
              an overflow:hidden parent causes children to not paint */}
          <div style={{
            position: 'relative',
            zIndex: 5,
            width: '100%',
            height: '100%',
            filter: getEraFilter(),
            transition: 'filter 1.2s ease',
          }}>
            <div style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transform: getTransform(),
              transition: !isPlaying ? 'none' : 'transform 0.12s ease-out',
              filter: liquidWarpEnabled ? 'url(#liquid-warp-filter)' : undefined,
            }}>
              {renderWithKaleidoscope(renderActiveMediaContent())}
            </div>
          </div>
      </GlitchLayer>

      {/* ── MILKDROP SVG LIQUID OIL-WARP FILTER ── */}
      <svg
        style={{
          position: 'absolute',
          width: 0,
          height: 0,
          pointerEvents: 'none',
        }}
        aria-hidden="true"
      >
        <defs>
          <filter id="liquid-warp-filter" x="-20%" y="-20%" width="140%" height="140%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency={`${(0.012 + (Number(audioSignals?.mid) || 0) * 0.018).toFixed(4)} ${(0.018 + (Number(audioSignals?.treble) || 0) * 0.022).toFixed(4)}`}
              numOctaves="2"
              result="noise"
              seed={Math.floor(currentTime * 3) % 100}
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="noise"
              scale={liquidWarpEnabled ? ((Number(audioSignals?.bass) || 0) * 55 * liquidWarpIntensity + (audioSignals?.isTransient ? 38 * liquidWarpIntensity : 5 * liquidWarpIntensity)) : 0}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>
      </svg>

      {/* ── MILKDROP PHOSPHOR GHOST TRAILS OVERLAY ── */}
      {phosphorTrails && displayUrl && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 6,
            mixBlendMode: 'screen',
            opacity: audioSignals?.isTransient ? 0.8 : 0.42,
            transform: `scale(${1.03 + (Number(audioSignals?.bass) || 0) * 0.04}) rotate(${(Math.sin(currentTime * 1.8) * 1.5).toFixed(1)}deg)`,
            filter: `hue-rotate(${((currentTime * 35) % 360).toFixed(0)}deg) saturate(2.2) contrast(1.25)`,
            transition: audioSignals?.isTransient ? 'none' : 'opacity 0.25s ease-out, transform 0.2s ease-out',
          }}
        >
          <img
            src={displayUrl}
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
          />
        </div>
      )}

      {/* ── MILKDROP CHROMATIC BASS PUNCH OVERLAY ── */}
      {chromaticPunch && audioSignals?.isTransient && displayUrl && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 7,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            filter: 'drop-shadow(-8px 0 0 rgba(255, 20, 60, 0.75)) drop-shadow(8px 0 0 rgba(0, 230, 255, 0.75))',
            transform: 'scale(1.04)',
            transition: 'none',
          }}
        >
          <img
            src={displayUrl}
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'contain', opacity: 0.55, mixBlendMode: 'screen' }}
          />
        </div>
      )}

      {/* ── MILKDROP FRACTAL SPIRAL OVERLAY ── */}
      {fractalMode === 'spiral' && (
        <div
          style={{
            position: 'absolute',
            top: '-50%',
            left: '-50%',
            width: '200%',
            height: '200%',
            pointerEvents: 'none',
            zIndex: 6,
            background: `repeating-conic-gradient(from ${(currentTime * 24 + (Number(audioSignals?.treble) || 0) * 36).toFixed(1)}deg at 50% 50%, rgba(217, 70, 239, 0.22) 0deg 12deg, transparent 12deg 24deg, rgba(6, 182, 212, 0.22) 24deg 36deg, transparent 36deg 48deg)`,
            mixBlendMode: 'screen',
            transform: `scale(${(1.0 + (Number(audioSignals?.bass) || 0) * 0.22).toFixed(3)})`,
            filter: 'blur(1px)',
            transition: 'transform 0.08s ease-out',
          }}
        />
      )}

      {/* ── MILKDROP FRACTAL TUNNEL OVERLAY ── */}
      {fractalMode === 'tunnel' && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 6,
            background: `repeating-radial-gradient(circle at 50% 50%, transparent 0px, transparent 16px, rgba(168, 85, 247, 0.24) 17px, rgba(6, 182, 212, 0.24) 28px, transparent 32px)`,
            backgroundSize: `${(60 + (Number(audioSignals?.bass) || 0) * 45 + (currentTime * 45) % 60).toFixed(0)}px ${(60 + (Number(audioSignals?.bass) || 0) * 45 + (currentTime * 45) % 60).toFixed(0)}px`,
            backgroundPosition: 'center center',
            mixBlendMode: 'screen',
            filter: 'contrast(1.3) brightness(1.2)',
          }}
        />
      )}

      {/* ── ALIEN SCANLINE BEAM / XENOTROPE TRACTOR OVERLAY ── */}
      {alienBeam && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: '28%',
            right: '28%',
            pointerEvents: 'none',
            zIndex: 6,
            background: `linear-gradient(180deg, rgba(34, 197, 94, 0.4) 0%, rgba(6, 182, 212, 0.28) 50%, rgba(34, 197, 94, 0.45) 100%), repeating-linear-gradient(0deg, transparent 0px, transparent 3px, rgba(0, 255, 128, 0.28) 3px, rgba(0, 255, 128, 0.28) 5px)`,
            mixBlendMode: 'screen',
            opacity: audioSignals?.isTransient ? 0.95 : (0.45 + (Number(audioSignals?.mid) || 0) * 0.4),
            filter: 'blur(1.5px) drop-shadow(0 0 24px #22c55e)',
            transform: `scaleX(${(1.0 + (Number(audioSignals?.bass) || 0) * 0.28 + (audioSignals?.isTransient ? 0.22 : 0)).toFixed(3)})`,
            transition: audioSignals?.isTransient ? 'none' : 'opacity 0.2s ease-out, transform 0.15s ease-out',
          }}
        />
      )}

      {/* ── SCI-FI WARP DRIVE HYPERSPACE STREAK OVERLAY ── */}
      {warpDrive && (
        <div
          style={{
            position: 'absolute',
            top: '-25%',
            left: '-25%',
            width: '150%',
            height: '150%',
            pointerEvents: 'none',
            zIndex: 6,
            background: `repeating-conic-gradient(from ${(currentTime * 5).toFixed(1)}deg at 50% 50%, rgba(255, 255, 255, 0.3) 0deg 2deg, transparent 2deg 10deg, rgba(0, 229, 255, 0.35) 10deg 12deg, transparent 12deg 20deg)`,
            mixBlendMode: 'screen',
            opacity: audioSignals?.isTransient ? 0.92 : (0.28 + (Number(audioSignals?.bass) || 0) * 0.45),
            transform: `scale(${(1.0 + (Number(audioSignals?.bass) || 0) * 0.35 + (audioSignals?.isTransient ? 0.3 : 0)).toFixed(3)})`,
            filter: 'blur(0.5px) drop-shadow(0 0 14px #00e5ff)',
            transition: audioSignals?.isTransient ? 'none' : 'opacity 0.16s ease-out, transform 0.14s ease-out',
          }}
        />
      )}

      {/* ── PSYCHONAUT: DMT HYPERSPACE SACRED GEOMETRY OVERLAY ── */}
      {selectedStyle === 'dmt_breakthrough' && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 6,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            mixBlendMode: 'screen',
            opacity: audioSignals?.isTransient ? 0.95 : (0.45 + (Number(audioSignals?.bass) || 0) * 0.4),
            transform: `scale(${(1.0 + (Number(audioSignals?.bass) || 0) * 0.28 + (audioSignals?.isTransient ? 0.25 : 0)).toFixed(3)}) rotate(${((currentTime * 32) + (Number(audioSignals?.treble) || 0) * 45).toFixed(1)}deg)`,
            transition: audioSignals?.isTransient ? 'none' : 'transform 0.1s ease-out, opacity 0.12s ease-out',
          }}
        >
          <svg viewBox="0 0 400 400" style={{ width: '85%', height: '85%', filter: 'drop-shadow(0 0 16px #f43f5e) drop-shadow(0 0 30px #a855f7)' }}>
            <circle cx="200" cy="200" r="180" fill="none" stroke="#f43f5e" strokeWidth="1.5" strokeDasharray="4 8" opacity="0.7" />
            <circle cx="200" cy="200" r="140" fill="none" stroke="#fbbf24" strokeWidth="1.5" opacity="0.8" />
            <circle cx="200" cy="200" r="95" fill="none" stroke="#a855f7" strokeWidth="2" strokeDasharray="12 4" />
            <circle cx="200" cy="200" r="50" fill="none" stroke="#00e5ff" strokeWidth="1.8" />
            {/* Hexagram & Metatron tessellation vectors */}
            <polygon points="200,60 321,270 79,270" fill="none" stroke="#f43f5e" strokeWidth="1.5" opacity="0.85" />
            <polygon points="200,340 321,130 79,130" fill="none" stroke="#38bdf8" strokeWidth="1.5" opacity="0.85" />
            <polygon points="200,80 304,140 304,260 200,320 96,260 96,140" fill="none" stroke="#fbbf24" strokeWidth="1.2" opacity="0.75" />
            <line x1="200" y1="20" x2="200" y2="380" stroke="#a855f7" strokeWidth="0.8" opacity="0.5" />
            <line x1="20" y1="200" x2="380" y2="200" stroke="#a855f7" strokeWidth="0.8" opacity="0.5" />
          </svg>
        </div>
      )}

      {/* ── PSYCHONAUT: LSD ACID PRISMATIC WAVE OVERLAY ── */}
      {selectedStyle === 'lsd_acid_melt' && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 6,
            background: `radial-gradient(ellipse at ${(50 + Math.sin(currentTime * 1.5) * 20).toFixed(1)}% ${(50 + Math.cos(currentTime * 1.2) * 20).toFixed(1)}%, rgba(244, 63, 94, 0.22) 0%, rgba(168, 85, 247, 0.25) 35%, rgba(6, 182, 212, 0.2) 70%, transparent 100%)`,
            mixBlendMode: 'screen',
            opacity: 0.75 + (Number(audioSignals?.mid) || 0) * 0.25,
            filter: 'blur(2px)',
          }}
        />
      )}

      {/* ── PSYCHONAUT: AYAHUASCA SHAMANIC EMERALD/GOLD VISION OVERLAY ── */}
      {selectedStyle === 'ayahuasca_vision' && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 6,
            background: `repeating-conic-gradient(from ${(currentTime * 8).toFixed(1)}deg at 50% 50%, rgba(234, 179, 8, 0.18) 0deg 15deg, transparent 15deg 30deg, rgba(16, 185, 129, 0.22) 30deg 45deg, transparent 45deg 60deg)`,
            mixBlendMode: 'screen',
            opacity: audioSignals?.isTransient ? 0.9 : 0.55,
            filter: 'blur(1px) drop-shadow(0 0 18px #eab308)',
          }}
        />
      )}

      {/* WebM Alpha Loop / Celluloid Overlay Layer */}
      {overlayTexture?.image && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            zIndex: 7,
            pointerEvents: 'none',
            mixBlendMode: 'screen',
            opacity: overlayOpacity,
          }}
        >
          {overlayTexture.image instanceof HTMLVideoElement ? (
            <video
              ref={(el) => {
                if (el && el.src !== overlayTexture.image.src) {
                  el.src = overlayTexture.image.src;
                  el.loop = true;
                  el.muted = true;
                  el.playsInline = true;
                  if (isPlaying) el.play().catch(() => {});
                }
              }}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : overlayTexture.image instanceof HTMLCanvasElement ? (
            <canvas
              ref={(el) => {
                if (el && overlayTexture.image) {
                  const ctx = el.getContext('2d');
                  el.width = overlayTexture.image.width;
                  el.height = overlayTexture.image.height;
                  ctx.drawImage(overlayTexture.image, 0, 0);
                }
              }}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : null}
        </div>
      )}

      {/* CSS Automation Lane Vignette Depth Layer */}
      {cssEffectStyle?.boxShadow && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            zIndex: 8,
            pointerEvents: 'none',
            boxShadow: cssEffectStyle.boxShadow,
            borderRadius: 'inherit',
          }}
        />
      )}

      {/* Axis split companion layer (stage 4) */}


      {rubeVisuals.axisSplit && displayUrl && selectedStyle !== 'third_mind' && (
        <div style={{
          position: 'absolute',
          zIndex: 6,
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
          mixBlendMode: 'screen',
          opacity: 0.7,
        }}>
          <img
            src={displayUrl}
            alt=""
            style={{
              maxHeight: '100%',
              maxWidth: '100%',
              objectFit: 'contain',
              clipPath: 'polygon(50% 0, 100% 0, 100% 100%, 50% 100%)',
              filter: `hue-rotate(90deg) saturate(1.4)`,
              transform: `translateY(${Math.sin(Date.now() * 0.008) * 8}px)`,
            }}
          />
        </div>
      )}

      {/* Time-synced lyrics overlay */}
      {activeLyric && (() => {
        // Font map — system fonts + Google Fonts (all loaded in index.html)
        const LYRIC_FONTS = {
          // ── Google Fonts — stylized ──
          space_mono:      "'Space Mono', monospace",
          major_mono:      "'Space Mono', monospace",
          vt323:           "'VT323', monospace",              // retro CRT terminal
          orbitron:        "'Orbitron', sans-serif",          // sci-fi geometric
          press_start:     "'Press Start 2P', monospace",     // 8-bit pixel
          special_elite:   "'Special Elite', monospace",      // distressed typewriter
          permanent_marker:"'Permanent Marker', cursive",     // handwritten marker
          bebas_neue:      "'Bebas Neue', sans-serif",        // condensed headline
          black_ops:       "'Black Ops One', sans-serif",     // military stencil
          russo_one:       "'Russo One', sans-serif",         // tech bold
          syncopate:       "'Syncopate', sans-serif",         // geometric condensed
          cinzel:          "'Cinzel', serif",                 // classical arcane serif
          righteous:       "'Righteous', cursive",            // retro rounded display
          // ── System fallbacks ──
          courier:         "'Courier New', Courier, monospace",
          impact:          "Impact, 'Arial Narrow', sans-serif",
          georgia:         "Georgia, 'Times New Roman', serif",
          palatino:        "'Palatino Linotype', Palatino, serif",
          garamond:        "Garamond, 'Times New Roman', serif",
          futura:          "'Century Gothic', Futura, sans-serif",
          arial:           "Arial, Helvetica, sans-serif",
          verdana:         "Verdana, Geneva, sans-serif",
        };
        const fontFamily = LYRIC_FONTS[lyricFont] || LYRIC_FONTS.space_mono;

        // ── Beat-Reactive Audio Signal Modulators ──
        const bassVal = Number(audioSignals?.bass) || 0;
        const trebleVal = Number(audioSignals?.treble) || 0;
        const rmsVal = Number(audioSignals?.rms) || 0;
        const isTransient = Boolean(audioSignals?.isTransient);
        const beatPhase = (currentTime * (bpm / 60)) % 1;

        let animTransform = lyricAlign === 'center' ? 'translateX(-50%)' : 'none';
        let animTextShadow = '0 0 12px rgba(6,182,212,0.9), 0 2px 8px rgba(0,0,0,0.95)';
        let animFilter = 'none';
        let animTransition = isTransient ? 'none' : 'transform 0.12s ease-out, filter 0.15s ease-out';

        if (lyricAnim === 'pulse_slam') {
          // Punchy beat bounce with exponential decay and bass-reactive neon glow
          const beatPulse = Math.exp(-beatPhase * 5) * (0.08 + bassVal * 0.22);
          const slamScale = 1.0 + beatPulse + (isTransient ? 0.05 : 0);
          animTransform = `${lyricAlign === 'center' ? 'translateX(-50%)' : ''} scale(${slamScale.toFixed(3)})`;
          const glowCyan = (14 + beatPulse * 40 + bassVal * 20).toFixed(0);
          const glowOrange = (10 + beatPulse * 30 + bassVal * 15).toFixed(0);
          animTextShadow = `0 0 ${glowCyan}px rgba(6,182,212,0.9), 0 0 ${glowOrange}px rgba(255,107,0,0.6), 0 2px 8px rgba(0,0,0,0.95)`;
        } else if (lyricAnim === 'karaoke_glow') {
          // Glowing neon sweep in sync with the beat phase
          animTransform = `${lyricAlign === 'center' ? 'translateX(-50%)' : ''} scale(${(1.0 + bassVal * 0.08).toFixed(3)})`;
          animTextShadow = `0 0 18px rgba(244, 63, 94, 0.9), 0 0 35px rgba(168, 85, 247, 0.8), 0 2px 8px #000`;
          animFilter = `drop-shadow(0 0 ${(8 + Math.sin(beatPhase * Math.PI) * 14).toFixed(0)}px rgba(236, 72, 153, 0.9))`;
        } else if (lyricAnim === 'glitch_pop') {
          // RGB split glitch jitter on snare rolls & kicks
          const jitterX = isTransient ? (Math.random() - 0.5) * 14 : 0;
          const jitterRot = isTransient ? (Math.random() - 0.5) * 4 : 0;
          animTransform = `${lyricAlign === 'center' ? 'translateX(-50%)' : ''} translate(${jitterX.toFixed(1)}px, 0) rotate(${jitterRot.toFixed(1)}deg) scale(${(1.0 + (isTransient ? 0.14 : 0)).toFixed(3)})`;
          animTextShadow = isTransient
            ? '-4px 0 rgba(255, 0, 85, 0.95), 4px 0 rgba(0, 240, 255, 0.95), 0 0 16px #fff'
            : '0 0 10px rgba(0, 240, 255, 0.7), 0 2px 6px #000';
        } else if (lyricAnim === 'floating_drift') {
          // Hypnotic drifting wave & RMS breathing glow
          const driftY = Math.sin(currentTime * 2.5) * 8 + bassVal * 4;
          const driftRot = Math.cos(currentTime * 1.8) * 1.8;
          animTransform = `${lyricAlign === 'center' ? 'translateX(-50%)' : ''} translateY(${driftY.toFixed(1)}px) rotate(${driftRot.toFixed(2)}deg) scale(${(1.02 + rmsVal * 0.15).toFixed(3)})`;
          animTextShadow = `0 0 ${(14 + rmsVal * 30).toFixed(0)}px rgba(168, 85, 247, 0.9), 0 0 30px rgba(6, 182, 212, 0.7), 0 2px 8px #000`;
        }

        return (
          <div style={{
            position: 'absolute',
            bottom: '12%',
            left: lyricAlign === 'left' ? '8%' : lyricAlign === 'right' ? 'auto' : '50%',
            right: lyricAlign === 'right' ? '8%' : 'auto',
            transform: animTransform,
            transition: animTransition,
            filter: animFilter,
            zIndex: 12,
            color: '#fff',
            fontFamily,
            fontSize: `${lyricSize}rem`,
            letterSpacing: (lyricFont === 'space_mono' || lyricFont === 'major_mono') ? '2px' : (lyricFont === 'cinzel' || lyricFont === 'syncopate' ? '3px' : (lyricFont === 'bebas_neue' ? '1.5px' : '0.5px')),
            textAlign: lyricAlign,
            textShadow: animTextShadow,
            maxWidth: '85%',
            pointerEvents: activeLyric.text?.includes('http') ? 'auto' : 'none',
            lineHeight: 1.4,
          }}>
            {activeLyric.text?.includes('http') ? (
              <a
                href={activeLyric.text.match(/https?:\/\/[^\s]+/)?.[0] || activeLyric.text}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  color: 'var(--accent-orange, #ff6b00)',
                  textDecoration: 'underline',
                  textUnderlineOffset: '4px',
                  pointerEvents: 'auto',
                  cursor: 'pointer',
                  textShadow: '0 0 16px rgba(255,107,0,0.85), 0 2px 8px rgba(0,0,0,0.95)',
                }}
              >
                {activeLyric.text}
              </a>
            ) : (
              activeLyric.text
            )}
          </div>
        );
      })()}


      {/* Film Burn overlay — warm amber celluloid flare when filmBurn > 0 */}
      {rubeVisuals.filmBurn > 0 && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: '#ff6600',
            opacity: Math.min(0.85, rubeVisuals.filmBurn * 0.8),
            pointerEvents: 'none',
            zIndex: 24,
            mixBlendMode: 'screen',
            transition: 'opacity 0.15s ease-out',
          }}
        />
      )}

      {/* Beat flash overlay — full-viewport white strobe punch on every transient */}
      <div
        ref={beatFlashRef}
        style={{
          position: 'absolute',
          inset: 0,
          backgroundColor: '#ffffff',
          opacity: 0,
          pointerEvents: 'none',
          zIndex: 25,
          mixBlendMode: 'screen',
        }}
      />
    </div>
  );
}

