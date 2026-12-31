import { useState, useEffect, useRef, useCallback, useMemo, memo } from "react";
import { Play, Pause, SkipForward, SkipBack, Search, Home, Library, Settings, FolderOpen, ChevronDown, ChevronLeft, ChevronRight, Maximize2, ListMusic, Heart, LayoutGrid, List, Volume2, VolumeX, Volume, Download, MonitorPlay, Sparkles, X, Music, Radio, Disc, Zap, Flame, Compass, Shuffle, Repeat, Repeat1, Crown, Check, History, Wand2, Bell, Plus, Globe, Tv, HardDrive, Shield, User, Mic, LogIn, LogOut, ShieldCheck, ArrowLeft, Trash2, Edit3, AlertTriangle, ExternalLink, CheckCircle2, Moon, Clock, Sliders, RotateCcw } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useAudioPlayer, useLibrary, fetchAlbumArt, fetchArtistImage, fetchLyrics, LyricsData, useAggregatorSearch, AggregatedTrack, useLikedLibrary, useEqualizer, EQ_PRESETS, useDominantColor } from "./hooks";
// Used for interacting with system dialogs in Tauri
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize, LogicalPosition } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import logoImg from "./assets/logo.png";

// Hook for mouse-drag horizontal scrolling on non-touch devices
function useDragScroll() {
  const ref = useRef<HTMLDivElement>(null);
  const state = useRef({ isDown: false, startX: 0, scrollLeft: 0 });

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    const el = ref.current;
    if (!el) return;
    state.current = { isDown: true, startX: e.pageX - el.offsetLeft, scrollLeft: el.scrollLeft };
    el.style.cursor = 'grabbing';
    el.style.userSelect = 'none';
  }, []);

  const onMouseUp = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    state.current.isDown = false;
    el.style.cursor = 'grab';
    el.style.userSelect = '';
  }, []);

  const onMouseMove = useCallback((e: React.MouseEvent) => {
    if (!state.current.isDown || !ref.current) return;
    e.preventDefault();
    const x = e.pageX - ref.current.offsetLeft;
    ref.current.scrollLeft = state.current.scrollLeft - (x - state.current.startX);
  }, []);

  const onMouseLeave = useCallback(() => {
    if (!ref.current) return;
    state.current.isDown = false;
    ref.current.style.cursor = 'grab';
    ref.current.style.userSelect = '';
  }, []);

  return { ref, onMouseDown, onMouseUp, onMouseMove, onMouseLeave };
}

// Provide a stable time formatter outside of renders
const formatTime = (ms: number) => {
  const totalSeconds = Math.floor(ms / 1000);
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
};

const stripExtension = (title: string) => {
  return title.replace(/\.(mp3|flac|wav|m4a|ogg)$/i, '');
};

interface ProgressBarProps {
  positionMs: number;
  durationMs: number | undefined;
  onSeek: (targetMs: number) => void;
}

function seekSliderProps(
  positionMs: number,
  durationMs: number,
  onSeek: ProgressBarProps["onSeek"],
): React.HTMLAttributes<HTMLDivElement> {
  const end = Math.floor(durationMs);
  const enabled = end > 0;
  const position = Math.max(0, Math.min(Math.floor(positionMs), end));
  return {
    role: "slider",
    tabIndex: enabled ? 0 : -1,
    "aria-label": "Seek track",
    "aria-disabled": !enabled,
    "aria-valuemin": 0,
    "aria-valuemax": end,
    "aria-valuenow": position,
    "aria-valuetext": enabled ? `${formatTime(position)} of ${formatTime(durationMs)}` : "Duration unknown",
    onClick(e) {
      if (!enabled) return;
      const { left, width } = e.currentTarget.getBoundingClientRect();
      if (width <= 0) return;
      const fraction = Math.max(0, Math.min(1, (e.clientX - left) / width));
      onSeek(Math.floor(fraction * durationMs));
    },
    onKeyDown(e) {
      if (!enabled || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const stepMs = 5000;
      let targetMs: number;
      switch (e.key) {
        case "ArrowLeft":
        case "ArrowDown":
          targetMs = Math.max(0, position - stepMs);
          break;
        case "ArrowRight":
        case "ArrowUp":
          targetMs = Math.min(end, position + stepMs);
          break;
        case "Home":
          targetMs = 0;
          break;
        case "End":
          targetMs = end;
          break;
        default:
          return;
      }
      e.preventDefault();
      onSeek(targetMs);
    },
  };
}

const ProgressBar = memo(({ positionMs, durationMs, onSeek }: ProgressBarProps) => {
  const targetDuration = (durationMs && durationMs > 0) ? durationMs : 0;
  // Cap playing percentage at 99% so bar never shows completed until track actually ends
  const percentage = targetDuration > 0 ? Math.min(0.99, Math.max(0, positionMs / targetDuration)) : 0;
  return (
    <div className="w-full flex items-center gap-3">
      <span className="text-xs text-zinc-400 font-medium tabular-nums">
        {formatTime(positionMs)}
      </span>
      <div
        className="h-2 flex-1 bg-zinc-800/80 border border-white/10 rounded-full overflow-hidden shrink-0 group cursor-pointer relative shadow-inner"
        {...seekSliderProps(positionMs, targetDuration, onSeek)}
      >
        <div
          className="absolute inset-y-0 left-0 bg-gradient-to-r w-full origin-left from-zinc-200 via-white to-zinc-300 shadow-[0_0_15px_rgba(255,255,255,0.6)] transition-transform duration-300 ease-linear"
          style={{ transform: `scaleX(${percentage})` }}
        />
      </div>
      <span className="text-xs text-zinc-400 font-medium tabular-nums">
        {targetDuration > 0 ? formatTime(targetDuration) : "-:--"}
      </span>
    </div>
  );
});

const ExpandedProgressBar = memo(({ positionMs, durationMs, onSeek }: ProgressBarProps) => {
  const targetDuration = (durationMs && durationMs > 0) ? durationMs : 0;
  const percentage = targetDuration > 0 ? Math.min(0.99, Math.max(0, positionMs / targetDuration)) : 0;
  return (
    <div className="w-full flex items-center gap-3">
      <span className="text-xs text-white font-sans tabular-nums">{formatTime(positionMs)}</span>
      <div
        className="h-2.5 flex-1 bg-zinc-800/80 border border-white/10 rounded-full overflow-hidden shrink-0 group relative shadow-inner cursor-pointer"
        {...seekSliderProps(positionMs, targetDuration, onSeek)}
      >
        <div className="absolute inset-y-0 left-0 bg-gradient-to-r w-full origin-left from-zinc-200 via-white to-zinc-300 shadow-[0_0_20px_rgba(255,255,255,0.8)] transition-transform duration-300 ease-linear" style={{ transform: `scaleX(${percentage})` }} />
      </div>
      <span className="text-xs text-zinc-300 font-sans tabular-nums">{targetDuration > 0 ? formatTime(targetDuration) : "-:--"}</span>
    </div>
  );
});

const LyricsDisplay = memo(({ parsedLyrics, activeLyricIndex, hasPlainLyrics, plainLyricsText, lyricsOffsetMs, onOffsetChange, onUploadLyrics, onSeekLine }: { parsedLyrics: { timeMs: number, text: string }[], activeLyricIndex: number, hasPlainLyrics: boolean, plainLyricsText?: string, lyricsOffsetMs: number, onOffsetChange: (offset: number) => void, onUploadLyrics?: () => void, onSeekLine?: (timeMs: number) => void }) => {

  // Smoothly scroll the active lyric into the center of the mask
  useEffect(() => {
    if (activeLyricIndex >= 0 && parsedLyrics.length > 0) {
      const activeLine = document.getElementById(`lyric-${activeLyricIndex}`);
      if (activeLine) {
        activeLine.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [activeLyricIndex, parsedLyrics.length]);

  return (
    <div
      className="lyrics-container no-scrollbar py-[45vh] px-6 md:px-14 overflow-y-auto scroll-smooth group/lyrics relative h-full select-none"
      id="lyrics-scroll-root"
      style={{
        maskImage: "linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)",
        WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)"
      }}
    >


      {parsedLyrics.length > 0 ? (
        <div className="flex flex-col gap-6 md:gap-8">
          {parsedLyrics.map((line, ix) => {
            const isActive = ix === activeLyricIndex;
            const isPast = ix < activeLyricIndex;

            return (
              <div
                key={ix}
                id={`lyric-${ix}`}
                onClick={() => onSeekLine && onSeekLine(line.timeMs)}
                className={`px-3 py-2 rounded-2xl transition-all duration-500 ease-out origin-left cursor-pointer group/line
                  ${isActive 
                    ? 'scale-105 opacity-100 translate-x-2' 
                    : isPast 
                      ? 'scale-98 opacity-30 hover:opacity-80 hover:scale-100 hover:translate-x-1' 
                      : 'scale-98 opacity-30 hover:opacity-80 hover:scale-100 hover:translate-x-1'}`}
              >
                <p className={`text-2xl md:text-4xl lg:text-5xl font-lyrics font-black tracking-tight leading-relaxed transition-all duration-500
                  ${isActive 
                    ? 'text-white drop-shadow-[0_0_25px_rgba(255,255,255,0.8)]' 
                    : 'text-white/70 group-hover/line:text-white'}`}>
                  {line.text}
                </p>
              </div>
            );
          })}
        </div>
      ) : hasPlainLyrics && plainLyricsText ? (
        <div className="flex flex-col gap-5 py-8">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/10 border border-white/10 text-xs font-black tracking-widest text-[var(--theme-accent,#ffffff)] uppercase w-fit">
            <Sparkles size={14} /> Unsynchronized Lyrics
          </div>
          {plainLyricsText.split('\n').map((line, ix) => (
            <div key={ix} className="px-2 py-1">
              <p className={`text-2xl md:text-4xl font-lyrics font-bold tracking-tight leading-relaxed text-white/80 hover:text-white transition-colors`}>
                {line || "\u00A0"}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <div className="h-full min-h-[50vh] flex flex-col items-center justify-center px-6 relative">
          <div className="relative z-10 flex flex-col items-center gap-6 p-10 bg-black/30 border border-white/10 rounded-3xl backdrop-blur-2xl shadow-2xl transition-all hover:border-white/20 text-center">
            <div className="relative p-5 bg-white/10 rounded-2xl border border-white/15 shadow-inner">
              <Music size={48} className="text-white/60" />
              <Sparkles size={22} className="absolute -top-2 -right-2 text-[var(--theme-accent,#ffffff)] animate-pulse opacity-90" />
            </div>
            
            <div className="flex flex-col gap-2 text-center">
              <h3 className="text-xl md:text-2xl font-display font-black text-white tracking-tight">
                Sing Along & Enjoy
              </h3>
              <p className="text-sm text-white/60 max-w-[260px] leading-relaxed font-medium">
                No synced lyrics found for this song yet. You can upload an .lrc file using the top button!
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

const ViewToggle = memo(({ viewMode, onChange }: { viewMode: 'grid' | 'list', onChange: (mode: 'grid' | 'list') => void }) => {
  return (
    <div className="flex items-center gap-1 bg-white/5 p-1 rounded-xl border border-white/10">
      <button
        onClick={() => onChange('grid')}
        className={`p-1.5 rounded-lg transition-all ${viewMode === 'grid' ? 'bg-[var(--color-neon-yellow)] text-black' : 'text-neutral-400 hover:text-white hover:bg-white/5'}`}
        title="Grid View"
      >
        <LayoutGrid size={18} />
      </button>
      <button
        onClick={() => onChange('list')}
        className={`p-1.5 rounded-lg transition-all ${viewMode === 'list' ? 'bg-[var(--color-neon-yellow)] text-black' : 'text-neutral-400 hover:text-white hover:bg-white/5'}`}
        title="List View"
      >
        <List size={18} />
      </button>
    </div>
  );
});

interface NewsTrack {
  title: string;
  artist: string;
  artwork_url: string;
  url: string;
  release_date: string;
}

interface NewsPlaylist {
  id: string;
  title: string;
  subtitle: string;
  artwork_url: string;
  type: string; // 'playlist' or 'album'
}

interface NewsResponse {
  songs: NewsTrack[];
  playlists: NewsPlaylist[];
}

interface UserProfile {
  name: string;
  email?: string;
  avatarUrl?: string;
  avatarGradient?: string;
  isLoggedIn: boolean;
}

const AVATAR_GRADIENTS = [
  { label: "Purple Emerald", class: "from-purple-600 to-emerald-500" },
  { label: "Sunset Amber", class: "from-amber-500 to-rose-600" },
  { label: "Neon Cyan", class: "from-cyan-500 to-blue-600" },
  { label: "Electric Lime", class: "from-lime-400 to-emerald-600" },
  { label: "Fuchsia Violet", class: "from-fuchsia-600 to-pink-500" },
  { label: "Dark Sapphire", class: "from-zinc-700 to-zinc-900" }
];

function getInitials(name: string): string {
  if (!name || !name.trim()) return '';
  return name.trim().charAt(0).toUpperCase();
}

function getEqCurvePath(gains: number[], width: number, height: number): { linePath: string; areaPath: string } {
  if (!gains || gains.length === 0) return { linePath: '', areaPath: '' };

  const points = gains.map((g, i) => {
    const x = (i / (gains.length - 1)) * (width - 40) + 20;
    const clampedGain = Math.min(12, Math.max(-24, g));
    const y = height - ((clampedGain + 24) / 36) * (height - 20) - 10;
    return { x, y };
  });

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const curr = points[i];
    const next = points[i + 1];
    const cp1x = curr.x + (next.x - curr.x) / 2;
    const cp1y = curr.y;
    const cp2x = curr.x + (next.x - curr.x) / 2;
    const cp2y = next.y;
    d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${next.x} ${next.y}`;
  }

  const linePath = d;
  const areaPath = `${d} L ${points[points.length - 1].x} ${height} L ${points[0].x} ${height} Z`;
  return { linePath, areaPath };
}

const EqSlider = memo(({ index, gain, label, sub, onChange }: { index: number, gain: number, label: string, sub: string, onChange: (index: number, val: number) => void }) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);

  const calcGainFromPointer = (clientY: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const ratio = 1 - (clientY - rect.top) / rect.height;
    const clampedRatio = Math.min(1, Math.max(0, ratio));
    const value = -24 + clampedRatio * 36;
    const rounded = Math.round(value * 2) / 2;
    onChange(index, rounded);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    isDragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    calcGainFromPointer(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDragging.current) return;
    calcGainFromPointer(e.clientY);
  };

  const handlePointerUp = () => {
    isDragging.current = false;
  };

  const heightPercent = ((gain + 24) / 36) * 100;
  const zeroPercent = (24 / 36) * 100; // 66.66%

  let fillStyle = {};
  if (gain > 0) {
    fillStyle = {
      bottom: `${zeroPercent}%`,
      height: `${heightPercent - zeroPercent}%`,
    };
  } else if (gain < 0) {
    fillStyle = {
      bottom: `${heightPercent}%`,
      height: `${zeroPercent - heightPercent}%`,
    };
  } else {
    fillStyle = {
      bottom: `${zeroPercent}%`,
      height: '0%',
    };
  }

  const isBoost = gain > 0;
  const isCut = gain < 0;

  return (
    <div className="flex flex-col items-center gap-3 flex-none md:flex-1 min-w-[70px] md:min-w-0 snap-center group">
      {/* Gain Readout Tag */}
      <div className={`px-2.5 py-0.5 rounded-full text-[10px] font-black font-mono transition-all border ${
        isBoost
          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-[0_0_10px_rgba(16,185,129,0.3)]'
          : isCut
          ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
          : 'bg-white/5 text-neutral-400 border-white/10'
      }`}>
        {gain > 0 ? `+${gain.toFixed(1)}` : `${gain.toFixed(1)}`} dB
      </div>

      {/* Slider Vertical Track Container */}
      <div
        ref={trackRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative h-56 w-9 md:w-8 flex items-center justify-center cursor-pointer select-none rounded-2xl bg-zinc-900/90 border border-white/10 hover:border-white/30 shadow-inner transition-all p-1"
      >
        {/* Center 0dB Reference Line */}
        <div className="absolute inset-x-1 top-[33.33%] h-px bg-white/20 z-0 pointer-events-none" />

        {/* Vertical Track Tube */}
        <div className="relative h-full w-2.5 bg-zinc-950 rounded-full overflow-hidden pointer-events-none border border-white/5">
          <div
            className={`absolute inset-x-0 transition-all rounded-full ${
              isBoost
                ? 'bg-gradient-to-t from-cyan-500 via-emerald-400 to-emerald-300 shadow-[0_0_12px_rgba(56,189,248,0.8)]'
                : isCut
                ? 'bg-gradient-to-b from-rose-500 to-amber-500'
                : 'bg-white/20'
            }`}
            style={fillStyle}
          />
        </div>

        {/* Thumb Knob Handle */}
        <div
          className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white shadow-[0_0_18px_rgba(255,255,255,0.9)] border-2 border-zinc-950 flex items-center justify-center cursor-grab active:cursor-grabbing hover:scale-110 active:scale-95 transition-all z-20 pointer-events-none"
          style={{ top: `${100 - heightPercent}%` }}
        >
          <div className={`w-2.5 h-2.5 rounded-full ${isBoost ? 'bg-emerald-500' : isCut ? 'bg-rose-500' : 'bg-zinc-800'}`} />
        </div>
      </div>

      {/* Frequency Label */}
      <div className="text-center select-none space-y-0.5 pt-1">
        <p className="text-[11px] font-black text-white tracking-tight">{label}</p>
        <p className="text-[9px] font-extrabold text-neutral-400 uppercase tracking-wider">{sub}</p>
      </div>
    </div>
  );
});

const Equalizer = memo(() => {
  const { gains, updateGain, applyPreset } = useEqualizer();
  const presetScroll = useDragScroll();
  const sliderScroll = useDragScroll();
  const graphContainerRef = useRef<HTMLDivElement>(null);
  const [graphWidth, setGraphWidth] = useState(800);

  useEffect(() => {
    if (!graphContainerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setGraphWidth(entry.contentRect.width);
        }
      }
    });
    observer.observe(graphContainerRef.current);
    return () => observer.disconnect();
  }, []);

  const bands = [
    { label: '31Hz', sub: 'Sub Bass' },
    { label: '62Hz', sub: 'Bass' },
    { label: '125Hz', sub: 'Low Mid' },
    { label: '250Hz', sub: 'Mid' },
    { label: '500Hz', sub: 'Mid' },
    { label: '1kHz', sub: 'High Mid' },
    { label: '2kHz', sub: 'Presence' },
    { label: '4kHz', sub: 'Treble' },
    { label: '8kHz', sub: 'Brilliance' },
    { label: '16kHz', sub: 'Air' }
  ];

  const graphHeight = 85;
  const { linePath, areaPath } = getEqCurvePath(gains, graphWidth, graphHeight);
  const isFlat = gains.every(g => g === 0);

  return (
    <div className="glass-panel p-6 md:p-8 rounded-[2.5rem] border border-white/10 bg-zinc-950/80 backdrop-blur-3xl shadow-2xl space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-white/10">
        <div className="flex items-center gap-3">
          <div className="p-3 rounded-2xl bg-white/10 border border-white/15 text-white shadow-lg">
            <Sliders size={22} className="text-white" />
          </div>
          <div>
            <h3 className="text-xl md:text-2xl font-black text-white tracking-tight flex items-center gap-2">
              10-Band Graphic Equalizer
            </h3>
            <p className="text-xs text-neutral-400 font-medium mt-0.5">
              Studio Audio DSP
            </p>
          </div>
        </div>

        {/* Action Controls & Reset Button */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => applyPreset(EQ_PRESETS.Flat)}
            disabled={isFlat}
            className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs transition-all border border-white/15 hover:border-white/30 flex items-center gap-2 disabled:opacity-40 cursor-pointer"
          >
            <RotateCcw size={14} />
            <span>Reset (0 dB)</span>
          </button>
        </div>
      </div>

      {/* Interactive Frequency Response Curve Graph */}
      <div ref={graphContainerRef} className="relative w-full h-[90px] rounded-2xl bg-zinc-900/60 border border-white/10 overflow-hidden p-2 flex flex-col justify-between">
        {/* Reference dB Lines */}
        <div className="absolute inset-x-0 top-3 h-px bg-white/5 border-b border-dashed border-white/10 pointer-events-none" />
        <div className="absolute inset-x-0 top-1/2 h-px bg-white/20 border-b border-white/20 pointer-events-none" />
        <div className="absolute inset-x-0 bottom-3 h-px bg-white/5 border-b border-dashed border-white/10 pointer-events-none" />

        <span className="absolute top-1 left-3 text-[9px] font-mono font-bold text-neutral-500 pointer-events-none">+12 dB</span>
        <span className="absolute top-1/2 -translate-y-1/2 left-3 text-[9px] font-mono font-bold text-white/40 pointer-events-none">0 dB</span>
        <span className="absolute bottom-1 left-3 text-[9px] font-mono font-bold text-neutral-500 pointer-events-none">-24 dB</span>

        <svg className="w-full h-full overflow-visible relative z-10 pointer-events-none">
          <defs>
            <linearGradient id="eqLineGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#a855f7" />
              <stop offset="50%" stopColor="#38bdf8" />
              <stop offset="100%" stopColor="#34d399" />
            </linearGradient>
            <linearGradient id="eqAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(56, 189, 248, 0.35)" />
              <stop offset="100%" stopColor="rgba(56, 189, 248, 0.0)" />
            </linearGradient>
          </defs>
          <path d={areaPath} fill="url(#eqAreaGrad)" />
          <path d={linePath} fill="none" stroke="url(#eqLineGrad)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>

      {/* Preset Selector Pills */}
      <div
        ref={presetScroll.ref}
        onMouseDown={presetScroll.onMouseDown}
        onMouseUp={presetScroll.onMouseUp}
        onMouseMove={presetScroll.onMouseMove}
        onMouseLeave={presetScroll.onMouseLeave}
        className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 -mx-2 px-2 scroll-smooth touch-pan-x"
        style={{ cursor: 'grab' }}
      >
        {Object.entries(EQ_PRESETS).map(([name, presetGains]) => {
          const isActive = JSON.stringify(gains) === JSON.stringify(presetGains);
          return (
            <button
              key={name}
              onClick={() => applyPreset(presetGains)}
              className={`flex-none px-4 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all border whitespace-nowrap active:scale-95 cursor-pointer ${isActive
                ? 'bg-white text-black border-white shadow-[0_0_20px_rgba(255,255,255,0.4)] scale-105'
                : 'bg-white/5 text-neutral-400 border-white/10 hover:bg-white/15 hover:border-white/25 hover:text-white'
                }`}
            >
              {name}
            </button>
          );
        })}
      </div>

      {/* Vertical Band Sliders */}
      <div
        ref={sliderScroll.ref}
        onMouseDown={sliderScroll.onMouseDown}
        onMouseUp={sliderScroll.onMouseUp}
        onMouseMove={sliderScroll.onMouseMove}
        onMouseLeave={sliderScroll.onMouseLeave}
        className="flex items-end h-[340px] gap-3 md:gap-4 overflow-x-auto no-scrollbar pb-4 md:justify-between snap-x relative touch-pan-x"
        style={{ cursor: 'grab' }}
      >
        {bands.map((band, i) => (
          <EqSlider
            key={band.label}
            index={i}
            gain={gains[i]}
            label={band.label}
            sub={band.sub}
            onChange={updateGain}
          />
        ))}
      </div>
    </div>
  );
});

const VolumeControl = memo(({ volume, onChange }: { volume: number, onChange: (v: number) => void }) => {
  const [isHovered, setIsHovered] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);

  const calcVolumeFromPointer = useCallback((clientY: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const ratio = 1 - (clientY - rect.top) / rect.height;
    onChange(Math.min(1, Math.max(0, ratio)));
  }, [onChange]);

  const calcVolumeRef = useRef(calcVolumeFromPointer);
  useEffect(() => {
    calcVolumeRef.current = calcVolumeFromPointer;
  }, [calcVolumeFromPointer]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    const onDown = (e: PointerEvent) => {
      e.stopPropagation();
      e.preventDefault();
      isDragging.current = true;
      track.setPointerCapture(e.pointerId);
      calcVolumeRef.current(e.clientY);
    };

    const onMove = (e: PointerEvent) => {
      if (!isDragging.current) return;
      calcVolumeRef.current(e.clientY);
    };

    const onUp = () => {
      isDragging.current = false;
    };

    track.addEventListener('pointerdown', onDown);
    track.addEventListener('pointermove', onMove);
    track.addEventListener('pointerup', onUp);
    track.addEventListener('pointercancel', onUp);

    return () => {
      track.removeEventListener('pointerdown', onDown);
      track.removeEventListener('pointermove', onMove);
      track.removeEventListener('pointerup', onUp);
      track.removeEventListener('pointercancel', onUp);
    };
  }, [isHovered]);

  const volumePercent = Math.round(volume * 100);

  return (
    <div
      className="relative flex items-center justify-center"
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <AnimatePresence>
        {isHovered && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.9 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute bottom-12 flex flex-col items-center justify-between w-14 h-48 bg-zinc-900/95 backdrop-blur-2xl border border-white/20 rounded-2xl shadow-2xl z-50 py-3.5"
          >
            <span className="font-mono text-[10px] bg-white text-black font-black px-1.5 py-0.5 rounded-md shadow-md">
              {volume === 0 ? '0%' : `${volumePercent}%`}
            </span>

            <div
              ref={trackRef}
              className="relative w-8 h-32 flex items-center justify-center cursor-pointer select-none"
            >
              <div className="relative w-2 h-full bg-white/20 border border-white/10 rounded-full overflow-hidden pointer-events-none">
                <div
                  className="absolute bottom-0 w-full bg-gradient-to-t from-zinc-300 to-white shadow-[0_0_12px_rgba(255,255,255,0.9)] rounded-full transition-[height] duration-75"
                  style={{ height: `${volume * 100}%` }}
                />
              </div>
              <div
                className="absolute left-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white shadow-lg border-2 border-zinc-900 pointer-events-none transition-[bottom] duration-75"
                style={{ bottom: `calc(${volume * 100}% - 8px)` }}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <button
        className="text-neutral-400 hover:text-white transition-all p-2 hover:bg-white/10 rounded-full cursor-pointer"
        onClick={() => onChange(volume === 0 ? 0.5 : 0)}
        onPointerDown={(e) => e.stopPropagation()}
        title={volume === 0 ? "Unmute" : `Volume: ${volumePercent}%`}
      >
        {volume === 0 ? (
          <VolumeX size={20} className="text-zinc-400" />
        ) : volume < 0.4 ? (
          <Volume size={20} className="text-white/90" />
        ) : (
          <Volume2 size={20} className="text-white" />
        )}
      </button>
    </div>
  );
});

const ExpandedVolumeControl = memo(({ volume, onChange }: { volume: number, onChange: (v: number) => void }) => {
  const [prevVolume, setPrevVolume] = useState(volume);
  const [isHovered, setIsHovered] = useState(false);
  const [isDraggingState, setIsDraggingState] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);

  const calcVolumeFromPointer = useCallback((clientX: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const ratio = (clientX - rect.left) / rect.width;
    onChange(Math.min(1, Math.max(0, ratio)));
  }, [onChange]);

  const calcVolumeRef = useRef(calcVolumeFromPointer);
  useEffect(() => {
    calcVolumeRef.current = calcVolumeFromPointer;
  }, [calcVolumeFromPointer]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    const onDown = (e: PointerEvent) => {
      e.stopPropagation();
      e.preventDefault();
      isDragging.current = true;
      setIsDraggingState(true);
      track.setPointerCapture(e.pointerId);
      calcVolumeRef.current(e.clientX);
    };

    const onMove = (e: PointerEvent) => {
      if (!isDragging.current) return;
      calcVolumeRef.current(e.clientX);
    };

    const onUp = () => {
      isDragging.current = false;
      setIsDraggingState(false);
    };

    track.addEventListener('pointerdown', onDown);
    track.addEventListener('pointermove', onMove);
    track.addEventListener('pointerup', onUp);
    track.addEventListener('pointercancel', onUp);

    return () => {
      track.removeEventListener('pointerdown', onDown);
      track.removeEventListener('pointermove', onMove);
      track.removeEventListener('pointerup', onUp);
      track.removeEventListener('pointercancel', onUp);
    };
  }, []);

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (volume > 0) {
      setPrevVolume(volume);
      onChange(0);
    } else {
      onChange(prevVolume || 0.8);
    }
  };

  const volumePercent = Math.round(volume * 100);

  return (
    <div
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className="flex items-center gap-3 w-full max-w-[260px] mx-auto bg-zinc-900/80 hover:bg-zinc-900/95 backdrop-blur-2xl px-4 py-2.5 rounded-full border border-white/20 hover:border-white/40 transition-all shadow-2xl group/vol hover:scale-105 relative"
    >
      {/* Mute / Unmute Button */}
      <button
        onClick={toggleMute}
        onPointerDown={(e) => e.stopPropagation()}
        className="text-white/90 hover:text-white transition-all p-1 rounded-full cursor-pointer shrink-0 hover:scale-110 active:scale-95"
        title={volume === 0 ? "Unmute" : "Mute"}
      >
        {volume === 0 ? (
          <VolumeX size={18} className="text-zinc-400" />
        ) : volume < 0.4 ? (
          <Volume size={18} className="text-white/90" />
        ) : (
          <Volume2 size={18} className="text-white drop-shadow-[0_0_8px_rgba(255,255,255,0.8)]" />
        )}
      </button>

      {/* Interactive Volume Track Slider */}
      <div
        ref={trackRef}
        className="relative flex-1 h-6 flex items-center cursor-pointer select-none py-2"
      >
        {/* Floating Percentage Tooltip Badge on Hover/Drag */}
        <AnimatePresence>
          {(isHovered || isDraggingState) && (
            <motion.div
              initial={{ opacity: 0, y: 5, scale: 0.8 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 5, scale: 0.8 }}
              transition={{ duration: 0.1 }}
              className="absolute -top-7 -translate-x-1/2 bg-white text-black font-black text-[10px] px-2 py-0.5 rounded-full shadow-lg border border-white z-30 pointer-events-none font-mono"
              style={{ left: `${volume * 100}%` }}
            >
              {volume === 0 ? 'MUTED' : `${volumePercent}%`}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Track Bar */}
        <div className="relative w-full h-1.5 bg-white/15 rounded-full overflow-hidden pointer-events-none group-hover/vol:h-2 transition-all">
          <div
            className="h-full bg-gradient-to-r from-zinc-300 via-white to-white rounded-full transition-all duration-75 shadow-[0_0_12px_rgba(255,255,255,0.8)]"
            style={{ width: `${volume * 100}%` }}
          />
        </div>

        {/* Thumb Knob */}
        <div
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white shadow-[0_0_10px_rgba(255,255,255,0.9)] border-2 border-zinc-900 pointer-events-none transition-all group-hover/vol:scale-125"
          style={{ left: `${volume * 100}%` }}
        />
      </div>

      {/* Dynamic Soundwave Equalizer Micro-Bars */}
      <div className="flex items-end gap-0.5 h-3 shrink-0 ml-0.5" title={`Volume: ${volumePercent}%`}>
        {[0.15, 0.35, 0.55, 0.75, 0.90].map((threshold, idx) => {
          const isActive = volume >= threshold;
          return (
            <div
              key={idx}
              className={`w-1 rounded-full transition-all duration-300 ${
                isActive
                  ? 'bg-white shadow-[0_0_6px_rgba(255,255,255,0.9)]'
                  : 'bg-white/20'
              }`}
              style={{ height: `${(idx + 1) * 20}%` }}
            />
          );
        })}
      </div>
    </div>
  );
});

// ─── Song Right-Click Context Menu ───────────────────────────────────────────
type ContextMenuTrack = {
  id?: string;
  title: string;
  artist?: string;
  artwork_url?: string;
  source?: string;
  filepath?: string;
  stream_url?: string;
  [key: string]: any;
};

type ContextMenuState = {
  x: number;
  y: number;
  track: ContextMenuTrack;
  playlistId?: string;
} | null;


export function parseArtistNames(artistStr?: string): string[] {
  if (!artistStr) return [];
  return artistStr
    .split(/,|&|\bfeat\.\b|\bft\.\b/i)
    .map(s => s.trim())
    .filter(Boolean);
}

function ArtistLinks({
  artist,
  onSelectArtist,
  className = ""
}: {
  artist?: string;
  onSelectArtist?: (artistName: string) => void;
  className?: string;
}) {
  if (!artist) return null;

  const artistList = parseArtistNames(artist);
  if (!onSelectArtist || artistList.length === 0) {
    return <span className={className}>{artist}</span>;
  }

  return (
    <span className={className}>
      {artistList.map((a, idx) => (
        <span key={a + idx}>
          <span
            onClick={(e) => {
              e.stopPropagation();
              onSelectArtist(a);
            }}
            className="hover:underline hover:text-white cursor-pointer transition-colors"
          >
            {a}
          </span>
          {idx < artistList.length - 1 && <span className="text-zinc-500 font-normal">, </span>}
        </span>
      ))}
    </span>
  );
}

type SongContextMenuProps = {
  menu: ContextMenuState;
  onClose: () => void;
  onPlay: (track: ContextMenuTrack) => void;
  onAddToQueue: (track: ContextMenuTrack) => void;
  onLike: (track: ContextMenuTrack) => void;
  isLiked: boolean;
  onCopyTitle: (track: ContextMenuTrack) => void;
  onSearchArtist: (artistName: string) => void;
  onAddToPlaylist: (track: ContextMenuTrack) => void;
  onRemoveFromPlaylist?: (playlistId: string, track: ContextMenuTrack) => void;
};

const SongContextMenu = memo(({
  menu, onClose, onPlay, onAddToQueue, onLike, isLiked, onCopyTitle, onSearchArtist, onAddToPlaylist, onRemoveFromPlaylist
}: SongContextMenuProps) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [adjustedPos, setAdjustedPos] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!menu) return;
    // Adjust position so menu never clips off screen
    const menuW = 220, menuH = 300;
    const x = Math.min(menu.x, window.innerWidth - menuW - 8);
    const y = Math.min(menu.y, window.innerHeight - menuH - 8);
    setAdjustedPos({ x: Math.max(8, x), y: Math.max(8, y) });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [menu, onClose]);

  if (!menu) return null;

  const track = menu.track;
  const artistList = parseArtistNames(track.artist);
  const artistItems = (artistList.length > 0 ? artistList : ['Artist']).map(artistName => ({
    icon: <User size={15} />,
    label: artistList.length > 1 ? `View Artist "${artistName}"` : `View Artist Page`,
    action: () => { onSearchArtist(artistName); onClose(); }
  }));

  const items: Array<{ icon: React.ReactNode; label: string; action: () => void; danger?: boolean; divider?: boolean }> = [
    {
      icon: <Play size={15} fill="currentColor" />,
      label: 'Play Now',
      action: () => { onPlay(track); onClose(); }
    },
    {
      icon: <ListMusic size={15} />,
      label: 'Add to Queue',
      action: () => { onAddToQueue(track); onClose(); },
      divider: true,
    },
    {
      icon: isLiked ? <Heart size={15} fill="currentColor" className="text-red-400" /> : <Heart size={15} />,
      label: isLiked ? 'Remove from Liked' : 'Add to Liked Songs',
      action: () => { onLike(track); onClose(); }
    },
    {
      icon: <Plus size={15} />,
      label: 'Add to Playlist',
      action: () => { onAddToPlaylist(track); onClose(); },
      divider: true,
    },
    ...(menu.playlistId && onRemoveFromPlaylist ? [{
      icon: <Trash2 size={15} className="text-red-400" />,
      label: 'Remove from Playlist',
      action: () => { onRemoveFromPlaylist(menu.playlistId!, track); onClose(); },
      danger: true,
      divider: true,
    }] : []),
    ...artistItems,
    {
      icon: <Globe size={15} />,
      label: 'Copy Song Title',
      action: () => { onCopyTitle(track); onClose(); }
    },
  ];

  return (
    <AnimatePresence>
      {menu && (
        <>
          {/* Invisible backdrop to catch outside clicks */}
          <div className="fixed inset-0 z-[998]" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />

          <motion.div
            ref={menuRef}
            initial={{ opacity: 0, scale: 0.92, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.92, y: -8 }}
            transition={{ duration: 0.12, ease: 'easeOut' }}
            className="fixed z-[999] w-56 rounded-2xl overflow-hidden shadow-2xl"
            style={{
              left: adjustedPos.x,
              top: adjustedPos.y,
              background: 'rgba(18, 18, 20, 0.92)',
              backdropFilter: 'blur(24px)',
              WebkitBackdropFilter: 'blur(24px)',
              border: '1px solid var(--theme-border, rgba(255,255,255,0.12))',
              boxShadow: `0 24px 48px rgba(0,0,0,0.6), 0 0 0 1px var(--theme-border, rgba(255,255,255,0.08)), 0 0 40px var(--theme-glow, rgba(255,255,255,0.05))`
            }}
          >
            {/* Track info header */}
            <div className="px-4 py-3 flex items-center gap-3 border-b border-white/10">
              <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 bg-zinc-800">
                {track.artwork_url
                  ? <img src={track.artwork_url} className="w-full h-full object-cover" alt="" />
                  : <div className="w-full h-full bg-zinc-700 flex items-center justify-center"><Music size={14} className="text-zinc-500" /></div>
                }
              </div>
              <div className="min-w-0">
                <p className="text-white text-xs font-bold truncate leading-tight">{track.title}</p>
                <p className="text-neutral-500 text-[10px] truncate leading-tight mt-0.5">{track.artist || '—'}</p>
              </div>
            </div>

            {/* Menu items */}
            <div className="py-1.5">
              {items.map((item, i) => (
                <div key={i}>
                  {item.divider && i > 0 && <div className="my-1 mx-3 border-t border-white/6" />}
                  <button
                    onClick={item.action}
                    className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium transition-all duration-100 text-left
                      ${item.danger ? 'text-red-400 hover:bg-red-500/10' : 'text-neutral-200 hover:text-white'}
                      hover:bg-white/6 active:bg-white/10`}
                    style={{'--tw-bg-opacity': '1'} as any}
                  >
                    <span className="text-neutral-400 shrink-0 group-hover:text-white"
                      style={{ color: item.label === 'Play Now' ? 'var(--theme-accent, white)' : undefined }}>
                      {item.icon}
                    </span>
                    {item.label}
                  </button>
                </div>
              ))}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
});

const PromptDialog = ({
  title,
  defaultValue,
  onConfirm,
  onCancel
}: {
  title: string;
  defaultValue: string;
  onConfirm: (val: string | null) => void;
  onCancel: () => void;
}) => {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      }
    }, 50);
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      onConfirm(value);
    } else if (e.key === 'Escape') {
      onCancel();
    }
  };

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        className="bg-zinc-950/90 border border-white/10 rounded-3xl p-6 w-full max-w-sm shadow-2xl flex flex-col gap-5 backdrop-blur-2xl"
      >
        <div className="flex flex-col gap-2">
          <span className="text-xs font-black text-white uppercase tracking-widest">Prompt</span>
          <h3 className="text-lg font-display font-extrabold text-white leading-snug">
            {title}
          </h3>
        </div>

        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          className="w-full bg-zinc-900/90 focus:bg-black text-white text-sm font-medium rounded-2xl py-3 px-4 placeholder-zinc-500 border border-white/10 focus:border-white focus:ring-2 focus:ring-white/20 focus:outline-none transition-all shadow-inner"
        />

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            onClick={onCancel}
            className="px-5 py-2.5 rounded-2xl bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white font-bold text-xs transition-all active:scale-95 border border-white/5"
          >
            Cancel
          </button>
          <button
            onClick={() => onConfirm(value)}
            className="px-5 py-2.5 rounded-2xl bg-white hover:bg-neutral-200 text-black font-extrabold text-xs transition-all shadow-md active:scale-95"
          >
            OK
          </button>
        </div>
      </motion.div>
    </div>
  );
};

const ConfirmDialog = ({
  title,
  message,
  onConfirm,
  onCancel
}: {
  title: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  const confirmButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setTimeout(() => {
      if (confirmButtonRef.current) {
        confirmButtonRef.current.focus();
      }
    }, 50);
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onCancel();
    }
  };

  return (
    <div 
      className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[9999] flex items-center justify-center p-4"
      onKeyDown={handleKeyDown}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        className="bg-zinc-950/90 border border-white/10 rounded-3xl p-6 w-full max-w-sm shadow-2xl flex flex-col gap-5 backdrop-blur-2xl"
      >
        <div className="flex gap-4 items-start">
          <div className="w-10 h-10 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-500 shrink-0">
            <AlertTriangle size={20} />
          </div>
          <div className="flex flex-col gap-1 min-w-0">
            <span className="text-xs font-black text-amber-500 uppercase tracking-widest">{title}</span>
            <h3 className="text-base font-display font-extrabold text-white leading-snug break-words">
              {message}
            </h3>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            onClick={onCancel}
            className="px-5 py-2.5 rounded-2xl bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white font-bold text-xs transition-all active:scale-95 border border-white/5"
          >
            Cancel
          </button>
          <button
            ref={confirmButtonRef}
            onClick={onConfirm}
            className="px-5 py-2.5 rounded-2xl bg-white hover:bg-neutral-200 text-black font-extrabold text-xs transition-all shadow-md active:scale-95"
          >
            OK
          </button>
        </div>
      </motion.div>
    </div>
  );
};

function App() {
  const [externalTrack, setExternalTrack] = useState<any | null>(null);
  const [isMiniplayerMode, setIsMiniplayerMode] = useState(false);
  const [appVersion, setAppVersion] = useState("0.1.4");
  const previousWindowSize = useRef<{ width: number, height: number, x: number, y: number } | null>(null);
  const silentAudioRef = useRef<HTMLAudioElement | null>(null);
  const mainScrollRef = useRef<HTMLElement>(null);

  useEffect(() => {
    getVersion().then(v => setAppVersion(v)).catch(() => {});
  }, []);

  const toggleMiniplayerMode = async () => {
    try {
      const appWindow = getCurrentWindow();
      if (!isMiniplayerMode) {
        // Switching TO miniplayer
        const size = await appWindow.outerSize();
        const position = await appWindow.outerPosition();
        const factor = await appWindow.scaleFactor();

        const logicalSize = size.toLogical(factor);
        const logicalPos = position.toLogical(factor);

        previousWindowSize.current = {
          width: logicalSize.width,
          height: logicalSize.height,
          x: logicalPos.x,
          y: logicalPos.y
        };

        // Order matters for some window managers
        await appWindow.setDecorations(false);
        await appWindow.setAlwaysOnTop(true);
        await appWindow.setSize(new LogicalSize(400, 150));
        setIsMiniplayerMode(true);
      } else {
        // Switching FROM miniplayer
        await appWindow.setDecorations(true);
        await appWindow.setAlwaysOnTop(false);
        if (previousWindowSize.current) {
          await appWindow.setSize(new LogicalSize(previousWindowSize.current.width, previousWindowSize.current.height));
          await appWindow.setPosition(new LogicalPosition(previousWindowSize.current.x, previousWindowSize.current.y));
        } else {
          // Fallback to a sane default size if no previous state
          await appWindow.setSize(new LogicalSize(1200, 800));
        }
        setIsMiniplayerMode(false);
      }
    } catch (e) {
      console.error("Failed to toggle miniplayer:", e);
      // Ensure we at least flip the state so the UI isn't stuck
      setIsMiniplayerMode(!isMiniplayerMode);
    }
  };

  // References for global media keys
  const onTogglePlayRef = useRef<any>(null);
  const onNextRef = useRef<any>(null);
  const onPrevRef = useRef<any>(null);

  const [showLyricsOverlay, setShowLyricsOverlay] = useState(false);
  const [videoMode, setVideoMode] = useState<boolean>(() => {
    const saved = localStorage.getItem('nekobeat_video_mode');
    return saved ? JSON.parse(saved) : false;
  });

  const { tracks, isScanning, scanDirectory } = useLibrary();
  const { results: searchResults, isLoading: isSearching, isLoadingMore, hasMore, search: performSearch, loadMore } = useAggregatorSearch();
  const { likedTracks, isLiking, toggleLike } = useLikedLibrary();

  const handleNextTrackRef = useRef<(() => void) | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  // Infinite scroll: auto-load more when sentinel becomes visible
  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    if (!el || !hasMore || isLoadingMore) return;
    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) loadMore(); },
      { rootMargin: '600px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [searchResults.length, hasMore, isLoadingMore]);

  // Sleep Timer state
  const [sleepTimerSec, setSleepTimerSec] = useState<number | null>(null);
  const [sleepTimerEndOnTrack, setSleepTimerEndOnTrack] = useState<boolean>(false);
  const [showSleepTimerModal, setShowSleepTimerModal] = useState<boolean>(false);
  const [customSleepMinsInput, setCustomSleepMinsInput] = useState<string>("");
  const [sleepToastMsg, setSleepToastMsg] = useState<string | null>(null);

  const sleepTimerEndOnTrackRef = useRef(sleepTimerEndOnTrack);
  useEffect(() => { sleepTimerEndOnTrackRef.current = sleepTimerEndOnTrack; }, [sleepTimerEndOnTrack]);

  const sleepTimerDropdownRef = useRef<HTMLDivElement>(null);
  const sleepTimerExpandedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const inBottom = sleepTimerDropdownRef.current && sleepTimerDropdownRef.current.contains(target);
      const inExpanded = sleepTimerExpandedRef.current && sleepTimerExpandedRef.current.contains(target);
      if (!inBottom && !inExpanded) {
        setShowSleepTimerModal(false);
      }
    };
    if (showSleepTimerModal) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showSleepTimerModal]);

  // Sleep Timer Countdown Loop
  useEffect(() => {
    if (sleepTimerSec === null || sleepTimerSec <= 0) return;
    const interval = setInterval(() => {
      setSleepTimerSec((prev) => {
        if (prev === null || prev <= 1) {
          invoke('pause_audio').catch(() => {});
          if (togglePauseRef.current) togglePauseRef.current();
          setPrankToast("Sleep timer finished. Goodnight! 🌙");
          setTimeout(() => setPrankToast(null), 8000);
          return null;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [sleepTimerSec !== null]);

  const startSleepTimer = (minutes: number) => {
    setSleepTimerEndOnTrack(false);
    setSleepTimerSec(minutes * 60);
    setShowSleepTimerModal(false);
  };

  const startSleepTimerEndOfTrack = () => {
    setSleepTimerSec(null);
    setSleepTimerEndOnTrack(true);
    setShowSleepTimerModal(false);
  };

  const cancelSleepTimer = () => {
    setSleepTimerSec(null);
    setSleepTimerEndOnTrack(false);
    setShowSleepTimerModal(false);
  };

  const addSleepTimerMinutes = (extraMins: number) => {
    setSleepTimerSec((prev) => (prev ? prev + extraMins * 60 : extraMins * 60));
  };

  const formatSleepTimerString = (totalSec: number) => {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60);
      const remMins = mins % 60;
      return `${hrs}h ${remMins}m ${secs < 10 ? '0' : ''}${secs}s`;
    }
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  };

  const renderSleepTimerDropdownContent = () => (
    <>
      <div className="flex items-center justify-between border-b border-white/10 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-white/10 border border-white/20 flex items-center justify-center text-white">
            <Clock size={18} />
          </div>
          <div>
            <h3 className="text-sm font-black text-white tracking-tight">Sleep Timer</h3>
            <p className="text-[10px] text-zinc-400 font-medium">
              {sleepTimerSec !== null
                ? `Time left: ${formatSleepTimerString(sleepTimerSec)}`
                : sleepTimerEndOnTrack
                ? "Stopping at end of track"
                : "Auto-pause playback"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {sleepTimerSec !== null && (
            <span className="font-mono text-[10px] bg-white text-black font-black px-2 py-0.5 rounded-md border border-white shadow-md">
              {formatSleepTimerString(sleepTimerSec)} left
            </span>
          )}
          <button
            onClick={() => setShowSleepTimerModal(false)}
            className="w-6 h-6 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-400 hover:text-white transition-colors cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Active Timer Status Card */}
      {(sleepTimerSec !== null || sleepTimerEndOnTrack) && (
        <div className="p-3 rounded-xl bg-zinc-900 border border-white/20 space-y-2.5 shadow-lg">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-white font-bold text-xs">
              <Moon size={14} className="animate-pulse text-white" />
              <span>{sleepTimerEndOnTrack ? "End of Track Mode" : "Time Remaining"}</span>
            </div>
            {sleepTimerSec !== null && (
              <span className="font-mono text-xs bg-white text-black font-black px-2.5 py-0.5 rounded-md shadow-sm border border-white">
                {formatSleepTimerString(sleepTimerSec)} left
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 pt-0.5">
            {sleepTimerSec !== null && (
              <>
                <button
                  onClick={() => addSleepTimerMinutes(5)}
                  className="flex-1 py-1 px-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[10px] font-bold transition-all border border-white/20 text-center cursor-pointer"
                >
                  +5m
                </button>
                <button
                  onClick={() => addSleepTimerMinutes(15)}
                  className="flex-1 py-1 px-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[10px] font-bold transition-all border border-white/20 text-center cursor-pointer"
                >
                  +15m
                </button>
              </>
            )}
            <button
              onClick={cancelSleepTimer}
              className="py-1 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-white/90 hover:text-white text-[10px] font-bold transition-all border border-white/20 cursor-pointer"
            >
              Turn Off
            </button>
          </div>
        </div>
      )}

      {/* Preset Durations Grid */}
      <div className="space-y-2">
        <label className="text-[10px] font-black text-zinc-400 uppercase tracking-wider block">Duration</label>
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={startSleepTimerEndOfTrack}
            className={`p-2.5 rounded-xl border text-left transition-all flex items-center gap-2 cursor-pointer ${sleepTimerEndOnTrack ? 'bg-white text-black border-white shadow-md scale-[1.02]' : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border-white/15 hover:border-white/30'}`}
          >
            <Moon size={15} className={sleepTimerEndOnTrack ? 'text-black' : 'text-zinc-400'} />
            <div>
              <div className="font-bold text-xs leading-none">End of Track</div>
              <div className="text-[9px] opacity-80 mt-0.5">
                {sleepTimerEndOnTrack ? "Active option" : "Finish song"}
              </div>
            </div>
          </button>

          {[5, 15, 30, 45, 60, 90].map((mins) => {
            const isSelected = sleepTimerSec !== null && Math.round(sleepTimerSec / 60) === mins;
            return (
              <button
                key={mins}
                onClick={() => startSleepTimer(mins)}
                className={`p-2.5 rounded-xl border text-left transition-all flex items-center gap-2 cursor-pointer ${isSelected ? 'bg-white text-black border-white shadow-md scale-[1.02]' : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border-white/15 hover:border-white/30'}`}
              >
                <Clock size={15} className={isSelected ? 'text-black' : 'text-zinc-400'} />
                <div>
                  <div className="font-bold text-xs leading-none">{mins} Mins</div>
                  <div className="text-[9px] opacity-80 mt-0.5 font-mono">
                    {isSelected && sleepTimerSec !== null
                      ? `${formatSleepTimerString(sleepTimerSec)} left`
                      : mins >= 60 ? `${mins / 60}h` : 'Timer'}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Minutes Input */}
      <div className="pt-2 border-t border-white/10 flex items-center gap-2">
        <input
          type="number"
          min="1"
          max="600"
          placeholder="Custom mins"
          value={customSleepMinsInput}
          onChange={(e) => setCustomSleepMinsInput(e.target.value)}
          className="flex-1 px-3 py-1.5 rounded-xl bg-zinc-900 border border-white/20 text-white text-xs focus:outline-none focus:border-white placeholder:text-zinc-500 transition-colors"
        />
        <button
          onClick={() => {
            const mins = parseInt(customSleepMinsInput, 10);
            if (mins && mins > 0) {
              startSleepTimer(mins);
              setCustomSleepMinsInput("");
            }
          }}
          disabled={!customSleepMinsInput || parseInt(customSleepMinsInput, 10) <= 0}
          className="px-4 py-1.5 rounded-xl bg-white hover:bg-zinc-200 disabled:opacity-30 disabled:bg-zinc-800 disabled:text-zinc-500 text-black font-black text-xs transition-all shadow-md cursor-pointer"
        >
          Set
        </button>
      </div>
    </>
  );

  // Audio player state and actions
  const {
    isPlaying,
    isBuffering,
    currentTrackPath,
    positionMs,
    durationMs,
    volume,
    playTrack,
    streamExternalAudio,
    preResolveTrack,
    preResolveTracks,
    togglePause,
    seek,
    setVolume,
    playNext,
    playPrev
  } = useAudioPlayer(() => tracks, () => {
    if (sleepTimerEndOnTrackRef.current) {
      setSleepTimerEndOnTrack(false);
      if (togglePauseRef.current) togglePauseRef.current();
      setSleepToastMsg("Sleep timer reached end of track. Goodnight! 🌙");
      setTimeout(() => setSleepToastMsg(null), 8000);
      return;
    }
    if (handleNextTrackRef.current) handleNextTrackRef.current();
  }, likedTracks);

  const [coverArt, setCoverArt] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [showQueueDrawer, setShowQueueDrawer] = useState(false);
  const [autoplayRecommendations, setAutoplayRecommendations] = useState<any[]>([]);
  const [isFetchingAutoplay, setIsFetchingAutoplay] = useState<boolean>(false);
  const playedAutoplayIdsRef = useRef<Set<string>>(new Set());
  const [lyricsOffsetMs, setLyricsOffsetMs] = useState(0);
  const [lyricsData, setLyricsData] = useState<LyricsData | null>(null);
  const [parsedLyrics, setParsedLyrics] = useState<{ timeMs: number, text: string }[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [customPrompt, setCustomPrompt] = useState<{
    isOpen: boolean;
    title: string;
    defaultValue: string;
    resolve: ((val: string | null) => void) | null;
  }>({
    isOpen: false,
    title: "",
    defaultValue: "",
    resolve: null
  });

  const showPrompt = (title: string, defaultValue: string = ""): Promise<string | null> => {
    return new Promise((resolve) => {
      setCustomPrompt({
        isOpen: true,
        title,
        defaultValue,
        resolve
      });
    });
  };

  const [customConfirm, setCustomConfirm] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    resolve: ((val: boolean) => void) | null;
  }>({
    isOpen: false,
    title: "",
    message: "",
    resolve: null
  });

  const showConfirm = (message: string, title: string = "Muziso"): Promise<boolean> => {
    return new Promise((resolve) => {
      setCustomConfirm({
        isOpen: true,
        title,
        message,
        resolve
      });
    });
  };

  // Prevent browser default Caret Browsing dialog (F7) from appearing
  useEffect(() => {
    const handleCaretBrowsingKey = (e: KeyboardEvent) => {
      if (e.key === "F7" || e.code === "F7" || e.keyCode === 118) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", handleCaretBrowsingKey, true);
    document.addEventListener("keydown", handleCaretBrowsingKey, true);
    return () => {
      window.removeEventListener("keydown", handleCaretBrowsingKey, true);
      document.removeEventListener("keydown", handleCaretBrowsingKey, true);
    };
  }, []);

  const [notifications, setNotifications] = useState<any[]>([]);
  const [hasUnreadNotifications, setHasUnreadNotifications] = useState(false);
  const [showNotificationsMenu, setShowNotificationsMenu] = useState(false);
  const headerMenuRef = useRef<HTMLDivElement>(null);

  const [readNotificationIds, setReadNotificationIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('muziso_read_notifications');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const markAllNotificationsAsRead = () => {
    const allIds = notifications.map(n => String(n.id));
    setReadNotificationIds(allIds);
    try {
      localStorage.setItem('muziso_read_notifications', JSON.stringify(allIds));
    } catch (e) {
      console.error(e);
    }
    setHasUnreadNotifications(false);
  };

  const handleTrackHover = useCallback((_track: any) => {
    // Disabled background pre-resolving to avoid YouTube rate-limiting
  }, []);

  useEffect(() => {
    const fetchDeveloperMessages = async () => {
      try {
        const endpointUrl =
          localStorage.getItem("muziso_announcement_url") ||
          "https://gist.githubusercontent.com/xtros/b437f16425c085742977035f29a5ed00/raw/announcement.json";

        const res = await fetch(endpointUrl, { cache: "no-store" });
        if (res.ok) {
          const rawData = await res.json();
          let items: any[] = [];

          if (Array.isArray(rawData)) {
            items = rawData;
          } else if (rawData && typeof rawData === "object") {
            if (rawData.active !== false) {
              items = [rawData];
            }
          }

          const normalized = items.map((item, index) => ({
            id: item.id || `msg-${index}`,
            title: item.title || "Developer Announcement",
            content: item.content || item.message || "",
            date: item.date || item.publishedAt || new Date().toISOString().split("T")[0],
            type: item.type || "info",
            actionLabel: item.actionLabel || item.linkText || (item.link ? "View Details" : undefined),
            actionUrl: item.actionUrl || item.link || undefined,
          }));

          setNotifications(normalized);
          const saved = localStorage.getItem("muziso_read_notifications");
          const readIds = saved ? JSON.parse(saved) : [];
          const unread = normalized.some((n) => !readIds.includes(String(n.id)));
          setHasUnreadNotifications(unread);
        }
      } catch (err) {
        console.error("Failed to fetch developer messages:", err);
        const mockMessages = [
          {
            id: "1",
            title: "Welcome to Muziso! 🎧",
            content:
              "Thank you for trying Muziso, your ultimate aggregator music player. Stream seamlessly across YouTube, SoundCloud, and Spotify!",
            date: "2026-08-04",
            type: "update",
            actionLabel: "View Release Notes",
            actionUrl: "https://github.com/xtros/Muziso",
          },
        ];
        setNotifications(mockMessages);
        try {
          const saved = localStorage.getItem("muziso_read_notifications");
          const readIds = saved ? JSON.parse(saved) : [];
          const unread = mockMessages.some((n) => !readIds.includes(String(n.id)));
          setHasUnreadNotifications(unread);
        } catch (e) {
          setHasUnreadNotifications(true);
        }
      }
    };

    fetchDeveloperMessages();
    const interval = setInterval(fetchDeveloperMessages, 60 * 1000); // Check every 60 seconds (1 minute)
    return () => clearInterval(interval);
  }, []);
  const [searchSource, setSearchSource] = useState<'all' | 'youtube' | 'soundcloud' | 'spotify' | 'bandcamp' | 'vk' | 'yandex'>('all');
  const [activeSources, setActiveSources] = useState({
    youtube: true,
    soundcloud: true,
    spotify: true
  });
  const [activeTab, setActiveTab] = useState<'listen' | 'browse' | 'library' | 'settings' | 'liked' | 'premium' | 'account' | 'playlists_list' | 'playlist' | 'external_playlist' | 'artist' | '404'>('listen');
  const [selectedArtistName, setSelectedArtistName] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem('muziso_playlists');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [selectedExternalPlaylist, setSelectedExternalPlaylist] = useState<NewsPlaylist | null>(null);
  const [externalPlaylistTracks, setExternalPlaylistTracks] = useState<any[]>([]);
  const [externalPlaylistLoading, setExternalPlaylistLoading] = useState<boolean>(false);
  const [prevTab, setPrevTab] = useState<'listen' | 'browse'>('listen');

  // Full Navigation History Stack for Back (<) and Forward (>) header buttons
  const [navHistory, setNavHistory] = useState<Array<{
    tab: 'listen' | 'browse' | 'library' | 'settings' | 'liked' | 'premium' | 'account' | 'playlists_list' | 'playlist' | 'external_playlist' | 'artist' | '404';
    selectedPlaylistId?: string | null;
    selectedExternalPlaylist?: NewsPlaylist | null;
    externalPlaylistTracks?: any[];
  }>>([
    { tab: 'listen', selectedPlaylistId: null, selectedExternalPlaylist: null, externalPlaylistTracks: [] }
  ]);
  const [historyIndex, setHistoryIndex] = useState<number>(0);
  const isNavigatingHistory = useRef<boolean>(false);

  useEffect(() => {
    if (isNavigatingHistory.current) return;

    const currentState = {
      tab: activeTab,
      selectedPlaylistId,
      selectedExternalPlaylist,
      externalPlaylistTracks
    };

    setNavHistory(prev => {
      const currentAtPos = prev[historyIndex];
      if (
        currentAtPos &&
        currentAtPos.tab === currentState.tab &&
        currentAtPos.selectedPlaylistId === currentState.selectedPlaylistId &&
        currentAtPos.selectedExternalPlaylist?.id === currentState.selectedExternalPlaylist?.id
      ) {
        return prev;
      }
      const updated = [...prev.slice(0, historyIndex + 1), currentState];
      setHistoryIndex(updated.length - 1);
      return updated;
    });
  }, [activeTab, selectedPlaylistId, selectedExternalPlaylist]);

  // Automatically clear search query when leaving the search page ('browse')
  useEffect(() => {
    if (activeTab !== 'browse') {
      setSearchQuery("");
    }
  }, [activeTab]);

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < navHistory.length - 1;

  const goBack = () => {
    if (!canGoBack) return;
    const targetIdx = historyIndex - 1;
    const targetState = navHistory[targetIdx];
    if (!targetState) return;

    isNavigatingHistory.current = true;
    setHistoryIndex(targetIdx);
    setActiveTab(targetState.tab);
    if (targetState.selectedPlaylistId !== undefined) {
      setSelectedPlaylistId(targetState.selectedPlaylistId);
    }
    if (targetState.selectedExternalPlaylist !== undefined) {
      setSelectedExternalPlaylist(targetState.selectedExternalPlaylist);
    }
    if (targetState.externalPlaylistTracks !== undefined) {
      setExternalPlaylistTracks(targetState.externalPlaylistTracks);
    }

    setTimeout(() => {
      isNavigatingHistory.current = false;
    }, 50);
  };

  const goForward = () => {
    if (!canGoForward) return;
    const targetIdx = historyIndex + 1;
    const targetState = navHistory[targetIdx];
    if (!targetState) return;

    isNavigatingHistory.current = true;
    setHistoryIndex(targetIdx);
    setActiveTab(targetState.tab);
    if (targetState.selectedPlaylistId !== undefined) {
      setSelectedPlaylistId(targetState.selectedPlaylistId);
    }
    if (targetState.selectedExternalPlaylist !== undefined) {
      setSelectedExternalPlaylist(targetState.selectedExternalPlaylist);
    }
    if (targetState.externalPlaylistTracks !== undefined) {
      setExternalPlaylistTracks(targetState.externalPlaylistTracks);
    }

    setTimeout(() => {
      isNavigatingHistory.current = false;
    }, 50);
  };

  const handleOpenExternalPlaylist = async (playlist: NewsPlaylist) => {
    if (activeTab === 'listen' || activeTab === 'browse') {
      setPrevTab(activeTab);
    }
    setSelectedExternalPlaylist(playlist);
    setExternalPlaylistTracks([]);
    setExternalPlaylistLoading(true);
    setActiveTab('external_playlist');
    
    try {
      const tracks = await invoke<NewsTrack[]>('fetch_jiosaavn_playlist', { id: playlist.id, isAlbum: playlist.type === 'album' });
      if (tracks && tracks.length > 0) {
        const converted = tracks.map(t => ({
          id: `saavn-${t.title}-${t.artist}`,
          title: t.title,
          artist: t.artist,
          artwork_url: t.artwork_url,
          source: 'spotify' as const
        }));
        setExternalPlaylistTracks(converted);
      }
    } catch (e) {
      console.error("Failed to fetch JioSaavn playlist", e);
    } finally {
      setExternalPlaylistLoading(false);
    }
  };

  const handleOpenDailyMix = (mix: { id: string; title: string; subtitle: string; artwork_url: string; tracks: any[] }) => {
    if (activeTab === 'listen' || activeTab === 'browse') {
      setPrevTab(activeTab);
    }
    setSelectedExternalPlaylist({
      id: mix.id,
      title: mix.title,
      subtitle: mix.subtitle,
      artwork_url: mix.artwork_url,
      type: 'playlist'
    });
    setExternalPlaylistTracks(mix.tracks);
    setExternalPlaylistLoading(false);
    setActiveTab('external_playlist');
  };

  const [showAddToPlaylistModal, setShowAddToPlaylistModal] = useState<any | null>(null);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [trendingNews, setTrendingNews] = useState<NewsTrack[]>([]);
  const [trendingPlaylists, setTrendingPlaylists] = useState<NewsPlaylist[]>([]);
  const [searchedPlaylists, setSearchedPlaylists] = useState<NewsPlaylist[]>([]);
  const [trendingNewsLoading, setTrendingNewsLoading] = useState(true);

  const [showPrankModal, setShowPrankModal] = useState(false);
  const [prankToast, setPrankToast] = useState<string | null>(null);
  const [autoLoopLiked, setAutoLoopLiked] = useState<boolean>(() => {
    const saved = localStorage.getItem('muziso_auto_loop_liked');
    return saved ? JSON.parse(saved) : false;
  });
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    const saved = localStorage.getItem('muziso_view_mode_v2');
    return (saved as 'grid' | 'list') || 'list';
  });
  // User Profile & Account state
  const [userProfile, setUserProfile] = useState<UserProfile>(() => {
    try {
      const saved = localStorage.getItem('muziso_user_profile');
      return saved ? JSON.parse(saved) : { name: 'Guest Listener', email: '', avatarGradient: 'from-zinc-700 to-zinc-900', isLoggedIn: true };
    } catch {
      return { name: 'Guest Listener', email: '', avatarGradient: 'from-zinc-700 to-zinc-900', isLoggedIn: true };
    }
  });

  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(e.target as Node)) {
        setShowNotificationsMenu(false);
        setShowProfileMenu(false);
      }
    };
    if (showNotificationsMenu || showProfileMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showNotificationsMenu, showProfileMenu]);

  const [editName, setEditName] = useState(userProfile.name);
  const [editEmail, setEditEmail] = useState(userProfile.email || '');
  const [editAvatarUrl, setEditAvatarUrl] = useState(userProfile.avatarUrl || '');
  const [editGradient, setEditGradient] = useState(userProfile.avatarGradient || 'from-purple-600 to-emerald-500');

  const saveProfile = (newProfile: UserProfile) => {
    setUserProfile(newProfile);
    try {
      localStorage.setItem('muziso_user_profile', JSON.stringify(newProfile));
    } catch { }
    setShowProfileModal(false);
  };

  const [_isSearchFocused, setIsSearchFocused] = useState(false);
  const [searchCategoryTab, setSearchCategoryTab] = useState<'all' | 'songs' | 'playlists' | 'artists'>('all');
  const [streamError, setStreamError] = useState<{ message: string, trackTitle?: string, trackArtist?: string, source?: string, previewUrl?: string } | null>(null);

  // Repeat & Shuffle state
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>(() => {
    const saved = localStorage.getItem('muziso_repeat_mode');
    return (saved as 'off' | 'all' | 'one') || 'off';
  });
  const [isShuffle, setIsShuffle] = useState<boolean>(() => {
    const saved = localStorage.getItem('muziso_shuffle');
    return saved ? JSON.parse(saved) : false;
  });
  const [shuffledNextTrack, setShuffledNextTrack] = useState<any | null>(null);
  const [originalPlaylistContext, setOriginalPlaylistContext] = useState<string | null>(null);
  const [originalPlaylistTracks, setOriginalPlaylistTracks] = useState<any[]>([]);

  useEffect(() => {
    localStorage.setItem('muziso_repeat_mode', repeatMode);
  }, [repeatMode]);

  useEffect(() => {
    localStorage.setItem('muziso_shuffle', JSON.stringify(isShuffle));
  }, [isShuffle]);



  const toggleRepeat = useCallback(() => {
    setRepeatMode(prev => {
      if (prev === 'off') return 'all';
      if (prev === 'all') return 'one';
      return 'off';
    });
  }, []);




  useEffect(() => {
    localStorage.setItem('muziso_auto_loop_liked', JSON.stringify(autoLoopLiked));
  }, [autoLoopLiked]);

  useEffect(() => {
    localStorage.setItem('muziso_view_mode_v2', viewMode);
  }, [viewMode]);

  useEffect(() => {
    localStorage.setItem('muziso_video_mode', JSON.stringify(videoMode));
  }, [videoMode]);

  // Extract YouTube video ID from the current track (if applicable)
  const getYouTubeVideoId = (track: any): string | null => {
    if (!track) return null;
    if (track.source === 'youtube' && track.id) {
      return track.id.replace('yt-', '');
    }
    return null;
  };

  const currentTrack = tracks.find(t => t.filepath === currentTrackPath);

  // Helper to get track info for player
  let playerTrack = currentTrack;
  if (!playerTrack && externalTrack && currentTrackPath) {
    // If we're not playing a library track, and we have an external track in state, 
    // it must be the one we're currently streaming. This is more resilient than path string matching.
    playerTrack = externalTrack;
  }

  const toggleShuffle = useCallback(() => {
    setIsShuffle(prev => {
      const nextShuffle = !prev;
      
      if (nextShuffle) {
        // Shuffling the remaining queue
        setQueue(currentQueue => {
          const shuffled = [...currentQueue];
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
          }
          return shuffled;
        });
      } else {
        // Unshuffling the remaining queue using original playlist order
        if (originalPlaylistTracks.length > 0 && playerTrack) {
          const currentIdx = originalPlaylistTracks.findIndex((t: any) => isSameTrack(t, playerTrack));
          if (currentIdx !== -1) {
            const upcoming = originalPlaylistTracks.slice(currentIdx + 1).map((t: any) => ({
              ...t,
              playbackContext: 'queue'
            }));
            setQueue(upcoming);
          }
        }
      }
      
      return nextShuffle;
    });
  }, [originalPlaylistTracks, playerTrack]);

  const [recentlyPlayed, setRecentlyPlayed] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem('muziso_recently_played') || localStorage.getItem('muziso_recent_plays');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const handleClearRecentPlays = useCallback(() => {
    setRecentlyPlayed([]);
    try {
      localStorage.removeItem('muziso_recently_played');
      localStorage.removeItem('muziso_recent_plays');
      localStorage.removeItem('muziso_search_history');
      invoke('clear_stream_cache').catch(() => {});
    } catch (e) {}
  }, []);

  useEffect(() => {
    if (!isShuffle) {
      setShuffledNextTrack(null);
      return;
    }

    // Determine current playlist
    if (externalTrack) {
      const isLikedContext = externalTrack.playbackContext === 'liked';
      const isRecentContext = externalTrack.playbackContext === 'recent';
      const isPlaylistContext = externalTrack.playbackContext?.startsWith('playlist-');
      const isExternalPlaylistContext = externalTrack.playbackContext === 'external-playlist';
      
      let playlist = isLikedContext 
        ? likedTracks 
        : (isRecentContext 
            ? recentlyPlayed 
            : (isExternalPlaylistContext 
                ? externalPlaylistTracks 
                : searchResults));
      if (isPlaylistContext) {
        const plId = externalTrack.playbackContext.replace('playlist-', '');
        const pl = playlists.find(p => p.id === plId);
        playlist = pl ? pl.tracks : [];
      }

      if (playlist.length > 1) {
        const currentIdx = playlist.findIndex((t: any) => isSameTrack(t, externalTrack));
        let nextIdx = currentIdx;
        let attempts = 0;
        while (nextIdx === currentIdx && attempts < 20) {
          nextIdx = Math.floor(Math.random() * playlist.length);
          attempts++;
        }
        setShuffledNextTrack({
          ...playlist[nextIdx],
          playbackContext: externalTrack.playbackContext
        });
      } else if (playlist.length === 1) {
        setShuffledNextTrack({
          ...playlist[0],
          playbackContext: externalTrack.playbackContext
        });
      } else {
        setShuffledNextTrack(null);
      }
    } else if (currentTrackPath && tracks.length > 0) {
      const currentIdx = tracks.findIndex(t => t.filepath === currentTrackPath);
      let nextIdx = currentIdx;
      let attempts = 0;
      while (nextIdx === currentIdx && attempts < 20) {
        nextIdx = Math.floor(Math.random() * tracks.length);
        attempts++;
      }
      if (nextIdx >= 0 && nextIdx < tracks.length) {
        const localT = tracks[nextIdx];
        setShuffledNextTrack({
          id: localT.filepath,
          title: localT.title || localT.filepath.split(/[/\\]/).pop() || 'Local Track',
          artist: localT.artist || 'Local Library',
          artwork_url: coverArt || undefined,
          source: 'local',
          filepath: localT.filepath,
          playbackContext: 'local'
        });
      } else {
        setShuffledNextTrack(null);
      }
    } else {
      setShuffledNextTrack(null);
    }
  }, [isShuffle, externalTrack, likedTracks, recentlyPlayed, externalPlaylistTracks, searchResults, playlists, currentTrackPath, tracks, coverArt]);

  const dailyMixes = useMemo(() => {
    const mixes: { id: string; title: string; subtitle: string; artwork_url: string; tracks: any[] }[] = [];
    
    // 1. Build a strict set of keys for tracks the user has ALREADY listened to or liked
    const listenedKeys = new Set<string>();
    likedTracks.forEach((t: any) => {
      if (t.id) listenedKeys.add(String(t.id).toLowerCase());
      if (t.filepath) listenedKeys.add(String(t.filepath).toLowerCase());
      if (t.title) listenedKeys.add(t.title.toLowerCase().trim());
    });
    recentlyPlayed.forEach((t: any) => {
      if (t.id) listenedKeys.add(String(t.id).toLowerCase());
      if (t.filepath) listenedKeys.add(String(t.filepath).toLowerCase());
      if (t.title) listenedKeys.add(t.title.toLowerCase().trim());
    });
    tracks.forEach((t: any) => {
      if (t.filepath) listenedKeys.add(String(t.filepath).toLowerCase());
      if (t.title) listenedKeys.add(t.title.toLowerCase().trim());
    });

    // 2. Analyze top favorite artists & listening history
    const allUserTracks = [...likedTracks, ...recentlyPlayed];
    const uniqueUserTracks = allUserTracks.filter((v, i, a) => 
      a.findIndex(t => (t.id || t.filepath) === (v.id || v.filepath)) === i
    );
    const favArtists = Array.from(
      new Set(uniqueUserTracks.map(t => t.artist).filter(b => b && b.trim().length > 0))
    ).slice(0, 4);
    const favArtistsStr = favArtists.length > 0 ? favArtists.join(', ') : '';

    // 3. Convert candidate recommendation tracks and EXCLUDE any already listened songs
    const allCandidates = trendingNews.map(t => ({
      ...t,
      id: `saavn-${t.title}-${t.artist}`,
      title: t.title,
      artist: t.artist,
      artwork_url: t.artwork_url,
      source: 'spotify' as const
    }));

    const unlistenedCandidates = allCandidates.filter(t => {
      const titleKey = (t.title || '').toLowerCase().trim();
      const idKey = (t.id || '').toLowerCase();
      return titleKey && !listenedKeys.has(titleKey) && !listenedKeys.has(idKey);
    });

    // Fallback candidates if listener has played almost everything
    const candidatePool = unlistenedCandidates.length > 0 ? unlistenedCandidates : allCandidates;

    // Separate into taste categories
    const artistMatches = candidatePool.filter(t => 
      favArtists.some(artist => t.artist.toLowerCase().includes(artist.toLowerCase()))
    );

    // Mix 1: Artist & Style Taste Mix (Unplayed songs from or matching favorite artists)
    const mix1Tracks = [
      ...artistMatches,
      ...candidatePool.slice(0, 15)
    ].filter((v, i, a) => a.findIndex(t => t.id === v.id) === i).slice(0, 15);

    mixes.push({
      id: 'daily-mix-1',
      title: 'Daily Mix 1',
      subtitle: favArtistsStr ? `Fresh unheard tracks matching ${favArtistsStr}.` : 'Fresh recommendations tailored to your taste.',
      artwork_url: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=400',
      tracks: mix1Tracks
    });

    // Mix 2: Upbeat Taste & Vibe Mix (Unplayed high energy recommendations matching taste)
    const mix2Tracks = candidatePool
      .slice(10, 30)
      .sort(() => 0.5 - Math.random())
      .slice(0, 15);

    mixes.push({
      id: 'daily-mix-2',
      title: 'Daily Mix 2',
      subtitle: 'Unheard upbeat hits selected for your listening profile.',
      artwork_url: 'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=400',
      tracks: mix2Tracks.length > 0 ? mix2Tracks : candidatePool.slice(0, 10)
    });

    // Mix 3: Taste Discovery & Deep Cuts (New releases and hidden gems in listener's genre)
    const mix3Tracks = candidatePool.slice(20, 40).slice(0, 15);

    mixes.push({
      id: 'daily-mix-3',
      title: 'Daily Mix 3',
      subtitle: 'Discover new releases and hidden gems in your favorite style.',
      artwork_url: 'https://images.unsplash.com/photo-1501386761578-eac5c94b800a?w=400',
      tracks: mix3Tracks.length > 0 ? mix3Tracks : candidatePool.slice(5, 15)
    });

    return mixes;
  }, [likedTracks, recentlyPlayed, tracks, trendingNews]);

  const quickPicksScrollRef = useRef<HTMLDivElement>(null);
  
  const scrollQuickPicks = (direction: 'left' | 'right') => {
    if (!quickPicksScrollRef.current) return;
    const scrollAmount = direction === 'left' ? -380 : 380;
    quickPicksScrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
  };

  const quickPicksTracks = useMemo(() => {
    const combined: any[] = [];
    const seen = new Set<string>();

    const addTrack = (t: any) => {
      const title = t.title || t.name || '';
      const artist = t.artist || '';
      const key = `${title.toLowerCase().trim()}-${artist.toLowerCase().trim()}`;
      if (title && !seen.has(key)) {
        seen.add(key);
        combined.push({
          ...t,
          id: t.id || `qp-${title}-${artist}`,
          title,
          artist,
          artwork_url: t.artwork_url || coverArt || "",
          source: t.source || 'spotify',
          album: t.album && t.album !== 'YouTube' && t.album !== 'YouTube Music Pick' && t.album !== 'Your History' ? t.album : '',
          duration_ms: t.duration_ms || 0
        });
      }
    };

    // 1. Trending recommendations pool ONLY (NO play history!)
    const newsPool: any[] = [];
    trendingNews.forEach(t => newsPool.push(t));

    // 2. User liked tracks pool
    const likedPool: any[] = [];
    likedTracks.forEach(t => likedPool.push(t));

    let newsIdx = 0;
    let likedIdx = 0;

    // Interleave trending recommendations and liked tracks up to 60 (NO history)
    while ((newsIdx < newsPool.length || likedIdx < likedPool.length) && combined.length < 60) {
      if (newsIdx < newsPool.length) {
        addTrack(newsPool[newsIdx++]);
      }
      if (likedIdx < likedPool.length) {
        addTrack(likedPool[likedIdx++]);
      }
    }

    // Fill remaining with news pool
    while (newsIdx < newsPool.length && combined.length < 60) {
      addTrack(newsPool[newsIdx++]);
    }

    return combined;
  }, [likedTracks, trendingNews, coverArt]);

  const handlePlayAllQuickPicks = () => {
    if (quickPicksTracks.length === 0) return;
    const firstTrack = quickPicksTracks[0];
    const upcomingQueue = quickPicksTracks.slice(1).map(t => ({ ...t, playbackContext: 'queue' }));
    setOriginalPlaylistContext('quick-picks');
    setOriginalPlaylistTracks(quickPicksTracks);
    setQueue(upcomingQueue);
    if (!firstTrack.source || firstTrack.source === 'local') {
      handlePlayLocalTrack(firstTrack.filepath || firstTrack.id);
    } else {
      handleStreamExternalAudio(firstTrack, 'search');
    }
  };

  const addToRecentlyPlayed = useCallback((track: any) => {
    if (!track || !track.title) return;
    const trackObj = {
      id: track.id || track.filepath || track.title,
      title: track.title,
      artist: track.artist || 'Unknown Artist',
      album: track.album || '',
      duration_ms: track.duration_ms || 0,
      artwork_url: track.artwork_url || `https://picsum.photos/seed/${encodeURIComponent(track.title)}/200`,
      source: track.source || 'external',
      stream_url: track.stream_url || track.filepath || track.id,
      filepath: track.filepath
    };
    setRecentlyPlayed(prev => {
      const filtered = prev.filter(t => (t.id || t.title) !== (trackObj.id || trackObj.title));
      const updated = [trackObj, ...filtered].slice(0, 10);
      try {
        localStorage.setItem('muziso_recently_played', JSON.stringify(updated));
        localStorage.setItem('muziso_recent_plays', JSON.stringify(updated));
      } catch { }
      return updated;
    });
  }, []);

  const activeArtwork = playerTrack?.artwork_url || coverArt;
  const dynamicTheme = useDominantColor(activeArtwork);

  // Inject song-color CSS variables onto :root so the whole app vibes with the track
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--theme-r', String(dynamicTheme.r));
    root.style.setProperty('--theme-g', String(dynamicTheme.g));
    root.style.setProperty('--theme-b', String(dynamicTheme.b));
    root.style.setProperty('--theme-hex', dynamicTheme.hex);
    root.style.setProperty('--theme-accent', dynamicTheme.accentColor);
    root.style.setProperty('--theme-glow', `rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.18)`);
    root.style.setProperty('--theme-glow-strong', `rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.35)`);
    root.style.setProperty('--theme-border', `rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.22)`);
  }, [dynamicTheme]);

  // ── Context Menu ────────────────────────────────────────────────────────────
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);

  const openContextMenu = useCallback((e: React.MouseEvent, track: ContextMenuTrack, playlistId?: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, track, playlistId });
  }, []);

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  const [queue, setQueue] = useState<ContextMenuTrack[]>([]);
  const [queueToast, setQueueToast] = useState<string | null>(null);

  const handleContextAddToQueue = useCallback((track: ContextMenuTrack) => {
    setQueue(prev => [...prev, track]);
    setQueueToast(`"${track.title}" added to queue`);
    setTimeout(() => setQueueToast(null), 2500);
  }, []);

  const handleContextLike = useCallback((track: ContextMenuTrack) => {
    toggleLike(track as any, undefined);
  }, [toggleLike]);

  const handleContextCopyTitle = useCallback((track: ContextMenuTrack) => {
    navigator.clipboard.writeText(`${track.title}${track.artist ? ` - ${track.artist}` : ''}`).catch(() => {});
  }, []);

  const openArtistPage = useCallback((artistName: string) => {
    if (!artistName) return;
    const clean = artistName.split(',')[0].split('&')[0].trim();
    if (clean) {
      if (activeTab === 'listen' || activeTab === 'browse' || activeTab === 'library') {
        setPrevTab(activeTab as any);
      }
      setSelectedArtistName(clean);
      setActiveTab('artist');
    }
  }, [activeTab]);

  const handleContextSearchArtist = useCallback((artistName: string) => {
    if (artistName) { openArtistPage(artistName); }
  }, [openArtistPage]);

  // Per-track lyrics offset persistence
  const handleLyricsOffsetChange = useCallback((offset: number) => {
    setLyricsOffsetMs(offset);
    const key = playerTrack?.id || playerTrack?.filepath || currentTrackPath;
    if (key) {
      try {
        const stored = JSON.parse(localStorage.getItem('muziso_lyrics_offsets') || '{}');
        stored[key] = offset;
        localStorage.setItem('muziso_lyrics_offsets', JSON.stringify(stored));
      } catch { }
    }
  }, [playerTrack?.id, playerTrack?.filepath, currentTrackPath]);

  // Sync active track to Discord Rich Presence
  useEffect(() => {
    const syncDiscord = async () => {
      if (!isPlaying || !playerTrack) {
        await invoke('clear_discord_activity').catch(() => { });
        return;
      }

      const payload = {
        title: stripExtension(playerTrack.title),
        artist: playerTrack.artist,
        durationMs: (playerTrack.duration_ms && playerTrack.duration_ms > 0) ? playerTrack.duration_ms : (durationMs || 0),
        artworkUrl: playerTrack.artwork_url || coverArt || null
      };

      await invoke('set_discord_activity', payload).catch(e => {
        console.warn("Discord RPC failed or not connected", e);
      });
    };

    syncDiscord();
  }, [isPlaying, playerTrack, durationMs]);

  // Fetch official cover image from Spotify if missing or placeholder
  useEffect(() => {
    async function fetchCoverArtwork() {
      if (playerTrack) {
        try {
          const query = (playerTrack.source === 'spotify' || playerTrack.id?.startsWith('sp-'))
            ? (playerTrack.stream_url || playerTrack.id || `${playerTrack.title} ${playerTrack.artist}`)
            : `${playerTrack.title} ${playerTrack.artist}`;

          const spotifyCover = await invoke<string>('fetch_spotify_cover', { query });
          if (spotifyCover) {
            setCoverArt(spotifyCover);
            return;
          }
        } catch (e) {
          // Spotify fetch failed or returned no result
        }
      }
    }
    fetchCoverArtwork();
  }, [playerTrack]);

  // Pre-fetch Trending News and Releases
  useEffect(() => {
    let mounted = true;
    const safetyTimer = setTimeout(() => {
      if (mounted) setTrendingNewsLoading(false);
    }, 2500);

    // Fetch recent plays list
    let recentPlaysList: string[] = [];
    try {
      const saved = localStorage.getItem('muziso_recently_played') || localStorage.getItem('muziso_recent_plays');
      if (saved) {
        const parsed = JSON.parse(saved);
        recentPlaysList = parsed.map((t: any) => `${t.title} ${t.artist}`);
      }
    } catch (e) {}

    invoke<NewsResponse>('get_music_news', { recentPlays: recentPlaysList })
      .then(data => {
        if (mounted) {
          clearTimeout(safetyTimer);
          if (data?.songs && data.songs.length > 0) {
            setTrendingNews(data.songs);
          }
          if (data?.playlists && data.playlists.length > 0) {
            setTrendingPlaylists(data.playlists);
          }
          setTrendingNewsLoading(false);
        }
      })
      .catch(err => {
        console.error("Failed to fetch news:", err);
        if (mounted) {
          clearTimeout(safetyTimer);
          setTrendingNewsLoading(false);
        }
      });

    return () => {
      mounted = false;
      clearTimeout(safetyTimer);
    };
  }, []);

  // Save Playlists to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('muziso_playlists', JSON.stringify(playlists));
    } catch (e) {}
  }, [playlists]);

  // Playlist management helper functions
  const createPlaylist = (name: string) => {
    if (!name.trim()) return;
    const newPlaylist = {
      id: 'pl-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      name: name.trim(),
      artwork_url: `https://picsum.photos/seed/${encodeURIComponent(name.trim())}/400`,
      tracks: [],
      createdAt: Date.now()
    };
    setPlaylists(prev => [newPlaylist, ...prev]);
    return newPlaylist;
  };

  const deletePlaylist = (id: string) => {
    setPlaylists(prev => prev.filter(pl => pl.id !== id));
    if (selectedPlaylistId === id) {
      setSelectedPlaylistId(null);
      setActiveTab('library');
    }
  };

  const addTrackToPlaylist = (playlistId: string, track: any) => {
    setPlaylists(prev => prev.map(pl => {
      if (pl.id === playlistId) {
        // Normalise track object so it has a valid ID & source
        const trackId = track.id || track.filepath;
        if (!trackId) return pl;

        // Prevent duplicate songs in the same playlist
        if (pl.tracks.some((t: any) => (t.id || t.filepath) === trackId)) {
          return pl;
        }

        const normalizedTrack = {
          id: trackId,
          title: track.title || 'Unknown Title',
          artist: track.artist || 'Unknown Artist',
          album: track.album || '',
          artwork_url: track.artwork_url || track.artworkUrl || `https://picsum.photos/seed/${track.title || 'default'}/200`,
          duration_ms: track.duration_ms || track.durationMs || 0,
          source: track.source || 'local',
          filepath: track.filepath || track.stream_url || '',
          stream_url: track.stream_url || track.filepath || ''
        };

        const updatedTracks = [...pl.tracks, normalizedTrack];
        const artwork_url = pl.tracks.length === 0 && normalizedTrack.artwork_url ? normalizedTrack.artwork_url : pl.artwork_url;
        return { ...pl, tracks: updatedTracks, artwork_url };
      }
      return pl;
    }));
  };

  const removeTrackFromPlaylist = (playlistId: string, trackId: string) => {
    setPlaylists(prev => prev.map(pl => {
      if (pl.id === playlistId) {
        return {
          ...pl,
          tracks: pl.tracks.filter((t: any) => (t.id || t.filepath) !== trackId)
        };
      }
      return pl;
    }));
  };

  // Trigger search when query or source changes
  useEffect(() => {
    const timer = setTimeout(() => {
      performSearch(searchQuery, searchSource);
      if (searchQuery.trim()) {
        invoke<NewsPlaylist[]>('search_external_playlists', { query: searchQuery })
          .then(res => setSearchedPlaylists(res || []))
          .catch(() => setSearchedPlaylists([]));
      } else {
        setSearchedPlaylists([]);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [searchQuery, searchSource]);

  // Parse LRC format
  const parseLrc = (lrc: string) => {
    const lines = lrc.split('\n');
    const result: { timeMs: number, text: string }[] = [];
    const timeReg = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/;

    for (const line of lines) {
      const match = timeReg.exec(line);
      if (match) {
        const m = parseInt(match[1]);
        const s = parseInt(match[2]);
        const msStr = match[3].length === 2 ? match[3] + '0' : match[3];
        const ms = parseInt(msStr);
        const timeMs = (m * 60 * 1000) + (s * 1000) + ms;
        const text = line.replace(timeReg, '').trim();
        if (text) {
          result.push({ timeMs, text });
        }
      }
    }
    return result;
  };

  // Helper to get canonical playback URL for an external track (stripping expired direct CDN URLs)
  const isSameTrack = (a: any, b: any): boolean => {
    if (!a || !b) return false;
    const aId = a.id || a.filepath || a.stream_url || a.url;
    const bId = b.id || b.filepath || b.stream_url || b.url;
    if (aId && bId && aId === bId) return true;

    const cleanA = (aId || '').replace(/^(yt|sc|sp|saavn)-/, '');
    const cleanB = (bId || '').replace(/^(yt|sc|sp|saavn)-/, '');
    if (cleanA && cleanB && cleanA === cleanB) return true;

    if (a.title && b.title && a.title.toLowerCase().trim() === b.title.toLowerCase().trim()) {
      if (!a.artist || !b.artist || a.artist.toLowerCase().trim() === b.artist.toLowerCase().trim()) {
        return true;
      }
    }

    return false;
  };

  const getTrackPlaybackUrl = (track: any) => {
    if (!track) return '';
    if (track.url) return track.url;
    if (track.filepath) return track.filepath;
    const streamUrl = track.stream_url;
    if (streamUrl && (streamUrl.includes('googlevideo.com') || streamUrl.includes('sndcdn.com') || streamUrl.includes('cf-media.sndcdn.com'))) {
      const id = track.id || '';
      return (
        track.source === 'youtube' || id.startsWith('yt-') ? `https://www.youtube.com/watch?v=${id.replace('yt-', '')}` :
          track.source === 'soundcloud' || id.startsWith('sc-') ? `https://api-v2.soundcloud.com/tracks/${id.replace('sc-', '')}` :
            id.startsWith('sp-') ? `https://open.spotify.com/track/${id.replace('sp-', '')}` :
              track.id || ''
      );
    }
    return streamUrl || (
      track.source === 'youtube' || (track.id && track.id.startsWith('yt-')) ? `https://www.youtube.com/watch?v=${(track.id || '').replace('yt-', '')}` :
        track.source === 'soundcloud' || (track.id && track.id.startsWith('sc-')) ? `https://api-v2.soundcloud.com/tracks/${(track.id || '').replace('sc-', '')}` :
          (track.id && track.id.startsWith('sp-')) ? `https://open.spotify.com/track/${(track.id || '').replace('sp-', '')}` :
            track.id || ''
    );
  };

  const handleStreamExternalAudio = async (track: any, context: string = 'search', isExplicitUserChoice: boolean = true) => {
    if (isExplicitUserChoice) {
      isRetryingExternalTrackRef.current = false;
      setSearchQuery("");
    }
    lastAttemptedExternalTrackRef.current = { track, context, isExplicitUserChoice };
    handleStreamExternalAudioRef.current = handleStreamExternalAudio;

    let playContext = context;
    let newUpcomingQueue: any[] = [];

    if (context === 'liked' || context === 'external-playlist' || (typeof context === 'string' && context.startsWith('playlist-'))) {
      let playlistTracks: any[] = [];
      if (context === 'liked') {
        playlistTracks = likedTracks;
      } else if (context === 'external-playlist') {
        playlistTracks = externalPlaylistTracks;
      } else if (context.startsWith('playlist-')) {
        const plId = context.replace('playlist-', '');
        const pl = playlists.find((p: any) => p.id === plId);
        playlistTracks = pl ? pl.tracks : [];
      }

      if (playlistTracks.length > 0) {
        setOriginalPlaylistContext(context);
        setOriginalPlaylistTracks(playlistTracks);

        const currentIdx = playlistTracks.findIndex((t: any) => isSameTrack(t, track));
        if (currentIdx !== -1) {
          let upcoming = playlistTracks.slice(currentIdx + 1);
          
          if (isShuffle && upcoming.length > 1) {
            const shuffled = [...upcoming];
            for (let i = shuffled.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
            }
            upcoming = shuffled;
          }

          newUpcomingQueue = upcoming;
          setQueue(upcoming.map((t: any) => ({
            ...t,
            playbackContext: 'queue'
          })));
          playContext = 'queue';
        }
      }
    } else if (context !== 'queue') {
      setQueue([]);
      setOriginalPlaylistContext(null);
      setOriginalPlaylistTracks([]);
    }

    if (isExplicitUserChoice) {
      addToRecentlyPlayed(track);
    }
    // For liked tracks, check if we have a local download first
    let localPath = track.local_audio_path;

    // If no local_audio_path in metadata, check disk cache
    if (context === 'liked' && !localPath && track.id) {
      try {
        const cached = await invoke<string | null>('check_liked_cache', { trackId: track.id });
        if (cached) {
          localPath = cached;
          console.log("Offline: Found cached file on disk:", cached);
        }
      } catch (e) {
        console.error("Failed to check liked cache:", e);
      }
    }

    if (context === 'liked' && localPath) {
      setExternalTrack({
        ...track,
        title: track.title || 'Unknown Title',
        artist: track.artist || 'Unknown Artist',
        artwork_url: track.artwork_url || `https://picsum.photos/seed/${track.title || 'default'}/200`,
        album: track.album || '',
        duration_ms: track.duration_ms || 0,
        source: track.source || 'external',
        stream_url: localPath,
        playbackContext: playContext
      });
      try {
        await playTrack(localPath);
        setStreamError(null);
        return;
      } catch (e) {
        console.error("Failed to play local liked track, falling back to stream:", e);
      }
    }

    // Reconstruct a proper canonical source URL from track ID or getTrackPlaybackUrl
    let playbackUrl = getTrackPlaybackUrl(track);

    setExternalTrack({
      ...track,
      title: track.title || 'Unknown Title',
      artist: track.artist || 'Unknown Artist',
      artwork_url: track.artwork_url || `https://picsum.photos/seed/${track.title || 'default'}/200`,
      album: track.album || '',
      duration_ms: track.duration_ms || 0,
      source: track.source || 'external',
      stream_url: playbackUrl,
      playbackContext: playContext
    });
    const resolvedUrl = await streamExternalAudio(playbackUrl, track.source, track.id, track.title, track.artist);
    if (resolvedUrl) {
      const isPreview = resolvedUrl.startsWith('PREVIEW:');
      const actualUrl = isPreview ? resolvedUrl.replace('PREVIEW:', '') : resolvedUrl;
      setExternalTrack((prev: any) => prev ? { ...prev, stream_url: actualUrl } : null);

      if (isPreview) {
        const trackTitle = track.title || 'Unknown Track';
        const trackArtist = track.artist || 'Unknown Artist';
        setStreamError({
          message: `"${trackTitle}" is blocked by the distributor on SoundCloud. Playing 30-second preview.`,
          trackTitle,
          trackArtist,
          source: track.source,
          previewUrl: actualUrl
        });
        setTimeout(() => setStreamError(null), 15000);
      } else {
        setStreamError(null);
      }

      // Only fetch fresh recommendations if user explicitly played a new track (not autoplay) or if autoplay queue is low (<3)
      if (playContext !== 'autoplay') {
        fetchAutoplayRecommendations(track, false);
      } else if (autoplayRecommendations.length < 3) {
        fetchAutoplayRecommendations(track, true);
      }

      // Pre-resolve next track in queue/playlist in background for 0ms instant transition
      setTimeout(() => {
        let nextTrackToPreResolve: any = null;
        if (newUpcomingQueue.length > 0) {
          nextTrackToPreResolve = newUpcomingQueue[0];
        } else if (queue && queue.length > 0) {
          nextTrackToPreResolve = queue[0];
        } else if (externalPlaylistTracks && externalPlaylistTracks.length > 0) {
          const currentIdx = externalPlaylistTracks.findIndex((t: any) => isSameTrack(t, track));
          if (currentIdx !== -1 && currentIdx + 1 < externalPlaylistTracks.length) {
            nextTrackToPreResolve = externalPlaylistTracks[currentIdx + 1];
          }
        }
        if (nextTrackToPreResolve && nextTrackToPreResolve.source !== 'local') {
          const nextPlaybackUrl = getTrackPlaybackUrl(nextTrackToPreResolve);
          preResolveTrack(nextPlaybackUrl, nextTrackToPreResolve.title, nextTrackToPreResolve.artist);
        }
      }, 100);
    } else {
      // Stream completely failed: notify user and auto-skip to next track in queue!
      const trackTitle = track.title || 'Unknown Track';
      const trackArtist = track.artist || 'Unknown Artist';
      setStreamError({
        message: track.source === 'soundcloud'
          ? `"${trackTitle}" is unavailable on SoundCloud. Skipping...`
          : `Failed to stream "${trackTitle}". Skipping unplayable track...`,
        trackTitle,
        trackArtist,
        source: track.source
      });
      setTimeout(() => setStreamError(null), 5000);

      setTimeout(() => {
        if (handleNextTrackRef.current) handleNextTrackRef.current();
      }, 1200);
    }
  };

  // Clear externalTrack when playing a local track
  const handlePlayLocalTrack = (filepath: string, trackObj?: any) => {
    if (trackObj) {
      addToRecentlyPlayed(trackObj);
    } else {
      const t = tracks.find(item => item.filepath === filepath);
      if (t) addToRecentlyPlayed(t);
    }
    setExternalTrack(null);
    setQueue([]);
    setSearchQuery("");
    playTrack(filepath);
  };

  // Plays a song from the context menu — defined here so both handlePlayLocalTrack
  // and handleStreamExternalAudio are already in scope.
  const handleContextPlay = (track: ContextMenuTrack) => {
    if (!track.source || track.source === 'local') {
      handlePlayLocalTrack(track.filepath || track.id || '');
    } else {
      handleStreamExternalAudio(track as any, 'search');
    }
  };

  // Unified next/prev for both local and external tracks
  const handleNextTrack = useCallback(() => {
    setStreamError(null);
    if (repeatMode === 'one') {
      if (externalTrack) {
        handleStreamExternalAudio({ ...externalTrack, stream_url: getTrackPlaybackUrl(externalTrack) }, externalTrack.playbackContext, false);
      } else if (currentTrackPath) {
        playTrack(currentTrackPath);
      } else {
        seek(0);
      }
      return;
    }

    // 1. Check if there are user-queued tracks waiting to be played next!
    if (queue.length > 0) {
      const nextQueuedTrack = queue[0];
      setQueue(prev => prev.slice(1));
      handleStreamExternalAudio(
        { ...nextQueuedTrack, stream_url: getTrackPlaybackUrl(nextQueuedTrack) },
        (nextQueuedTrack as any).playbackContext || 'queue',
        false
      );
      if (nextQueuedTrack.artwork_url) {
        setCoverArt(nextQueuedTrack.artwork_url);
      }
      return;
    }

    // 1.25. If queue is empty but we have an active playlist and repeat is ON, repeat/loop!
    if (queue.length === 0 && originalPlaylistTracks.length > 0 && (repeatMode === 'all' || (autoLoopLiked && originalPlaylistContext === 'liked'))) {
      let nextTrack = null;
      let remainingTracks = [];
      
      if (isShuffle && originalPlaylistTracks.length > 1) {
        const nextIdx = Math.floor(Math.random() * originalPlaylistTracks.length);
        nextTrack = originalPlaylistTracks[nextIdx];
        
        const otherTracks = originalPlaylistTracks.filter((_, idx) => idx !== nextIdx);
        const shuffled = [...otherTracks];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        remainingTracks = shuffled;
      } else {
        nextTrack = originalPlaylistTracks[0];
        remainingTracks = originalPlaylistTracks.slice(1);
      }
      
      if (nextTrack) {
        setQueue(remainingTracks.map((t: any) => ({ ...t, playbackContext: 'queue' })));
        handleStreamExternalAudio(
          { ...nextTrack, stream_url: getTrackPlaybackUrl(nextTrack) },
          'queue',
          false
        );
        if (nextTrack.artwork_url) {
          setCoverArt(nextTrack.artwork_url);
        }
        return;
      }
    }

    // 1.5. If shuffle is ON and we pre-calculated the next track, play it!
    if (isShuffle && shuffledNextTrack) {
      const next = shuffledNextTrack;
      if (next.source === 'local') {
        playTrack(next.filepath);
      } else {
        handleStreamExternalAudio(
          { ...next, stream_url: getTrackPlaybackUrl(next) },
          next.playbackContext,
          false
        );
        if (next.artwork_url) {
          setCoverArt(next.artwork_url);
        }
      }
      return;
    }

    // 1.75. Autoplay System: automatically transition to similar recommended tracks when playlist ends
    if (autoplayEnabled) {
      if (autoplayRecommendations.length > 0) {
        const nextAuto = autoplayRecommendations[0];
        setAutoplayRecommendations(prev => prev.slice(1));
        handleStreamExternalAudio(
          { ...nextAuto, stream_url: getTrackPlaybackUrl(nextAuto) },
          'autoplay',
          false
        );
        if (nextAuto.artwork_url) {
          setCoverArt(nextAuto.artwork_url);
        }
        setQueueToast(`✨ Autoplay: ${nextAuto.title} - ${nextAuto.artist}`);
        setTimeout(() => setQueueToast(null), 4000);
        return;
      }
    }



    if (externalTrack) {
      const isLikedContext = externalTrack.playbackContext === 'liked';
      const isRecentContext = externalTrack.playbackContext === 'recent';
      const isPlaylistContext = externalTrack.playbackContext?.startsWith('playlist-');
      const isExternalPlaylistContext = externalTrack.playbackContext === 'external-playlist';
      
      let playlist = isLikedContext 
        ? likedTracks 
        : (isRecentContext 
            ? recentlyPlayed 
            : (isExternalPlaylistContext 
                ? externalPlaylistTracks 
                : searchResults));
      if (isPlaylistContext) {
        const plId = externalTrack.playbackContext.replace('playlist-', '');
        const pl = playlists.find(p => p.id === plId);
        playlist = pl ? pl.tracks : [];
      }

      if (playlist.length > 0) {
        let nextIdx = -1;
        const currentIdx = playlist.findIndex((t: any) => isSameTrack(t, externalTrack));

        if (isShuffle && playlist.length > 1) {
          do {
            nextIdx = Math.floor(Math.random() * playlist.length);
          } while (nextIdx === currentIdx);
        } else {
          nextIdx = currentIdx + 1;
          if (nextIdx >= playlist.length) {
            if (repeatMode === 'all' || (autoLoopLiked && isLikedContext)) {
              nextIdx = 0;
            } else {
              nextIdx = -1;
            }
          }
        }

        if (nextIdx >= 0 && nextIdx < playlist.length) {
          const next: any = playlist[nextIdx];
          handleStreamExternalAudio({ ...next, stream_url: getTrackPlaybackUrl(next) }, externalTrack.playbackContext, false);
          setCoverArt(next.artwork_url);
        }
      } else {
        playNext(tracks);
      }
    } else {
      if (tracks.length > 0) {
        let nextIdx = -1;
        const currentIdx = tracks.findIndex(t => t.filepath === currentTrackPath);

        if (isShuffle && tracks.length > 1) {
          do {
            nextIdx = Math.floor(Math.random() * tracks.length);
          } while (nextIdx === currentIdx);
        } else {
          nextIdx = currentIdx + 1;
          if (nextIdx >= tracks.length) {
            if (repeatMode === 'all') {
              nextIdx = 0;
            } else {
              nextIdx = -1;
            }
          }
        }

        if (nextIdx >= 0 && nextIdx < tracks.length) {
          playTrack(tracks[nextIdx].filepath);
        }
      }
    }
  }, [repeatMode, queue, externalTrack, likedTracks, searchResults, externalPlaylistTracks, isShuffle, shuffledNextTrack, originalPlaylistTracks, originalPlaylistContext, autoLoopLiked, tracks, currentTrackPath, seek, streamExternalAudio, playNext, playTrack, autoplayRecommendations, setAutoplayRecommendations]);

  const [autoplayEnabled, setAutoplayEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem('muziso_autoplay_enabled');
    return saved ? JSON.parse(saved) : true;
  });

  useEffect(() => {
    localStorage.setItem('muziso_autoplay_enabled', JSON.stringify(autoplayEnabled));
  }, [autoplayEnabled]);

  const fetchAutoplayRecommendations = useCallback(async (track: any, append: boolean = false) => {
    if (!track || !track.title) return;
    setIsFetchingAutoplay(true);

    if (track.title) {
      playedAutoplayIdsRef.current.add(track.title.toLowerCase().trim());
      if (track.id) playedAutoplayIdsRef.current.add(String(track.id).toLowerCase());
    }

    try {
      const rawArtist = track.artist || track.title;
      const cleanArtist = rawArtist.split(',')[0].split('&')[0].trim();
      let recs: any[] = [];

      if (cleanArtist) {
        try {
          const artistHits = await invoke<NewsTrack[]>('fetch_artist_top_hits', { artistName: cleanArtist });
          if (artistHits && artistHits.length > 0) {
            recs = artistHits.map(t => ({
              id: t.url || `saavn-${t.title}-${t.artist}`,
              title: t.title,
              artist: t.artist,
              artwork_url: t.artwork_url,
              source: 'spotify' as const
            }));
          }
        } catch (e) {
          console.warn("Autoplay: Failed to fetch artist top hits:", e);
        }
      }

      if (trendingNews && trendingNews.length > 0) {
        const newsItems = trendingNews.map(t => ({
          id: t.url || `saavn-${t.title}-${t.artist}`,
          title: t.title,
          artist: t.artist,
          artwork_url: t.artwork_url,
          source: 'spotify' as const
        }));
        recs = [...recs, ...newsItems];
      }

      // Filter out any songs that have ALREADY been played in this session
      const unplayed = recs.filter((t: any) => {
        const titleKey = (t.title || '').toLowerCase().trim();
        const idKey = (t.id || '').toLowerCase();
        return titleKey && !playedAutoplayIdsRef.current.has(titleKey) && !playedAutoplayIdsRef.current.has(idKey) && !isSameTrack(t, track);
      });

      // Randomly shuffle unplayed recommendations to break fixed-order playback loops
      const shuffled = [...unplayed];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }

      if (append) {
        setAutoplayRecommendations(prev => {
          const existingKeys = new Set(prev.map((t: any) => (t.title || '').toLowerCase().trim()));
          const newUnique = shuffled.filter((t: any) => !existingKeys.has((t.title || '').toLowerCase().trim()));
          return [...prev, ...newUnique];
        });
      } else {
        setAutoplayRecommendations(shuffled);
      }
    } catch (e) {
      console.error("Autoplay fetch error:", e);
    } finally {
      setIsFetchingAutoplay(false);
    }
  }, [trendingNews]);

  const getAutoplayTrack = useCallback(() => {
    if (repeatMode === 'one' && playerTrack) {
      return playerTrack;
    }

    if (isShuffle && shuffledNextTrack) {
      return shuffledNextTrack;
    }

    if (externalTrack) {
      const isLikedContext = externalTrack.playbackContext === 'liked';
      const isRecentContext = externalTrack.playbackContext === 'recent';
      const isPlaylistContext = externalTrack.playbackContext?.startsWith('playlist-');
      const isExternalPlaylistContext = externalTrack.playbackContext === 'external-playlist';
      
      let playlist = isLikedContext 
        ? likedTracks 
        : (isRecentContext 
            ? recentlyPlayed 
            : (isExternalPlaylistContext 
                ? externalPlaylistTracks 
                : searchResults));
      if (isPlaylistContext) {
        const plId = externalTrack.playbackContext.replace('playlist-', '');
        const pl = playlists.find(p => p.id === plId);
        playlist = pl ? pl.tracks : [];
      }

      if (playlist.length > 0) {
        let nextIdx = -1;
        const currentIdx = playlist.findIndex((t: any) => isSameTrack(t, externalTrack));

        if (isShuffle && playlist.length > 1) {
          nextIdx = (currentIdx + 1) % playlist.length;
        } else {
          nextIdx = currentIdx + 1;
          if (nextIdx >= playlist.length) {
            if (repeatMode === 'all' || (autoLoopLiked && isLikedContext)) {
              nextIdx = 0;
            } else {
              nextIdx = -1;
            }
          }
        }

        if (nextIdx >= 0 && nextIdx < playlist.length) {
          return {
            ...playlist[nextIdx],
            playbackContext: externalTrack.playbackContext
          };
        }
      }
    } else if (currentTrackPath) {
      if (tracks.length > 0) {
        let nextIdx = -1;
        const currentIdx = tracks.findIndex(t => t.filepath === currentTrackPath);

        if (isShuffle && tracks.length > 1) {
          nextIdx = (currentIdx + 1) % tracks.length;
        } else {
          nextIdx = currentIdx + 1;
          if (nextIdx >= tracks.length) {
            if (repeatMode === 'all') {
              nextIdx = 0;
            } else {
              nextIdx = -1;
            }
          }
        }

        if (nextIdx >= 0 && nextIdx < tracks.length) {
          const localT = tracks[nextIdx];
          return {
            id: localT.filepath,
            title: localT.title || localT.filepath.split(/[/\\]/).pop() || 'Local Track',
            artist: localT.artist || 'Local Library',
            artwork_url: coverArt || undefined,
            source: 'local',
            filepath: localT.filepath,
            playbackContext: 'local'
          };
        }
      }
    }

    return null;
  }, [repeatMode, externalTrack, likedTracks, recentlyPlayed, externalPlaylistTracks, searchResults, playlists, isShuffle, shuffledNextTrack, autoLoopLiked, currentTrackPath, tracks, coverArt, playerTrack, autoplayRecommendations]);

  useEffect(() => {
    handleNextTrackRef.current = handleNextTrack;
  });

  const handlePrevTrack = useCallback(() => {
    if (positionMs > 3000) {
      seek(0);
      return;
    }

    if (repeatMode === 'one') {
      if (externalTrack) {
        handleStreamExternalAudio({ ...externalTrack, stream_url: getTrackPlaybackUrl(externalTrack) }, externalTrack.playbackContext, false);
      } else if (currentTrackPath) {
        playTrack(currentTrackPath);
      } else {
        seek(0);
      }
      return;
    }

    if (externalTrack) {
      const isQueue = externalTrack.playbackContext === 'queue';
      
      let playlist = [];
      let context = externalTrack.playbackContext;
      
      if (isQueue && originalPlaylistTracks.length > 0) {
        playlist = originalPlaylistTracks;
        context = originalPlaylistContext || 'queue';
      } else {
        const isLikedContext = externalTrack.playbackContext === 'liked';
        const isRecentContext = externalTrack.playbackContext === 'recent';
        const isPlaylistContext = externalTrack.playbackContext?.startsWith('playlist-');
        const isExternalPlaylistContext = externalTrack.playbackContext === 'external-playlist';

        playlist = isLikedContext 
          ? likedTracks 
          : (isRecentContext 
              ? recentlyPlayed 
              : (isExternalPlaylistContext 
                  ? externalPlaylistTracks 
                  : searchResults));
        if (isPlaylistContext) {
          const plId = externalTrack.playbackContext.replace('playlist-', '');
          const pl = playlists.find(p => p.id === plId);
          playlist = pl ? pl.tracks : [];
        }
      }

      if (playlist.length > 0) {
        let prevIdx = -1;
        const currentIdx = playlist.findIndex((t: any) => isSameTrack(t, externalTrack));

        if (isShuffle && playlist.length > 1) {
          do {
            prevIdx = Math.floor(Math.random() * playlist.length);
          } while (prevIdx === currentIdx);
        } else {
          prevIdx = currentIdx - 1;
          if (prevIdx < 0) {
            if (repeatMode === 'all' || context === 'liked') {
              prevIdx = playlist.length - 1;
            } else {
              prevIdx = -1;
            }
          }
        }

        if (prevIdx >= 0 && prevIdx < playlist.length) {
          const prev: any = playlist[prevIdx];
          
          if (isQueue) {
            const nextTracks = playlist.slice(prevIdx + 1);
            if (isShuffle && nextTracks.length > 1) {
              const shuffled = [...nextTracks];
              for (let i = shuffled.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
              }
              setQueue(shuffled.map((t: any) => ({ ...t, playbackContext: 'queue' })));
            } else {
              setQueue(nextTracks.map((t: any) => ({ ...t, playbackContext: 'queue' })));
            }
          }
          
          handleStreamExternalAudio({ ...prev, stream_url: getTrackPlaybackUrl(prev) }, context);
          setCoverArt(prev.artwork_url);
        }
      } else {
        playPrev(tracks);
      }
    } else {
      if (tracks.length > 0) {
        let prevIdx = -1;
        const currentIdx = tracks.findIndex(t => t.filepath === currentTrackPath);

        if (isShuffle && tracks.length > 1) {
          do {
            prevIdx = Math.floor(Math.random() * tracks.length);
          } while (prevIdx === currentIdx);
        } else {
          prevIdx = currentIdx - 1;
          if (prevIdx < 0) {
            if (repeatMode === 'all') {
              prevIdx = tracks.length - 1;
            } else {
              prevIdx = -1;
            }
          }
        }

        if (prevIdx >= 0 && prevIdx < tracks.length) {
          playTrack(tracks[prevIdx].filepath);
        }
      }
    }
  }, [positionMs, repeatMode, externalTrack, likedTracks, searchResults, externalPlaylistTracks, isShuffle, originalPlaylistTracks, originalPlaylistContext, tracks, currentTrackPath, seek, handleStreamExternalAudio, playPrev, playTrack]);

  onNextRef.current = handleNextTrack;
  onPrevRef.current = handlePrevTrack;
  onTogglePlayRef.current = () => togglePause();

  const handleUploadLyrics = async () => {
    if (!playerTrack) return;
    try {
      const selected = await open({
        multiple: false,
        filters: [{
          name: 'Lyrics',
          extensions: ['lrc', 'srt', 'vtt', 'txt']
        }]
      });

      if (selected && typeof selected === 'string') {
        const content = await invoke<string>('read_text_file', { path: selected });

        // Update backend
        await invoke('update_track_lyrics', {
          trackId: playerTrack.id || '',
          filepath: playerTrack.filepath || null,
          lyrics: content
        });

        // Process for immediate UI update
        let finalLyrics = content;
        if (content.includes('-->')) {
          finalLyrics = await invoke<string>('convert_srt_vtt_to_lrc', { content });
        }

        const isSynced = finalLyrics.trim().startsWith('[');
        if (isSynced) {
          setParsedLyrics(parseLrc(finalLyrics));
          setLyricsData({ syncedLyrics: finalLyrics });
        } else {
          setParsedLyrics([]);
          setLyricsData({ plainLyrics: finalLyrics });
        }

        // Update the current playerTrack object in memory so it reflects the change if we re-render
        if (playerTrack) {
          (playerTrack as any).local_lyrics = finalLyrics;
        }
      }
    } catch (e) {
      console.error("Failed to upload lyrics:", e);
    }
  };

  useEffect(() => {
    let stale = false;
    if (playerTrack) {
      // Set initial/cached artwork immediately
      setCoverArt(playerTrack.artwork_url || `https://picsum.photos/seed/${playerTrack.title}/200`);

      // Fetch related autoplay recommendations in the background (only on explicit user track change or low queue)
      if ((playerTrack as any).playbackContext !== 'autoplay') {
        fetchAutoplayRecommendations(playerTrack, false);
      } else if (autoplayRecommendations.length < 3) {
        fetchAutoplayRecommendations(playerTrack, true);
      }

      // Fetch high-res artwork
      fetchAlbumArt(playerTrack.title, playerTrack.artist).then(url => {
        if (!stale && url) setCoverArt(url);
      });

      // Fetch lyrics
      let spotifyId = undefined;
      if (playerTrack.source === 'spotify' || (playerTrack as any).id?.startsWith('sp-')) {
        let rawId = (playerTrack as any).id.replace('sp-', '');
        const match = rawId.match(/track\/([a-zA-Z0-9]+)/);
        if (match) {
          spotifyId = match[1];
        } else {
          spotifyId = rawId;
        }
      }

      invoke('log_frontend', { msg: `App.tsx: Evaluating playerTrack for lyrics. source=${playerTrack.source}, raw_id=${playerTrack.id}, extracted_spotifyId=${spotifyId}` }).catch(() => { });

      fetchLyrics(playerTrack.title, playerTrack.artist, playerTrack.album, durationMs || playerTrack.duration_ms, spotifyId).then(data => {
        if (stale) return; // Track changed while fetching — discard stale result
        setLyricsData(data);
        // Restore per-track lyrics offset (or default to 0)
        const trackKey = playerTrack.id || playerTrack.filepath || currentTrackPath;
        let savedOffset = 0;
        if (trackKey) {
          try {
            const stored = JSON.parse(localStorage.getItem('nekobeat_lyrics_offsets') || '{}');
            if (typeof stored[trackKey] === 'number') savedOffset = stored[trackKey];
          } catch { }
        }
        setLyricsOffsetMs(savedOffset);

        const localIsSynced = playerTrack.local_lyrics && playerTrack.local_lyrics.trim().startsWith('[');

        if (localIsSynced && playerTrack.local_lyrics) {
          setParsedLyrics(parseLrc(playerTrack.local_lyrics));
        } else if (data && data.syncedLyrics) {
          setParsedLyrics(parseLrc(data.syncedLyrics));
        } else {
          setParsedLyrics([]);
        }
      });
    } else {
      setCoverArt(null);
      setLyricsData(null);
      setParsedLyrics([]);
    }
    return () => { stale = true; };
  }, [playerTrack?.id, playerTrack?.filepath, currentTrackPath, fetchAutoplayRecommendations]);

  // Sync Play/Pause State with Native Windows Taskbar Thumbnail Preview Buttons
  useEffect(() => {
    invoke('update_taskbar_playback_state', { isPlaying }).catch(() => { });
  }, [isPlaying]);

  const togglePauseRef = useRef(togglePause);
  useEffect(() => { togglePauseRef.current = togglePause; }, [togglePause]);

  useEffect(() => { handleNextTrackRef.current = handleNextTrack; }, [handleNextTrack]);

  const handlePrevTrackRef = useRef(handlePrevTrack);
  useEffect(() => { handlePrevTrackRef.current = handlePrevTrack; }, [handlePrevTrack]);

  const toggleLikeRef = useRef(toggleLike);
  useEffect(() => { toggleLikeRef.current = toggleLike; }, [toggleLike]);

  const playerTrackRef = useRef(playerTrack);
  useEffect(() => { playerTrackRef.current = playerTrack; }, [playerTrack]);

  const lyricsDataRef = useRef(lyricsData);
  useEffect(() => { lyricsDataRef.current = lyricsData; }, [lyricsData]);

  const lastAttemptedExternalTrackRef = useRef<{ track: any; context: string; isExplicitUserChoice: boolean } | null>(null);
  const isRetryingExternalTrackRef = useRef<boolean>(false);
  const handleStreamExternalAudioRef = useRef<any>(null);

  // Global Hardware Media Key & Taskbar Shortcut Listeners & Audio Error Listener (Subscribed ONCE on Mount)
  useEffect(() => {
    let unlistenPlayPause: (() => void) | null = null;
    let unlistenNext: (() => void) | null = null;
    let unlistenPrev: (() => void) | null = null;
    let unlistenLike: (() => void) | null = null;
    let unlistenError: (() => void) | null = null;
    let isCancelled = false;
    let lastEventTime = 0;

    const setupListeners = async () => {
      const u1 = await listen('shortcut-play-pause', () => {
        const now = Date.now();
        if (now - lastEventTime > 300) {
          lastEventTime = now;
          if (togglePauseRef.current) togglePauseRef.current();
        }
      });
      if (isCancelled) u1(); else unlistenPlayPause = u1;

      const u2 = await listen('shortcut-next', () => {
        const now = Date.now();
        if (now - lastEventTime > 300) {
          lastEventTime = now;
          if (handleNextTrackRef.current) handleNextTrackRef.current();
        }
      });
      if (isCancelled) u2(); else unlistenNext = u2;

      const u3 = await listen('shortcut-prev', () => {
        const now = Date.now();
        if (now - lastEventTime > 300) {
          lastEventTime = now;
          if (handlePrevTrackRef.current) handlePrevTrackRef.current();
        }
      });
      if (isCancelled) u3(); else unlistenPrev = u3;

      const u4 = await listen('taskbar-like', () => {
        const currTrack = playerTrackRef.current;
        const currLyrics = lyricsDataRef.current;
        if (toggleLikeRef.current && currTrack) {
          toggleLikeRef.current(currTrack, currLyrics?.syncedLyrics || currLyrics?.plainLyrics);
        }
      });
      if (isCancelled) u4(); else unlistenLike = u4;

      const u5 = await listen('audio-error', async (event: any) => {
        console.error("Playback error event received:", event.payload);
        const errStr = String(event.payload || '');

        const isUrlError = errStr.includes('Forbidden') || errStr.includes('403') || errStr.includes('GStreamer error') || errStr.includes('invalid');
        const lastAttempt = lastAttemptedExternalTrackRef.current;

        if (isUrlError && lastAttempt && !isRetryingExternalTrackRef.current && handleStreamExternalAudioRef.current) {
          console.log("Audio stream failed with error. Triggering silent automatic re-resolution...");
          isRetryingExternalTrackRef.current = true;
          setStreamError(null);
          try {
            await invoke('clear_stream_cache');
            const retryTrack = { ...lastAttempt.track, stream_url: undefined };
            const res = await handleStreamExternalAudioRef.current(retryTrack, lastAttempt.context, false);
            setTimeout(() => { isRetryingExternalTrackRef.current = false; }, 3000);
            if (res) {
              setStreamError(null);
              return;
            }
          } catch (retryErr) {
            console.error("Auto-retry after audio error failed:", retryErr);
            isRetryingExternalTrackRef.current = false;
          }
        }

        isRetryingExternalTrackRef.current = false;
        const currTrack = playerTrackRef.current;
        setStreamError({
          message: `Playback failed: ${event.payload}. The track format or link may be invalid.`,
          trackTitle: currTrack?.title || "Unknown Track",
          trackArtist: currTrack?.artist || "Unknown Artist",
          source: currTrack?.source
        });
      });
      if (isCancelled) u5(); else unlistenError = u5;
    };

    setupListeners();

    return () => {
      isCancelled = true;
      if (unlistenPlayPause) unlistenPlayPause();
      if (unlistenNext) unlistenNext();
      if (unlistenPrev) unlistenPrev();
      if (unlistenLike) unlistenLike();
      if (unlistenError) unlistenError();
    };
  }, []);

  // Scroll main container to top when changing active tab or selecting a new playlist
  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [activeTab, selectedPlaylistId, selectedExternalPlaylist]);

  // Sync with System Media Session (Windows Taskbar Thumbnail Preview / Lock Screen / Notifications)
  useEffect(() => {
    if ('mediaSession' in navigator && playerTrack) {
      try {
        const artworkUrl = playerTrack.artwork_url?.startsWith('http')
          ? playerTrack.artwork_url
          : (playerTrack.artwork_url ? convertFileSrc(playerTrack.artwork_url) : (coverArt || convertFileSrc(logoImg)));

        navigator.mediaSession.metadata = new MediaMetadata({
          title: stripExtension(playerTrack.title),
          artist: playerTrack.artist || 'Muziso',
          album: 'Muziso',
          artwork: [
            { src: artworkUrl, sizes: '512x512', type: 'image/png' },
            { src: artworkUrl, sizes: '256x256', type: 'image/png' },
            { src: artworkUrl, sizes: '128x128', type: 'image/png' },
            { src: artworkUrl, sizes: '96x96', type: 'image/png' }
          ]
        });

        // Update window title so Windows SMTC & Taskbar preview shows "Muziso" track info
        document.title = `${stripExtension(playerTrack.title)} - ${playerTrack.artist} | Muziso`;

        // Wake up the Media Session with silent audio clip for Windows Taskbar Thumbnail Preview Toolbar
        if (silentAudioRef.current) {
          silentAudioRef.current.volume = 0.01;
          if (isPlaying) {
            silentAudioRef.current.play()
              .then(() => invoke('log_frontend', { msg: `MediaSession: Silent audio playing. Metadata set for: ${playerTrack.title}` }))
              .catch((e) => invoke('log_frontend', { msg: `MediaSession: Silent audio play failed: ${e}` }));
          } else {
            silentAudioRef.current.pause();
          }
        }

        navigator.mediaSession.setActionHandler('play', () => togglePause());
        navigator.mediaSession.setActionHandler('pause', () => togglePause());
        navigator.mediaSession.setActionHandler('previoustrack', () => handlePrevTrack());
        navigator.mediaSession.setActionHandler('nexttrack', () => handleNextTrack());

        navigator.mediaSession.setActionHandler('seekto', (details) => {
          if (details.seekTime !== undefined) {
            seek(details.seekTime * 1000);
          }
        });
        navigator.mediaSession.setActionHandler('seekbackward', () => {
          seek(Math.max(0, positionMs - 10000));
        });
        navigator.mediaSession.setActionHandler('seekforward', () => {
          seek(Math.min(durationMs || 0, positionMs + 10000));
        });

        navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';

        // Sync position state
        if (durationMs > 0 && 'setPositionState' in navigator.mediaSession) {
          navigator.mediaSession.setPositionState({
            duration: durationMs / 1000,
            playbackRate: 1,
            position: Math.min(durationMs / 1000, positionMs / 1000)
          });
        }
      } catch (err) {
        invoke('log_frontend', { msg: `MediaSession Error: ${err}` }).catch(() => { });
      }
    }
  }, [playerTrack, isPlaying, coverArt, positionMs, durationMs, togglePause, handleNextTrack, handlePrevTrack, seek]);

  // Find active lyric index
  let activeLyricIndex = -1;
  const adjustedPositionMs = positionMs - lyricsOffsetMs;
  for (let i = 0; i < parsedLyrics.length; i++) {
    if (adjustedPositionMs >= parsedLyrics[i].timeMs) {
      activeLyricIndex = i;
    } else {
      break;
    }
  }

  // Auto-scroll lyrics
  useEffect(() => {
    if (isExpanded && activeLyricIndex !== -1) {
      const activeEl = document.getElementById(`lyric-${activeLyricIndex}`);
      if (activeEl) {
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [activeLyricIndex, isExpanded]);

  // Keep a ref with the latest positionMs so async callbacks get the current value
  const positionMsRef = useRef(positionMs);
  useEffect(() => { positionMsRef.current = positionMs; }, [positionMs]);

  // Helper to send commands to the YouTube iframe
  const sendYTCommand = (func: string, args: any[] = []) => {
    const iframe = (window as any).__nekobeat_yt_iframe as HTMLIFrameElement | undefined;
    if (!iframe?.contentWindow) return;
    iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
  };

  // Sync YouTube iframe video — only on seek or pause/play, NOT periodically
  const ytLastSyncRef = useRef<number>(0);
  useEffect(() => {
    if (!videoMode || !isExpanded || !playerTrack) return;
    if (!getYouTubeVideoId(playerTrack)) return;

    // Only sync when forced (seek sets ytLastSyncRef to -999)
    if (ytLastSyncRef.current === -999) {
      const currentSec = Math.floor(positionMs / 1000);
      ytLastSyncRef.current = currentSec;
      sendYTCommand('seekTo', [currentSec, true]);
    }
  }, [positionMs, videoMode, isExpanded, playerTrack]);

  // Pause/play the YouTube video when audio state changes
  useEffect(() => {
    if (!videoMode || !isExpanded || !playerTrack) return;
    if (!getYouTubeVideoId(playerTrack)) return;
    sendYTCommand(isPlaying ? 'playVideo' : 'pauseVideo');
  }, [isPlaying, videoMode, isExpanded, playerTrack]);

  // One-time initial sync when YT iframe becomes ready after track change
  useEffect(() => {
    if (!videoMode || !isExpanded || !playerTrack) return;
    if (!getYouTubeVideoId(playerTrack)) return;

    let cleaned = false;
    let synced = false;

    const doSync = () => {
      if (cleaned || synced) return;
      synced = true;
      const sec = Math.floor(positionMsRef.current / 1000);
      sendYTCommand('seekTo', [sec, true]);
      // Only send play once — the iframe autoplay=1 handles most cases
      if (isPlaying) sendYTCommand('playVideo');
    };

    // Listen for YT iframe ready event
    const onMessage = (e: MessageEvent) => {
      if (cleaned || synced) return;
      try {
        const data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (data?.event === 'onReady' || data?.event === 'initialDelivery' || data?.info?.playerState !== undefined) {
          doSync();
        }
      } catch { }
    };
    window.addEventListener('message', onMessage);

    // Enable iframe API event listening
    const iframe = (window as any).__nekobeat_yt_iframe as HTMLIFrameElement | undefined;
    if (iframe?.contentWindow) {
      iframe.contentWindow.postMessage(JSON.stringify({ event: 'listening' }), '*');
    }

    // Single fallback: if no message arrives within 2s, sync once
    const fallback = setTimeout(() => { doSync(); }, 2000);

    return () => {
      cleaned = true;
      window.removeEventListener('message', onMessage);
      clearTimeout(fallback);
    };
  }, [videoMode, isExpanded, playerTrack?.id]);

  // Periodic drift correction: only seekTo (no play/pause commands to avoid icon flash)
  useEffect(() => {
    if (!videoMode || !isExpanded || !playerTrack || !isPlaying) return;
    if (!getYouTubeVideoId(playerTrack)) return;
    const interval = setInterval(() => {
      const sec = Math.floor(positionMsRef.current / 1000);
      sendYTCommand('seekTo', [sec, true]);
    }, 15000);
    return () => clearInterval(interval);
  }, [videoMode, isExpanded, playerTrack?.id, isPlaying]);

  const handleSeek = (targetMs: number) => {
    if (!playerTrack) return;
    seek(targetMs);
    // Force video resync after seek
    ytLastSyncRef.current = -999;
  };

  const handleScanClick = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
    });
    if (selected) {
      await scanDirectory(selected as string);
    }
  };

  const isLocalSynced = playerTrack?.local_lyrics && playerTrack.local_lyrics.trim().startsWith('[');
  const rawPlainLyrics = (playerTrack?.local_lyrics && !isLocalSynced) ? playerTrack.local_lyrics : lyricsData?.plainLyrics;
  
  // Genius scraper sometimes returns just "1 ContributorXXX Lyrics" when it can't find real lyrics
  const isJunkLyrics = rawPlainLyrics && rawPlainLyrics.split('\n').filter(l => l.trim().length > 0).length <= 1 && rawPlainLyrics.match(/\d+\s*Contributor.*Lyrics/i);
  
  const plainLyricsText = isJunkLyrics ? undefined : rawPlainLyrics;
  const hasPlainLyrics = !!plainLyricsText;

  if (isMiniplayerMode) {
    return (
      <div
        onMouseDown={(e) => {
          if (e.button === 0) { // Left click
            getCurrentWindow().startDragging();
          }
        }}
        className="w-full h-screen bg-[#09090b]/90 backdrop-blur-3xl flex items-center p-4 gap-4 border border-white/10 rounded-2xl overflow-hidden shadow-2xl cursor-default select-none group/pip"
        style={{
          backgroundImage: `url('${playerTrack?.artwork_url || coverArt || ""}')`,
          backgroundSize: "cover",
          backgroundPosition: "center"
        }}
      >
        <div data-tauri-drag-region className="absolute inset-0 bg-black/70 backdrop-blur-[80px]" />

        <div data-tauri-drag-region className="relative w-24 h-24 rounded-2xl overflow-hidden shrink-0 shadow-2xl border border-white/10">
          {(playerTrack?.artwork_url || coverArt) ? (
            <img data-tauri-drag-region src={playerTrack?.artwork_url || coverArt || ""} className="w-full h-full object-cover" alt="Cover" />
          ) : (
            <div data-tauri-drag-region className="w-full h-full bg-neutral-900 flex items-center justify-center">
              <img data-tauri-drag-region src={logoImg} alt="Muziso" className="w-16 h-16 object-contain opacity-60" />
            </div>
          )}
        </div>

        <div data-tauri-drag-region className="relative flex flex-col flex-1 min-w-0 justify-center h-full">
          <div data-tauri-drag-region className="mb-2">
            <p data-tauri-drag-region className="text-white font-black text-base truncate w-full pr-8 drop-shadow-md">{playerTrack ? stripExtension(playerTrack.title) : "No track playing"}</p>
            <p data-tauri-drag-region className="text-[var(--color-neon-yellow)] text-xs font-bold uppercase tracking-widest truncate w-full opacity-80">{playerTrack?.artist || "Muziso"}</p>
          </div>

          <div className="flex items-center gap-4">
            <button
              onMouseDown={(e) => e.stopPropagation()}
              onClick={handlePrevTrack}
              disabled={!currentTrackPath}
              className="text-white/60 hover:text-white p-1.5 rounded-full hover:bg-white/10 transition-all active:scale-90"
            >
              <SkipBack size={18} fill="currentColor" />
            </button>
            <button
              onMouseDown={(e) => e.stopPropagation()}
              onClick={togglePause}
              disabled={!currentTrackPath}
              className={`w-10 h-10 rounded-full flex items-center justify-center transition-all ${isBuffering ? 'bg-[var(--color-neon-yellow)]/30 animate-pulse' : 'bg-[var(--color-neon-yellow)] text-black shadow-lg hover:scale-110 active:scale-95'}`}
            >
              {isBuffering ? (
                <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" />
              ) : isPlaying ? (
                <Pause size={18} fill="currentColor" />
              ) : (
                <Play size={18} fill="currentColor" className="ml-1" />
              )}
            </button>
            <button
              onMouseDown={(e) => e.stopPropagation()}
              onClick={handleNextTrack}
              disabled={!currentTrackPath}
              className="text-white/60 hover:text-white p-1.5 rounded-full hover:bg-white/10 transition-all active:scale-90"
            >
              <SkipForward size={18} fill="currentColor" />
            </button>
          </div>
        </div>

        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            toggleMiniplayerMode();
          }}
          className="absolute top-3 right-3 text-white/40 hover:text-white p-2 rounded-xl hover:bg-white/10 transition-all z-[100] backdrop-blur-md"
          title="Expand"
        >
          <Maximize2 size={16} />
        </button>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col h-screen w-full text-white overflow-hidden font-sans select-none relative main-container transition-all duration-1000"
      style={{ backgroundColor: dynamicTheme.darkRgb }}
    >
      {/* ── Ambient Song-Color Aura — multi-layer immersive glow ── */}
      {/* Top center bloom */}
      <div
        className="absolute inset-0 z-0 pointer-events-none transition-all duration-1000 ease-out"
        style={{ background: `radial-gradient(ellipse 80% 45% at 50% -5%, rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.38) 0%, transparent 70%)` }}
      />
      {/* Bottom center warm undertone */}
      <div
        className="absolute inset-0 z-0 pointer-events-none transition-all duration-1000 ease-out"
        style={{ background: `radial-gradient(ellipse 70% 35% at 50% 110%, rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.18) 0%, transparent 70%)` }}
      />
      {/* Left sidebar accent halo */}
      <div
        className="absolute inset-0 z-0 pointer-events-none transition-all duration-1000 ease-out"
        style={{ background: `radial-gradient(ellipse 30% 60% at -5% 50%, rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.14) 0%, transparent 70%)` }}
      />
      {/* Top-right corner shimmer */}
      <div
        className="absolute inset-0 z-0 pointer-events-none transition-all duration-1000 ease-out"
        style={{ background: `radial-gradient(ellipse 40% 30% at 105% -5%, rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.12) 0%, transparent 70%)` }}
      />

      {/* Stream Error / Preview Toast */}
      <AnimatePresence>
        {streamError && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 50, scale: 0.9 }}
            className={`fixed bottom-24 left-1/2 -translate-x-1/2 md:left-auto md:translate-x-0 md:right-8 z-[100] backdrop-blur-3xl p-5 rounded-2xl shadow-2xl max-w-sm w-[90vw] md:w-auto ${streamError.previewUrl
              ? 'bg-amber-950/80 border border-amber-500/30'
              : 'bg-red-950/80 border border-red-500/30'
              }`}
          >
            <div className="flex items-start gap-3">
              <div className={`p-2.5 rounded-xl shrink-0 mt-0.5 ${streamError.previewUrl ? 'bg-amber-500/10' : 'bg-red-500/10'}`}>
                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={streamError.previewUrl ? 'text-amber-400' : 'text-red-400'}><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="10" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
              </div>
              <div className="flex-1 min-w-0">
                <h4 className={`text-sm font-bold leading-tight ${streamError.previewUrl ? 'text-amber-300' : 'text-red-300'}`}>
                  {streamError.previewUrl ? 'Playing Preview' : 'Track Unavailable'}
                </h4>
                <p className="text-xs text-neutral-400 mt-1 leading-relaxed">{streamError.message}</p>
                <div className="flex items-center gap-2 mt-3 flex-wrap">
                  <button
                    onClick={() => {
                      const q = `${streamError.trackTitle || ''} ${streamError.trackArtist || ''}`.trim();
                      setSearchQuery(q);
                      setActiveTab('browse');
                      setStreamError(null);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all hover:scale-105 active:scale-95 flex items-center gap-1.5 ${streamError.previewUrl
                      ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300'
                      : 'bg-red-500/20 hover:bg-red-500/30 text-red-300'
                      }`}
                  >
                    <Search size={12} />
                    Search on YouTube
                  </button>
                  <button
                    onClick={() => setStreamError(null)}
                    className="text-neutral-500 hover:text-white text-xs font-medium px-2 py-1"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <audio ref={silentAudioRef} loop style={{ display: 'none' }} src="data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAAAAA==" />

      {/* TOP HEADER BAR */}
      <header
        className="h-16 px-5 flex items-center justify-between bg-zinc-950/80 backdrop-blur-2xl z-50 shrink-0 select-none border-b border-white/10 transition-all duration-700"
        style={{ borderBottomColor: `rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.25)` }}
        data-tauri-drag-region
      >
        {/* Navigation Arrows & App Brand */}
        <div className="flex items-center gap-3">
          {/* Muziso Logo */}
          <div className="flex items-center gap-2 cursor-pointer group" onClick={() => setActiveTab('listen')}>
            <img
              src={logoImg}
              alt="Muziso"
              className="h-9 w-auto object-contain drop-shadow-[0_0_12px_rgba(255,255,255,0.4)] group-hover:scale-105 transition-transform duration-200 shrink-0 brightness-120"
              title="Muziso"
            />
          </div>
          <div className="flex items-center gap-1.5 ml-1">
            <button
              onClick={goBack}
              disabled={!canGoBack}
              className={`w-8 h-8 rounded-xl bg-zinc-900/80 text-zinc-300 border border-white/10 flex items-center justify-center transition-all shadow-sm ${
                !canGoBack ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer hover:bg-zinc-800 hover:text-white active:scale-95'
              }`}
              title="Go Back"
            >
              <ChevronLeft size={18} />
            </button>
            <button
              onClick={goForward}
              disabled={!canGoForward}
              className={`w-8 h-8 rounded-xl bg-zinc-900/80 text-zinc-300 border border-white/10 flex items-center justify-center transition-all shadow-sm ${
                !canGoForward ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer hover:bg-zinc-800 hover:text-white active:scale-95'
              }`}
              title="Go Forward"
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </div>

        {/* Center Integrated Search Pill & Home Button */}
        <div className="flex items-center gap-2 flex-1 max-w-2xl mx-4">
          <button
            onClick={() => setActiveTab('listen')}
            className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all shrink-0 border ${activeTab === 'listen' ? 'bg-white text-black border-white shadow-lg shadow-white/20' : 'bg-zinc-900/80 text-zinc-400 border-white/10 hover:bg-zinc-800 hover:text-white'}`}
            title="Home"
          >
            <Home size={19} />
          </button>

          <div className="relative flex-1 flex items-center">
            <div className="absolute left-4 text-zinc-400">
              <Search size={18} />
            </div>
            <input
              type="text"
              value={searchQuery}
              onFocus={() => {
                if (activeTab !== 'browse') setActiveTab('browse');
              }}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (activeTab !== 'browse') setActiveTab('browse');
              }}
              placeholder="Search tracks, artists, playlists..."
              className="w-full bg-zinc-900/90 hover:bg-zinc-900 focus:bg-black text-white text-xs md:text-sm font-medium rounded-full py-2.5 pl-11 pr-11 placeholder-zinc-500 border border-white/10 focus:border-white focus:ring-2 focus:ring-white/20 focus:outline-none transition-all shadow-inner"
            />
            <div className="absolute right-4 flex items-center gap-2">
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="text-zinc-400 hover:text-white transition-colors p-0.5"
                  title="Clear search"
                >
                  <X size={16} />
                </button>
              )}
              <div className="text-zinc-400 hover:text-white cursor-pointer transition-colors" onClick={handleScanClick} title="Browse Local Music Folder">
                <FolderOpen size={18} />
              </div>
            </div>
          </div>
        </div>

        {/* Mobile Header Active Title */}
        <div className="md:hidden flex items-center gap-2 font-black text-sm text-white capitalize">
          {activeTab === 'listen' && <span className="flex items-center gap-1.5"><Sparkles size={16} className="text-white" /> Home</span>}
          {activeTab === 'browse' && <span className="flex items-center gap-1.5"><Search size={16} className="text-white" /> Search</span>}
          {activeTab === 'library' && <span className="flex items-center gap-1.5"><Library size={16} className="text-white" /> Library</span>}
          {activeTab === 'liked' && <span className="flex items-center gap-1.5"><Heart size={16} className="text-red-400 fill-red-400" /> Liked Songs</span>}
          {activeTab === 'playlist' && <span className="flex items-center gap-1.5"><ListMusic size={16} className="text-white" /> Playlist</span>}
          {activeTab === 'settings' && <span className="flex items-center gap-1.5"><Settings size={16} className="text-white" /> Settings</span>}
          {activeTab === 'account' && <span className="flex items-center gap-1.5"><User size={16} className="text-white" /> Account</span>}
          {activeTab === 'premium' && <span className="flex items-center gap-1.5"><Crown size={16} className="text-amber-400" /> Muziso PRO</span>}
        </div>

        {/* Right Notification Bell & User Profile */}
        <div className="flex items-center gap-3 relative" ref={headerMenuRef}>
          <button 
            onClick={() => {
              setShowNotificationsMenu(!showNotificationsMenu);
              setShowProfileMenu(false);
            }}
            className="w-9 h-9 rounded-xl bg-zinc-900/80 hover:bg-zinc-800 text-zinc-300 hover:text-white border border-white/10 flex items-center justify-center transition-all shadow-sm relative" 
            title="Notifications"
          >
            <Bell size={18} />
            {hasUnreadNotifications && (
              <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-red-500 border border-black animate-pulse" />
            )}
          </button>

          <button
            onClick={() => {
              setShowProfileMenu(!showProfileMenu);
              setShowNotificationsMenu(false);
            }}
            className={`w-9 h-9 rounded-full border ${userProfile.avatarUrl ? 'border-white' : 'border-white/15'} flex items-center justify-center font-extrabold text-xs text-white shadow-md hover:scale-105 transition-all overflow-hidden bg-gradient-to-br ${userProfile.avatarGradient || 'from-purple-600 to-emerald-500'}`}
            title={userProfile.name}
          >
            {userProfile.avatarUrl ? (
              <img src={userProfile.avatarUrl} className="w-full h-full object-cover" alt={userProfile.name} />
            ) : (
              getInitials(userProfile.name)
            )}
          </button>

          {/* Notifications Dropdown Menu */}
          <AnimatePresence>
            {showNotificationsMenu && (
              <motion.div
                initial={{ opacity: 0, y: 10, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.95 }}
                transition={{ duration: 0.15 }}
                className="absolute right-0 top-12 w-80 bg-[#181818] border border-white/15 rounded-2xl shadow-2xl p-3 z-[100] flex flex-col gap-2 max-h-[400px] overflow-hidden"
              >
                <div className="flex items-center justify-between border-b border-white/10 pb-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-black text-white uppercase tracking-widest">Developer Messages</span>
                    {hasUnreadNotifications && (
                      <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                    )}
                  </div>
                  {notifications.length > 0 && hasUnreadNotifications && (
                    <button 
                      onClick={markAllNotificationsAsRead}
                      className="text-[10px] font-bold text-zinc-400 hover:text-white transition-colors"
                    >
                      Mark all as read
                    </button>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 scrollbar-thin">
                  {notifications.length === 0 ? (
                    <div className="py-8 text-center text-zinc-500 text-xs font-medium">
                      No notifications or messages
                    </div>
                  ) : (
                    notifications.map((n) => {
                      const isUnread = !readNotificationIds.includes(String(n.id));
                      return (
                        <div 
                          key={n.id}
                          onClick={() => {
                            if (isUnread) {
                              const updated = [...readNotificationIds, String(n.id)];
                              setReadNotificationIds(updated);
                              try {
                                localStorage.setItem('muziso_read_notifications', JSON.stringify(updated));
                              } catch (e) {
                                console.error(e);
                              }
                              setHasUnreadNotifications(notifications.some(notif => !updated.includes(String(notif.id))));
                            }
                          }}
                          className={`p-3 rounded-xl border transition-all text-left relative flex flex-col gap-1.5 cursor-pointer ${
                            isUnread 
                              ? 'bg-zinc-900/60 border-white/20 hover:bg-zinc-900' 
                              : 'bg-zinc-900/20 border-white/5 hover:bg-zinc-900/40'
                          }`}
                        >
                          {isUnread && (
                            <span className="absolute top-3 right-3 w-1.5 h-1.5 rounded-full bg-white" />
                          )}
                          <div className="flex flex-col gap-0.5 pr-2">
                            <span className="text-[9px] text-zinc-500 font-bold uppercase tracking-wider">{n.date}</span>
                            <span className="text-xs font-bold text-white leading-tight">{n.title}</span>
                          </div>
                          <p className="text-[11px] text-zinc-400 leading-normal font-medium">{n.content}</p>
                          {n.actionUrl && (
                            <button
                              onClick={async (e) => {
                                e.stopPropagation();
                                try {
                                  await openUrl(n.actionUrl);
                                } catch (err) {
                                  console.error("Failed to open URL:", err);
                                }
                              }}
                              className="self-start text-[10px] font-black text-white hover:text-neutral-300 uppercase tracking-wider mt-1 transition-colors flex items-center gap-1 cursor-pointer"
                            >
                              {n.actionLabel || 'Learn More'}
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Profile Dropdown Menu */}
          <AnimatePresence>
            {showProfileMenu && (
              <motion.div
                initial={{ opacity: 0, y: 10, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.95 }}
                className="absolute right-0 top-12 w-64 bg-[#181818] border border-white/15 rounded-2xl shadow-2xl p-2 z-[100] space-y-1"
              >
                <div className="p-3 border-b border-white/10 flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center font-black text-xs text-white bg-gradient-to-br ${userProfile.avatarGradient || 'from-purple-600 to-emerald-500'} overflow-hidden shrink-0`}>
                    {userProfile.avatarUrl ? <img src={userProfile.avatarUrl} className="w-full h-full object-cover" alt={userProfile.name} /> : getInitials(userProfile.name)}
                  </div>
                  <div className="truncate min-w-0">
                    <p className="font-extrabold text-sm text-white truncate">{userProfile.name}</p>
                    <p className="text-xs text-neutral-400 truncate">Free Member</p>
                  </div>
                </div>

                <button
                  onClick={() => {
                    setEditName(userProfile.name);
                    setEditEmail(userProfile.email || '');
                    setEditAvatarUrl(userProfile.avatarUrl || '');
                    setEditGradient(userProfile.avatarGradient || 'from-purple-600 to-emerald-500');
                    setShowProfileMenu(false);
                    setShowProfileModal(true);
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-white/10 text-xs font-bold text-white flex items-center gap-2 transition-all"
                >
                  <Settings size={16} className="text-neutral-400" />
                  <span>Edit Profile & Name</span>
                </button>

                <button
                  onClick={() => {
                    setShowProfileMenu(false);
                    setActiveTab('settings');
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-white/10 text-xs font-bold text-white flex items-center gap-2 transition-all"
                >
                  <Crown size={16} className="text-amber-400" />
                  <span>Account & Settings</span>
                </button>

                <button
                  onClick={() => {
                    const loggedOut = { name: 'Guest Listener', email: '', isLoggedIn: false, avatarGradient: 'from-zinc-700 to-zinc-900' };
                    saveProfile(loggedOut);
                    setShowProfileMenu(false);
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-red-500/20 text-xs font-bold text-red-400 flex items-center gap-2 transition-all"
                >
                  <X size={16} />
                  <span>{userProfile.isLoggedIn ? 'Sign Out' : 'Reset Profile'}</span>
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </header>

      {/* MAIN BODY */}
      <div className="flex-1 flex gap-3 px-3 pb-3 overflow-hidden min-h-0 z-10">

        {/* LEFT SLIM SIDEBAR */}
        <aside
          className="hidden md:flex w-64 rounded-2xl p-3 flex-col justify-between shrink-0 overflow-hidden transition-all duration-700 border border-white/10 bg-zinc-950/80 backdrop-blur-2xl shadow-xl"
          style={{ background: dynamicTheme.panelBackground }}
        >
          {/* Top section: Library header & scrollable user playlists */}
          <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-hidden">
            <div className="flex items-center justify-between px-2 pt-1 shrink-0">
              <button onClick={() => setActiveTab('library')} className="flex items-center gap-3 text-zinc-300 hover:text-white font-bold text-sm transition-colors">
                <Library size={22} className="text-white" />
                <span className="hidden md:inline font-extrabold tracking-tight">Your Library</span>
              </button>
              <button
                onClick={async () => {
                  const name = await showPrompt("Enter new playlist name:");
                  if (name && name.trim()) {
                    const pl = createPlaylist(name);
                    if (pl) {
                      setSelectedPlaylistId(pl.id);
                      setActiveTab('playlist');
                    }
                  }
                }}
                className="text-zinc-400 hover:text-white p-1.5 hover:bg-zinc-800 rounded-xl transition-all border border-transparent hover:border-white/10"
                title="Create New Playlist"
              >
                <Plus size={18} />
              </button>
            </div>

            {/* Scrollable list of user playlists & library items */}
            <div className="flex-1 overflow-y-auto no-scrollbar space-y-1 pr-0.5 pt-1">
              {/* Liked Songs Shortcut */}
              <button
                onClick={() => setActiveTab('liked')}
                className={`w-full flex items-center gap-3 p-2 rounded-xl transition-all group ${
                  activeTab === 'liked'
                    ? 'bg-white/15 border border-white/30 text-white font-bold shadow-md'
                    : 'text-zinc-400 hover:text-white hover:bg-white/5 border border-transparent'
                }`}
                title="Liked Songs"
              >
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-zinc-700 to-zinc-900 border border-white/10 flex items-center justify-center shrink-0 shadow-md group-hover:scale-105 transition-transform">
                  <Heart size={18} fill="white" className="text-white" />
                </div>
                <div className="hidden md:flex flex-col text-left truncate min-w-0 flex-1">
                  <span className="text-xs font-bold truncate text-white">Liked Songs</span>
                  <span className="text-[10px] text-zinc-400 truncate">Playlist • {likedTracks.length} songs</span>
                </div>
              </button>

              {/* Local Music Directory Shortcut */}
              <button
                onClick={() => setActiveTab('library')}
                className={`w-full flex items-center gap-3 p-2 rounded-xl transition-all group ${
                  activeTab === 'library'
                    ? 'bg-white/15 border border-white/30 text-white font-bold shadow-md'
                    : 'text-zinc-400 hover:text-white hover:bg-white/5 border border-transparent'
                }`}
                title="Local Library"
              >
                <div className="w-10 h-10 rounded-xl bg-zinc-900 border border-white/10 flex items-center justify-center shrink-0 shadow-md group-hover:scale-105 transition-transform">
                  <FolderOpen size={18} className="text-zinc-300" />
                </div>
                <div className="hidden md:flex flex-col text-left truncate min-w-0 flex-1">
                  <span className="text-xs font-bold truncate text-white">Local Library</span>
                  <span className="text-[10px] text-zinc-400 truncate">Folder • {tracks.length} songs</span>
                </div>
              </button>

              {/* Divider */}
              <div className="h-px bg-white/10 my-2 mx-1 hidden md:block" />

              {/* User Created Playlists */}
              {playlists.map((pl) => {
                const isSelected = activeTab === 'playlist' && selectedPlaylistId === pl.id;
                return (
                  <div
                    key={pl.id}
                    onClick={() => {
                      setSelectedPlaylistId(pl.id);
                      setActiveTab('playlist');
                    }}
                    className={`w-full flex items-center gap-3 p-2 rounded-xl cursor-pointer transition-all group ${
                      isSelected
                        ? 'bg-white/15 border border-white/30 text-white'
                        : 'text-zinc-400 hover:text-white hover:bg-white/5 border border-transparent'
                    }`}
                    title={pl.name}
                  >
                    <div className="w-10 h-10 rounded-xl bg-zinc-900 border border-white/10 overflow-hidden flex items-center justify-center shrink-0 shadow-md group-hover:scale-105 transition-transform">
                      {pl.artwork_url ? (
                        <img src={pl.artwork_url} className="w-full h-full object-cover" alt="" />
                      ) : (
                        <ListMusic size={18} className="text-zinc-400" />
                      )}
                    </div>
                    <div className="hidden md:flex flex-col text-left truncate min-w-0 flex-1">
                      <span className={`text-xs truncate ${isSelected ? 'font-black text-white' : 'font-semibold text-zinc-200 group-hover:text-white'}`}>{pl.name}</span>
                      <span className="text-[10px] text-zinc-400 truncate">Playlist • {pl.tracks?.length || 0} songs</span>
                    </div>
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        const confirmed = await showConfirm(`Delete playlist "${pl.name}"?`, 'Muziso');
                        if (confirmed) {
                          deletePlaylist(pl.id);
                        }
                      }}
                      className="hidden md:group-hover:flex items-center justify-center p-1 hover:text-red-400 transition-colors text-zinc-500"
                      title="Delete Playlist"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })}

              {/* Empty state shortcut if no user playlists exist */}
              {playlists.length === 0 && (
                <div
                  onClick={async () => {
                    const name = await showPrompt("Enter new playlist name:");
                    if (name && name.trim()) {
                      const pl = createPlaylist(name);
                      if (pl) {
                        setSelectedPlaylistId(pl.id);
                        setActiveTab('playlist');
                      }
                    }
                  }}
                  className="hidden md:flex items-center gap-2 p-2.5 rounded-xl border border-dashed border-white/10 hover:border-white/30 text-zinc-400 hover:text-white cursor-pointer transition-all text-xs font-semibold mt-2"
                >
                  <Plus size={14} />
                  <span>Create Playlist</span>
                </div>
              )}
            </div>
          </div>

          <div className="pt-3 border-t border-white/10 flex flex-col gap-1 shrink-0">
            <NavItem icon={<User size={19} className={userProfile.isLoggedIn ? "text-white" : "text-zinc-400"} />} label={userProfile.isLoggedIn ? (userProfile.name.split(' ')[0] || "Account") : "Sign In"} active={activeTab === 'account'} onClick={() => setActiveTab('account')} hideLabelOnMobile />
            <NavItem icon={<Crown size={19} className="text-amber-400" />} label="Muziso PRO" active={activeTab === 'premium'} onClick={() => setActiveTab('premium')} hideLabelOnMobile />
            <NavItem icon={<Settings size={19} />} label="Settings" active={activeTab === 'settings'} onClick={() => setActiveTab('settings')} hideLabelOnMobile />
          </div>
        </aside>

        {/* CENTER MAIN CONTENT AREA */}
        <main
          ref={mainScrollRef}
          className="flex-1 rounded-2xl p-6 overflow-y-auto no-scrollbar scroll-smooth transition-all duration-700 border border-white/10 bg-zinc-950/60 backdrop-blur-xl shadow-2xl"
          style={{ background: dynamicTheme.headerGradient }}
        >
          <AnimatePresence mode="wait">
            {activeTab === 'listen' ? (
              <motion.div key="listen" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-8">

                {/* Section 1: Jump back in */}
                <div className="space-y-4 pt-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-2xl font-black text-white tracking-tight flex items-center gap-2">
                      <History size={20} className="text-[var(--color-neon-yellow)]" /> Jump back in
                    </h2>
                    {recentlyPlayed.length > 0 && (
                      <button
                        onClick={handleClearRecentPlays}
                        className="text-xs font-semibold text-slate-400 hover:text-rose-400 transition-colors flex items-center gap-1.5 bg-white/5 hover:bg-white/10 px-3 py-1.5 rounded-full border border-white/10"
                        title="Clear all recent plays"
                      >
                        <Trash2 size={13} /> Clear Recents
                      </button>
                    )}
                  </div>

                  {recentlyPlayed.length > 0 && (
                    <div className="grid grid-cols-3 gap-2">
                      {recentlyPlayed.slice(0, 6).map((track, i) => {
                        const isCurrentTrack = (playerTrack?.id || currentTrackPath) === (track.id || track.filepath);
                        const isThisPlaying = isPlaying && isCurrentTrack;
                        return (
                          <motion.div
                            key={(track.id || track.title) + i}
                            whileHover={{ scale: 1.01 }}
                            whileTap={{ scale: 0.98 }}
                            onClick={() => (!track.source || track.source === 'local') ? handlePlayLocalTrack(track.filepath || track.id) : handleStreamExternalAudio(track, 'recent')}
                            onContextMenu={(e) => openContextMenu(e, track)}
                            className={`group flex items-center gap-3 rounded-xl overflow-hidden cursor-pointer transition-all duration-200
                              ${isCurrentTrack
                                ? 'bg-white/10 border border-white/40 shadow-[0_0_20px_rgba(255,255,255,0.2)]'
                                : 'bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 hover:border-white/20'}`}
                          >
                            {/* Square artwork */}
                            <div className="relative w-14 h-14 shrink-0 bg-zinc-900 overflow-hidden">
                              <img
                                src={track.artwork_url || `https://picsum.photos/seed/${encodeURIComponent(track.title)}/200`}
                                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110"
                                alt={track.title}
                              />
                              {/* Play overlay */}
                              <div className={`absolute inset-0 bg-black/60 flex items-center justify-center transition-opacity duration-200
                                ${isThisPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                                <div className="w-7 h-7 rounded-full flex items-center justify-center shadow-lg bg-white text-black">
                                  {isThisPlaying
                                    ? <Pause size={13} fill="black" className="text-black" />
                                    : <Play size={13} fill="black" className="text-black ml-0.5" />}
                                </div>
                              </div>
                            </div>
                            {/* Title + artist */}
                            <div className="flex-1 min-w-0 pr-3">
                              <p className={`text-sm font-bold truncate leading-tight ${isCurrentTrack ? 'text-white font-black' : 'text-zinc-200'}`}>
                                {stripExtension(track.title)}
                              </p>
                              {track.artist && (
                                <p className="text-xs text-zinc-400 truncate mt-0.5">{track.artist}</p>
                              )}
                            </div>
                            {/* Active equalizer bars */}
                            {isThisPlaying && (
                              <div className="flex items-end gap-0.5 pr-3 shrink-0">
                                <span className="w-0.5 h-2 rounded-full bg-white eq-bar-1" />
                                <span className="w-0.5 h-3 rounded-full bg-zinc-300 eq-bar-2" />
                                <span className="w-0.5 h-1.5 rounded-full bg-white eq-bar-3" />
                              </div>
                            )}
                          </motion.div>
                        );
                      })}
                    </div>
                  )}
                </div>



                {/* Section: Recommended Playlists */}
                {trendingPlaylists.length > 0 && (
                  <div className="space-y-4 pt-4">
                    <div className="flex items-center justify-between">
                      <h2 className="text-2xl font-black text-white tracking-tight flex items-center gap-2">
                        <Disc size={22} className="text-white animate-spin-slow" />
                        Recommended Playlists
                      </h2>
                      <span onClick={() => setActiveTab('browse')} className="text-xs text-zinc-300 hover:text-white hover:underline cursor-pointer font-bold">See All</span>
                    </div>
                    
                    <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                      {trendingPlaylists.slice(0, 6).map((playlist, idx) => (
                        <AlbumCard
                          key={playlist.id + idx}
                          index={idx}
                          title={playlist.title}
                          artist={playlist.subtitle}
                          artworkUrl={playlist.artwork_url}
                          onClick={() => handleOpenExternalPlaylist(playlist)}
                          isPlaying={isPlaying && selectedExternalPlaylist?.id === playlist.id}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {/* Section: Recommended Songs */}
                {trendingNews.length > 0 && (
                  <div className="space-y-4 pt-6">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-3">
                        <h2 className="text-2xl font-black text-white tracking-tight flex items-center gap-2">
                          <Compass size={22} className="text-white" /> Recommended Songs
                        </h2>
                        <span className="text-xs text-zinc-400 font-medium hidden sm:inline">Fresh hits tailored to your languages</span>
                      </div>
                      <button
                        onClick={() => {
                          const seenKeys = new Set<string>();
                          const uniqueTracks = trendingNews.filter((t) => {
                            const key = getSmartDedupKey(t.title, t.artist);
                            if (seenKeys.has(key)) return false;
                            seenKeys.add(key);
                            return true;
                          });
                          const formattedList = uniqueTracks.map((t) => {
                            const trackObj = t as any;
                            return {
                              ...t,
                              id: trackObj.id || t.url,
                              source: trackObj.source || 'jiosaavn',
                              stream_url: t.url || trackObj.stream_url
                            };
                          });
                          if (formattedList.length > 0) {
                            const first = formattedList[0];
                            handleStreamExternalAudio(first, 'Recommended Songs');
                            setQueue(formattedList.slice(1));
                          }
                        }}
                        className="px-4 py-2 rounded-full bg-white hover:bg-zinc-200 text-black font-extrabold text-xs transition-all shadow-md shadow-white/10 hover:scale-105 active:scale-95 flex items-center gap-2 cursor-pointer"
                      >
                        <Play size={14} fill="currentColor" className="ml-0.5" /> Play All
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {(() => {
                        const seenKeys = new Set<string>();
                        const uniqueTracks = trendingNews.filter((t) => {
                          const key = getSmartDedupKey(t.title, t.artist);
                          if (seenKeys.has(key)) return false;
                          seenKeys.add(key);
                          return true;
                        });
                        return uniqueTracks.slice(0, 8).map((track, idx) => {
                          const trackObj = track as any;
                          const recTrack = {
                            ...track,
                            id: trackObj.id || track.url,
                            source: trackObj.source || 'jiosaavn',
                            stream_url: track.url || trackObj.stream_url
                          };
                          const isCurrent = (playerTrack?.id || currentTrackPath) === recTrack.id;
                          return (
                            <div
                              key={(recTrack.id || recTrack.title) + idx}
                              onClick={() => handleStreamExternalAudio(recTrack, 'search')}
                              onContextMenu={(e) => openContextMenu(e, recTrack)}
                            className={`group flex items-center gap-3.5 p-3 rounded-2xl bg-zinc-900/60 hover:bg-zinc-800/80 border border-white/10 hover:border-white/20 cursor-pointer transition-all ${isCurrent ? 'bg-white/10 border-white/30' : ''}`}
                          >
                            <div className="relative w-14 h-14 rounded-xl overflow-hidden shrink-0 bg-zinc-900 border border-white/10 shadow-md">
                              {track.artwork_url ? (
                                <img src={track.artwork_url} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" alt={track.title} />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center bg-zinc-800">
                                  <Music size={20} className="text-zinc-500" />
                                </div>
                              )}
                              <div className={`absolute inset-0 bg-black/50 flex items-center justify-center transition-opacity ${isCurrent && isPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                                {isCurrent && isPlaying ? (
                                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                ) : (
                                  <Play size={16} fill="white" className="text-white ml-0.5" />
                                )}
                              </div>
                            </div>

                            <div className="flex flex-col min-w-0 flex-1">
                              <span className="font-bold text-sm text-white truncate group-hover:text-zinc-200">
                                {stripExtension(track.title)}
                              </span>
                              <span className="text-xs text-zinc-400 truncate mt-0.5 font-medium">
                                {track.artist}
                              </span>
                            </div>
                          </div>
                        );
                      });
                      })()}
                    </div>
                  </div>
                )}

              </motion.div>
            ) : activeTab === 'library' ? (
              <motion.div key="library" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 mb-8">
                  <h1 className="text-4xl font-black text-white tracking-tight">Your Library</h1>
                  <div className="flex items-center gap-3">
                    <ViewToggle viewMode={viewMode} onChange={setViewMode} />
                    <div className="relative">
                      <button
                        onClick={() => setShowAddMenu(!showAddMenu)}
                        className="flex items-center gap-2 px-5 py-2.5 bg-white hover:bg-zinc-200 text-black font-extrabold rounded-full text-sm transition-all shadow-lg shadow-white/10 hover:scale-105 active:scale-95"
                      >
                        <Plus size={16} />
                        <span>Add</span>
                      </button>

                      <AnimatePresence>
                        {showAddMenu && (
                          <>
                            <div className="fixed inset-0 z-40" onClick={() => setShowAddMenu(false)} />
                            <motion.div
                              initial={{ opacity: 0, y: -10, scale: 0.95 }}
                              animate={{ opacity: 1, y: 0, scale: 1 }}
                              exit={{ opacity: 0, y: -10, scale: 0.95 }}
                              className="absolute right-0 top-12 w-56 bg-[#282828] border border-white/10 rounded-xl shadow-2xl overflow-hidden z-50 flex flex-col py-1"
                            >
                              <button
                                onClick={async () => {
                                  setShowAddMenu(false);
                                  const name = await showPrompt("Enter playlist name:");
                                  if (name && name.trim()) {
                                    const pl = createPlaylist(name);
                                    if (pl) {
                                      setSelectedPlaylistId(pl.id);
                                      setActiveTab('playlist');
                                    }
                                  }
                                }}
                                className="flex items-center gap-3 px-4 py-3 text-sm text-[#b3b3b3] hover:text-white hover:bg-white/10 transition-colors text-left"
                              >
                                <ListMusic size={16} />
                                <span className="font-bold">Create a playlist</span>
                              </button>
                              
                              <div className="h-px bg-white/10 mx-2 my-1" />
                              
                              <button
                                onClick={() => {
                                  setShowAddMenu(false);
                                  handleScanClick();
                                }}
                                disabled={isScanning}
                                className="flex items-center gap-3 px-4 py-3 text-sm text-[#b3b3b3] hover:text-white hover:bg-white/10 transition-colors text-left disabled:opacity-50"
                              >
                                <FolderOpen size={16} />
                                <span className="font-bold">{isScanning ? "Scanning..." : "Add Music Folder Locally"}</span>
                              </button>
                            </motion.div>
                          </>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                </div>

                <div className="mb-10 space-y-4">
                  <h2 className="text-xl font-bold text-white">Playlists</h2>
                  <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                    {/* Liked Songs Square Card */}
                    <motion.div
                      whileHover={{ y: -6, scale: 1.01 }}
                      onClick={() => setActiveTab('liked')}
                      className="group cursor-pointer flex flex-col gap-3 p-3 rounded-2xl bg-transparent hover:bg-white/10 border border-transparent transition-all duration-300 relative"
                    >
                      <div className="aspect-square rounded-xl bg-gradient-to-br from-indigo-600 via-purple-600 to-violet-500 flex items-center justify-center border border-white/5 shadow-md relative overflow-hidden">
                        <Heart size={40} fill="white" className="text-white drop-shadow-[0_4px_12px_rgba(0,0,0,0.3)]" />
                        
                        {/* Hover play overlay */}
                        <div className="absolute inset-0 bg-black/40 transition-all duration-300 flex items-center justify-center backdrop-blur-[2px] opacity-0 group-hover:opacity-100">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (likedTracks.length > 0) {
                                handleStreamExternalAudio(likedTracks[0], 'liked');
                              }
                            }}
                            className="w-12 h-12 bg-white text-black shadow-[0_0_20px_rgba(255,255,255,0.4)] rounded-full flex items-center justify-center border border-white/20 hover:scale-105 active:scale-95 transition-all"
                          >
                            <Play size={18} fill="black" className="text-black ml-0.5" />
                          </button>
                        </div>
                      </div>
                      <div className="px-0.5 min-w-0">
                        <h3 className="font-extrabold text-sm text-white truncate group-hover:text-white transition-colors">Liked Songs</h3>
                        <p className="text-xs text-neutral-400 mt-0.5 truncate font-semibold">Playlist • {userProfile.name ? userProfile.name.split(' ')[0] : 'JTS'}</p>
                      </div>
                    </motion.div>

                    {/* Custom Playlists */}
                    {playlists.map((pl) => {
                      const isThisPlaying = isPlaying && externalTrack?.playbackContext === `playlist-${pl.id}`;
                      return (
                        <PlaylistCard
                          key={pl.id}
                          playlist={pl}
                          username={userProfile.name ? userProfile.name.split(' ')[0] : 'JTS'}
                          onClick={() => {
                            setSelectedPlaylistId(pl.id);
                            setActiveTab('playlist');
                          }}
                          onPlayPlaylist={() => {
                            if (pl.tracks.length > 0) {
                              handleStreamExternalAudio(pl.tracks[0], `playlist-${pl.id}` as any);
                            }
                          }}
                          onDeletePlaylist={async () => {
                            const confirmed = await showConfirm(`Delete playlist "${pl.name}"?`, 'Muziso');
                            if (confirmed) {
                              deletePlaylist(pl.id);
                            }
                          }}
                          isPlayingPlaylist={isThisPlaying}
                        />
                      );
                    })}
                  </div>
                </div>
                
                {tracks.length > 0 && (
                  <div className="mb-4">
                    <h2 className="text-xl font-bold text-white">Local Tracks</h2>
                  </div>
                )}

                {tracks.length === 0 ? null : viewMode === 'grid' ? (
                  <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                    {tracks.map((track, i) => (
                      <AlbumCard
                        key={track.filepath}
                        index={i}
                        title={track.title}
                        artist={track.artist}
                        artworkUrl={track.artwork_url}
                        onClick={() => (!track.source || track.source === 'local') ? handlePlayLocalTrack(track.filepath) : handleStreamExternalAudio(track)}
                        isPlaying={currentTrackPath === track.filepath && isPlaying}
                        onContextMenu={(e) => openContextMenu(e, track)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {tracks.map((track) => (
                      <TrackResult
                        key={track.filepath}
                        track={{
                          id: track.id || track.filepath,
                          title: track.title,
                          artist: track.artist,
                          album: track.album,
                          duration_ms: track.duration_ms,
                          artwork_url: track.artwork_url || `https://picsum.photos/seed/${track.title}/200`,
                          source: track.source || 'local',
                          stream_url: track.filepath
                        }}
                        onPlay={() => (!track.source || track.source === 'local') ? handlePlayLocalTrack(track.filepath) : handleStreamExternalAudio(track)}
                        currentTrackId={currentTrackPath}
                        isCurrentlyPlaying={isPlaying && currentTrackPath === track.filepath}
                        onContextMenu={(e) => openContextMenu(e, track)}
                      />
                    ))}
                  </div>
                )}
              </motion.div>
            ) : activeTab === 'liked' ? (
              <motion.div key="liked" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <div className="flex items-center justify-between mb-8">
                  <h1 className="text-4xl font-black text-white tracking-tight">Liked Songs</h1>
                  <ViewToggle viewMode={viewMode} onChange={setViewMode} />
                </div>
                {likedTracks.length === 0 ? (
                  <div className="py-20 text-center text-neutral-500">
                    <Heart size={48} className="mx-auto mb-4 opacity-50" />
                    <p className="font-medium">You haven't liked any songs yet.</p>
                  </div>
                ) : viewMode === 'grid' ? (
                  <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                    {likedTracks.map((track, i) => (
                      <AlbumCard
                        key={track.id + i}
                        index={i}
                        title={track.title}
                        artist={track.artist}
                        artworkUrl={track.artwork_url}
                        source={track.source}
                        onClick={() => handleStreamExternalAudio(track, 'liked')}
                        isPlaying={(playerTrack?.id || currentTrackPath) === track.id && isPlaying}
                        onContextMenu={(e) => openContextMenu(e, track)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {likedTracks.map((track, i) => (
                      <TrackResult key={track.id + i} track={track as any} onPlay={() => handleStreamExternalAudio(track, 'liked')} currentTrackId={playerTrack?.id || currentTrackPath} isCurrentlyPlaying={isPlaying} onContextMenu={(e) => openContextMenu(e, track)} />
                    ))}
                  </div>
                )}
              </motion.div>
            ) : activeTab === 'playlists_list' ? (
              <motion.div key="playlists_list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-8">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <button
                      onClick={() => setActiveTab('library')}
                      className="p-2.5 rounded-full bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white transition-all"
                    >
                      <ArrowLeft size={20} />
                    </button>
                    <h1 className="text-4xl font-black text-white tracking-tight">Playlists</h1>
                  </div>
                  <button
                    onClick={async () => {
                      const name = await showPrompt("Enter playlist name:");
                      if (name && name.trim()) {
                        createPlaylist(name);
                      }
                    }}
                    className="px-5 py-2.5 rounded-2xl bg-white hover:bg-neutral-200 text-black font-extrabold text-xs transition-all shadow-md flex items-center gap-2 active:scale-95"
                  >
                    <Plus size={16} />
                    Create Playlist
                  </button>
                </div>

                {playlists.length === 0 ? (
                  <div className="py-20 text-center text-neutral-500 bg-white/5 rounded-3xl border border-white/5">
                    <ListMusic size={64} className="mx-auto mb-4 opacity-30" />
                    <p className="font-semibold text-base text-white">Create your first custom playlist</p>
                    <p className="text-xs text-neutral-400 mt-1">Right-click any song to add it to a playlist!</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-4">
                    {playlists.map((pl) => (
                      <div
                        key={pl.id}
                        onClick={() => {
                          setSelectedPlaylistId(pl.id);
                          setActiveTab('playlist');
                        }}
                        className="glass-panel p-4 rounded-3xl cursor-pointer hover:bg-white/5 transition-all duration-300 border border-white/5 hover:border-white/20 group relative"
                      >
                        <div className="aspect-square w-full rounded-2xl overflow-hidden bg-neutral-800 mb-3 shadow-lg relative">
                          {pl.artwork_url ? (
                            <img src={pl.artwork_url} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500" alt="" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center bg-zinc-800">
                              <ListMusic size={32} className="text-neutral-500" />
                            </div>
                          )}
                          <button
                            onClick={async (e) => {
                              e.stopPropagation();
                              const confirmed = await showConfirm(`Delete playlist "${pl.name}"?`, 'Muziso');
                              if (confirmed) {
                                deletePlaylist(pl.id);
                              }
                            }}
                            className="absolute top-2 right-2 p-2 rounded-full bg-black/60 hover:bg-red-600/90 text-white opacity-0 group-hover:opacity-100 transition-all shadow-md"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                        <h3 className="font-bold text-sm text-white truncate">{pl.name}</h3>
                        <p className="text-xs text-neutral-400 truncate mt-1">{pl.tracks.length} songs</p>
                      </div>
                    ))}
                  </div>
                )}
              </motion.div>
            ) : (activeTab === 'playlist' && selectedPlaylistId) ? (() => {
              const pl = playlists.find(p => p.id === selectedPlaylistId);
              if (!pl) return <div className="text-white">Playlist not found.</div>;
              return (
                <motion.div key="playlist_detail" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-8">
                  {/* Header Banner */}
                  <div className="flex flex-col md:flex-row gap-6 items-end">
                    <button
                      onClick={() => setActiveTab('library')}
                      className="md:hidden p-2.5 rounded-full bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white transition-all self-start"
                    >
                      <ArrowLeft size={20} />
                    </button>

                    <div className="w-48 h-48 rounded-3xl overflow-hidden bg-neutral-800 shadow-2xl border border-white/10 shrink-0">
                      {pl.artwork_url ? (
                        <img src={pl.artwork_url} className="w-full h-full object-cover" alt="" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-zinc-800">
                          <ListMusic size={64} className="text-neutral-500" />
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="hidden md:flex items-center gap-2">
                        <button
                          onClick={() => setActiveTab('library')}
                          className="p-2.5 rounded-full bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white transition-all"
                        >
                          <ArrowLeft size={16} />
                        </button>
                        <span className="text-xs font-black text-white/80 uppercase tracking-widest">Playlist</span>
                      </div>
                      <div className="flex items-center gap-3 group">
                        <h1 className="text-4xl md:text-5xl font-black text-white tracking-tighter leading-none truncate">
                          {pl.name}
                        </h1>
                        <button
                          onClick={async () => {
                            const newName = await showPrompt("Rename playlist to:", pl.name);
                            if (newName && newName.trim() && newName.trim() !== pl.name) {
                              setPlaylists(prev => prev.map(p => p.id === pl.id ? { ...p, name: newName.trim() } : p));
                            }
                          }}
                          className="p-2 rounded-full bg-white/5 hover:bg-white/10 text-neutral-400 hover:text-white transition-all opacity-0 group-hover:opacity-100"
                        >
                          <Edit3 size={14} />
                        </button>
                      </div>
                      <p className="text-sm text-neutral-400 font-medium">
                        Custom Playlist • {pl.tracks.length} songs
                      </p>

                      <div className="flex items-center gap-3 pt-2">
                        {pl.tracks.length > 0 && (
                          <button
                            onClick={() => {
                              const firstTrack = pl.tracks[0];
                              handleStreamExternalAudio(firstTrack, `playlist-${pl.id}` as any);
                            }}
                            className="px-6 py-3 rounded-full bg-white hover:bg-neutral-200 text-black font-extrabold text-sm transition-all shadow-lg flex items-center gap-2 hover:scale-105 active:scale-95"
                          >
                            <Play size={16} fill="black" />
                            Play Playlist
                          </button>
                        )}
                        <button
                          onClick={async () => {
                            const confirmed = await showConfirm(`Are you sure you want to delete "${pl.name}"?`, 'Muziso');
                            if (confirmed) {
                              deletePlaylist(pl.id);
                            }
                          }}
                          className="px-5 py-3 rounded-full bg-white/5 hover:bg-red-600/20 hover:text-red-400 text-neutral-400 font-bold text-sm transition-all border border-white/5 hover:border-red-600/30 flex items-center gap-2"
                        >
                          <Trash2 size={14} />
                          Delete Playlist
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Songs list */}
                  <div className="space-y-4">
                    <h2 className="text-xl font-bold text-white">Songs</h2>
                    {pl.tracks.length === 0 ? (
                      <div className="py-12 text-center text-neutral-500 bg-white/5 rounded-2xl border border-white/5">
                        <p className="font-semibold">This playlist is empty.</p>
                        <p className="text-xs text-neutral-400 mt-1">Right-click any song in Search, Browse or Library and click "Add to Playlist"!</p>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {pl.tracks.map((track: any, i: number) => (
                          <div key={(track.id || track.filepath) + '-' + i} className="flex items-center gap-2 group">
                            <div className="flex-1 min-w-0">
                              <TrackResult
                                track={track}
                                onPlay={() => handleStreamExternalAudio(track, `playlist-${pl.id}` as any)}
                                currentTrackId={playerTrack?.id || currentTrackPath}
                                isCurrentlyPlaying={isPlaying}
                                onContextMenu={(e) => openContextMenu(e, track, pl.id)}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </motion.div>
              );
            })()
            : (activeTab === 'external_playlist' && selectedExternalPlaylist) ? (
              <motion.div key="external_playlist_detail" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-8">
                {/* Header Banner */}
                <div className="flex flex-col md:flex-row gap-6 items-end">
                  <button
                    onClick={() => setActiveTab(prevTab)}
                    className="p-2.5 rounded-full bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white transition-all self-start"
                  >
                    <ArrowLeft size={20} />
                  </button>

                  <div className="w-48 h-48 rounded-3xl overflow-hidden bg-neutral-800 shadow-2xl border border-white/10 shrink-0">
                    {selectedExternalPlaylist.artwork_url ? (
                      <img src={selectedExternalPlaylist.artwork_url} className="w-full h-full object-cover" alt="" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-zinc-800">
                        <ListMusic size={64} className="text-neutral-500" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-2">
                    <span className="text-xs font-black text-white/80 uppercase tracking-widest">
                      {selectedExternalPlaylist.type === 'album' ? 'Album' : 'Trending Playlist'}
                    </span>
                    <h1 className="text-4xl md:text-5xl font-black text-white tracking-tighter leading-none truncate">
                      {selectedExternalPlaylist.title}
                    </h1>
                    <p className="text-sm text-neutral-400 font-medium">
                      {selectedExternalPlaylist.subtitle} • {externalPlaylistTracks.length} songs
                    </p>

                    <div className="flex items-center gap-3 pt-2">
                      {externalPlaylistTracks.length > 0 && (
                        <button
                          onClick={() => {
                            const firstTrack = externalPlaylistTracks[0];
                            handleStreamExternalAudio(firstTrack, 'external-playlist');
                          }}
                          className="px-6 py-3 rounded-full bg-white hover:bg-neutral-200 text-black font-extrabold text-sm transition-all shadow-lg flex items-center gap-2 hover:scale-105 active:scale-95"
                        >
                          <Play size={16} fill="black" />
                          Play Playlist
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Songs list */}
                <div className="space-y-4">
                  <h2 className="text-xl font-bold text-white">Songs</h2>
                  {externalPlaylistLoading ? (
                    <div className="flex flex-col gap-3">
                      {[1, 2, 3, 4, 5].map(i => <SkeletonTrack key={i} />)}
                    </div>
                  ) : externalPlaylistTracks.length === 0 ? (
                    <div className="py-12 text-center text-neutral-500 bg-white/5 rounded-2xl border border-white/5">
                      <p className="font-semibold">No songs found in this playlist.</p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {externalPlaylistTracks.map((track, i) => (
                        <TrackResult
                          key={(track.id || track.filepath) + '-' + i}
                          track={track}
                          onPlay={() => handleStreamExternalAudio(track, 'external-playlist')}
                          currentTrackId={playerTrack?.id || currentTrackPath}
                          isCurrentlyPlaying={isPlaying}
                          onContextMenu={(e) => openContextMenu(e, track)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </motion.div>
            )
            : activeTab === 'browse' ? (
              <motion.div key="browse" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-6">
                {/* Search Category Filter Pills Bar */}
                <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                  <button
                    onClick={() => setSearchCategoryTab('all')}
                    className={`px-4 py-2 rounded-full text-xs font-black transition-all cursor-pointer flex items-center gap-2 border border-white/10 shrink-0 ${
                      searchCategoryTab === 'all'
                        ? 'bg-white text-black border-white shadow-md shadow-white/10 scale-105'
                        : 'bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white'
                    }`}
                  >
                    <Sparkles size={14} /> All Results
                  </button>
                  <button
                    onClick={() => setSearchCategoryTab('songs')}
                    className={`px-4 py-2 rounded-full text-xs font-black transition-all cursor-pointer flex items-center gap-2 border border-white/10 shrink-0 ${
                      searchCategoryTab === 'songs'
                        ? 'bg-white text-black border-white shadow-md shadow-white/10 scale-105'
                        : 'bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white'
                    }`}
                  >
                    <Compass size={14} /> Trending Songs ({trendingNews.length})
                  </button>
                  <button
                    onClick={() => setSearchCategoryTab('playlists')}
                    className={`px-4 py-2 rounded-full text-xs font-black transition-all cursor-pointer flex items-center gap-2 border border-white/10 shrink-0 ${
                      searchCategoryTab === 'playlists'
                        ? 'bg-white text-black border-white shadow-md shadow-white/10 scale-105'
                        : 'bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white'
                    }`}
                  >
                    <Disc size={14} /> Playlists ({trendingPlaylists.length})
                  </button>
                  <button
                    onClick={() => setSearchCategoryTab('artists')}
                    className={`px-4 py-2 rounded-full text-xs font-black transition-all cursor-pointer flex items-center gap-2 border border-white/10 shrink-0 ${
                      searchCategoryTab === 'artists'
                        ? 'bg-white text-black border-white shadow-md shadow-white/10 scale-105'
                        : 'bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white'
                    }`}
                  >
                    <User size={14} /> Artists
                  </button>
                </div>

                {/* CATEGORY 1: TRENDING SONGS EXCLUSIVE VIEW */}
                {searchCategoryTab === 'songs' ? (
                  <div className="space-y-6">
                    <div className="flex items-center justify-between flex-wrap gap-3 bg-zinc-900/60 p-6 rounded-3xl border border-white/10">
                      <div className="flex items-center gap-3">
                        <Compass size={28} className="text-amber-400" />
                        <div>
                          <h2 className="text-2xl font-black text-white tracking-tight">Trending Songs</h2>
                          <p className="text-xs text-zinc-400 font-medium mt-0.5">Top recommended hits tailored to your preferred languages & artists</p>
                        </div>
                      </div>
                      {trendingNews.length > 0 && (
                        <button
                          onClick={() => {
                            const seenKeys = new Set<string>();
                            const uniqueTracks = trendingNews.filter((t) => {
                              const key = getSmartDedupKey(t.title, t.artist);
                              if (seenKeys.has(key)) return false;
                              seenKeys.add(key);
                              return true;
                            });
                            const formattedList = uniqueTracks.map((t) => {
                              const trackObj = t as any;
                              return {
                                ...t,
                                id: trackObj.id || t.url,
                                source: trackObj.source || 'jiosaavn',
                                stream_url: t.url || trackObj.stream_url
                              };
                            });
                            if (formattedList.length > 0) {
                              const first = formattedList[0];
                              handleStreamExternalAudio(first, 'Recommended Songs');
                              setQueue(formattedList.slice(1));
                            }
                          }}
                          className="px-6 py-2.5 rounded-full bg-white hover:bg-zinc-200 text-black font-extrabold text-xs transition-all shadow-md shadow-white/10 hover:scale-105 active:scale-95 flex items-center gap-2 cursor-pointer"
                        >
                          <Play size={14} fill="currentColor" className="ml-0.5" /> Play All Songs
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {(() => {
                        const targetList = searchQuery && searchResults.length > 0 ? searchResults : trendingNews;
                        const seenKeys = new Set<string>();
                        const uniqueTracks = targetList.filter((t: any) => {
                          const key = getSmartDedupKey(t.title, t.artist);
                          if (seenKeys.has(key)) return false;
                          seenKeys.add(key);
                          return true;
                        });
                        return uniqueTracks.map((track: any, idx: number) => {
                          const recTrack = {
                            ...track,
                            id: track.id || track.url,
                            source: track.source || 'jiosaavn',
                            stream_url: track.url || track.stream_url
                          };
                          const isCurrent = (playerTrack?.id || currentTrackPath) === recTrack.id;
                          return (
                            <div
                              key={(recTrack.id || recTrack.title) + '-songcat-' + idx}
                              onClick={() => handleStreamExternalAudio(recTrack, 'search')}
                              onContextMenu={(e) => openContextMenu(e, recTrack)}
                              className={`group flex items-center gap-3.5 p-3 rounded-2xl bg-zinc-900/60 hover:bg-zinc-800/80 border border-white/10 hover:border-white/20 cursor-pointer transition-all ${isCurrent ? 'bg-white/10 border-white/30' : ''}`}
                            >
                              <div className="relative w-14 h-14 rounded-xl overflow-hidden shrink-0 bg-zinc-900 border border-white/10 shadow-md">
                                {track.artwork_url ? (
                                  <img src={track.artwork_url} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" alt={track.title} />
                                ) : (
                                  <div className="w-full h-full flex items-center justify-center bg-zinc-800">
                                    <Music size={20} className="text-zinc-500" />
                                  </div>
                                )}
                                <div className={`absolute inset-0 bg-black/50 flex items-center justify-center transition-opacity ${isCurrent && isPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                                  {isCurrent && isPlaying ? (
                                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                  ) : (
                                    <Play size={16} fill="white" className="text-white ml-0.5" />
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-col min-w-0 flex-1">
                                <span className="font-bold text-sm text-white truncate group-hover:text-zinc-200">
                                  {stripExtension(track.title)}
                                </span>
                                <ArtistLinks artist={track.artist} onSelectArtist={openArtistPage} className="text-xs text-zinc-400 truncate mt-0.5 font-medium block" />
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                ) : searchCategoryTab === 'playlists' ? (
                  /* CATEGORY 2: TRENDING PLAYLISTS EXCLUSIVE VIEW */
                  <div className="space-y-6">
                    <div className="flex items-center justify-between flex-wrap gap-3 bg-zinc-900/60 p-6 rounded-3xl border border-white/10">
                      <div className="flex items-center gap-3">
                        <Disc size={28} className="text-cyan-400" />
                        <div>
                          <h2 className="text-2xl font-black text-white tracking-tight">Featured Playlists & Albums</h2>
                          <p className="text-xs text-zinc-400 font-medium mt-0.5">Explore curated music collections, hit playlists, and movie OST albums</p>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                      {trendingPlaylists.map((playlist, idx) => (
                        <AlbumCard
                          key={playlist.id + '-plcat-' + idx}
                          index={idx}
                          title={playlist.title}
                          artist={playlist.subtitle || 'Playlist'}
                          artworkUrl={playlist.artwork_url}
                          onClick={() => handleOpenExternalPlaylist(playlist)}
                          isPlaying={isPlaying && selectedExternalPlaylist?.id === playlist.id}
                        />
                      ))}
                    </div>
                  </div>
                ) : searchCategoryTab === 'artists' ? (
                  /* CATEGORY 3: TRENDING ARTISTS EXCLUSIVE VIEW */
                  <div className="space-y-6">
                    <div className="flex items-center justify-between flex-wrap gap-3 bg-zinc-900/60 p-6 rounded-3xl border border-white/10">
                      <div className="flex items-center gap-3">
                        <User size={28} className="text-emerald-400" />
                        <div>
                          <h2 className="text-2xl font-black text-white tracking-tight">Popular & Trending Artists</h2>
                          <p className="text-xs text-zinc-400 font-medium mt-0.5">Click any artist to view their verified official discography</p>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                      {(() => {
                        const artistMap = new Map<string, { name: string; artwork?: string }>();
                        trendingNews.forEach(n => {
                          if (n.artist) {
                            const main = n.artist.split(/,|&/)[0].trim();
                            if (main && !artistMap.has(main.toLowerCase())) {
                              artistMap.set(main.toLowerCase(), { name: main, artwork: n.artwork_url });
                            }
                          }
                        });
                        trendingPlaylists.forEach(p => {
                          if (p.subtitle) {
                            const main = p.subtitle.split(/,|&/)[0].trim();
                            if (main && !artistMap.has(main.toLowerCase())) {
                              artistMap.set(main.toLowerCase(), { name: main, artwork: p.artwork_url });
                            }
                          }
                        });
                        const artistList = Array.from(artistMap.values());
                        return artistList.map((artist, idx) => (
                          <ArtistCard
                            key={`top-artist-cat-${artist.name}-${idx}`}
                            index={idx}
                            name={artist.name}
                            fallbackArtwork={artist.artwork}
                            onClick={() => openArtistPage(artist.name)}
                          />
                        ));
                      })()}
                    </div>
                  </div>
                ) : (
                  /* CATEGORY ALL: STANDARD SEARCH & MUSIC NEWS VIEW */
                  <>
                    {!searchQuery && (
                      <MusicNews
                        viewMode={viewMode}
                        setViewMode={setViewMode}
                        likedTracks={likedTracks}
                        userProfile={userProfile}
                        news={trendingNews}
                        playlists={trendingPlaylists}
                        loading={trendingNewsLoading}
                        recentlyPlayed={recentlyPlayed}
                        onClearRecents={handleClearRecentPlays}
                        onSelect={(track) => {
                          const playTrackObj = {
                            id: track.url || `sp-${track.title} ${track.artist}`,
                            title: track.title,
                            artist: track.artist,
                            artwork_url: track.artwork_url,
                            source: 'spotify'
                          };
                          handleStreamExternalAudio(playTrackObj, 'search');
                        }}
                        onStreamTrack={(track) => {
                          handleStreamExternalAudio(track as any, 'search');
                        }}
                        onPlayPlaylist={handleOpenExternalPlaylist}
                      />
                    )}

                {searchQuery && (() => {
                  const q = searchQuery.toLowerCase().trim();
                  const matchingLocalPlaylists = playlists.filter(p => p.name.toLowerCase().includes(q));
                  const matchingTrendingPlaylists = trendingPlaylists.filter(p => p.title.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q));
                  const allExternalPlaylists = [...searchedPlaylists];
                  matchingTrendingPlaylists.forEach(tp => {
                    if (!allExternalPlaylists.some(sp => sp.id === tp.id)) {
                      allExternalPlaylists.push(tp);
                    }
                  });

                  // Extract candidate artists from search results, tracks, trending news & playlists
                  const artistMap = new Map<string, string>();
                  const artistArtMap = new Map<string, string>();

                  const addArtistCandidate = (name: string, art?: string) => {
                    if (!name) return;
                    const parts = name.split(/,|&|feat\.|ft\.|with/i);
                    parts.forEach(p => {
                      const clean = p.trim();
                      if (clean && clean.length >= 2 && !['unknown artist', 'various artists', 'unknown'].includes(clean.toLowerCase())) {
                        const lower = clean.toLowerCase();
                        if (!artistMap.has(lower)) {
                          artistMap.set(lower, clean);
                        }
                        if (art && !artistArtMap.has(lower)) {
                          artistArtMap.set(lower, art);
                        }
                      }
                    });
                  };

                  searchResults.forEach(t => { if (t.artist) addArtistCandidate(t.artist, t.artwork_url); });
                  tracks.forEach(t => { if (t.artist) addArtistCandidate(t.artist, t.artwork_url); });
                  trendingNews.forEach(n => { if (n.artist) addArtistCandidate(n.artist, n.artwork_url); });
                  trendingPlaylists.forEach(p => { if (p.subtitle) addArtistCandidate(p.subtitle, p.artwork_url); });

                  const matchingArtistsList: { name: string; artwork?: string }[] = [];

                  // If exact match exists for query, prioritize it
                  const exactArtist = Array.from(artistMap.entries()).find(([lower]) => lower === q);
                  if (exactArtist) {
                    matchingArtistsList.push({ name: exactArtist[1], artwork: artistArtMap.get(exactArtist[0]) });
                  } else if (q.length >= 2) {
                    const formattedQ = searchQuery.trim().split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
                    matchingArtistsList.push({ name: formattedQ, artwork: undefined });
                  }

                  artistMap.forEach((origName, lower) => {
                    if (lower !== q && (lower.includes(q) || q.includes(lower))) {
                      if (!matchingArtistsList.some(a => a.name.toLowerCase() === lower)) {
                        matchingArtistsList.push({ name: origName, artwork: artistArtMap.get(lower) });
                      }
                    }
                  });

                  const topMatchingArtists = matchingArtistsList.slice(0, 6);
                  const hasArtists = topMatchingArtists.length > 0;
                  const hasPlaylists = matchingLocalPlaylists.length > 0 || allExternalPlaylists.length > 0;

                  return (
                    <div className="space-y-8">
                      {/* Matching Artists Section */}
                      {hasArtists && (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between">
                            <h2 className="text-xl md:text-2xl font-black text-white tracking-tight flex items-center gap-2">
                              <User size={22} className="text-white" />
                              Artists
                            </h2>
                            <span className="text-xs text-neutral-400 font-medium">
                              {topMatchingArtists.length} found
                            </span>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                            {topMatchingArtists.map((artist, idx) => (
                              <ArtistCard
                                key={`search-artist-${artist.name}-${idx}`}
                                index={idx}
                                name={artist.name}
                                fallbackArtwork={artist.artwork}
                                onClick={() => openArtistPage(artist.name)}
                              />
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Matching Playlists & Albums Section */}
                      {hasPlaylists && (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between">
                            <h2 className="text-xl md:text-2xl font-black text-white tracking-tight flex items-center gap-2">
                              <ListMusic size={22} className="text-white" />
                              Playlists & Albums
                            </h2>
                            <span className="text-xs text-neutral-400 font-medium">
                              {matchingLocalPlaylists.length + allExternalPlaylists.length} found
                            </span>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                            {/* Local User Playlists */}
                            {matchingLocalPlaylists.map((pl, i) => (
                              <AlbumCard
                                key={`local-${pl.id}-${i}`}
                                index={i}
                                title={pl.name}
                                artist={`Your Playlist • ${pl.tracks?.length || 0} songs`}
                                artworkUrl={pl.artwork_url}
                                onClick={() => {
                                  setSelectedPlaylistId(pl.id);
                                  setActiveTab('playlist');
                                }}
                                isPlaying={isPlaying && selectedPlaylistId === pl.id}
                              />
                            ))}

                            {/* External Online Playlists */}
                            {allExternalPlaylists.map((playlist, idx) => (
                              <AlbumCard
                                key={`ext-${playlist.id}-${idx}`}
                                index={idx}
                                title={playlist.title}
                                artist={playlist.subtitle || (playlist.type === 'album' ? 'Album' : 'Playlist')}
                                artworkUrl={playlist.artwork_url}
                                onClick={() => handleOpenExternalPlaylist(playlist)}
                                isPlaying={isPlaying && selectedExternalPlaylist?.id === playlist.id}
                              />
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Tracks Search Results Section */}
                      <div className="space-y-4">
                        <div className="flex items-center justify-between">
                          <h2 className="text-xl md:text-2xl font-black text-white tracking-tight">Songs</h2>
                        </div>
                        {isSearching ? (
                          <div className="flex flex-col gap-3">
                            {[1, 2, 3, 4, 5, 6].map(i => <SkeletonTrack key={i} />)}
                          </div>
                        ) : searchResults.length > 0 ? (
                          <div className="flex flex-col gap-2">
                            {searchResults.map(track => (
                              <TrackResult key={track.id} track={track} onHover={handleTrackHover} onPlay={(track) => {
                                const url = track.stream_url || (
                                  track.source === 'youtube' ? `https://www.youtube.com/watch?v=${track.id.replace('yt-', '')}` :
                                    track.source === 'soundcloud' ? `https://api-v2.soundcloud.com/tracks/${track.id.replace('sc-', '')}` :
                                      track.id
                                );
                                const streamUrl = track.stream_url || url;
                                handleStreamExternalAudio({
                                  id: track.id,
                                  source: track.source,
                                  filepath: track.id,
                                  title: track.title,
                                  artist: track.artist,
                                  album: track.album || track.source,
                                  duration_ms: track.duration_ms,
                                  artwork_url: track.artwork_url,
                                  stream_url: streamUrl
                                }, 'search');
                                setCoverArt(track.artwork_url);
                              }} currentTrackId={playerTrack?.id || currentTrackPath} isCurrentlyPlaying={isPlaying} onContextMenu={(e) => openContextMenu(e, track)} onSelectArtist={openArtistPage} />
                            ))}
                          </div>
                        ) : (!hasPlaylists && !hasArtists) ? (
                          <div className="py-20 text-center text-neutral-500">
                            <p>No results found for "{searchQuery}"</p>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })()}
                </>
                )}
              </motion.div>
            ) : (activeTab === 'artist' && selectedArtistName) ? (
              <ArtistView
                key={selectedArtistName}
                artistName={selectedArtistName}
                onBack={() => setActiveTab(prevTab || 'browse')}
                onPlayTrack={(track) => {
                  handleStreamExternalAudio({
                    id: track.id,
                    source: track.source,
                    filepath: track.id,
                    title: track.title,
                    artist: track.artist,
                    album: track.album || track.source,
                    duration_ms: track.duration_ms,
                    artwork_url: track.artwork_url,
                    stream_url: track.stream_url || track.id
                  }, `${selectedArtistName} Artist`);
                  setCoverArt(track.artwork_url);
                }}
                onPlayPlaylist={(tracks, title) => {
                  if (tracks.length > 0) {
                    const first = tracks[0];
                    handleStreamExternalAudio({
                      id: first.id,
                      source: first.source,
                      filepath: first.id,
                      title: first.title,
                      artist: first.artist,
                      album: first.album || first.source,
                      duration_ms: first.duration_ms,
                      artwork_url: first.artwork_url,
                      stream_url: first.stream_url || first.id
                    }, title);
                    setCoverArt(first.artwork_url);
                    setQueue(tracks.slice(1));
                  }
                }}
                currentTrackId={playerTrack?.id || currentTrackPath}
                isPlaying={isPlaying}
                openContextMenu={openContextMenu}
                toggleLike={toggleLike}
                likedTracks={likedTracks}
                onSelectArtist={openArtistPage}
              />
            ) : activeTab === 'account' ? (
              <motion.div key="account" initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -15 }} className="max-w-4xl mx-auto space-y-8 pb-32">
                <div className="flex items-center justify-between">
                  <div>
                    <h1 className="text-4xl font-black text-white tracking-tight">
                      {userProfile.isLoggedIn ? "Account Profile" : "Sign In to Muziso"}
                    </h1>
                    <p className="text-sm text-neutral-400 mt-1 font-medium">
                      {userProfile.isLoggedIn ? "Manage your profile, avatar, and listening statistics" : "Create or log into your account to unlock personalized recommendations & sync"}
                    </p>
                  </div>
                </div>

                {!userProfile.isLoggedIn ? (
                  /* SIGN IN / LOGIN FORM */
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    {/* Left Login Card */}
                    <div className="glass-panel p-8 rounded-3xl border border-white/15 bg-gradient-to-b from-[#1c1c1c] to-[#121212] space-y-6 shadow-2xl">
                      <div className="flex items-center gap-3">
                        <div className="p-3 rounded-2xl bg-[#1db954]/20 text-[#1db954]">
                          <LogIn size={24} />
                        </div>
                        <div>
                          <h3 className="text-xl font-extrabold text-white">Listener Login</h3>
                          <p className="text-xs text-neutral-400">Enter your name to start listening</p>
                        </div>
                      </div>

                      <div className="space-y-4">
                        <div>
                          <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest block mb-1.5">Your Display Name</label>
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            placeholder="Enter your display name"
                            className="w-full bg-[#181818] border border-white/10 focus:border-[#1db954] rounded-2xl px-4 py-3.5 text-sm text-white focus:outline-none transition-all"
                          />
                        </div>

                        <div>
                          <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest block mb-1.5">Choose Avatar Theme</label>
                          <div className="flex items-center gap-3 pt-1">
                            {AVATAR_GRADIENTS.map((g) => (
                              <button
                                key={g.label}
                                onClick={() => setEditGradient(g.class)}
                                className={`w-8 h-8 rounded-full bg-gradient-to-br ${g.class} border transition-all ${editGradient === g.class ? 'scale-125 border-white shadow-lg' : 'border-transparent opacity-60 hover:opacity-100'}`}
                                title={g.label}
                              />
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="pt-2">
                        <button
                          onClick={() => {
                            const newProf = {
                              name: editName.trim() || 'Listener',
                              email: editEmail.trim() || 'listener@muziso.app',
                              avatarGradient: editGradient,
                              isLoggedIn: true
                            };
                            saveProfile(newProf);
                          }}
                          className="w-full py-4 rounded-2xl bg-[#1db954] hover:bg-[#1ed760] text-black font-black text-sm transition-all shadow-lg hover:scale-102 active:scale-98 flex items-center justify-center gap-2"
                        >
                          <LogIn size={18} />
                          <span>Sign In & Continue</span>
                        </button>
                      </div>
                    </div>

                    {/* Right Perks Highlight */}
                    <div className="glass-panel p-8 rounded-3xl border border-white/10 bg-gradient-to-br from-[#181818] via-[#141414] to-emerald-950/30 flex flex-col justify-between space-y-6">
                      <div>
                        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-emerald-400 text-xs font-bold uppercase tracking-widest mb-4">
                          <ShieldCheck size={14} /> FREE FOREVER BENEFIT
                        </div>
                        <h3 className="text-2xl font-black text-white tracking-tight mb-4">Why Sign In?</h3>
                        <ul className="space-y-4 text-sm text-slate-300">
                          <li className="flex items-center gap-3">
                            <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-400 shrink-0"><Check size={16} /></div>
                            <span>Personalized <strong>Jump Back In</strong> history & stats</span>
                          </li>
                          <li className="flex items-center gap-3">
                            <div className="p-2 rounded-xl bg-purple-500/10 text-purple-400 shrink-0"><Wand2 size={16} /></div>
                            <span>AI Neural Taste Engine tailored to your name</span>
                          </li>
                          <li className="flex items-center gap-3">
                            <div className="p-2 rounded-xl bg-amber-500/10 text-amber-400 shrink-0"><Heart size={16} /></div>
                            <span>Saved Liked Songs & custom playlists</span>
                          </li>
                          <li className="flex items-center gap-3">
                            <div className="p-2 rounded-xl bg-sky-500/10 text-sky-400 shrink-0"><Globe size={16} /></div>
                            <span>Multi-source YouTube, SoundCloud & Spotify access</span>
                          </li>
                        </ul>
                      </div>

                      <div className="p-4 rounded-2xl bg-white/5 border border-white/10 text-xs text-neutral-400">
                        100% Free • No passwords required • Local secure persistence
                      </div>
                    </div>
                  </div>
                ) : (
                  /* LOGGED IN ACCOUNT DASHBOARD */
                  <div className="space-y-8">
                    {/* User Banner */}
                    <div className="glass-panel p-8 rounded-3xl border border-white/15 bg-gradient-to-r from-purple-900/30 via-[#181818] to-emerald-900/30 flex flex-col md:flex-row md:items-center justify-between gap-6 shadow-2xl">
                      <div className="flex items-center gap-5">
                        <div className={`w-20 h-20 rounded-full border-2 ${userProfile.avatarUrl ? 'border-white' : 'border-white/20'} flex items-center justify-center font-black text-2xl text-white shadow-2xl bg-gradient-to-br ${userProfile.avatarGradient || 'from-purple-600 to-emerald-500'} overflow-hidden shrink-0`}>
                          {userProfile.avatarUrl ? (
                            <img src={userProfile.avatarUrl} className="w-full h-full object-cover" alt={userProfile.name} />
                          ) : (
                            getInitials(userProfile.name)
                          )}
                        </div>
                        <div>
                          <div className="flex items-center gap-3">
                            <h2 className="text-2xl font-black text-white">{userProfile.name}</h2>
                            <span className="px-3 py-1 rounded-full bg-[#1db954]/20 border border-[#1db954]/40 text-[#1db954] text-xs font-black uppercase tracking-widest">Active Member</span>
                          </div>
                          <p className="text-sm text-neutral-400 mt-1">Free Lifetime Listener</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 self-start md:self-auto">
                        <button
                          onClick={() => {
                            setEditName(userProfile.name);
                            setEditEmail(userProfile.email || '');
                            setEditAvatarUrl(userProfile.avatarUrl || '');
                            setEditGradient(userProfile.avatarGradient || 'from-purple-600 to-emerald-500');
                            setShowProfileModal(true);
                          }}
                          className="px-5 py-3 rounded-2xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs transition-all shadow-md flex items-center gap-2"
                        >
                          <Settings size={16} />
                          <span>Edit Profile & Avatar</span>
                        </button>

                        <button
                          onClick={() => {
                            const loggedOut = { name: 'Guest Listener', email: '', isLoggedIn: false, avatarGradient: 'from-zinc-700 to-zinc-900' };
                            saveProfile(loggedOut);
                          }}
                          className="px-6 py-3 rounded-2xl bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-400 font-bold text-xs transition-all flex items-center gap-2"
                        >
                          <LogOut size={16} />
                          <span>Sign Out</span>
                        </button>
                      </div>
                    </div>

                    {/* Stats Dashboard */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                      <div className="glass-panel p-6 rounded-3xl border border-white/10 bg-[#151515] flex items-center justify-between">
                        <div className="flex items-center gap-4">
                          <div className="p-3 rounded-2xl bg-purple-500/10 text-purple-400">
                            <History size={24} />
                          </div>
                          <div>
                            <p className="text-xs font-bold text-neutral-400 uppercase tracking-widest">Jump Back In</p>
                            <p className="text-2xl font-black text-white mt-0.5">{recentlyPlayed.length} Songs Saved</p>
                          </div>
                        </div>
                        {recentlyPlayed.length > 0 && (
                          <button
                            onClick={handleClearRecentPlays}
                            className="text-xs font-semibold text-slate-400 hover:text-rose-400 transition-colors px-3 py-1.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 flex items-center gap-1.5"
                          >
                            <Trash2 size={14} /> Clear History
                          </button>
                        )}
                      </div>

                      <div className="glass-panel p-6 rounded-3xl border border-white/10 bg-[#151515] flex items-center gap-4">
                        <div className="p-3 rounded-2xl bg-rose-500/10 text-rose-400">
                          <Heart size={24} />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-neutral-400 uppercase tracking-widest">Liked Tracks</p>
                          <p className="text-2xl font-black text-white mt-0.5">{likedTracks.length} Songs</p>
                        </div>
                      </div>

                      <div className="glass-panel p-6 rounded-3xl border border-white/10 bg-[#151515] flex items-center gap-4">
                        <div className="p-3 rounded-2xl bg-emerald-500/10 text-emerald-400">
                          <ShieldCheck size={24} />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-neutral-400 uppercase tracking-widest">Account Status</p>
                          <p className="text-2xl font-black text-emerald-400 mt-0.5">Verified Active</p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </motion.div>
            ) : activeTab === 'settings' ? (
              <motion.div key="settings" initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -15 }} className="max-w-6xl mx-auto space-y-8 pb-32">
                <div className="flex items-center justify-between">
                  <div>
                    <h1 className="text-4xl font-black text-white tracking-tight">Settings</h1>
                    <p className="text-sm text-slate-400 mt-1 font-medium">Manage your audio engine, search sources, equalizers, and playback options</p>
                  </div>
                </div>

                {/* Section: Playback & Infinite Autoplay */}
                <div className="space-y-4 pt-2">
                  <h3 className="text-xl font-extrabold text-white tracking-tight flex items-center gap-2">
                    <Radio size={20} className="text-emerald-400" /> Playback & Infinite Autoplay
                  </h3>
                  <div className="glass-panel p-6 rounded-3xl border border-white/10 bg-slate-900/60 flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-2 text-white font-bold text-base">
                        <Sparkles size={18} className="text-emerald-400" />
                        <span>Infinite Autoplay</span>
                      </div>
                      <p className="text-xs text-neutral-400 mt-1">
                        Automatically queue and play similar 320kbps tracks when your playlist or queue ends.
                      </p>
                    </div>
                    <button
                      onClick={() => setAutoplayEnabled(prev => !prev)}
                      className={`w-14 h-8 rounded-full transition-colors p-1 flex items-center cursor-pointer ${autoplayEnabled ? 'bg-emerald-500 justify-end' : 'bg-white/10 justify-start'}`}
                    >
                      <motion.div layout className="w-6 h-6 rounded-full bg-white shadow-md" />
                    </button>
                  </div>
                </div>


                {/* Section 3: Audio Equalizer */}
                <div className="space-y-4 pt-2">
                  <h3 className="text-xl font-extrabold text-white tracking-tight flex items-center gap-2">
                    <Volume2 size={20} className="text-violet-400" /> Audio Equalizer & Studio Processing
                  </h3>
                  <Equalizer />
                </div>


                {/* Section 5: Local Storage & App Info */}
                <div className="space-y-4 pt-2">
                  <h3 className="text-xl font-extrabold text-white tracking-tight flex items-center gap-2">
                    <HardDrive size={20} className="text-cyan-400" /> System & Local Library
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="glass-panel p-5 rounded-3xl border border-white/10 bg-slate-900/60 flex flex-col justify-between h-36">
                      <div>
                        <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">Scanned Music Tracks</p>
                        <p className="text-3xl font-black text-white mt-2">{tracks.length} Songs</p>
                      </div>
                      <button onClick={handleScanClick} className="text-xs font-bold text-violet-400 hover:underline flex items-center gap-1">
                        <FolderOpen size={14} /> Scan Music Directory
                      </button>
                    </div>

                    <div className="glass-panel p-5 rounded-3xl border border-white/10 bg-slate-900/60 flex flex-col justify-between h-36">
                      <div>
                        <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">Offline Song Cache</p>
                        <p className="text-3xl font-black text-white mt-2">{likedTracks.length} Saved</p>
                      </div>
                      <button onClick={() => setActiveTab('liked')} className="text-xs font-bold text-violet-400 hover:underline flex items-center gap-1">
                        <Heart size={14} /> View Liked Songs
                      </button>
                    </div>

                    <div className="glass-panel p-5 rounded-3xl border border-white/10 bg-slate-900/60 flex flex-col justify-between h-36">
                      <div>
                        <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">Recent Play History</p>
                        <p className="text-3xl font-black text-white mt-2">{recentlyPlayed.length} Tracks</p>
                      </div>
                      <button onClick={handleClearRecentPlays} className="text-xs font-bold text-rose-400 hover:underline flex items-center gap-1">
                        <Trash2 size={14} /> Clear History
                      </button>
                    </div>

                    <div className="glass-panel p-5 rounded-3xl border border-white/10 bg-slate-900/60 flex flex-col justify-between h-36">
                      <div>
                        <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">App Version</p>
                        <p className="text-3xl font-black text-white mt-2">v{appVersion}</p>
                      </div>
                      <p className="text-xs font-bold text-cyan-400 flex items-center gap-1">
                        <Check size={14} /> Latest Release Active
                      </p>
                    </div>
                  </div>
                </div>
              </motion.div>
            ) : activeTab === 'premium' ? (
              <motion.div
                key="premium"
                initial={{ y: 20, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: -20, opacity: 0 }}
                transition={{ type: "spring", stiffness: 300, damping: 30 }}
                className="max-w-5xl mx-auto py-4 space-y-10 pb-32"
              >
                {/* Premium Hero Banner */}
                <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-amber-500/20 via-yellow-500/10 to-purple-600/20 border border-amber-500/30 p-8 md:p-12 text-center shadow-[0_0_50px_rgba(245,158,11,0.15)]">
                  <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-300 text-xs font-bold uppercase tracking-widest mb-6 animate-pulse">
                    <Sparkles size={14} /> MUZISO PRO ULTRA MAX VIP
                  </div>
                  <h1 className="text-4xl md:text-6xl font-black text-transparent bg-clip-text bg-gradient-to-r from-amber-200 via-yellow-400 to-amber-500 tracking-tight mb-4">
                    Unlock Infinite Audio Supremacy
                  </h1>
                  <p className="text-slate-300 text-base md:text-lg max-w-2xl mx-auto mb-8 font-light leading-relaxed">
                    Upgrade today to experience 8K Quantum Audio, Telepathic AI Playlist Generation, and Holographic Artist Holograms in your living room.
                  </p>
                  <button
                    onClick={() => setShowPrankModal(true)}
                    className="px-8 py-4 rounded-2xl bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500 text-black font-extrabold text-lg shadow-[0_0_30px_rgba(245,158,11,0.6)] hover:scale-105 active:scale-95 transition-all duration-300 flex items-center gap-3 mx-auto"
                  >
                    <Crown size={22} className="text-black" />
                    <span>UPGRADE TO PRO FOR ₹7,999/MO</span>
                  </button>
                </div>

                {/* Pricing Cards Comparison */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {/* Standard Plan */}
                  <div className="glass-panel p-6 rounded-3xl border border-white/10 flex flex-col justify-between hover:border-white/20 transition-all">
                    <div>
                      <span className="text-xs font-bold tracking-widest text-neutral-400 uppercase">Muziso Standard</span>
                      <h3 className="text-3xl font-black text-white mt-1 mb-2">₹0 <span className="text-xs font-normal text-neutral-400">/ forever</span></h3>
                      <p className="text-xs text-neutral-400 mb-6">Basic tier for casual listeners.</p>
                      <ul className="space-y-3 text-sm text-slate-300">
                        <li className="flex items-center gap-2"><Check size={16} className="text-emerald-400" /> Unlimited Ad-Free Streaming</li>
                        <li className="flex items-center gap-2"><Check size={16} className="text-emerald-400" /> FLAC & High-Res Downloads</li>
                        <li className="flex items-center gap-2"><Check size={16} className="text-emerald-400" /> YouTube, SoundCloud, Spotify</li>
                        <li className="flex items-center gap-2"><Check size={16} className="text-emerald-400" /> Synced Synchronized Lyrics</li>
                        <li className="flex items-center gap-2"><Check size={16} className="text-emerald-400" /> 10-Band Equalizer Presets</li>
                      </ul>
                    </div>
                    <button onClick={() => setShowPrankModal(true)} className="w-full py-3 mt-8 rounded-xl bg-white/10 text-white font-bold hover:bg-white/20 transition-all">
                      Your Current Active Plan
                    </button>
                  </div>

                  {/* ULTRA PRO MAX Plan */}
                  <div className="glass-panel p-6 rounded-3xl border-2 border-amber-400/60 bg-gradient-to-b from-amber-500/10 to-purple-900/20 flex flex-col justify-between relative shadow-[0_0_40px_rgba(245,158,11,0.2)]">
                    <span className="absolute -top-3.5 left-1/2 -translate-x-1/2 px-4 py-0.5 rounded-full bg-gradient-to-r from-amber-400 to-yellow-500 text-black font-extrabold text-[10px] uppercase tracking-widest shadow-md">
                      MOST POPULAR
                    </span>
                    <div>
                      <span className="text-xs font-bold tracking-widest text-amber-300 uppercase">Muziso PRO MAX</span>
                      <h3 className="text-3xl font-black text-amber-200 mt-1 mb-2">₹7,999 <span className="text-xs font-normal text-amber-400/80">/ month</span></h3>
                      <p className="text-xs text-amber-200/70 mb-6">For true audio snobs and dimension hoppers.</p>
                      <ul className="space-y-3 text-sm text-slate-200">
                        <li className="flex items-center gap-2"><Sparkles size={16} className="text-amber-400" /> 8K Quantum Audio Processing</li>
                        <li className="flex items-center gap-2"><Sparkles size={16} className="text-amber-400" /> Telepathic AI Song Predictor</li>
                        <li className="flex items-center gap-2"><Sparkles size={16} className="text-amber-400" /> Mind-Reading Equalizer</li>
                        <li className="flex items-center gap-2"><Sparkles size={16} className="text-amber-400" /> 0.0000ms Zero-Latency Teleport</li>
                        <li className="flex items-center gap-2"><Sparkles size={16} className="text-amber-400" /> Dedicated 24/7 VIP Butler</li>
                      </ul>
                    </div>
                    <button onClick={() => setShowPrankModal(true)} className="w-full py-3 mt-8 rounded-xl bg-gradient-to-r from-amber-400 to-yellow-400 text-black font-extrabold hover:scale-102 active:scale-95 transition-all shadow-[0_0_20px_rgba(245,158,11,0.4)]">
                      UPGRADE TO PRO MAX
                    </button>
                  </div>

                  {/* GOD TIER VIP Plan */}
                  <div className="glass-panel p-6 rounded-3xl border border-purple-500/40 bg-gradient-to-b from-purple-500/10 to-indigo-900/20 flex flex-col justify-between">
                    <div>
                      <span className="text-xs font-bold tracking-widest text-purple-300 uppercase">GOD TIER VIP</span>
                      <h3 className="text-3xl font-black text-purple-200 mt-1 mb-2">₹79,999 <span className="text-xs font-normal text-purple-400/80">/ month</span></h3>
                      <p className="text-xs text-purple-300/70 mb-6">Literally bends the laws of physics for sound.</p>
                      <ul className="space-y-3 text-sm text-slate-300">
                        <li className="flex items-center gap-2"><Zap size={16} className="text-purple-400" /> Teleport Artists To Your Room</li>
                        <li className="flex items-center gap-2"><Zap size={16} className="text-purple-400" /> Infinite Bass (Shatters Glass)</li>
                        <li className="flex items-center gap-2"><Zap size={16} className="text-purple-400" /> Time-Travel Playlist Rewind</li>
                        <li className="flex items-center gap-2"><Zap size={16} className="text-purple-400" /> Direct Neural Brainwave Audio</li>
                      </ul>
                    </div>
                    <button onClick={() => setShowPrankModal(true)} className="w-full py-3 mt-8 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold transition-all shadow-[0_0_20px_rgba(168,85,247,0.4)]">
                      BECOME A MUSIC GOD
                    </button>
                  </div>
                </div>
              </motion.div>
            ) : activeTab === '404' ? (
              <NotFoundView onGoHome={() => setActiveTab('listen')} />
            ) : (
              <MusicNews
                viewMode={viewMode}
                setViewMode={setViewMode}
                likedTracks={likedTracks}
                userProfile={userProfile}
                news={trendingNews}
                playlists={trendingPlaylists}
                loading={trendingNewsLoading}
                recentlyPlayed={recentlyPlayed}
                onClearRecents={handleClearRecentPlays}
                onSelect={(track) => {
                  const playTrackObj = {
                    id: track.url || `sp-${track.title} ${track.artist}`,
                    title: track.title,
                    artist: track.artist,
                    artwork_url: track.artwork_url,
                    source: 'spotify'
                  };
                  handleStreamExternalAudio(playTrackObj, 'search');
                }}
                onStreamTrack={(track) => {
                  handleStreamExternalAudio(track as any, 'search');
                }}
                onPlayPlaylist={handleOpenExternalPlaylist}
              />
            )}
          </AnimatePresence>
        </main>
      </div>

      {/* ELEVATED MUZISO FLOATING AUDIO PLAYER DECK */}
      <footer
        className="mx-3 mb-3 h-20 rounded-2xl border border-white/15 px-5 flex items-center justify-between z-[100] shrink-0 transition-all duration-700 bg-zinc-950/90 backdrop-blur-2xl shadow-[0_10px_35px_rgba(0,0,0,0.8)]"
        style={{
          borderColor: `rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.25)`
        }}
      >
        {/* Left: Artwork, Title, Artist, Heart */}
        <div className="flex items-center gap-3.5 w-1/4 min-w-0">
          <div className="w-13 h-13 rounded-xl overflow-hidden shrink-0 bg-zinc-900 border border-white/10 shadow-lg group relative">
            {(playerTrack?.artwork_url || coverArt) ? (
              <img src={playerTrack?.artwork_url || coverArt || ""} className="w-full h-full object-cover" alt="Cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-zinc-900">
                <img src={logoImg} alt="Muziso" className="w-8 h-8 object-contain opacity-60 brightness-120" />
              </div>
            )}
          </div>
          <div className="flex flex-col truncate min-w-0">
            <span onClick={() => playerTrack && setIsExpanded(true)} className={`font-bold text-xs md:text-sm truncate hover:underline cursor-pointer transition-colors ${playerTrack ? 'text-white font-black' : 'text-zinc-500 italic'}`}>{playerTrack ? stripExtension(playerTrack.title) : "No song playing"}</span>
            <ArtistLinks artist={playerTrack?.artist || "Muziso Player"} onSelectArtist={openArtistPage} className="text-[11px] text-zinc-400 truncate" />
          </div>
          <button
            onClick={() => playerTrack && toggleLike(playerTrack, lyricsData?.syncedLyrics || lyricsData?.plainLyrics)}
            className="text-zinc-400 hover:text-white p-1.5 ml-1 shrink-0 transition-all hover:scale-110"
          >
            <Heart size={18} fill={likedTracks.some(t => t.id === (playerTrack?.id || playerTrack?.stream_url)) ? "#ffffff" : "none"} style={{ color: likedTracks.some(t => t.id === (playerTrack?.id || playerTrack?.stream_url)) ? "#ffffff" : undefined }} />
          </button>
        </div>

        {/* Center: Playback Controls & Progress Bar */}
        <div className="flex flex-col items-center justify-center w-2/4 max-w-xl gap-1">
          <div className="flex items-center gap-5">
            <button onClick={toggleShuffle} className="p-1 transition-all hover:scale-110" style={{ color: isShuffle ? '#ffffff' : '#71717a' }}>
              <Shuffle size={16} />
            </button>
            <button onClick={handlePrevTrack} disabled={!currentTrackPath} className="text-zinc-300 hover:text-white transition-all hover:scale-110 disabled:opacity-40">
              <SkipBack size={19} fill="currentColor" />
            </button>
            <button
              onClick={togglePause}
              disabled={!currentTrackPath}
              className={`w-10 h-10 rounded-full hover:scale-105 active:scale-95 text-black bg-white flex items-center justify-center transition-all shadow-[0_0_20px_rgba(255,255,255,0.4)] ${isBuffering ? 'animate-pulse' : ''}`}
            >
              {isBuffering ? (
                <div className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
              ) : isPlaying ? (
                <Pause size={18} fill="currentColor" />
              ) : (
                <Play size={18} fill="currentColor" className="ml-0.5" />
              )}
            </button>
            <button onClick={handleNextTrack} disabled={!currentTrackPath} className="text-zinc-300 hover:text-white transition-all hover:scale-110 disabled:opacity-40">
              <SkipForward size={19} fill="currentColor" />
            </button>
            <button onClick={toggleRepeat} className="p-1 transition-all hover:scale-110" style={{ color: repeatMode !== 'off' ? '#ffffff' : '#71717a' }}>
              {repeatMode === 'one' ? <Repeat1 size={16} /> : <Repeat size={16} />}
            </button>
          </div>

          <ProgressBar positionMs={positionMs} durationMs={(durationMs && durationMs > 0) ? durationMs : (playerTrack?.duration_ms || 0)} onSeek={handleSeek} />
        </div>

        {/* Right: Lyrics, Queue, Volume, Fullscreen */}
        <div className="flex items-center justify-end gap-3 w-1/4">
          <button onClick={() => playerTrack && setIsExpanded(true)} className="text-zinc-400 hover:text-white p-1.5 transition-colors" title="Lyrics">
            <ListMusic size={18} />
          </button>
          <button
            onClick={() => setShowQueueDrawer(prev => !prev)}
            className={`p-1.5 transition-all relative ${showQueueDrawer ? 'text-white scale-110' : 'text-zinc-400 hover:text-white'}`}
            title="Play Queue"
          >
            <List size={18} />
            {queue.length > 0 && (
              <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-white text-black font-extrabold text-[9px] flex items-center justify-center shadow-md">
                {queue.length}
              </span>
            )}
          </button>
          {/* Sleep Timer Button & Dropdown Popover */}
          <div className="relative" ref={sleepTimerDropdownRef}>
            <button
              onClick={() => setShowSleepTimerModal(prev => !prev)}
              className={`p-1.5 transition-all relative ${ (sleepTimerSec !== null || sleepTimerEndOnTrack || showSleepTimerModal) ? 'text-white scale-110' : 'text-zinc-400 hover:text-white'}`}
              title={
                sleepTimerSec !== null
                  ? `Sleep Timer active: ${formatSleepTimerString(sleepTimerSec)}`
                  : sleepTimerEndOnTrack
                  ? "Sleep Timer active: End of track"
                  : "Sleep Timer"
              }
            >
              {sleepTimerEndOnTrack ? <Moon size={18} className="text-white animate-pulse" /> : <Clock size={18} />}
              {sleepTimerSec !== null && (
                <span className="absolute -top-1.5 -right-2 px-1 py-0.2 rounded-full bg-white text-black font-black text-[8px] min-w-[15px] text-center shadow-lg border border-black/20">
                  {Math.ceil(sleepTimerSec / 60)}m
                </span>
              )}
              {sleepTimerEndOnTrack && (
                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-white animate-ping" />
              )}
            </button>

            {/* Anchored Sleep Timer Dropdown Popover */}
            <AnimatePresence>
              {showSleepTimerModal && (
                <motion.div
                  initial={{ opacity: 0, y: 10, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.95 }}
                  transition={{ duration: 0.15 }}
                  className="absolute bottom-full right-0 mb-3 w-80 p-4 rounded-2xl bg-[#121212]/98 border border-white/20 shadow-2xl backdrop-blur-2xl z-[160] space-y-4 text-left font-sans text-white"
                  onClick={(e) => e.stopPropagation()}
                >
                  {renderSleepTimerDropdownContent()}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          <VolumeControl volume={volume} onChange={setVolume} />
          <button onClick={toggleMiniplayerMode} className="text-zinc-400 hover:text-white p-1.5 transition-colors" title="Miniplayer">
            <Maximize2 size={18} />
          </button>
        </div>
      </footer>

      {/* Sleep Timer Finished Toast Notification */}
      <AnimatePresence>
        {sleepToastMsg && (
          <motion.div
            initial={{ opacity: 0, y: 50, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 50, scale: 0.9 }}
            className="fixed bottom-24 right-8 z-[200] bg-zinc-900/95 border border-white/20 text-white px-5 py-3.5 rounded-2xl shadow-2xl flex items-center gap-3 backdrop-blur-xl"
          >
            <Moon size={20} className="text-white animate-pulse" />
            <span className="text-sm font-medium">{sleepToastMsg}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* User Profile Edit & Login Modal */}
      <AnimatePresence>
        {showProfileModal && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/80 backdrop-blur-xl">
            <motion.div
              initial={{ scale: 0.9, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.9, opacity: 0, y: 20 }}
              className="bg-[#181818] max-w-md w-full p-6 md:p-8 rounded-3xl border border-white/15 shadow-2xl relative space-y-6"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-2xl font-black text-white tracking-tight">Account Profile</h3>
                <button onClick={() => setShowProfileModal(false)} className="p-2 rounded-full hover:bg-white/10 text-neutral-400 hover:text-white transition-all">
                  <X size={20} />
                </button>
              </div>

              {/* Avatar Preview */}
              <div className="flex flex-col items-center justify-center gap-3">
                <div 
                  onClick={async () => {
                    try {
                      const selected = await open({
                        multiple: false,
                        filters: [{
                          name: 'Image',
                          extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif']
                        }]
                      });
                      if (selected && typeof selected === 'string') {
                        const converted = convertFileSrc(selected);
                        setEditAvatarUrl(converted);
                      }
                    } catch (err) {
                      console.error("Failed to select avatar image:", err);
                    }
                  }}
                  className={`w-20 h-20 rounded-full border-2 ${editAvatarUrl ? 'border-white' : 'border-white/20'} flex items-center justify-center font-black text-xl text-white shadow-2xl bg-gradient-to-br ${editGradient} overflow-hidden relative group cursor-pointer hover:scale-105 transition-all`}
                  title="Click to upload custom avatar image"
                >
                  {editAvatarUrl ? (
                    <img src={editAvatarUrl} className="w-full h-full object-cover group-hover:opacity-40 transition-opacity" alt="Preview" />
                  ) : (
                    <span className="group-hover:opacity-20 transition-opacity">{getInitials(editName)}</span>
                  )}
                  {/* Upload overlay on hover */}
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center gap-1 transition-all duration-300 text-white">
                    <FolderOpen size={20} className="text-white" />
                    <span className="text-[10px] font-black uppercase tracking-widest text-center leading-none">Upload</span>
                  </div>
                </div>
                <p className="text-xs text-neutral-400 font-medium text-center">Click the avatar circle to upload an image, or select a gradient below</p>
                <div className="flex items-center gap-2">
                  {AVATAR_GRADIENTS.map((g) => (
                    <button
                      key={g.label}
                      onClick={() => { setEditGradient(g.class); setEditAvatarUrl(''); }}
                      className={`w-7 h-7 rounded-full bg-gradient-to-br ${g.class} border transition-all ${editGradient === g.class && !editAvatarUrl ? 'scale-125 border-white shadow-lg' : 'border-transparent opacity-70 hover:opacity-100'}`}
                      title={g.label}
                    />
                  ))}
                </div>
              </div>

              {/* Input Form */}
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest block mb-1">Your Name / Display Name</label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Enter your name"
                    className="w-full bg-[#121212] border border-white/10 focus:border-[#1db954] rounded-2xl px-4 py-3 text-sm text-white focus:outline-none transition-all"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button
                  onClick={() => {
                    const updated: UserProfile = {
                      name: editName.trim() || 'Guest Listener',
                      email: editEmail.trim(),
                      avatarUrl: editAvatarUrl.trim() || undefined,
                      avatarGradient: editGradient,
                      isLoggedIn: true
                    };
                    saveProfile(updated);
                  }}
                  className="flex-1 py-3.5 rounded-2xl bg-[#1db954] hover:bg-[#1ed760] text-black font-extrabold text-sm transition-all shadow-lg hover:scale-102 active:scale-98"
                >
                  Save Profile
                </button>
                <button
                  onClick={() => setShowProfileModal(false)}
                  className="px-5 py-3.5 rounded-2xl bg-white/10 hover:bg-white/15 text-white font-bold text-sm transition-all"
                >
                  Cancel
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Premium Prank Modal Reveal */}
      <AnimatePresence>
        {showPrankModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-xl">
            <motion.div
              initial={{ scale: 0.8, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.8, opacity: 0, y: 20 }}
              transition={{ type: "spring", stiffness: 350, damping: 25 }}
              className="glass-panel max-w-lg w-full p-8 rounded-3xl border border-amber-400/50 bg-zinc-900/90 text-center relative overflow-hidden shadow-[0_0_80px_rgba(245,158,11,0.3)]"
            >
              <div className="w-20 h-20 mx-auto mb-4 rounded-3xl bg-gradient-to-tr from-amber-400 to-yellow-300 p-4 flex items-center justify-center text-black shadow-[0_0_30px_rgba(245,158,11,0.6)] animate-bounce">
                <Crown size={44} />
              </div>

              <h2 className="text-3xl font-black text-white tracking-tight mb-2">
                🎉 GOTCHA! IT'S A PRANK! 🤣
              </h2>
              <p className="text-amber-300 font-bold text-xs uppercase tracking-widest mb-4">
                100% FREE FOREVER • NO PAID TIERS • NO PAYWALLS
              </p>

              <div className="bg-white/5 rounded-2xl p-4 border border-white/10 mb-6 text-slate-300 text-sm leading-relaxed text-left">
                <p className="mb-2">
                  <span className="font-bold text-white">Hey there!</span> Muziso does NOT have any paid tiers, subscriptions, or paywalls.
                </p>
                <p>
                  Every feature — including <strong>unlimited streaming, FLAC downloads, YouTube/SoundCloud/Spotify support, synced lyrics, and 10-band equalizer</strong> — is 100% FREE for everyone forever! Enjoy your music! 🎵
                </p>
              </div>

              <div className="flex flex-col gap-3">
                <button
                  onClick={() => setShowPrankModal(false)}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500 text-black font-extrabold text-base shadow-[0_0_25px_rgba(245,158,11,0.4)] hover:scale-102 active:scale-95 transition-all"
                >
                  Haha, Nice One! Let Me Listen 🎵
                </button>
                <button
                  onClick={() => {
                    setPrankToast("Payment Failed: Muziso refuses your money! Keep your cash and enjoy free tunes! 💸🎵");
                    setTimeout(() => setPrankToast(null), 4500);
                  }}
                  className="w-full py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-slate-300 text-xs font-semibold transition-all"
                >
                  Take my money anyway! 💸
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Add to Playlist Modal ── */}
      <AnimatePresence>
        {showAddToPlaylistModal && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/85 backdrop-blur-xl">
            <motion.div
              initial={{ scale: 0.9, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.9, opacity: 0, y: 20 }}
              className="bg-[#18181a] border border-white/10 max-w-md w-full p-6 rounded-3xl shadow-2xl relative flex flex-col max-h-[85vh]"
            >
              <div className="flex items-center justify-between pb-4 border-b border-white/10">
                <div>
                  <h3 className="text-xl font-black text-white tracking-tight">Add to Playlist</h3>
                  <p className="text-xs text-neutral-400 mt-1 truncate max-w-[280px]">
                    "{showAddToPlaylistModal.title}"
                  </p>
                </div>
                <button
                  onClick={() => {
                    setShowAddToPlaylistModal(null);
                    setNewPlaylistName("");
                  }}
                  className="p-2 rounded-full hover:bg-white/10 text-neutral-400 hover:text-white transition-all"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Create Playlist Inline */}
              <div className="py-4 border-b border-white/10">
                <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest block mb-2">Create New Playlist</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Enter playlist name..."
                    value={newPlaylistName}
                    onChange={(e) => setNewPlaylistName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newPlaylistName.trim()) {
                        const newPl = createPlaylist(newPlaylistName);
                        if (newPl) {
                          addTrackToPlaylist(newPl.id, showAddToPlaylistModal);
                          setPrankToast(`Created playlist "${newPl.name}" and added song!`);
                          setTimeout(() => setPrankToast(null), 3000);
                          setShowAddToPlaylistModal(null);
                          setNewPlaylistName("");
                        }
                      }
                    }}
                    className="flex-1 bg-black/40 border border-white/10 focus:border-white rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none transition-all"
                  />
                  <button
                    onClick={() => {
                      if (newPlaylistName.trim()) {
                        const newPl = createPlaylist(newPlaylistName);
                        if (newPl) {
                          addTrackToPlaylist(newPl.id, showAddToPlaylistModal);
                          setPrankToast(`Created playlist "${newPl.name}" and added song!`);
                          setTimeout(() => setPrankToast(null), 3000);
                          setShowAddToPlaylistModal(null);
                          setNewPlaylistName("");
                        }
                      }
                    }}
                    disabled={!newPlaylistName.trim()}
                    className="px-4 py-2.5 rounded-xl bg-white hover:bg-neutral-200 disabled:bg-neutral-800 disabled:text-neutral-500 text-black font-extrabold text-xs transition-all shadow-md active:scale-95"
                  >
                    Create & Add
                  </button>
                </div>
              </div>

              {/* Playlists List */}
              <div className="flex-1 overflow-y-auto py-4 space-y-2 min-h-[200px] max-h-[350px] custom-scrollbar">
                <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest block mb-1">Your Playlists</label>
                
                {playlists.length === 0 ? (
                  <div className="py-8 text-center text-neutral-500 text-xs">
                    <ListMusic size={32} className="mx-auto mb-2 opacity-40" />
                    <p>No playlists yet.</p>
                    <p className="mt-1">Create one above to get started!</p>
                  </div>
                ) : (
                  playlists.map((pl) => {
                    const isAlreadyIn = pl.tracks.some((t: any) => (t.id || t.filepath) === (showAddToPlaylistModal.id || showAddToPlaylistModal.filepath));
                    return (
                      <div
                        key={pl.id}
                        onClick={() => {
                          addTrackToPlaylist(pl.id, showAddToPlaylistModal);
                          setPrankToast(isAlreadyIn ? `"${showAddToPlaylistModal.title}" is already in "${pl.name}"!` : `Added to playlist "${pl.name}"!`);
                          setTimeout(() => setPrankToast(null), 3000);
                          setShowAddToPlaylistModal(null);
                        }}
                        className={`flex items-center justify-between p-2.5 rounded-xl hover:bg-white/5 cursor-pointer transition-all border ${isAlreadyIn ? 'border-white/25 bg-white/5' : 'border-transparent'}`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-neutral-800">
                            {pl.artwork_url ? (
                              <img src={pl.artwork_url} className="w-full h-full object-cover" alt="" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center bg-zinc-800">
                                <ListMusic size={16} className="text-neutral-500" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-white text-xs font-bold truncate">{pl.name}</p>
                            <p className="text-neutral-500 text-[10px] truncate mt-0.5">{pl.tracks.length} songs</p>
                          </div>
                        </div>
                        {isAlreadyIn && (
                          <span className="text-white text-xs font-bold mr-2">Added</span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Toast Notification Popup */}
      <AnimatePresence>
        {prankToast && (
          <motion.div
            initial={{ y: 40, opacity: 0, scale: 0.95 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 40, opacity: 0, scale: 0.95 }}
            transition={{ type: "spring", stiffness: 400, damping: 25 }}
            className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[350] px-6 py-3 rounded-full bg-zinc-900/90 text-white font-bold text-sm shadow-[0_15px_35px_rgba(0,0,0,0.8)] border border-white/20 backdrop-blur-2xl flex items-center gap-3 tracking-wide"
          >
            <Sparkles size={18} className="text-white shrink-0" />
            <span>{prankToast}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Expanded Player Overlay */}
      <AnimatePresence>
        {isExpanded && playerTrack && (() => {
          const hasLyrics = parsedLyrics.length > 0 || (hasPlainLyrics && !!plainLyricsText);
          const isLyricsVisible = showLyricsOverlay && hasLyrics;

          return (
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", bounce: 0, duration: 0.4 }}
              className="fixed inset-0 z-[100] bg-zinc-950 overflow-hidden flex flex-col"
              style={{
                ['--theme-accent' as any]: `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})`,
                ['--theme-accent-rgb' as any]: `${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}`
              }}
              drag="y"
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={0.8}
              onDragEnd={(_, info) => {
                if (info.offset.y > 150 || info.velocity.y > 500) {
                  setIsExpanded(false);
                }
              }}
            >
              {/* Animated Multi-layer Ambient Blurred Background */}
              <div className="absolute inset-0 z-0 overflow-hidden bg-black contain-strict" style={{ transform: 'translateZ(0)' }}>
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 1 }}
                  className="absolute inset-[-15%] w-[130%] h-[130%] z-0"
                  style={{
                    backgroundImage: `url(${playerTrack?.artwork_url || coverArt || ""})`,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                    filter: 'blur(90px) saturate(180%) brightness(0.65)',
                    opacity: 0.75
                  }}
                />
                {/* Radial Accent Glow Aura */}
                <div
                  className="absolute top-1/4 left-1/3 w-[500px] h-[500px] rounded-full blur-[140px] opacity-40 pointer-events-none transition-all duration-1000"
                  style={{
                    backgroundColor: `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})`
                  }}
                />
                <div className="absolute inset-0 bg-gradient-to-b from-black/30 via-black/20 to-black/80 pointer-events-none" />
              </div>

              {/* Top Navigation Bar */}
              <div className="relative z-50 w-full px-6 md:px-12 py-6 flex justify-between items-center shrink-0">
                <button
                  onClick={() => setIsExpanded(false)}
                  className="p-3 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur-xl transition-all text-white shadow-xl hover:scale-105 active:scale-95 cursor-pointer"
                >
                  <ChevronDown size={24} />
                </button>

                <div className="hidden md:flex items-center gap-2 px-4 py-1.5 rounded-full bg-white/10 border border-white/15 backdrop-blur-xl text-[11px] font-black tracking-widest text-white/90 uppercase shadow-lg">
                  <Sparkles size={13} style={{ color: `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` }} />
                  <span>Now Playing</span>
                </div>

                <div className="flex items-center gap-2.5">
                  {getYouTubeVideoId(playerTrack) && (
                    <button
                      onClick={() => setVideoMode(!videoMode)}
                      className={`p-3 rounded-full transition-all backdrop-blur-xl shadow-lg cursor-pointer ${videoMode ? 'bg-red-600 text-white shadow-[0_0_20px_rgba(239,68,68,0.5)] scale-105' : 'bg-white/10 hover:bg-white/20 text-white'}`}
                      title={videoMode ? 'Hide Music Video' : 'Show Music Video'}
                    >
                      <MonitorPlay size={22} />
                    </button>
                  )}
                  <div className="relative" ref={sleepTimerExpandedRef}>
                    <button
                      onClick={() => setShowSleepTimerModal(prev => !prev)}
                      className={`p-3 rounded-full transition-all backdrop-blur-xl shadow-lg cursor-pointer relative ${ (sleepTimerSec !== null || sleepTimerEndOnTrack || showSleepTimerModal) ? 'bg-white text-black shadow-[0_0_20px_rgba(255,255,255,0.4)] scale-105' : 'bg-white/10 hover:bg-white/20 text-white'}`}
                      title="Sleep Timer"
                    >
                      {sleepTimerEndOnTrack ? <Moon size={22} className="animate-pulse" /> : <Clock size={22} />}
                      {sleepTimerSec !== null && (
                        <span className="absolute -top-1 -right-1 px-1.5 py-0.5 rounded-full bg-black text-white font-black text-[9px] min-w-[16px] text-center shadow-md">
                          {Math.ceil(sleepTimerSec / 60)}m
                        </span>
                      )}
                    </button>

                    {/* Anchored Sleep Timer Dropdown Popover for Expanded View */}
                    <AnimatePresence>
                      {showSleepTimerModal && (
                        <motion.div
                          initial={{ opacity: 0, y: -10, scale: 0.95 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -10, scale: 0.95 }}
                          transition={{ duration: 0.15 }}
                          className="absolute top-full right-0 mt-3 w-80 p-4 rounded-2xl bg-[#121212]/98 border border-white/20 shadow-2xl backdrop-blur-2xl z-[250] space-y-4 text-left font-sans text-white"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {renderSleepTimerDropdownContent()}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                  <button
                    onClick={() => {
                      if (!hasLyrics && !showLyricsOverlay) {
                        setPrankToast("No synced lyrics available for this track");
                        setTimeout(() => setPrankToast(null), 2500);
                      }
                      setShowLyricsOverlay(!showLyricsOverlay);
                    }}
                    className={`p-3 rounded-full transition-all backdrop-blur-xl shadow-lg cursor-pointer ${showLyricsOverlay ? 'bg-white text-black shadow-[0_0_20px_rgba(255,255,255,0.4)] scale-105' : 'bg-white/10 hover:bg-white/20 text-white'}`}
                    title={showLyricsOverlay ? 'Hide Lyrics' : 'Show Lyrics'}
                  >
                    <ListMusic size={22} />
                  </button>
                  <button
                    onClick={() => setShowQueueDrawer(!showQueueDrawer)}
                    className={`p-3 rounded-full transition-all backdrop-blur-xl shadow-lg cursor-pointer ${showQueueDrawer ? 'bg-white text-black shadow-[0_0_20px_rgba(255,255,255,0.4)] scale-105' : 'bg-white/10 hover:bg-white/20 text-white'}`}
                    title="Play Queue"
                  >
                    <List size={22} />
                  </button>
                </div>
              </div>

              {/* Main Immersive Stage Content */}
              <div className="flex-1 w-full max-w-[1500px] mx-auto z-10 px-6 md:px-12 pb-16 pt-2 md:pt-4 flex items-center justify-center overflow-hidden">
                {isLyricsVisible ? (
                  /* Mode A: Split Karaoke Lyrics Stage */
                  <div className="flex flex-col md:flex-row w-full h-full items-center justify-between gap-8 md:gap-12">
                    {/* Left Column: Artwork & Compact Player */}
                    <div className="w-full md:w-[42%] flex flex-col items-center md:items-start justify-center gap-6">
                      {/* Artwork Card with Rotating Vinyl */}
                      <div className="relative w-[65vw] max-w-[320px] md:w-[360px] lg:w-[420px] aspect-square shrink-0">
                        {/* Ambient Glow Aura */}
                        <div
                          className="absolute inset-4 blur-[35px] opacity-80 rounded-3xl z-0 transition-all duration-700"
                          style={{
                            backgroundImage: `url(${playerTrack?.artwork_url || coverArt || ""})`,
                            backgroundSize: 'cover'
                          }}
                        />

                        {/* Rotating Vinyl Record Peeking Out Behind Cover (Matching Image 2) */}
                        <motion.div
                          animate={{ rotate: isPlaying ? 360 : 0 }}
                          transition={{ duration: 4, repeat: Infinity, ease: "linear" }}
                          className="absolute left-[44%] md:left-[50%] top-[3%] w-[94%] h-[94%] rounded-full bg-[radial-gradient(circle_at_center,#1f1f22_0%,#141416_30%,#0c0c0e_65%,#040405_100%)] border border-zinc-500/60 shadow-[0_25px_60px_rgba(0,0,0,0.95)] flex items-center justify-center pointer-events-none z-0 transition-all duration-700 overflow-hidden"
                        >
                          {/* Conic & Radial Gloss Glare Reflection Sheen Lines */}
                          <div
                            className="absolute inset-0 pointer-events-none z-10 opacity-70"
                            style={{
                              background: 'conic-gradient(from 45deg, rgba(255,255,255,0.22) 0deg, rgba(255,255,255,0.02) 45deg, transparent 90deg, rgba(255,255,255,0.18) 180deg, rgba(255,255,255,0.02) 225deg, transparent 270deg, rgba(255,255,255,0.22) 360deg)'
                            }}
                          />
                          <div className="absolute inset-0 bg-gradient-to-tr from-white/15 via-transparent to-white/20 pointer-events-none z-10 opacity-60" />

                          {/* Concentric Microgroove Bands & Rings */}
                          <div className="w-[94%] h-[94%] rounded-full border border-white/10 flex items-center justify-center relative shadow-inner">
                            <div className="w-[86%] h-[86%] rounded-full border border-white/10 flex items-center justify-center">
                              <div className="w-[78%] h-[78%] rounded-full border border-white/15 flex items-center justify-center">
                                <div className="w-[70%] h-[70%] rounded-full border border-white/10 flex items-center justify-center">
                                  <div className="w-[62%] h-[62%] rounded-full border border-white/15 flex items-center justify-center">
                                    <div className="w-[54%] h-[54%] rounded-full border border-white/20 flex items-center justify-center">
                                      
                                      {/* Center Charcoal Record Label (Matching Image 2) */}
                                      <div className="w-[48%] h-[48%] rounded-full bg-[#161616] border-2 border-zinc-700/90 shadow-[inset_0_2px_8px_rgba(0,0,0,0.9)] relative flex items-center justify-center overflow-hidden">
                                        <div className="absolute inset-1 rounded-full border border-white/10 pointer-events-none" />
                                        <img src={logoImg} className="w-[68%] h-[68%] object-contain filter drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)] brightness-125 opacity-100" alt="Muziso" />
                                        <div className="absolute w-3.5 h-3.5 rounded-full bg-zinc-950 border border-zinc-500/80 z-20 shadow-[inset_0_1px_3px_rgba(0,0,0,0.9)]" />
                                      </div>

                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </motion.div>

                        {/* Main Album Art Cover */}
                        <motion.div
                          whileHover={{ scale: 1.02 }}
                          className={`relative z-10 w-full h-full rounded-[2.5rem] md:rounded-[3rem] overflow-hidden transition-all duration-700 border border-white/15 ${isPlaying ? 'shadow-[0_25px_60px_rgba(0,0,0,0.8)] scale-100' : 'scale-95 opacity-90'}`}
                        >
                          <img src={playerTrack?.artwork_url || coverArt || ""} className="w-full h-full object-cover" alt="Album Art" />
                        </motion.div>
                      </div>

                      {/* Track Details & Controls */}
                      <div className="w-full max-w-[420px] flex flex-col gap-4 text-left">
                        <div className="flex items-center justify-between gap-4">
                          <div className="min-w-0 flex-1">
                            <h2 className="font-display font-black text-white text-2xl md:text-3xl lg:text-4xl truncate tracking-tight">{stripExtension(playerTrack.title)}</h2>
                            <ArtistLinks artist={playerTrack.artist} onSelectArtist={(art) => { openArtistPage(art); setIsExpanded(false); }} className="text-white/70 font-semibold text-sm md:text-lg truncate block mt-1" />
                          </div>
                          <button
                            onClick={() => toggleLike(playerTrack, lyricsData?.syncedLyrics || lyricsData?.plainLyrics)}
                            className="p-3 focus:outline-none hover:scale-110 active:scale-95 transition-transform bg-white/10 hover:bg-white/20 rounded-full shrink-0"
                          >
                            <Heart
                              size={24}
                              fill={likedTracks.some(t => t.id === (playerTrack.id || playerTrack.stream_url)) ? `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` : "none"}
                              className={likedTracks.some(t => t.id === (playerTrack.id || playerTrack.stream_url)) ? "transition-colors" : "text-white/80 hover:text-white"}
                              style={{
                                color: likedTracks.some(t => t.id === (playerTrack.id || playerTrack.stream_url)) ? `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` : undefined
                              }}
                            />
                          </button>
                        </div>

                        <ExpandedProgressBar positionMs={positionMs} durationMs={(durationMs && durationMs > 0) ? durationMs : (playerTrack?.duration_ms || 0)} onSeek={handleSeek} />

                        {/* Player Controls Bar */}
                        <div className="flex items-center justify-between w-full pt-2">
                          <button onClick={toggleShuffle} style={{ color: isShuffle ? `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` : 'rgba(255, 255, 255, 0.4)' }} className="p-2 hover:scale-110"><Shuffle size={20} /></button>
                          <div className="flex items-center gap-6">
                            <button onClick={handlePrevTrack} disabled={!currentTrackPath} className="text-white/80 hover:text-white hover:scale-110 disabled:opacity-40"><SkipBack size={26} fill="currentColor" /></button>
                            <button
                              onClick={togglePause}
                              disabled={!currentTrackPath}
                              className="w-14 h-14 rounded-full flex items-center justify-center transition-all shadow-xl hover:scale-105 text-black cursor-pointer"
                              style={{
                                backgroundColor: `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})`,
                                color: (dynamicTheme.r * 0.299 + dynamicTheme.g * 0.587 + dynamicTheme.b * 0.114) > 150 ? 'black' : 'white',
                                boxShadow: `0 8px 30px rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.5)`
                              }}
                            >
                              {isBuffering ? <div className="w-6 h-6 border-3 border-current border-t-transparent rounded-full animate-spin" /> : isPlaying ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" className="ml-1" />}
                            </button>
                            <button onClick={handleNextTrack} disabled={!currentTrackPath} className="text-white/80 hover:text-white hover:scale-110 disabled:opacity-40"><SkipForward size={26} fill="currentColor" /></button>
                          </div>
                          <button onClick={toggleRepeat} style={{ color: repeatMode !== 'off' ? `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` : 'rgba(255, 255, 255, 0.4)' }} className="p-2 hover:scale-110">{repeatMode === 'one' ? <Repeat1 size={20} /> : <Repeat size={20} />}</button>
                        </div>
                      </div>
                    </div>

                    {/* Right Column: Floating Borderless Lyrics Stage */}
                    <div className="w-full md:w-[55%] h-full flex flex-col relative overflow-hidden">
                      <LyricsDisplay
                        parsedLyrics={parsedLyrics}
                        activeLyricIndex={activeLyricIndex}
                        hasPlainLyrics={hasPlainLyrics}
                        plainLyricsText={plainLyricsText}
                        lyricsOffsetMs={lyricsOffsetMs}
                        onOffsetChange={handleLyricsOffsetChange}
                        onUploadLyrics={handleUploadLyrics}
                        onSeekLine={(timeMs) => seek(timeMs)}
                      />
                    </div>
                  </div>
                ) : (
                  /* Mode B: Center Stage Vinyl Studio View */
                  <div className="flex flex-col items-center justify-center w-full max-w-[650px] mx-auto text-center gap-8 py-4">
                    {/* Vinyl Sleeve & Album Cover Stage */}
                    <div className="relative flex items-center justify-center w-[75vw] max-w-[360px] md:w-[440px] aspect-square shrink-0">
                      {/* Ambient Glow Aura */}
                      <div
                        className="absolute inset-6 blur-[50px] opacity-75 rounded-[3rem] z-0 transition-all duration-1000"
                        style={{
                          backgroundImage: `url(${playerTrack?.artwork_url || coverArt || ""})`,
                          backgroundSize: 'cover'
                        }}
                      />

                      {/* Rotating Vinyl Record Peeking Out Behind Cover (Matching Image 2) */}
                      <motion.div
                        animate={{ rotate: isPlaying ? 360 : 0 }}
                        transition={{ duration: 4, repeat: Infinity, ease: "linear" }}
                        className="absolute left-[44%] md:left-[50%] top-[3%] w-[94%] h-[94%] rounded-full bg-[radial-gradient(circle_at_center,#1f1f22_0%,#141416_30%,#0c0c0e_65%,#040405_100%)] border border-zinc-500/60 shadow-[0_25px_60px_rgba(0,0,0,0.95)] flex items-center justify-center pointer-events-none z-0 transition-all duration-700 overflow-hidden"
                      >
                        {/* Conic & Radial Gloss Glare Reflection Sheen Lines */}
                        <div
                          className="absolute inset-0 pointer-events-none z-10 opacity-70"
                          style={{
                            background: 'conic-gradient(from 45deg, rgba(255,255,255,0.22) 0deg, rgba(255,255,255,0.02) 45deg, transparent 90deg, rgba(255,255,255,0.18) 180deg, rgba(255,255,255,0.02) 225deg, transparent 270deg, rgba(255,255,255,0.22) 360deg)'
                          }}
                        />
                        <div className="absolute inset-0 bg-gradient-to-tr from-white/15 via-transparent to-white/20 pointer-events-none z-10 opacity-60" />

                        {/* Concentric Microgroove Bands & Rings */}
                        <div className="w-[94%] h-[94%] rounded-full border border-white/10 flex items-center justify-center relative shadow-inner">
                          <div className="w-[86%] h-[86%] rounded-full border border-white/10 flex items-center justify-center">
                            <div className="w-[78%] h-[78%] rounded-full border border-white/15 flex items-center justify-center">
                              <div className="w-[70%] h-[70%] rounded-full border border-white/10 flex items-center justify-center">
                                <div className="w-[62%] h-[62%] rounded-full border border-white/15 flex items-center justify-center">
                                  <div className="w-[54%] h-[54%] rounded-full border border-white/20 flex items-center justify-center">
                                    
                                    {/* Center Charcoal Record Label (Matching Image 2) */}
                                    <div className="w-[48%] h-[48%] rounded-full bg-[#161616] border-2 border-zinc-700/90 shadow-[inset_0_2px_8px_rgba(0,0,0,0.9)] relative flex items-center justify-center overflow-hidden">
                                      <div className="absolute inset-1 rounded-full border border-white/10 pointer-events-none" />
                                      <img src={logoImg} className="w-[68%] h-[68%] object-contain filter drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)] brightness-125 opacity-100" alt="Muziso" />
                                      <div className="absolute w-3.5 h-3.5 rounded-full bg-zinc-950 border border-zinc-500/80 z-20 shadow-[inset_0_1px_3px_rgba(0,0,0,0.9)]" />
                                    </div>

                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </motion.div>

                      {/* Main Album Art Sleeve */}
                      <motion.div
                        layoutId="album-art"
                        whileHover={{ scale: 1.03 }}
                        className={`relative z-10 w-full h-full rounded-[2.5rem] md:rounded-[3rem] overflow-hidden border border-white/20 transition-all duration-700 ${isPlaying ? 'shadow-[0_30px_70px_rgba(0,0,0,0.9)] scale-100' : 'scale-95 opacity-90 shadow-2xl'}`}
                        drag="x"
                        dragConstraints={{ left: 0, right: 0 }}
                        dragElastic={0.4}
                        onDragEnd={(_, info) => {
                          if (info.offset.x > 100) handlePrevTrack();
                          else if (info.offset.x < -100) handleNextTrack();
                        }}
                      >
                        <img src={playerTrack?.artwork_url || coverArt || ""} className="w-full h-full object-cover" alt="Album Art" />
                      </motion.div>
                    </div>

                    {/* Title, Artist & Actions */}
                    <div className="w-full flex flex-col items-center gap-2">
                      <div className="flex items-center gap-3 justify-center w-full px-4">
                        <h2 className="font-display font-black text-white text-3xl md:text-5xl truncate tracking-tight drop-shadow-md max-w-[500px]">
                          {stripExtension(playerTrack.title)}
                        </h2>
                        <button
                          onClick={() => toggleLike(playerTrack, lyricsData?.syncedLyrics || lyricsData?.plainLyrics)}
                          className="p-3 focus:outline-none hover:scale-110 active:scale-95 transition-transform bg-white/10 hover:bg-white/20 rounded-full shrink-0"
                        >
                          <Heart
                            size={26}
                            fill={likedTracks.some(t => t.id === (playerTrack.id || playerTrack.stream_url)) ? `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` : "none"}
                            className={likedTracks.some(t => t.id === (playerTrack.id || playerTrack.stream_url)) ? "transition-colors" : "text-white/80 hover:text-white"}
                            style={{
                              color: likedTracks.some(t => t.id === (playerTrack.id || playerTrack.stream_url)) ? `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` : undefined
                            }}
                          />
                        </button>
                      </div>
                      <ArtistLinks artist={playerTrack.artist} onSelectArtist={(art) => { openArtistPage(art); setIsExpanded(false); }} className="text-white/70 font-semibold text-lg md:text-xl truncate tracking-wide" />
                    </div>

                    {/* Controls & Progress Bar */}
                    <div className="w-full flex flex-col items-center gap-6 px-4 md:px-8">
                      <ExpandedProgressBar positionMs={positionMs} durationMs={(durationMs && durationMs > 0) ? durationMs : (playerTrack?.duration_ms || 0)} onSeek={handleSeek} />

                      {/* Control Panel */}
                      <div className="flex items-center gap-8 justify-center w-full pt-2">
                        <button onClick={toggleShuffle} style={{ color: isShuffle ? `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` : 'rgba(255, 255, 255, 0.4)' }} className="p-3 rounded-full hover:bg-white/10 hover:scale-110 transition-all"><Shuffle size={22} /></button>
                        <button onClick={handlePrevTrack} disabled={!currentTrackPath} className="p-3 text-white/80 hover:text-white hover:scale-110 disabled:opacity-40 transition-all"><SkipBack size={32} fill="currentColor" /></button>
                        <button
                          onClick={togglePause}
                          disabled={!currentTrackPath}
                          className="w-18 h-18 md:w-20 md:h-20 rounded-full flex items-center justify-center transition-all shadow-2xl hover:scale-105 text-black cursor-pointer"
                          style={{
                            backgroundColor: `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})`,
                            color: (dynamicTheme.r * 0.299 + dynamicTheme.g * 0.587 + dynamicTheme.b * 0.114) > 150 ? 'black' : 'white',
                            boxShadow: `0 10px 40px rgba(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b}, 0.55)`
                          }}
                        >
                          {isBuffering ? <div className="w-8 h-8 border-4 border-current border-t-transparent rounded-full animate-spin" /> : isPlaying ? <Pause size={30} fill="currentColor" /> : <Play size={30} fill="currentColor" className="ml-1.5" />}
                        </button>
                        <button onClick={handleNextTrack} disabled={!currentTrackPath} className="p-3 text-white/80 hover:text-white hover:scale-110 disabled:opacity-40 transition-all"><SkipForward size={32} fill="currentColor" /></button>
                        <button onClick={toggleRepeat} style={{ color: repeatMode !== 'off' ? `rgb(${dynamicTheme.r}, ${dynamicTheme.g}, ${dynamicTheme.b})` : 'rgba(255, 255, 255, 0.4)' }} className="p-3 rounded-full hover:bg-white/10 hover:scale-110 transition-all">{repeatMode === 'one' ? <Repeat1 size={22} /> : <Repeat size={22} />}</button>
                      </div>

                      <div className="w-full flex items-center justify-center pt-2 hidden md:flex">
                        <ExpandedVolumeControl volume={volume} onChange={setVolume} />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          );
        })()}
      </AnimatePresence>

      {/* ── Song Right-Click Context Menu ── */}
      <SongContextMenu
        menu={contextMenu}
        onClose={closeContextMenu}
        onPlay={handleContextPlay}
        onAddToQueue={handleContextAddToQueue}
        onLike={handleContextLike}
        isLiked={contextMenu ? likedTracks.some(t => t.id === contextMenu.track.id) : false}
        onCopyTitle={handleContextCopyTitle}
        onSearchArtist={handleContextSearchArtist}
        onAddToPlaylist={(track) => setShowAddToPlaylistModal(track)}
        onRemoveFromPlaylist={(playlistId, track) => {
          removeTrackFromPlaylist(playlistId, track.id || track.filepath || '');
          setPrankToast(`Removed "${track.title}" from playlist!`);
          setTimeout(() => setPrankToast(null), 2500);
        }}
      />

      {/* ── Play Queue Drawer Panel ── */}
      <PlayQueueDrawer
        isOpen={showQueueDrawer}
        onClose={() => setShowQueueDrawer(false)}
        queue={queue}
        onClearQueue={() => setQueue([])}
        onRemoveFromQueue={(index) => setQueue(prev => prev.filter((_, i) => i !== index))}
        onPlayQueuedTrack={(track, index) => {
          setQueue(prev => prev.filter((_, i) => i !== index));
          handleStreamExternalAudio(
            { ...track, stream_url: getTrackPlaybackUrl(track) },
            track.playbackContext || 'queue',
            false
          );
        }}
        currentTrack={playerTrack}
        autoplayTrack={getAutoplayTrack()}
        autoplayEnabled={autoplayEnabled}
        autoplayRecommendations={autoplayRecommendations}
        onPlayAutoplayTrack={(track) => {
          if (!track.source || track.source === 'local') {
            playTrack(track.filepath);
          } else {
            handleStreamExternalAudio(
              { ...track, stream_url: getTrackPlaybackUrl(track) },
              track.playbackContext || 'autoplay',
              false
            );
          }
        }}
      />

      {/* ── Queue Toast ── */}
      <AnimatePresence>
        {queueToast && (
          <motion.div
            initial={{ y: 40, opacity: 0, scale: 0.9 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 40, opacity: 0, scale: 0.9 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[200] px-5 py-3 rounded-2xl text-sm font-semibold flex items-center gap-2.5 shadow-2xl"
            style={{
              background: 'rgba(20,20,22,0.92)',
              backdropFilter: 'blur(20px)',
              border: '1px solid var(--theme-border)',
              color: 'white',
              boxShadow: `0 8px 32px rgba(0,0,0,0.5), 0 0 24px var(--theme-glow)`
            }}
          >
            <ListMusic size={16} style={{ color: 'var(--theme-accent)' }} />
            {queueToast}
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {customPrompt.isOpen && (
          <PromptDialog
            title={customPrompt.title}
            defaultValue={customPrompt.defaultValue}
            onConfirm={(val) => {
              if (customPrompt.resolve) customPrompt.resolve(val);
              setCustomPrompt(prev => ({ ...prev, isOpen: false }));
            }}
            onCancel={() => {
              if (customPrompt.resolve) customPrompt.resolve(null);
              setCustomPrompt(prev => ({ ...prev, isOpen: false }));
            }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {customConfirm.isOpen && (
          <ConfirmDialog
            title={customConfirm.title}
            message={customConfirm.message}
            onConfirm={() => {
              if (customConfirm.resolve) customConfirm.resolve(true);
              setCustomConfirm(prev => ({ ...prev, isOpen: false }));
            }}
            onCancel={() => {
              if (customConfirm.resolve) customConfirm.resolve(false);
              setCustomConfirm(prev => ({ ...prev, isOpen: false }));
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function PlayQueueDrawer({
  isOpen,
  onClose,
  queue,
  onClearQueue,
  onRemoveFromQueue,
  onPlayQueuedTrack,
  currentTrack,
  autoplayTrack,
  onPlayAutoplayTrack,
  autoplayEnabled = true,
  autoplayRecommendations = []
}: {
  isOpen: boolean;
  onClose: () => void;
  queue: any[];
  onClearQueue: () => void;
  onRemoveFromQueue: (index: number) => void;
  onPlayQueuedTrack: (track: any, index: number) => void;
  currentTrack: any;
  autoplayTrack: any;
  onPlayAutoplayTrack: (track: any) => void;
  autoplayEnabled?: boolean;
  autoplayRecommendations?: any[];
}) {
  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-[140]" onClick={onClose} />
      <motion.div
        initial={{ opacity: 0, y: 20, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.95 }}
        transition={{ duration: 0.2 }}
        className="fixed bottom-24 right-4 md:right-8 w-96 max-w-[calc(100vw-2rem)] max-h-[75vh] z-[150] rounded-2xl bg-zinc-950/95 border border-white/15 backdrop-blur-2xl shadow-[0_20px_50px_rgba(0,0,0,0.9)] flex flex-col overflow-hidden p-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between pb-3 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2.5">
            <List size={18} className="text-white" />
            <h3 className="font-black text-sm text-white tracking-tight">Play Queue</h3>
            {queue.length > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-white/10 text-zinc-300 text-[10px] font-bold">
                {queue.length} queued
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {queue.length > 0 && (
              <button
                onClick={onClearQueue}
                className="text-[11px] text-zinc-400 hover:text-white font-semibold transition-colors px-2 py-1 rounded-lg hover:bg-white/5"
              >
                Clear All
              </button>
            )}
            <button
              onClick={onClose}
              className="text-zinc-400 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Content Scroll Container */}
        <div className="flex-1 overflow-y-auto no-scrollbar py-3 space-y-4 pr-1">
          {/* NOW PLAYING SECTION */}
          {currentTrack && (
            <div className="space-y-2">
              <span className="text-[10px] font-extrabold uppercase tracking-widest text-zinc-400 px-1">Now Playing</span>
              <div className="flex items-center gap-3 p-2.5 rounded-xl bg-white/10 border border-white/15 shadow-md">
                <div className="w-11 h-11 rounded-lg bg-zinc-900 overflow-hidden shrink-0 relative border border-white/10">
                  <img src={currentTrack.artwork_url || currentTrack.artwork || `https://picsum.photos/seed/${encodeURIComponent(currentTrack.title || '')}/200`} className="w-full h-full object-cover" alt="" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-black text-white truncate leading-tight">{stripExtension(currentTrack.title)}</p>
                  <p className="text-[11px] text-zinc-400 truncate mt-0.5">{currentTrack.artist || 'Muziso Player'}</p>
                </div>
                <div className="flex items-end gap-0.5 pr-2 shrink-0">
                  <span className="w-0.5 h-2 rounded-full bg-white eq-bar-1" />
                  <span className="w-0.5 h-3 rounded-full bg-zinc-300 eq-bar-2" />
                  <span className="w-0.5 h-1.5 rounded-full bg-white eq-bar-3" />
                </div>
              </div>
            </div>
          )}

          {/* QUEUED & UP NEXT SONGS SECTION */}
          <div className="space-y-2">
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-zinc-400 px-1">Up Next</span>

            {queue.length === 0 && !autoplayTrack && (!autoplayEnabled || autoplayRecommendations.length === 0) ? (
              <div className="p-5 text-center rounded-xl bg-zinc-900/60 border border-dashed border-white/10 space-y-1">
                <ListMusic size={24} className="mx-auto text-zinc-500 opacity-60" />
                <p className="text-xs font-semibold text-zinc-300">Your Queue is Empty</p>
                <p className="text-[11px] text-zinc-500 leading-relaxed">
                  Right-click any song and select <span className="text-white font-bold">"Add to Queue"</span> to set it to play next!
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                {/* User Queued Tracks */}
                {queue.map((track, idx) => (
                  <div
                    key={track.id + '-' + idx}
                    className="group flex items-center gap-2.5 p-2 rounded-xl bg-zinc-900/60 hover:bg-zinc-800/80 border border-white/5 hover:border-white/20 transition-all cursor-pointer"
                    onClick={() => onPlayQueuedTrack(track, idx)}
                  >
                    <span className="text-[11px] font-bold text-zinc-500 w-4 text-center shrink-0">{idx + 1}</span>
                    <div className="w-9 h-9 rounded-lg bg-zinc-800 overflow-hidden shrink-0 border border-white/10">
                      <img src={track.artwork_url || track.artwork || `https://picsum.photos/seed/${encodeURIComponent(track.title || '')}/200`} className="w-full h-full object-cover" alt="" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-white truncate leading-tight group-hover:text-zinc-200">{stripExtension(track.title)}</p>
                      <p className="text-[10px] text-zinc-400 truncate mt-0.5">{track.artist || 'Unknown Artist'}</p>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveFromQueue(idx);
                      }}
                      className="p-1 text-zinc-500 hover:text-red-400 transition-colors opacity-0 group-hover:opacity-100 rounded"
                      title="Remove from queue"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}

                {/* Upcoming Context Track */}
                {autoplayTrack && (
                  <div
                    className="group flex items-center gap-2.5 p-2 rounded-xl bg-zinc-900/40 hover:bg-zinc-800/60 border border-white/5 hover:border-white/15 transition-all cursor-pointer"
                    onClick={() => onPlayAutoplayTrack(autoplayTrack)}
                  >
                    <div className="w-9 h-9 rounded-lg bg-zinc-800 overflow-hidden shrink-0 border border-white/10">
                      <img src={autoplayTrack.artwork_url || autoplayTrack.artwork || `https://picsum.photos/seed/${encodeURIComponent(autoplayTrack.title || '')}/200`} className="w-full h-full object-cover" alt="" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-white truncate leading-tight group-hover:text-zinc-200">{stripExtension(autoplayTrack.title)}</p>
                      <p className="text-[10px] text-zinc-400 truncate mt-0.5 flex items-center gap-1">
                        <span className="truncate">{autoplayTrack.artist || 'Unknown Artist'}</span>
                        <span className="text-[9px] text-zinc-500 font-medium shrink-0">
                          • Next in {autoplayTrack.playbackContext === 'liked' ? 'Liked Songs' : 
                                   autoplayTrack.playbackContext === 'recent' ? 'Recently Played' : 
                                   autoplayTrack.playbackContext === 'local' ? 'Local Library' : 
                                   autoplayTrack.playbackContext?.startsWith('playlist-') ? 'Your Playlist' : 
                                   autoplayTrack.playbackContext === 'external-playlist' ? 'Mix' : 
                                   'Search Results'}
                        </span>
                      </p>
                    </div>
                    <div className="text-[10px] font-bold text-zinc-500 pr-2 shrink-0">Next</div>
                  </div>
                )}

                {/* AUTOPLAY RECOMMENDATIONS LIST */}
                {autoplayEnabled && autoplayRecommendations && autoplayRecommendations.length > 0 && (
                  <div className="pt-3 border-t border-white/10 space-y-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-400">
                        Autoplay (Similar Hits)
                      </span>
                      <span className="text-[9px] text-zinc-500 font-bold">{autoplayRecommendations.length} ready</span>
                    </div>

                    <div className="space-y-1.5">
                      {autoplayRecommendations.slice(0, 8).map((track, idx) => (
                        <div
                          key={(track.id || track.title) + '-auto-' + idx}
                          className="group flex items-center gap-2.5 p-2 rounded-xl bg-emerald-950/20 hover:bg-emerald-900/40 border border-emerald-500/10 hover:border-emerald-500/30 transition-all cursor-pointer"
                          onClick={() => onPlayAutoplayTrack(track)}
                        >
                          <div className="w-9 h-9 rounded-lg bg-zinc-900 overflow-hidden shrink-0 border border-white/10">
                            <img
                              src={track.artwork_url || track.artwork || `https://picsum.photos/seed/${encodeURIComponent(track.title || '')}/200`}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                              alt=""
                            />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-bold text-white truncate leading-tight group-hover:text-emerald-200">{stripExtension(track.title)}</p>
                            <p className="text-[10px] text-zinc-400 truncate mt-0.5">{track.artist || 'JioSaavn Autoplay'}</p>
                          </div>
                          <div className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-[9px] font-bold text-emerald-400 shrink-0">
                            Autoplay
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}

function NavItem({ icon, label, active = false, hideLabelOnMobile = false, onClick }: { icon: React.ReactNode; label: string; active?: boolean; hideLabelOnMobile?: boolean; onClick?: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`relative flex flex-col md:flex-row items-center justify-center md:justify-start gap-1.5 md:gap-3.5 px-3 md:px-4 py-2 md:py-2.5 rounded-xl transition-all duration-300 font-bold w-full active:scale-95 group ${active
        ? 'bg-white text-black border border-white shadow-lg shadow-white/10'
        : 'text-zinc-400 hover:text-white hover:bg-white/5 border border-transparent'
        }`}
    >
      {active && (
        <span className="hidden md:block absolute left-0 inset-y-2 w-1 bg-black rounded-r-full" />
      )}
      <span className={`transition-transform duration-300 group-hover:scale-110 ${active ? "text-black" : ""}`}>
        {icon}
      </span>
      <span className={`text-[11px] md:text-sm tracking-tight ${hideLabelOnMobile ? 'hidden md:inline' : ''} ${active ? 'text-black font-black' : 'font-medium'}`}>
        {label}
      </span>
    </button>
  );
}

function HeroSearch({ value, onChange, isSearching, source, onSourceChange, activeSources, onFocus, onBlur, onSelectVariety }: { value: string; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void; isSearching: boolean, source: string, onSourceChange: (s: any) => void, activeSources: Record<string, boolean>, onFocus: () => void, onBlur: () => void, onSelectVariety?: (tag: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('muziso_search_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Keyboard shortcut Ctrl+K / Cmd+K handler
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const saveToHistory = (query: string) => {
    if (!query.trim()) return;
    const filtered = searchHistory.filter(q => q.toLowerCase() !== query.trim().toLowerCase());
    const updated = [query.trim(), ...filtered].slice(0, 5);
    setSearchHistory(updated);
    localStorage.setItem('muziso_search_history', JSON.stringify(updated));
  };

  const removeFromHistory = (query: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = searchHistory.filter(q => q !== query);
    setSearchHistory(updated);
    localStorage.setItem('muziso_search_history', JSON.stringify(updated));
  };

  const varietyTags = [
    { label: "Lofi Beats", icon: <Music size={14} className="text-sky-400" /> },
    { label: "Phonk", icon: <Zap size={14} className="text-amber-400" /> },
    { label: "Synthwave", icon: <Sparkles size={14} className="text-purple-400" /> },
    { label: "Chillhop", icon: <Radio size={14} className="text-emerald-400" /> },
    { label: "Acoustic", icon: <Disc size={14} className="text-rose-400" /> },
    { label: "Deep House", icon: <Flame size={14} className="text-orange-400" /> },
    { label: "Anime OST", icon: <Compass size={14} className="text-indigo-400" /> },
    { label: "Workout High Energy", icon: <Zap size={14} className="text-red-400" /> },
  ];

  return (
    <motion.div
      layout
      transition={{ type: "spring", stiffness: 200, damping: 25 }}
      className="relative w-full max-w-4xl mx-auto px-4 flex flex-col gap-6"
    >
      {/* Search Bar Input Container */}
      <motion.div layout className="relative group">
        {/* Glow ambient background ring */}
        <div className="absolute -inset-1 rounded-3xl bg-gradient-to-r from-amber-500/20 via-yellow-400/20 to-purple-600/20 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 blur-xl transition-all duration-500 pointer-events-none" />

        <div className="relative flex items-center">
          <div className="absolute inset-y-0 left-6 flex items-center pointer-events-none z-10">
            <Search className={`transition-colors duration-300 ${isSearching ? 'text-[var(--color-neon-yellow)] animate-spin' : isFocused ? 'text-white' : 'text-slate-400 group-hover:text-white'}`} size={24} />
          </div>

          <input
            ref={inputRef}
            type="text"
            value={value}
            onChange={onChange}
            onFocus={() => { setIsFocused(true); onFocus(); }}
            onBlur={() => { setTimeout(() => setIsFocused(false), 200); onBlur(); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && value.trim()) {
                saveToHistory(value.trim());
              }
            }}
            placeholder={source === 'all' ? 'Search YouTube, SoundCloud & Spotify...' : `Search on ${source.charAt(0).toUpperCase() + source.slice(1)}...`}
            className="w-full bg-zinc-950/80 backdrop-blur-3xl border border-white/15 shadow-[inset_0_1px_2px_rgba(255,255,255,0.1),0_20px_50px_rgba(0,0,0,0.9)] rounded-2xl py-5 pl-16 pr-28 text-lg md:text-xl text-white placeholder-slate-400 focus:outline-none focus:border-[var(--color-neon-yellow)]/60 focus:ring-2 focus:ring-[var(--color-neon-yellow)]/30 transition-all duration-300"
          />

          <div className="absolute inset-y-0 right-5 flex items-center gap-2">
            {value ? (
              <button
                onClick={() => onChange({ target: { value: '' } } as any)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white flex items-center justify-center transition-all"
                title="Clear search"
              >
                <X size={16} />
              </button>
            ) : (
              <kbd className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 border border-white/10 text-[10px] font-bold text-slate-400 tracking-wider">
                CTRL K
              </kbd>
            )}
          </div>
        </div>

        {/* Search History & Suggestions Popup */}
        <AnimatePresence>
          {isFocused && !value && searchHistory.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 10, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.98 }}
              className="absolute left-0 right-0 top-full mt-2 z-50 p-4 rounded-2xl glass-panel border border-white/15 bg-zinc-900/95 backdrop-blur-2xl shadow-[0_20px_50px_rgba(0,0,0,0.8)]"
            >
              <div className="flex items-center justify-between px-2 mb-3">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
                  <History size={14} className="text-[var(--color-neon-yellow)]" /> Recent Searches
                </span>
                <button
                  onClick={() => {
                    setSearchHistory([]);
                    localStorage.removeItem('muziso_search_history');
                  }}
                  className="text-[11px] font-semibold text-slate-500 hover:text-rose-400 transition-colors"
                >
                  Clear All
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {searchHistory.map((query) => (
                  <div
                    key={query}
                    onClick={() => {
                      onChange({ target: { value: query } } as any);
                      if (onSelectVariety) onSelectVariety(query);
                    }}
                    className="group flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-xs font-medium text-slate-200 hover:text-white cursor-pointer transition-all"
                  >
                    <span>{query}</span>
                    <button
                      onClick={(e) => removeFromHistory(query, e)}
                      className="opacity-50 group-hover:opacity-100 hover:text-rose-400 transition-all p-0.5"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>

      {/* Source Selector Filter Pills */}
      <motion.div layout className="flex flex-wrap items-center justify-center gap-3">
        <button
          onClick={() => onSourceChange('all')}
          className={`flex items-center gap-2 px-6 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all border ${source === 'all'
            ? 'bg-gradient-to-b from-white via-slate-100 to-slate-300 border-white text-black shadow-[0_4px_25px_rgba(255,255,255,0.35)] scale-105'
            : 'bg-white/5 text-slate-400 border-white/10 hover:bg-white/10 hover:border-white/20 hover:text-white'}`}
        >
          <Sparkles size={15} className={source === 'all' ? 'text-black' : 'text-slate-400'} />
          <span>All Sources</span>
        </button>

        {Object.entries(activeSources).filter(([_, isActive]) => isActive).map(([s, _]) => {
          const isSelected = source === s;

          return (
            <button
              key={s}
              onClick={() => onSourceChange(s as any)}
              className={`flex items-center gap-2 px-6 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all border capitalize ${isSelected
                ? s === 'youtube'
                  ? 'bg-gradient-to-r from-red-600 to-rose-600 border-red-400 text-white shadow-[0_4px_25px_rgba(239,68,68,0.5)] scale-105'
                  : s === 'soundcloud'
                    ? 'bg-gradient-to-r from-amber-500 to-orange-600 border-amber-400 text-white shadow-[0_4px_25px_rgba(245,158,11,0.5)] scale-105'
                    : 'bg-gradient-to-r from-emerald-500 to-green-600 border-emerald-400 text-white shadow-[0_4px_25px_rgba(16,185,129,0.5)] scale-105'
                : 'bg-white/5 text-slate-400 border-white/10 hover:bg-white/10 hover:border-white/20 hover:text-white'}`}
            >
              {s === 'youtube' && <Flame size={15} />}
              {s === 'soundcloud' && <Radio size={15} />}
              {s === 'spotify' && <Disc size={15} />}
              <span>{s}</span>
            </button>
          );
        })}
      </motion.div>

      {/* Quick Variety / Mood & Genre Discovery Chips */}
      {!value && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-col items-center gap-3 pt-3"
        >
          <p className="text-xs font-bold text-slate-400 tracking-widest uppercase opacity-70">
            Quick Variety Search
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 max-w-3xl">
            {varietyTags.map((tag) => (
              <motion.button
                key={tag.label}
                whileHover={{ scale: 1.08 }}
                whileTap={{ scale: 0.94 }}
                onClick={() => {
                  if (onSelectVariety) onSelectVariety(tag.label);
                  saveToHistory(tag.label);
                }}
                className="flex items-center gap-2 px-4 py-2 rounded-full bg-white/5 hover:bg-white/15 border border-white/10 hover:border-white/30 text-xs font-extrabold text-slate-200 hover:text-white transition-all shadow-md hover:shadow-lg"
              >
                {tag.icon}
                <span>{tag.label}</span>
              </motion.button>
            ))}
          </div>
        </motion.div>
      )}
    </motion.div>
  );
}


function QuickPlayCard({ track, onPlay, isPlaying, isCurrentTrack, onContextMenu }: { track: any, onPlay: () => void, isPlaying: boolean, isCurrentTrack: boolean, onContextMenu?: (e: React.MouseEvent) => void }) {
  return (
    <motion.div
      whileHover={{ scale: 1.03, y: -2 }}
      whileTap={{ scale: 0.97 }}
      onClick={onPlay}
      onContextMenu={onContextMenu}
      className={`group relative flex flex-col cursor-pointer rounded-xl overflow-hidden bg-slate-900/40 hover:bg-slate-900/70 border transition-all duration-200 shadow-md
        ${isCurrentTrack ? 'border-violet-500/40 shadow-[0_0_16px_rgba(139,92,246,0.2)]' : 'border-white/5 hover:border-white/15'}`}
    >
      {/* Square artwork */}
      <div className="relative aspect-square w-full bg-slate-900 overflow-hidden">
        <img
          src={track.artwork_url || `https://picsum.photos/seed/${encodeURIComponent(track.title)}/200`}
          className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
          alt={track.title}
        />
        {/* Play / Pause overlay */}
        <div className={`absolute inset-0 bg-slate-950/50 flex items-center justify-center transition-opacity duration-200
          ${isCurrentTrack && isPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
          <div className="w-10 h-10 rounded-full flex items-center justify-center shadow-xl transition-transform duration-200 group-hover:scale-110"
            style={{ background: 'linear-gradient(135deg, var(--theme-accent, #8b5cf6), #06b6d4)' }}>
            {isCurrentTrack && isPlaying
              ? <Pause size={18} fill="white" className="text-white" />
              : <Play size={18} fill="white" className="text-white ml-0.5" />}
          </div>
        </div>
        {/* Active equalizer indicator */}
        {isCurrentTrack && isPlaying && (
          <div className="absolute bottom-1.5 left-1.5 flex items-end gap-0.5">
            <span className="w-0.5 h-2 rounded-full bg-violet-400 eq-bar-1" />
            <span className="w-0.5 h-3 rounded-full bg-cyan-400 eq-bar-2" />
            <span className="w-0.5 h-1.5 rounded-full bg-violet-400 eq-bar-3" />
          </div>
        )}
      </div>

      {/* Title + artist below artwork */}
      <div className="px-2.5 py-2 min-w-0">
        <p className={`text-xs font-bold truncate leading-tight ${isCurrentTrack ? 'text-violet-400' : 'text-white'}`}>
          {stripExtension(track.title)}
        </p>
        {track.artist && (
          <p className="text-[10px] text-slate-400 truncate mt-0.5 leading-tight">{track.artist}</p>
        )}
      </div>
    </motion.div>
  );
}


function TrackResult({ track, onPlay, onHover, currentTrackId, isCurrentlyPlaying, onContextMenu, onSelectArtist }: { track: AggregatedTrack; onPlay: (track: AggregatedTrack) => void; onHover?: (track: AggregatedTrack) => void; currentTrackId: string | null; isCurrentlyPlaying: boolean; onContextMenu?: (e: React.MouseEvent) => void; onSelectArtist?: (artist: string) => void }) {
  const isCurrentTrack = currentTrackId === track.id;

  const handlePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    onPlay(track);
  };

  const handleMouseEnter = () => {
    if (onHover) onHover(track);
  };

  return (
    <motion.div
      initial={{ opacity: 0, x: -10 }}
      animate={{ opacity: 1, x: 0 }}
      onClick={handlePlay}
      onMouseEnter={handleMouseEnter}
      onContextMenu={onContextMenu}
      className={`group flex items-center gap-4 p-3 rounded-2xl bg-zinc-900/20 hover:bg-white/5 border transition-all cursor-pointer relative
                  ${isCurrentTrack ? 'border-[var(--color-neon-yellow)]/50 bg-white/5' : 'border-transparent hover:border-white/10'}`}
    >
      <div className="w-16 h-16 rounded-2xl overflow-hidden shrink-0 relative bg-zinc-800">
        <img src={track.artwork_url} className="w-full h-full object-cover" alt={track.title} />
      </div>
      <div className="flex-1 truncate">
        <h4 className={`font-black truncate ${isCurrentTrack ? 'text-[var(--color-neon-yellow)]' : 'text-white'}`}>{stripExtension(track.title)}</h4>
        <ArtistLinks artist={track.artist} onSelectArtist={onSelectArtist} className="text-xs text-white/50 tracking-wide font-medium truncate block" />
      </div>

      {/* Hover Actions */}
      <div className="absolute right-3 inset-y-0 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          onClick={handlePlay}
          className="bg-[var(--color-neon-yellow)] text-black font-bold px-4 py-2 rounded-xl text-sm shadow-lg hover:scale-105 active:scale-95 transition-all text-sm"
        >
          {isCurrentTrack && isCurrentlyPlaying ? 'Playing' : 'Play'}
        </button>
        <button className="p-2 backdrop-blur-md bg-white/10 rounded-xl border border-white/20 hover:bg-white/20 transition-all">
          <ListMusic size={18} />
        </button>
      </div>
    </motion.div>
  );
}

function SkeletonTrack() {
  return (
    <div className="flex items-center gap-4 p-3 rounded-2xl bg-white/5 animate-pulse">
      <div className="w-16 h-16 rounded-2xl bg-white/10" />
      <div className="flex-1 space-y-2">
        <div className="h-4 bg-white/10 rounded w-3/4" />
        <div className="h-3 bg-white/10 rounded w-1/2" />
      </div>
    </div>
  );
}

interface SpotifyDiscographyResponse {
  artist_id: string;
  artist_name: string;
  avatar_url?: string;
  top_tracks: AggregatedTrack[];
  discography: AggregatedTrack[];
}

function getSmartDedupKey(title: string, artist: string): string {
  const versionKeywords = [
    "remix", "reprise", "unplugged", "lofi", "lo-fi", "extended", "instrumental",
    "karaoke", "acoustic", "cover", "live", "demo", "edit", "mix", "club",
    "version", "dubbed", "slowed", "reverb", "speed",
    "tamil", "telugu", "hindi", "malayalam", "kannada", "english", "japanese", "korean",
    "ver 2", "v2", "part 2", "pt 2"
  ];

  let cleanTitleParts: string[] = [];
  let currentPart = '';
  let inTag = false;
  let tagContent = '';

  for (const c of title || '') {
    if (c === '(' || c === '[') {
      if (currentPart.trim()) {
        cleanTitleParts.push(currentPart.trim());
        currentPart = '';
      }
      inTag = true;
      tagContent = '';
    } else if (c === ')' || c === ']') {
      if (inTag) {
        const tagLower = tagContent.toLowerCase();
        if (versionKeywords.some(kw => tagLower.includes(kw))) {
          cleanTitleParts.push(tagLower);
        }
        inTag = false;
        tagContent = '';
      }
    } else {
      if (inTag) {
        tagContent += c;
      } else {
        currentPart += c;
      }
    }
  }
  if (currentPart.trim()) {
    cleanTitleParts.push(currentPart.trim());
  }

  const normTitle = cleanTitleParts.join(' ').toLowerCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
  const primaryArtist = (artist || '').split(',')[0].toLowerCase().trim();
  return `${normTitle}-${primaryArtist}`;
}

function ArtistView({
  artistName,
  onBack,
  onPlayTrack,
  onPlayPlaylist,
  currentTrackId,
  isPlaying,
  openContextMenu,
  toggleLike,
  likedTracks,
  onSelectArtist
}: {
  artistName: string;
  onBack: () => void;
  onPlayTrack: (track: AggregatedTrack) => void;
  onPlayPlaylist: (tracks: AggregatedTrack[], title: string) => void;
  currentTrackId: string | null;
  isPlaying: boolean;
  openContextMenu: (e: React.MouseEvent, track: ContextMenuTrack) => void;
  toggleLike: (track: any, lyrics?: string) => void;
  likedTracks: any[];
  onSelectArtist?: (artistName: string) => void;
}) {
  const [allSongs, setAllSongs] = useState<AggregatedTrack[]>([]);
  const [artistPhoto, setArtistPhoto] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [displayLimit, setDisplayLimit] = useState(20);
  const [loadingMore, setLoadingMore] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);

  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setImgError(false);

    const lowerName = artistName.toLowerCase().trim();
    const normalizeStr = (str: string) => (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    const strictFilter = (t: AggregatedTrack) => {
      if (!t || !t.artist) return false;
      const a = t.artist.toLowerCase();
      const target = lowerName;
      if (a.includes(target) || target.includes(a)) return true;

      const aNorm = normalizeStr(t.artist);
      const targetNorm = normalizeStr(artistName);
      if (aNorm && targetNorm && (aNorm.includes(targetNorm) || targetNorm.includes(aNorm))) return true;

      const parts = a.split(/[,&/|;]/).map(p => p.trim());
      if (parts.some(p => p.includes(target) || target.includes(p))) return true;

      const partsNorm = a.split(/[,&/|;]/).map(p => normalizeStr(p)).filter(Boolean);
      return partsNorm.some(p => p.includes(targetNorm) || targetNorm.includes(p));
    };

    invoke<any>('fetch_artist_top_hits', { artistName, source: 'all' })
      .then(async (data) => {
        if (!isMounted) return;
        let photo = data?.avatar_url;
        if (!photo || photo.includes?.('default_artist') || photo.includes?.('static-assets') || photo.includes?.('film_camera')) {
          try {
            const spPhoto = await invoke<string>('fetch_spotify_artist_image', { artistName });
            if (spPhoto && isMounted) photo = spPhoto;
          } catch {
            try {
              const saavnPhoto = await invoke<string>('fetch_jiosaavn_artist_image', { artistName });
              if (saavnPhoto && isMounted) photo = saavnPhoto;
            } catch {}
          }
        }
        if (photo) setArtistPhoto(photo);
        let top: AggregatedTrack[] = data?.top_tracks || [];
        let all: AggregatedTrack[] = data?.all_tracks || [];

        let filteredTop = top.filter(strictFilter);
        let filteredAll = all.filter(strictFilter);

        // Fallback to raw returned tracks if strict filter stripped everything
        if (filteredTop.length === 0 && filteredAll.length === 0) {
          filteredTop = top;
          filteredAll = all;
        }

        // Deduplicate top and all into a single allSongs collection by smart version-preserving key
        const combined = [...filteredTop, ...filteredAll];
        const seen = new Set<string>();
        const uniqueSongs: AggregatedTrack[] = [];
        for (const t of combined) {
          const key = getSmartDedupKey(t.title, t.artist);
          if (!seen.has(key)) {
            seen.add(key);
            uniqueSongs.push(t);
          }
        }

        // If discography is STILL empty, query search_external directly for the artistName
        if (uniqueSongs.length === 0) {
          try {
            const searchResults = await invoke<AggregatedTrack[]>('search_external', {
              query: artistName,
              source: 'all',
              page: 0
            });
            if (isMounted) {
              const filtered = searchResults.filter(strictFilter);
              setAllSongs(filtered.length > 0 ? filtered : searchResults);
            }
          } catch {}
        } else {
          setAllSongs(uniqueSongs);
        }

        setLoading(false);
      })
      .catch(async () => {
        try {
          const discogResults = await invoke<AggregatedTrack[]>('search_external', { query: artistName, source: 'all', page: 0 });
          if (isMounted) {
            const filtered = discogResults.filter(strictFilter);
            setAllSongs(filtered.length > 0 ? filtered : discogResults);
            setLoading(false);
          }
        } catch {
          if (isMounted) setLoading(false);
        }
      });

    return () => { isMounted = false; };
  }, [artistName]);

  const handleLoadMore = async () => {
    if (displayLimit + 20 < allSongs.length) {
      setDisplayLimit(prev => prev + 20);
      return;
    }

    setLoadingMore(true);
    const nextPage = currentPage + 1;
    try {
      const lowerName = artistName.toLowerCase().trim();
      const normalizeStr = (str: string) => (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const strictFilter = (t: AggregatedTrack) => {
        if (!t || !t.artist) return false;
        const a = t.artist.toLowerCase();
        const target = lowerName.trim();
        if (a.includes(target) || target.includes(a)) return true;
        const aNorm = normalizeStr(t.artist);
        const targetNorm = normalizeStr(artistName);
        if (aNorm && targetNorm && (aNorm.includes(targetNorm) || targetNorm.includes(aNorm))) return true;
        const parts = a.split(/[,&/|;]/).map(p => p.trim());
        return parts.some(p => p.includes(target) || target.includes(p));
      };

      const newTracks = await invoke<AggregatedTrack[]>('search_external', {
        query: `${artistName} songs`,
        source: 'all',
        page: nextPage
      });

      const filtered = newTracks.filter(strictFilter);
      const tracksToAdd = filtered.length > 0 ? filtered : newTracks;
      if (tracksToAdd.length > 0) {
        setAllSongs(prev => {
          const existingIds = new Set(prev.map(t => (t.id || t.title).toLowerCase()));
          const uniqueNew = tracksToAdd.filter(t => !existingIds.has((t.id || t.title).toLowerCase()));
          return [...prev, ...uniqueNew];
        });
        setCurrentPage(nextPage);
      }
      setDisplayLimit(prev => prev + 20);
    } catch (e) {
      console.error("Failed to load more songs for artist:", e);
    } finally {
      setLoadingMore(false);
    }
  };

  const bannerArt = (!imgError && artistPhoto) || allSongs[0]?.artwork_url || '';
  const avatarArt = (!imgError && artistPhoto) || allSongs[0]?.artwork_url || '';

  return (
    <motion.div initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="space-y-8 pb-32">
      {/* Back Button & Breadcrumb */}
      <div className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="px-4 py-2 rounded-2xl bg-white/10 hover:bg-white/20 text-white transition-all hover:scale-105 active:scale-95 flex items-center gap-2 text-xs font-extrabold shadow-md cursor-pointer"
        >
          <ArrowLeft size={16} /> Back
        </button>
        <span className="text-xs font-bold text-neutral-400">Artist / <span className="text-white font-black">{artistName}</span></span>
      </div>

      {/* Hero Banner Header */}
      <div className="relative rounded-[2.5rem] overflow-hidden p-8 md:p-12 border border-white/15 shadow-2xl bg-zinc-950 flex flex-col md:flex-row items-center gap-8">
        {bannerArt && (
          <div
            className="absolute inset-0 z-0 opacity-40 blur-3xl scale-125 pointer-events-none"
            style={{
              backgroundImage: `url('${bannerArt}')`,
              backgroundSize: 'cover',
              backgroundPosition: 'center'
            }}
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-r from-black/90 via-black/70 to-black/90 z-0" />

        {/* Artist Avatar Circle */}
        <div className="relative z-10 w-36 h-36 md:w-44 md:h-44 rounded-full overflow-hidden shrink-0 shadow-2xl border-4 border-white/20 bg-zinc-900 group flex items-center justify-center">
          {avatarArt && !imgError ? (
            <img
              src={avatarArt}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              alt={artistName}
              onError={() => {
                setImgError(true);
                invoke<string>('fetch_spotify_artist_image', { artistName })
                  .then(spPhoto => {
                    if (spPhoto) {
                      setArtistPhoto(spPhoto);
                      setImgError(false);
                    }
                  })
                  .catch(() => {
                    invoke<string>('fetch_jiosaavn_artist_image', { artistName })
                      .then(saavnPhoto => {
                        if (saavnPhoto) {
                          setArtistPhoto(saavnPhoto);
                          setImgError(false);
                        }
                      })
                      .catch(() => {});
                  });
              }}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center font-black text-5xl text-white bg-gradient-to-br from-violet-600 via-purple-700 to-cyan-600 shadow-inner select-none">
              {artistName.charAt(0).toUpperCase()}
            </div>
          )}
        </div>

        {/* Artist Details */}
        <div className="relative z-10 flex-1 text-center md:text-left space-y-3">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/20 border border-blue-400/30 text-blue-300 text-[11px] font-black uppercase tracking-widest shadow-md">
            <CheckCircle2 size={13} className="text-blue-400" /> Verified Artist
          </div>
          <h1 className="text-4xl md:text-6xl font-black text-white tracking-tight drop-shadow-md">
            {artistName}
          </h1>
          <p className="text-xs md:text-sm text-neutral-300 font-medium">
            {loading ? "Loading discography..." : `${allSongs.length} Songs Total`}
          </p>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-center md:justify-start gap-4 pt-2">
            <button
              onClick={() => allSongs.length > 0 && onPlayPlaylist(allSongs, `${artistName} Discography`)}
              disabled={allSongs.length === 0}
              className="px-7 py-3.5 rounded-full bg-white hover:bg-neutral-200 text-black font-extrabold text-sm transition-all shadow-[0_0_25px_rgba(255,255,255,0.3)] hover:scale-105 active:scale-95 flex items-center gap-2.5 disabled:opacity-50 cursor-pointer"
            >
              <Play size={18} fill="currentColor" className="ml-0.5" /> Play All Songs
            </button>
            <button
              onClick={() => {
                if (allSongs.length > 0) {
                  const shuffled = [...allSongs].sort(() => Math.random() - 0.5);
                  onPlayPlaylist(shuffled, `${artistName} Radio`);
                }
              }}
              disabled={allSongs.length === 0}
              className="px-6 py-3.5 rounded-full bg-white/10 hover:bg-white/20 text-white font-bold text-sm transition-all hover:scale-105 active:scale-95 flex items-center gap-2 border border-white/15 disabled:opacity-50 cursor-pointer"
            >
              <Shuffle size={16} /> Shuffle Radio
            </button>
          </div>
        </div>
      </div>

      {/* UNIFIED ALL SONGS SECTION */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ListMusic size={20} className="text-white" />
            <h2 className="text-2xl font-black text-white tracking-tight">All Songs ({allSongs.length})</h2>
          </div>
          <span className="text-xs font-bold text-neutral-400">
            Showing {Math.min(displayLimit, allSongs.length)} of {allSongs.length} songs
          </span>
        </div>

        {loading ? (
          <div className="space-y-2">
            {[1, 2, 3, 4, 5, 6].map(i => <SkeletonTrack key={i} />)}
          </div>
        ) : allSongs.length === 0 ? (
          <div className="p-8 text-center text-neutral-400 bg-white/5 rounded-3xl border border-white/10 text-xs">
            No tracks found for this artist.
          </div>
        ) : (
          <div className="space-y-4">
            <div className="bg-zinc-950/60 rounded-3xl border border-white/10 p-4 space-y-1">
              {allSongs.slice(0, displayLimit).map((track, idx) => {
                const isCurrent = currentTrackId === track.id;
                return (
                  <div
                    key={track.id + '-all-' + idx}
                    onClick={() => onPlayPlaylist(allSongs.slice(idx), `${artistName} Discography`)}
                    onContextMenu={(e) => openContextMenu(e, track)}
                    className={`group flex items-center gap-4 p-3 rounded-2xl hover:bg-white/10 transition-all cursor-pointer border ${isCurrent ? 'border-white/40 bg-white/10' : 'border-transparent'}`}
                  >
                    <span className={`w-8 text-center text-xs font-bold ${isCurrent ? 'text-white' : 'text-neutral-500'}`}>
                      {idx + 1}
                    </span>
                    <div className="w-12 h-12 rounded-xl overflow-hidden shrink-0 bg-zinc-800">
                      <img src={track.artwork_url} className="w-full h-full object-cover" alt="" />
                    </div>
                    <div className="flex-1 truncate min-w-0">
                      <p className={`font-black text-xs md:text-sm truncate ${isCurrent ? 'text-white' : 'text-white'}`}>{stripExtension(track.title)}</p>
                      <ArtistLinks artist={track.artist} onSelectArtist={onSelectArtist} className="text-[11px] text-neutral-400 truncate mt-0.5 block" />
                    </div>
                    <div className="flex items-center gap-4">
                      <button
                        onClick={(e) => { e.stopPropagation(); toggleLike(track); }}
                        className="p-1.5 text-neutral-400 hover:text-white transition-colors"
                      >
                        <Heart size={16} fill={likedTracks.some(t => t.id === track.id) ? '#ef4444' : 'none'} className={likedTracks.some(t => t.id === track.id) ? 'text-red-500 fill-red-500' : ''} />
                      </button>
                      <span className="text-xs font-bold text-neutral-500 min-w-[40px] text-right">
                        {formatTime(track.duration_ms || 0)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Load More Songs Action Button */}
            <div className="pt-2 flex justify-center">
              <button
                onClick={handleLoadMore}
                disabled={loadingMore}
                className="px-8 py-3.5 rounded-full bg-white/10 hover:bg-white/20 active:scale-95 text-white font-extrabold text-xs transition-all border border-white/15 hover:border-white/30 shadow-lg flex items-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {loadingMore ? (
                  <>Loading more songs...</>
                ) : (
                  <>
                    <Plus size={16} /> Load More Songs
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}

function PlaylistCard({
  playlist,
  username,
  onClick,
  onPlayPlaylist,
  onDeletePlaylist,
  isPlayingPlaylist
}: {
  playlist: any;
  username: string;
  onClick: () => void;
  onPlayPlaylist: () => void;
  onDeletePlaylist: () => void;
  isPlayingPlaylist: boolean;
}) {
  const showGrid = playlist.tracks && playlist.tracks.length >= 4;
  const gridImages = showGrid ? playlist.tracks.slice(0, 4).map((t: any) => t.artwork_url || t.artworkUrl) : [];

  return (
    <motion.div
      whileHover={{ y: -6, scale: 1.01 }}
      onClick={onClick}
      className="group cursor-pointer flex flex-col gap-3 p-3 rounded-2xl bg-transparent hover:bg-white/10 border border-transparent transition-all duration-300 relative"
    >
      <div className="aspect-square rounded-xl bg-zinc-900 overflow-hidden relative border border-white/5 shadow-md">
        {showGrid ? (
          <div className="grid grid-cols-2 grid-rows-2 w-full h-full">
            {gridImages.map((src: string, idx: number) => (
              <div key={idx} className="w-full h-full bg-zinc-800 overflow-hidden relative">
                {src ? (
                  <img src={src} className="w-full h-full object-cover" alt="" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-zinc-700">
                    <Music size={12} className="text-zinc-500" />
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : playlist.artwork_url ? (
          <img
            src={playlist.artwork_url}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
            alt=""
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-zinc-800">
            <ListMusic size={32} className="text-zinc-500" />
          </div>
        )}

        {/* Hover play overlay */}
        <div className={`absolute inset-0 bg-black/40 transition-all duration-300 flex items-center justify-center backdrop-blur-[2px] opacity-0 group-hover:opacity-100 ${isPlayingPlaylist ? 'opacity-100' : ''}`}>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onPlayPlaylist();
            }}
            className="w-12 h-12 bg-white text-black shadow-[0_0_20px_rgba(255,255,255,0.4)] rounded-full flex items-center justify-center border border-white/20 hover:scale-105 active:scale-95 transition-all"
          >
            {isPlayingPlaylist ? (
              <div className="flex gap-0.5 items-center justify-center h-4">
                <div className="w-0.75 h-2 bg-black animate-pulse" />
                <div className="w-0.75 h-4 bg-black animate-pulse" style={{ animationDelay: '100ms' }} />
                <div className="w-0.75 h-1.5 bg-black animate-pulse" style={{ animationDelay: '200ms' }} />
              </div>
            ) : (
              <Play size={18} fill="black" className="text-black ml-0.5" />
            )}
          </button>
        </div>

        {/* Hover delete button */}
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDeletePlaylist();
          }}
          className="absolute top-2 right-2 p-1.5 rounded-full bg-black/60 hover:bg-red-600/90 text-white opacity-0 group-hover:opacity-100 transition-all shadow-md z-10"
        >
          <Trash2 size={12} />
        </button>
      </div>

      <div className="px-0.5 min-w-0">
        <h3 className="font-extrabold text-sm text-white truncate group-hover:text-white transition-colors">{playlist.name}</h3>
        <p className="text-xs text-neutral-400 mt-0.5 truncate font-semibold">Playlist • {username}</p>
      </div>
    </motion.div>
  );
}

function ArtistCard({
  name,
  index,
  fallbackArtwork,
  onClick
}: {
  name: string;
  index: number;
  fallbackArtwork?: string;
  onClick: () => void;
}) {
  const [imgUrl, setImgUrl] = useState<string | null>(fallbackArtwork || null);

  useEffect(() => {
    let active = true;
    if (fallbackArtwork) {
      setImgUrl(fallbackArtwork);
    }
    invoke<string>('fetch_spotify_artist_image', { artistName: name })
      .then((url) => {
        if (active && url) setImgUrl(url);
      })
      .catch(() => {
        invoke<string>('fetch_jiosaavn_artist_image', { artistName: name })
          .then((url) => {
            if (active && url) setImgUrl(url);
          })
          .catch(() => {});
      });
    return () => {
      active = false;
    };
  }, [name, fallbackArtwork]);

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ delay: Math.min(index * 0.03, 0.4), type: "spring", stiffness: 300, damping: 25 }}
      whileHover={{ y: -6, scale: 1.03 }}
      onClick={onClick}
      className="group cursor-pointer flex flex-col items-center text-center p-4 rounded-2xl bg-zinc-900/60 hover:bg-zinc-800/80 border border-white/10 hover:border-white/40 transition-all duration-300 shadow-[0_10px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_15px_40px_rgba(255,255,255,0.15)]"
    >
      <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-full bg-zinc-900 overflow-hidden relative border-2 border-white/10 group-hover:border-white shadow-xl mb-3 transition-colors duration-300">
        {imgUrl ? (
          <img
            src={imgUrl}
            alt={name}
            className="w-full h-full object-cover group-hover:scale-108 transition-transform duration-500 ease-out"
            onError={() => {
              invoke<string>('fetch_jiosaavn_artist_image', { artistName: name })
                .then(url => {
                  if (url && url !== imgUrl) setImgUrl(url);
                  else setImgUrl(null);
                })
                .catch(() => setImgUrl(null));
            }}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-zinc-800 to-zinc-950 text-neutral-400 group-hover:text-white">
            <User size={36} />
          </div>
        )}
        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center backdrop-blur-[1px]">
          <div className="w-10 h-10 bg-white text-black rounded-full flex items-center justify-center shadow-lg transform translate-y-2 group-hover:translate-y-0 transition-transform">
            <Mic size={18} className="text-black" />
          </div>
        </div>
      </div>
      <h3 className="font-display font-black tracking-tight truncate w-full text-sm md:text-base text-white group-hover:text-white transition-colors">{name}</h3>
      <span className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mt-1 px-2.5 py-0.5 rounded-full bg-white/5 border border-white/10">Artist</span>
    </motion.div>
  );
}

function NotFoundView({ onGoHome }: { onGoHome: () => void }) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      className="min-h-[70vh] flex flex-col items-center justify-center text-center p-6"
    >
      <div className="relative mb-6">
        <div className="w-28 h-28 rounded-full bg-gradient-to-tr from-rose-500/20 via-purple-500/20 to-indigo-500/20 border border-white/10 flex items-center justify-center shadow-[0_0_50px_rgba(244,63,94,0.25)] backdrop-blur-xl">
          <span className="text-5xl font-black text-rose-500 tracking-tighter">404</span>
        </div>
        <div className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-rose-500 flex items-center justify-center text-black font-black text-xs shadow-lg">
          !
        </div>
      </div>
      <h2 className="text-3xl md:text-4xl font-black text-white tracking-tight mb-3">
        Page Not Found
      </h2>
      <p className="text-slate-400 max-w-md text-sm leading-relaxed mb-8">
        The requested view, page, or connection could not be reached. Local host connection was refused or the path does not exist.
      </p>
      <div className="flex items-center gap-3">
        <button
          onClick={onGoHome}
          className="px-6 py-3 rounded-full bg-white text-black font-extrabold text-sm hover:scale-105 transition-all shadow-[0_0_25px_rgba(255,255,255,0.3)] flex items-center gap-2"
        >
          <Home size={16} /> Return to Home
        </button>
        <button
          onClick={() => window.location.reload()}
          className="px-6 py-3 rounded-full bg-zinc-900 text-white font-extrabold text-sm border border-white/10 hover:bg-zinc-800 transition-all flex items-center gap-2"
        >
          <RotateCcw size={16} /> Refresh Page
        </button>
      </div>
    </motion.div>
  );
}

function AlbumCard({ index, title, artist, onClick, isPlaying, artworkUrl, source, onContextMenu }: { index: number; title: string; artist: string; onClick: () => void; isPlaying: boolean; artworkUrl?: string; source?: string; onContextMenu?: (e: React.MouseEvent) => void }) {
  const highResArtwork = useMemo(() => {
    if (!artworkUrl) return null;
    return artworkUrl
      .replace('50x50', '500x500')
      .replace('150x150', '500x500')
      .replace('large.jpg', 't500x500.jpg')
      .replace('100x100bb', '600x600bb');
  }, [artworkUrl]);

  const [imgUrl, setImgUrl] = useState<string | null>(highResArtwork);

  useEffect(() => {
    if (highResArtwork) {
      setImgUrl(highResArtwork);
      return;
    }
    fetchAlbumArt(title, artist).then((url) => {
      if (url) setImgUrl(url);
    });
  }, [title, artist, highResArtwork]);

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ delay: Math.min(index * 0.02, 0.5), type: "spring", stiffness: 300, damping: 25 }}
      whileHover={{ y: -8, scale: 1.02 }}
      onClick={onClick}
      onContextMenu={onContextMenu}
      className="group cursor-pointer flex flex-col gap-3 p-3 rounded-2xl bg-zinc-900/60 hover:bg-zinc-800/80 border border-white/10 hover:border-white/30 transition-all duration-300 shadow-[0_10px_30px_rgba(0,0,0,0.5)] hover:shadow-[0_15px_40px_rgba(255,255,255,0.1)]"
    >
      <div className="aspect-square rounded-xl bg-zinc-900 overflow-hidden relative border border-white/10 shadow-xl">
        {imgUrl ? (
          <img src={imgUrl} className="w-full h-full object-cover group-hover:scale-108 transition-transform duration-700 ease-out" onError={() => setImgUrl(null)} />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-zinc-800">
            <img src={logoImg} alt="Muziso" className="w-12 h-12 object-contain opacity-30 brightness-120" />
          </div>
        )}
        <div className={`absolute inset-0 bg-black/60 transition-all duration-300 flex items-center justify-center backdrop-blur-[2px] ${isPlaying ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
          <div className="w-12 h-12 bg-white text-black shadow-[0_0_25px_rgba(255,255,255,0.5)] rounded-full flex items-center justify-center border border-white group-hover:scale-110 transition-transform">
            {isPlaying ? (
              <div className="flex gap-1 items-center justify-center h-4">
                <div className="w-1 h-3 bg-black animate-pulse" style={{ animationDelay: '0ms' }} />
                <div className="w-1 h-4 bg-black animate-pulse" style={{ animationDelay: '150ms' }} />
                <div className="w-1 h-2.5 bg-black animate-pulse" style={{ animationDelay: '300ms' }} />
              </div>
            ) : (
              <Play size={20} fill="black" className="text-black ml-0.5" />
            )}
          </div>
        </div>
      </div>
      <div className="px-1">
        <h3 className={`font-display font-black tracking-tight truncate text-base text-white ${isPlaying ? 'text-white drop-shadow-[0_0_10px_rgba(255,255,255,0.4)]' : 'group-hover:text-white transition-colors'}`}>{stripExtension(title)}</h3>
        <p className="text-xs text-slate-400 truncate font-semibold mt-0.5">{artist}</p>
      </div>
    </motion.div>
  );
}


function MusicNews({ onSelect, onStreamTrack, viewMode, setViewMode, likedTracks, userProfile, news, playlists, loading, onPlayPlaylist, recentlyPlayed, onClearRecents }: { onSelect: (track: NewsTrack) => void, onStreamTrack?: (track: any) => void, viewMode: 'grid' | 'list', setViewMode: (mode: 'grid' | 'list') => void, likedTracks?: any[], userProfile?: UserProfile, news: NewsTrack[], playlists?: NewsPlaylist[], loading: boolean, onPlayPlaylist?: (playlist: NewsPlaylist) => void, recentlyPlayed?: any[], onClearRecents?: () => void }) {
  // Greeting time of day & circadian mix
  const { greeting } = useMemo(() => {
    const hour = new Date().getHours();
    if (hour < 12) return { greeting: "Good Morning" };
    if (hour < 18) return { greeting: "Good Afternoon" };
    return { greeting: "Good Evening" };
  }, []);

  if (loading) {
    return (
      <div className="flex flex-col gap-8">
        <h1 className="text-4xl md:text-5xl font-display font-black text-white tracking-tighter leading-none">Trending & New Releases</h1>
        <div className={viewMode === 'grid' ? "grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 md:gap-6" : "flex flex-col gap-3"}>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => <SkeletonTrack key={i} />)}
        </div>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="flex flex-col gap-10 pb-32"
    >
      {/* Personalized Header Banner */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
        <div>
          <h1 className="text-4xl md:text-5xl font-display font-black text-white tracking-tighter leading-none">
            {greeting}, {userProfile?.name ? userProfile.name.split(' ')[0] : 'Listener'}
          </h1>
          <p className="text-slate-400 mt-2 text-sm font-medium">
            Custom recommendations tuned to your real-time listening habits.
          </p>
        </div>
        <ViewToggle viewMode={viewMode} onChange={setViewMode} />
      </div>

      {/* Section 3: "Global New Releases & Trending" */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl md:text-2xl font-black text-white tracking-tight flex items-center gap-2">
            <Flame size={20} className="text-rose-500" /> Trending & New Releases
          </h2>
        </div>

        {viewMode === 'grid' ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 md:gap-6">
            {news.map((track, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: i * 0.02, type: "spring", stiffness: 300, damping: 25 }}
                whileHover={{ y: -6 }}
                onClick={() => onSelect(track)}
                className="group cursor-pointer flex flex-col gap-3"
              >
                <div className="aspect-square rounded-2xl md:rounded-[2rem] bg-zinc-800/30 overflow-hidden relative border border-white/10 transition-all duration-300 shadow-xl group-hover:shadow-2xl group-hover:border-white/20 group-hover:scale-105">
                  <img src={track.artwork_url} className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110" alt={track.title} />
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center backdrop-blur-[2px]">
                    <div className="bg-white text-black font-black px-6 py-2.5 rounded-2xl text-xs uppercase tracking-widest shadow-2xl scale-90 group-hover:scale-100 transition-transform">
                      Play Mix
                    </div>
                  </div>
                </div>
                <div className="px-1">
                  <h3 className="font-display font-bold tracking-tight truncate text-base md:text-lg text-white group-hover:text-white transition-colors">{track.title}</h3>
                  <div className="flex flex-col gap-0.5">
                    <p className="text-xs md:text-sm text-neutral-400 truncate font-sans font-medium">{track.artist}</p>
                    <p className="text-[11px] text-zinc-400 font-black uppercase tracking-widest opacity-90 drop-shadow-[0_0_8px_rgba(255,255,255,0.4)]">{track.release_date}</p>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {news.map((track, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: i * 0.01 }}
                onClick={() => onSelect(track)}
                className="group flex items-center gap-4 p-3 rounded-2xl bg-zinc-900/20 hover:bg-white/5 border border-transparent hover:border-white/10 transition-all cursor-pointer relative"
              >
                <div className="w-16 h-16 rounded-2xl overflow-hidden shrink-0 relative bg-zinc-800">
                  <img src={track.artwork_url} className="w-full h-full object-cover" alt={track.title} />
                </div>
                <div className="flex-1 truncate">
                  <h4 className="font-black text-white truncate group-hover:text-white transition-colors">{track.title}</h4>
                  <div className="flex items-center gap-3">
                    <p className="text-xs text-white/50 tracking-wide font-medium">{track.artist}</p>
                    <span className="w-1 h-1 rounded-full bg-white/20" />
                    <p className="text-[10px] text-zinc-400 font-bold uppercase tracking-widest">{track.release_date}</p>
                  </div>
                </div>
                <div className="bg-white text-black font-black px-4 py-2 rounded-xl text-[10px] uppercase tracking-widest opacity-0 group-hover:opacity-100 transition-opacity">
                  Play
                </div>
              </motion.div>
            ))}
          </div>
        )}
      </div>

      {/* Section 4: Trending Playlists */}
      {playlists && playlists.length > 0 && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xl md:text-2xl font-black text-white tracking-tight flex items-center gap-2">
              <ListMusic size={20} className="text-violet-400" /> Trending Playlists
            </h2>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 md:gap-6">
            {playlists.map((pl, i) => (
              <motion.div
                key={pl.id || i}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: i * 0.03, type: "spring", stiffness: 300, damping: 25 }}
                whileHover={{ y: -6 }}
                onClick={() => onPlayPlaylist?.(pl)}
                className="group cursor-pointer flex flex-col gap-3"
              >
                <div className="aspect-square rounded-2xl md:rounded-[2rem] bg-zinc-800/30 overflow-hidden relative border border-white/10 transition-all duration-300 shadow-xl group-hover:shadow-2xl group-hover:border-violet-500/40 group-hover:scale-105">
                  <img src={pl.artwork_url} className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110" alt={pl.title} />
                  <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 backdrop-blur-[2px]">
                    <div className="w-14 h-14 bg-violet-500 shadow-[0_0_25px_rgba(139,92,246,0.6)] rounded-full flex items-center justify-center border border-white/20">
                      <ListMusic size={20} className="text-white" />
                    </div>
                    <span className="text-white font-black text-[10px] uppercase tracking-widest">Open Playlist</span>
                  </div>
                  <div className="absolute top-2 right-2 bg-violet-600/90 backdrop-blur-sm text-white text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full">
                    {pl.type === 'album' ? 'Album' : 'Playlist'}
                  </div>
                </div>
                <div className="px-1">
                  <h3 className="font-display font-bold tracking-tight truncate text-base md:text-lg text-white group-hover:text-violet-400 transition-colors">{pl.title}</h3>
                  <p className="text-xs md:text-sm text-neutral-400 truncate font-sans font-medium">{pl.subtitle}</p>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      )}
    </motion.div>
  );
}

export default App;
