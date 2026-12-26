import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  Film,
  Languages,
  Loader2,
  Pause,
  Play,
  Plus,
  Repeat,
  Save,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { DEFAULT_STYLE, FONT_OPTIONS, STUDIO_IMAGES, TARGET_LANGUAGES } from '../lib/constants';
import {
  buildAssContent,
  buildSrtContent,
  formatTimecode,
  formatTimecodePrecise,
  getCueDisplayText,
  triggerFileDownload,
} from '../lib/subtitles';
import type {
  CaptionCue,
  CaptionMode,
  CaptionPreset,
  CaptionStyle,
  ClipRecord,
  FramingMode,
  ProjectRecord,
  RenderJobRecord,
} from '../types';

interface ClipStudioProps {
  project: ProjectRecord;
  clips: ClipRecord[];
  presets: CaptionPreset[];
  renderJobs: RenderJobRecord[];
  onBack: () => void;
  onUpdateClip: (clipId: string, patch: Partial<ClipRecord>) => Promise<void>;
  onDeleteClip: (clipId: string) => Promise<void>;
  onApplyStyleAll: (style: CaptionStyle, presetId?: string) => Promise<void>;
  onSavePreset: (name: string, style: CaptionStyle) => Promise<string>;
  onAttachVideo: (file: File) => Promise<void>;
  onRenderClip: (clip: ClipRecord) => Promise<void>;
  onRenderAll: () => Promise<void>;
  onExportScript: () => Promise<void>;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

type InspectorTab = 'frame' | 'captions' | 'style' | 'publish';

export function ClipStudio({
  project,
  clips,
  presets,
  renderJobs,
  onBack,
  onUpdateClip,
  onDeleteClip,
  onApplyStyleAll,
  onSavePreset,
  onAttachVideo,
  onRenderClip,
  onRenderAll,
  onExportScript,
  onToast,
}: ClipStudioProps) {
  const [selectedClipId, setSelectedClipId] = useState<string>(clips[0]?.id ?? '');
  const [tab, setTab] = useState<InspectorTab>('frame');
  const [draft, setDraft] = useState<ClipRecord | null>(clips[0] ?? null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  const videoRef = useRef<HTMLVideoElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const [attaching, setAttaching] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [loopClip, setLoopClip] = useState(true);
  const [playhead, setPlayhead] = useState<number>(clips[0]?.startTime ?? 0);

  const [retranslateCode, setRetranslateCode] = useState('es');
  const [retranslating, setRetranslating] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const saveTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<Partial<ClipRecord> | null>(null);

  // Sync selected clip when clips list loads or changes
  useEffect(() => {
    if (!clips.length) {
      setSelectedClipId('');
      setDraft(null);
      return;
    }
    const found = clips.find((c) => c.id === selectedClipId) ?? clips[0];
    if (found.id !== selectedClipId) {
      setSelectedClipId(found.id);
      setDraft(found);
      setPlayhead(found.startTime);
      setIsPlaying(false);
    } else if (!pendingPatchRef.current) {
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              renderStatus: found.renderStatus,
              latestRenderJobId: found.latestRenderJobId,
              latestRenderFile: found.latestRenderFile,
            }
          : found,
      );
    }
  }, [clips, selectedClipId]);

  const flushSave = async (clipId: string, patch: Partial<ClipRecord>) => {
    setSaveState('saving');
    try {
      await onUpdateClip(clipId, patch);
      setSaveState('saved');
      setTimeout(() => setSaveState((s) => (s === 'saved' ? 'idle' : s)), 1500);
    } catch {
      setSaveState('idle');
    }
  };

  const patchDraft = (partial: Partial<ClipRecord>) => {
    if (!draft) return;
    const next: ClipRecord = { ...draft, ...partial };
    setDraft(next);
    pendingPatchRef.current = { ...(pendingPatchRef.current ?? {}), ...partial };
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    const clipId = draft.id;
    saveTimerRef.current = window.setTimeout(() => {
      const toSave = pendingPatchRef.current;
      pendingPatchRef.current = null;
      if (toSave) void flushSave(clipId, toSave);
    }, 800);
  };

  const selectClip = (clip: ClipRecord) => {
    if (saveTimerRef.current && pendingPatchRef.current && draft) {
      window.clearTimeout(saveTimerRef.current);
      const toSave = pendingPatchRef.current;
      pendingPatchRef.current = null;
      void flushSave(draft.id, toSave);
    }
    setSelectedClipId(clip.id);
    setDraft(clip);
    setPlayhead(clip.startTime);
    setIsPlaying(false);
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = clip.startTime;
    }
  };

  // Drive playback for URL-only storyboard preview when no <video> is attached
  useEffect(() => {
    if (!isPlaying || !draft || project.mediaId) return;
    const interval = window.setInterval(() => {
      setPlayhead((prev) => {
        const next = prev + 0.1;
        if (next >= draft.endTime) {
          if (loopClip) return draft.startTime;
          setIsPlaying(false);
          return draft.endTime;
        }
        return next;
      });
    }, 100);
    return () => window.clearInterval(interval);
  }, [isPlaying, draft, project.mediaId, loopClip]);

  const activeStyle: CaptionStyle = draft?.styleSnapshot ?? DEFAULT_STYLE;

  const activeCue = useMemo(() => {
    if (!draft) return null;
    return (
      draft.cues.find((c) => playhead >= c.start && playhead <= c.end) ??
      draft.cues[0] ??
      null
    );
  }, [draft, playhead]);

  const latestClipJob = useMemo(() => {
    if (!draft) return null;
    return renderJobs.find((j) => j.clipId === draft.id && j.projectId === project.id) ?? null;
  }, [renderJobs, draft, project.id]);

  const togglePlay = () => {
    if (!draft) return;
    if (project.mediaId && videoRef.current) {
      const vid = videoRef.current;
      if (vid.paused) {
        if (vid.currentTime < draft.startTime || vid.currentTime >= draft.endTime - 0.1) {
          vid.currentTime = draft.startTime;
        }
        void vid.play();
        setIsPlaying(true);
      } else {
        vid.pause();
        setIsPlaying(false);
      }
    } else {
      if (!isPlaying && playhead >= draft.endTime - 0.1) {
        setPlayhead(draft.startTime);
      }
      setIsPlaying((p) => !p);
    }
  };

  const handleScrub = (nextTime: number) => {
    setPlayhead(nextTime);
    if (videoRef.current && project.mediaId) {
      videoRef.current.currentTime = nextTime;
    }
  };

  const handleRetranslate = async () => {
    if (!draft) return;
    const lang = TARGET_LANGUAGES.find((l) => l.code === retranslateCode);
    if (!lang || lang.code === 'original') return;
    setRetranslating(true);
    try {
      const res = await fetch('/api/clips/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: draft.title,
          hookLine: draft.hookLine,
          description: draft.description,
          hashtags: draft.hashtags,
          cues: draft.cues,
          targetLanguageCode: lang.code,
          targetLanguageName: lang.name,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Translation failed.');
      patchDraft({
        title: data.title || draft.title,
        hookLine: data.hookLine || draft.hookLine,
        description: data.description || draft.description,
        hashtags: Array.isArray(data.hashtags) ? data.hashtags : draft.hashtags,
        cues: Array.isArray(data.cues) ? data.cues : draft.cues,
        translatedLanguageCode: lang.code,
        translatedLanguageName: lang.name,
        captionMode: 'translated',
      });
      onToast(`Translated captions to ${lang.name}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Translation failed.', 'error');
    } finally {
      setRetranslating(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 1500);
    } catch {
      onToast('Clipboard permission denied.', 'error');
    }
  };

  const handleSavePresetClick = async () => {
    const name = newPresetName.trim();
    if (!name) return;
    setSavingPreset(true);
    try {
      const id = await onSavePreset(name, activeStyle);
      patchDraft({ presetId: id });
      setNewPresetName('');
      onToast(`Saved preset "${name}".`, 'success');
    } catch {
      onToast('Could not save preset.', 'error');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleAttach = async (file: File) => {
    setAttaching(true);
    try {
      await onAttachVideo(file);
    } finally {
      setAttaching(false);
    }
  };

  if (!draft) {
    return (
      <div className="p-8">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-sm text-[#949DB0] hover:text-[#F3F4F6] mb-6 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Projects
        </button>
        <div className="bg-[#14171E] border border-[#232833] rounded-xl p-10 text-center">
          <p className="text-sm text-[#949DB0]">No clips exist in this project yet.</p>
        </div>
      </div>
    );
  }

  const cueDisplay = activeCue ? getCueDisplayText(activeCue, draft.captionMode) : null;
  const videoSrc = project.mediaId ? `/api/media/${project.mediaId}` : '';
  const fallbackImg = project.thumbnailUrl || STUDIO_IMAGES.podcastPreview;

  // CSS preview mirroring 1080x1920 framing math
  const panPercent = ((draft.panX + 1) / 2) * 100;
  const mediaObjectPosition = draft.framingMode === 'pan' ? `${panPercent}% 50%` : '50% 50%';
  const captionPositionClass =
    activeStyle.position === 'upper'
      ? 'top-[12%]'
      : activeStyle.position === 'center'
        ? 'top-1/2 -translate-y-1/2'
        : 'bottom-[14%]';

  const scaledFontPx = Math.max(12, Math.min(26, Math.round(activeStyle.fontSize * 0.28)));
  const scaledDualPx = Math.max(10, Math.round(scaledFontPx * 0.75));
  const useBox = activeStyle.boxOpacity > 0.05;

  const canRenderDirect = Boolean(project.mediaId);

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Studio Sub-Header */}
      <div className="shrink-0 px-4 sm:px-6 py-3 border-b border-[#232833] bg-[#14171E]/60 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="p-1.5 text-[#949DB0] hover:text-[#F3F4F6] hover:bg-[#1A1E27] rounded-lg transition-colors shrink-0 cursor-pointer"
            aria-label="Back to projects"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h2 className="font-display text-sm sm:text-base font-semibold text-[#F3F4F6] truncate">
              {project.title}
            </h2>
            <p className="text-xs text-[#949DB0] truncate">
              {project.sourceLanguageName} → {project.targetLanguageName} ·{' '}
              <span className="font-mono tabular-nums">{formatTimecode(project.durationSec)}</span> ·{' '}
              {clips.length} clips
              {saveState === 'saving' && ' · Saving...'}
              {saveState === 'saved' && ' · Saved'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <input
            ref={attachInputRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleAttach(file);
            }}
          />
          {!canRenderDirect && (
            <button
              type="button"
              onClick={() => attachInputRef.current?.click()}
              disabled={attaching}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#F3F4F6] bg-[#1A1E27] hover:bg-[#232833] border border-[#2F3645] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {attaching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{attaching ? 'Uploading...' : 'Attach Video'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void onExportScript()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#949DB0] hover:text-[#F3F4F6] border border-[#232833] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>Batch Script</span>
          </button>
          <button
            type="button"
            onClick={() => (canRenderDirect ? void onRenderAll() : void onExportScript())}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#E04F3E] hover:bg-[#C84031] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Film className="w-3.5 h-3.5" />
            <span>{canRenderDirect ? 'Render All' : 'Export yt-dlp Kit'}</span>
          </button>
        </div>
      </div>

      {/* 3-Column Studio Body */}
      <div className="flex-1 min-h-0 grid lg:grid-cols-[270px_minmax(0,1fr)_350px] overflow-y-auto lg:overflow-hidden">
        {/* Column 1: Clip Candidate List */}
        <aside className="border-b lg:border-b-0 lg:border-r border-[#232833] bg-[#0C0E12] overflow-y-auto">
          <div className="px-4 py-3 border-b border-[#232833] flex items-center justify-between">
            <span className="text-xs font-medium text-[#949DB0]">Detected Moments</span>
            <span className="text-xs font-mono tabular-nums text-[#6B7487]">{clips.length}</span>
          </div>
          <div className="divide-y divide-[#232833]/70">
            {clips.map((clip, idx) => {
              const active = clip.id === draft.id;
              const job = renderJobs.find((j) => j.clipId === clip.id && j.projectId === project.id);
              const statusLabel =
                job?.status === 'completed' || clip.renderStatus === 'completed'
                  ? 'MP4 ready'
                  : job?.status === 'rendering' || clip.renderStatus === 'rendering'
                    ? `Rendering ${job?.progress ?? 0}%`
                    : job?.status === 'queued' || clip.renderStatus === 'queued'
                      ? 'Queued'
                      : job?.status === 'failed' || clip.renderStatus === 'failed'
                        ? 'Render failed'
                        : '';
              return (
                <button
                  key={clip.id}
                  type="button"
                  onClick={() => selectClip(clip)}
                  className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                    active ? 'bg-[#14171E]' : 'hover:bg-[#14171E]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#6B7487] mb-1">
                    <span>
                      {String(idx + 1).padStart(2, '0')} · {formatTimecode(clip.startTime)}–{formatTimecode(clip.endTime)}
                    </span>
                    <span className={active ? 'text-[#E04F3E]' : ''}>{Math.round(clip.duration)}s</span>
                  </div>
                  <p className={`text-sm font-medium leading-snug line-clamp-2 ${active ? 'text-[#F3F4F6]' : 'text-[#CBD1DC]'}`}>
                    {clip.title}
                  </p>
                  <p className="text-[11px] text-[#6B7487] mt-1">
                    {clip.hookCategory}
                    {statusLabel && (
                      <>
                        {' · '}
                        <span
                          className={
                            statusLabel === 'MP4 ready'
                              ? 'text-[#22C55E]'
                              : statusLabel === 'Render failed'
                                ? 'text-[#EF4444]'
                                : 'text-[#F59E0B]'
                          }
                        >
                          {statusLabel}
                        </span>
                      </>
                    )}
                  </p>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Column 2: 9:16 Vertical Monitor */}
        <section className="bg-[#0C0E12] flex flex-col items-center justify-between p-4 sm:p-6 min-h-[540px] lg:min-h-0 overflow-y-auto">
          <div className="w-full max-w-[300px] my-auto">
            {/* Monitor Container */}
            <div className="relative w-full aspect-[9/16] rounded-xl overflow-hidden bg-black border border-[#232833] shadow-2xl">
              {project.mediaId ? (
                <>
                  {draft.framingMode === 'blur_bg' && (
                    <video
                      src={videoSrc}
                      muted
                      playsInline
                      className="absolute inset-0 w-full h-full object-cover blur-xl scale-110 opacity-70 pointer-events-none"
                    />
                  )}
                  <video
                    ref={videoRef}
                    src={videoSrc}
                    muted={isMuted}
                    playsInline
                    onLoadedMetadata={() => {
                      if (videoRef.current) videoRef.current.currentTime = draft.startTime;
                    }}
                    onTimeUpdate={() => {
                      const vid = videoRef.current;
                      if (!vid) return;
                      const t = vid.currentTime;
                      if (t >= draft.endTime) {
                        if (loopClip) {
                          vid.currentTime = draft.startTime;
                          setPlayhead(draft.startTime);
                        } else {
                          vid.pause();
                          setIsPlaying(false);
                          setPlayhead(draft.endTime);
                        }
                      } else {
                        setPlayhead(t);
                      }
                    }}
                    className={`w-full h-full ${
                      draft.framingMode === 'blur_bg' ? 'object-contain relative z-[1]' : 'object-cover'
                    }`}
                    style={{ objectPosition: mediaObjectPosition }}
                  />
                </>
              ) : (
                <>
                  {draft.framingMode === 'blur_bg' && (
                    <img
                      src={fallbackImg}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover blur-xl scale-110 opacity-65"
                    />
                  )}
                  <img
                    src={fallbackImg}
                    alt={draft.title}
                    referrerPolicy="no-referrer"
                    className={`w-full h-full ${
                      draft.framingMode === 'blur_bg' ? 'object-contain relative z-[1]' : 'object-cover'
                    }`}
                    style={{ objectPosition: mediaObjectPosition }}
                  />
                  <div className="absolute top-3 left-3 z-[2] px-2 py-0.5 bg-black/65 rounded text-[10px] font-mono text-white/80">
                    Storyboard Preview
                  </div>
                </>
              )}

              {/* Burned-In Caption Preview Overlay */}
              {cueDisplay && cueDisplay.primary && (
                <div
                  className={`pointer-events-none absolute left-4 right-4 z-[3] flex flex-col items-center text-center ${captionPositionClass}`}
                >
                  <div
                    className="px-2.5 py-1 rounded max-w-full leading-tight break-words"
                    style={{
                      fontFamily: activeStyle.fontFamily,
                      fontSize: `${scaledFontPx}px`,
                      fontWeight: activeStyle.bold ? 800 : 500,
                      textTransform: activeStyle.uppercase ? 'uppercase' : 'none',
                      color: activeStyle.textColor,
                      backgroundColor: useBox
                        ? `rgba(12, 14, 18, ${activeStyle.boxOpacity})`
                        : 'transparent',
                      textShadow: !useBox
                        ? `0 2px 6px rgba(0,0,0,0.85), 1px 1px 0 ${activeStyle.outlineColor}, -1px -1px 0 ${activeStyle.outlineColor}`
                        : 'none',
                    }}
                  >
                    {cueDisplay.primary}
                  </div>
                  {cueDisplay.secondary && draft.captionMode === 'dual' && (
                    <div
                      className="mt-1 px-2 py-0.5 rounded max-w-full leading-snug break-words"
                      style={{
                        fontFamily: activeStyle.fontFamily,
                        fontSize: `${scaledDualPx}px`,
                        color: activeStyle.highlightColor,
                        backgroundColor: useBox
                          ? `rgba(12, 14, 18, ${Math.min(0.85, activeStyle.boxOpacity + 0.15)})`
                          : 'rgba(0,0,0,0.55)',
                      }}
                    >
                      {cueDisplay.secondary}
                    </div>
                  )}
                </div>
              )}

              {/* Frame guide footer */}
              <div className="pointer-events-none absolute bottom-2 left-3 right-3 z-[2] flex items-center justify-between text-[10px] font-mono tabular-nums text-white/60">
                <span>1080×1920</span>
                <span>{formatTimecodePrecise(Math.max(0, playhead - draft.startTime))}</span>
              </div>
            </div>

            {/* Transport Controls */}
            <div className="mt-4 space-y-2.5">
              <input
                type="range"
                min={draft.startTime}
                max={Math.max(draft.startTime + 0.5, draft.endTime)}
                step={0.1}
                value={Math.min(draft.endTime, Math.max(draft.startTime, playhead))}
                onChange={(e) => handleScrub(Number(e.target.value))}
                className="studio-slider w-full"
                aria-label="Clip playhead"
              />
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#1A1E27] hover:bg-[#232833] text-[#F3F4F6] border border-[#232833] cursor-pointer"
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                  >
                    {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoopClip((l) => !l)}
                    className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border cursor-pointer transition-colors ${
                      loopClip
                        ? 'bg-[#E04F3E]/15 border-[#E04F3E]/50 text-[#E04F3E]'
                        : 'bg-[#1A1E27] border-[#232833] text-[#949DB0]'
                    }`}
                    aria-label="Toggle loop"
                    title="Loop clip"
                  >
                    <Repeat className="w-3.5 h-3.5" />
                  </button>
                  {project.mediaId && (
                    <button
                      type="button"
                      onClick={() => setIsMuted((m) => !m)}
                      className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#1A1E27] hover:bg-[#232833] text-[#949DB0] border border-[#232833] cursor-pointer"
                      aria-label={isMuted ? 'Unmute' : 'Mute'}
                    >
                      {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
                <span className="text-xs font-mono tabular-nums text-[#949DB0]">
                  {formatTimecodePrecise(playhead)} / {formatTimecodePrecise(draft.endTime)}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Column 3: Inspector */}
        <aside className="border-t lg:border-t-0 lg:border-l border-[#232833] bg-[#14171E] flex flex-col min-h-0">
          {/* Segmented Inspector Tabs */}
          <div className="shrink-0 grid grid-cols-4 border-b border-[#232833]">
            {(
              [
                { id: 'frame', label: 'Frame' },
                { id: 'captions', label: 'Captions' },
                { id: 'style', label: 'Style' },
                { id: 'publish', label: 'Publish' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`py-3 text-xs font-medium transition-colors border-b-2 cursor-pointer whitespace-nowrap ${
                  tab === t.id
                    ? 'border-[#E04F3E] text-[#F3F4F6]'
                    : 'border-transparent text-[#949DB0] hover:text-[#F3F4F6]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Inspector Scroll Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {tab === 'frame' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-[#949DB0] mb-1.5">Clip title</label>
                  <input
                    type="text"
                    value={draft.title}
                    onChange={(e) => patchDraft({ title: e.target.value })}
                    className="w-full bg-[#0C0E12] border border-[#232833] focus:border-[#E04F3E] rounded-lg px-3 py-2 text-sm text-[#F3F4F6] outline-none"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-medium text-[#949DB0]">Trim range</span>
                    <span className="font-mono tabular-nums text-[#F3F4F6]">
                      {Math.round(draft.duration)}s clip
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-[#6B7487] mb-1">Start (sec)</label>
                      <input
                        type="number"
                        min={0}
                        max={Math.max(0, draft.endTime - 1)}
                        step={0.5}
                        value={draft.startTime}
                        onChange={(e) => {
                          const s = Math.max(0, Math.min(draft.endTime - 1, Number(e.target.value) || 0));
                          patchDraft({ startTime: s, duration: Number((draft.endTime - s).toFixed(2)) });
                          handleScrub(s);
                        }}
                        className="w-full bg-[#0C0E12] border border-[#232833] rounded-lg px-3 py-1.5 text-sm font-mono tabular-nums text-[#F3F4F6] outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#6B7487] mb-1">End (sec)</label>
                      <input
                        type="number"
                        min={draft.startTime + 1}
                        max={Math.max(project.durationSec || 3600, draft.startTime + 1)}
                        step={0.5}
                        value={draft.endTime}
                        onChange={(e) => {
                          const en = Math.max(
                            draft.startTime + 1,
                            Math.min(project.durationSec || 3600, Number(e.target.value) || draft.startTime + 1),
                          );
                          patchDraft({ endTime: en, duration: Number((en - draft.startTime).toFixed(2)) });
                        }}
                        className="w-full bg-[#0C0E12] border border-[#232833] rounded-lg px-3 py-1.5 text-sm font-mono tabular-nums text-[#F3F4F6] outline-none"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#949DB0] mb-2">9:16 Framing mode</label>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-[#0C0E12] border border-[#232833] rounded-lg">
                    {(
                      [
                        { id: 'center', label: 'Center' },
                        { id: 'blur_bg', label: 'Blur Fit' },
                        { id: 'pan', label: 'Manual Pan' },
                      ] as Array<{ id: FramingMode; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => patchDraft({ framingMode: m.id })}
                        className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          draft.framingMode === m.id
                            ? 'bg-[#1A1E27] text-[#F3F4F6]'
                            : 'text-[#949DB0] hover:text-[#F3F4F6]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {draft.framingMode === 'pan' && (
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-[#949DB0]">Horizontal crop anchor</span>
                      <span className="font-mono tabular-nums text-[#F3F4F6]">{draft.panX.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={-1}
                      max={1}
                      step={0.05}
                      value={draft.panX}
                      onChange={(e) => patchDraft({ panX: Number(e.target.value) })}
                      className="studio-slider w-full"
                    />
                  </div>
                )}

                <div className="pt-4 border-t border-[#232833] space-y-2">
                  <p className="text-xs font-medium text-[#949DB0]">Opening hook</p>
                  <p className="text-sm text-[#F3F4F6] leading-relaxed">{draft.hookLine || '—'}</p>
                  {draft.rationale && (
                    <p className="text-xs text-[#6B7487] leading-relaxed">{draft.rationale}</p>
                  )}
                </div>

                <div className="pt-3 border-t border-[#232833]">
                  <button
                    type="button"
                    onClick={() => void onDeleteClip(draft.id)}
                    className="inline-flex items-center gap-1.5 text-xs text-[#949DB0] hover:text-[#EF4444] transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete clip from project
                  </button>
                </div>
              </>
            )}

            {tab === 'captions' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-[#949DB0] mb-2">Burn-in caption track</label>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-[#0C0E12] border border-[#232833] rounded-lg">
                    {(
                      [
                        { id: 'translated', label: 'Translated' },
                        { id: 'original', label: 'Original' },
                        { id: 'dual', label: 'Dual' },
                      ] as Array<{ id: CaptionMode; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => patchDraft({ captionMode: m.id })}
                        className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          draft.captionMode === m.id
                            ? 'bg-[#1A1E27] text-[#F3F4F6]'
                            : 'text-[#949DB0] hover:text-[#F3F4F6]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Re-translate action */}
                <div className="p-3 bg-[#0C0E12] border border-[#232833] rounded-lg space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-[#F3F4F6]">
                    <Languages className="w-3.5 h-3.5 text-[#E04F3E]" />
                    <span>Re-translate clip captions</span>
                  </div>
                  <div className="flex gap-2">
                    <select
                      value={retranslateCode}
                      onChange={(e) => setRetranslateCode(e.target.value)}
                      className="flex-1 bg-[#14171E] border border-[#232833] rounded-lg px-2.5 py-1.5 text-xs text-[#F3F4F6] outline-none"
                    >
                      {TARGET_LANGUAGES.filter((l) => l.code !== 'original').map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleRetranslate()}
                      disabled={retranslating}
                      className="px-3 py-1.5 text-xs font-medium bg-[#E04F3E] hover:bg-[#C84031] disabled:opacity-60 text-white rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      {retranslating ? 'Translating...' : 'Translate'}
                    </button>
                  </div>
                </div>

                {/* Cue export buttons */}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        buildSrtContent(draft.cues, draft.startTime, draft.captionMode),
                        `${draft.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'clip'}.srt`,
                        'application/x-subrip',
                      )
                    }
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 text-xs text-[#CBD1DC] border border-[#232833] hover:bg-[#1A1E27] rounded-lg cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Export .SRT
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerFileDownload(
                        buildAssContent(draft.cues, draft.startTime, draft.endTime, draft.captionMode, activeStyle),
                        `${draft.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'clip'}.ass`,
                        'text/plain',
                      )
                    }
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 text-xs text-[#CBD1DC] border border-[#232833] hover:bg-[#1A1E27] rounded-lg cursor-pointer"
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    Export .ASS
                  </button>
                </div>

                {/* Editable Cues List */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#949DB0]">
                      Subtitle cues ({draft.cues.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const lastEnd = draft.cues[draft.cues.length - 1]?.end ?? draft.startTime;
                        const newCue: CaptionCue = {
                          start: Math.min(draft.endTime - 1, lastEnd),
                          end: Math.min(draft.endTime, lastEnd + 2),
                          originalText: '',
                          translatedText: '',
                        };
                        patchDraft({ cues: [...draft.cues, newCue] });
                      }}
                      className="inline-flex items-center gap-1 text-xs text-[#E04F3E] hover:text-[#F3F4F6] cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add cue
                    </button>
                  </div>

                  {draft.cues.map((cue, idx) => (
                    <div
                      key={idx}
                      className="p-2.5 bg-[#0C0E12] border border-[#232833] rounded-lg space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#6B7487]">
                        <button
                          type="button"
                          onClick={() => handleScrub(cue.start)}
                          className="hover:text-[#E04F3E] cursor-pointer"
                        >
                          {formatTimecodePrecise(cue.start)} → {formatTimecodePrecise(cue.end)}
                        </button>
                        <button
                          type="button"
                          onClick={() => patchDraft({ cues: draft.cues.filter((_, i) => i !== idx) })}
                          className="hover:text-[#EF4444] cursor-pointer"
                          aria-label="Remove cue"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <input
                        type="text"
                        value={cue.translatedText}
                        onChange={(e) => {
                          const next = [...draft.cues];
                          next[idx] = { ...cue, translatedText: e.target.value };
                          patchDraft({ cues: next });
                        }}
                        placeholder="Translated caption"
                        className="w-full bg-[#14171E] border border-[#232833] focus:border-[#E04F3E] rounded px-2 py-1 text-xs text-[#F3F4F6] outline-none"
                      />
                      <input
                        type="text"
                        value={cue.originalText}
                        onChange={(e) => {
                          const next = [...draft.cues];
                          next[idx] = { ...cue, originalText: e.target.value };
                          patchDraft({ cues: next });
                        }}
                        placeholder="Original caption"
                        className="w-full bg-transparent border border-[#232833]/60 focus:border-[#2F3645] rounded px-2 py-1 text-[11px] text-[#949DB0] outline-none"
                      />
                    </div>
                  ))}
                </div>
              </>
            )}

            {tab === 'style' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-[#949DB0] mb-1.5">Apply preset</label>
                  <select
                    value={draft.presetId ?? ''}
                    onChange={(e) => {
                      const p = presets.find((item) => item.id === e.target.value);
                      if (p) {
                        const { fontFamily, fontSize, bold, uppercase, textColor, highlightColor, outlineColor, outlineWidth, boxOpacity, position, maxWordsPerLine } = p;
                        patchDraft({
                          presetId: p.id,
                          styleSnapshot: {
                            fontFamily,
                            fontSize,
                            bold,
                            uppercase,
                            textColor,
                            highlightColor,
                            outlineColor,
                            outlineWidth,
                            boxOpacity,
                            position,
                            maxWordsPerLine,
                          },
                        });
                      }
                    }}
                    className="w-full bg-[#0C0E12] border border-[#232833] rounded-lg px-3 py-2 text-sm text-[#F3F4F6] outline-none"
                  >
                    <option value="">Custom style</option>
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#949DB0] mb-1.5">Font family</label>
                  <select
                    value={activeStyle.fontFamily}
                    onChange={(e) =>
                      patchDraft({ styleSnapshot: { ...activeStyle, fontFamily: e.target.value } })
                    }
                    className="w-full bg-[#0C0E12] border border-[#232833] rounded-lg px-3 py-2 text-sm text-[#F3F4F6] outline-none"
                  >
                    {FONT_OPTIONS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[#949DB0] mb-1">Font size ({activeStyle.fontSize}px)</label>
                    <input
                      type="range"
                      min={28}
                      max={88}
                      value={activeStyle.fontSize}
                      onChange={(e) =>
                        patchDraft({ styleSnapshot: { ...activeStyle, fontSize: Number(e.target.value) } })
                      }
                      className="studio-slider w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#949DB0] mb-1">
                      Words/line ({activeStyle.maxWordsPerLine})
                    </label>
                    <input
                      type="range"
                      min={2}
                      max={10}
                      value={activeStyle.maxWordsPerLine}
                      onChange={(e) =>
                        patchDraft({
                          styleSnapshot: { ...activeStyle, maxWordsPerLine: Number(e.target.value) },
                        })
                      }
                      className="studio-slider w-full"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => patchDraft({ styleSnapshot: { ...activeStyle, bold: !activeStyle.bold } })}
                    className={`py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                      activeStyle.bold
                        ? 'bg-[#1A1E27] border-[#E04F3E] text-[#F3F4F6]'
                        : 'bg-[#0C0E12] border-[#232833] text-[#949DB0]'
                    }`}
                  >
                    Bold: {activeStyle.bold ? 'On' : 'Off'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchDraft({ styleSnapshot: { ...activeStyle, uppercase: !activeStyle.uppercase } })
                    }
                    className={`py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                      activeStyle.uppercase
                        ? 'bg-[#1A1E27] border-[#E04F3E] text-[#F3F4F6]'
                        : 'bg-[#0C0E12] border-[#232833] text-[#949DB0]'
                    }`}
                  >
                    Uppercase: {activeStyle.uppercase ? 'On' : 'Off'}
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#949DB0] mb-2">Vertical safe zone</label>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-[#0C0E12] border border-[#232833] rounded-lg">
                    {(['upper', 'center', 'lower'] as const).map((pos) => (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => patchDraft({ styleSnapshot: { ...activeStyle, position: pos } })}
                        className={`py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer ${
                          activeStyle.position === pos
                            ? 'bg-[#1A1E27] text-[#F3F4F6]'
                            : 'text-[#949DB0] hover:text-[#F3F4F6]'
                        }`}
                      >
                        {pos}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <label className="block text-[11px] text-[#949DB0]">
                    Text
                    <input
                      type="color"
                      value={activeStyle.textColor}
                      onChange={(e) =>
                        patchDraft({ styleSnapshot: { ...activeStyle, textColor: e.target.value } })
                      }
                      className="mt-1 w-full h-8 rounded bg-[#0C0E12] border border-[#232833] cursor-pointer"
                    />
                  </label>
                  <label className="block text-[11px] text-[#949DB0]">
                    Dual line
                    <input
                      type="color"
                      value={activeStyle.highlightColor}
                      onChange={(e) =>
                        patchDraft({ styleSnapshot: { ...activeStyle, highlightColor: e.target.value } })
                      }
                      className="mt-1 w-full h-8 rounded bg-[#0C0E12] border border-[#232833] cursor-pointer"
                    />
                  </label>
                  <label className="block text-[11px] text-[#949DB0]">
                    Outline
                    <input
                      type="color"
                      value={activeStyle.outlineColor}
                      onChange={(e) =>
                        patchDraft({ styleSnapshot: { ...activeStyle, outlineColor: e.target.value } })
                      }
                      className="mt-1 w-full h-8 rounded bg-[#0C0E12] border border-[#232833] cursor-pointer"
                    />
                  </label>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs text-[#949DB0] mb-1">
                    <span>Caption box opacity</span>
                    <span className="font-mono tabular-nums">{Math.round(activeStyle.boxOpacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.95}
                    step={0.05}
                    value={activeStyle.boxOpacity}
                    onChange={(e) =>
                      patchDraft({ styleSnapshot: { ...activeStyle, boxOpacity: Number(e.target.value) } })
                    }
                    className="studio-slider w-full"
                  />
                </div>

                <div className="pt-4 border-t border-[#232833] space-y-2.5">
                  <button
                    type="button"
                    onClick={() => void onApplyStyleAll(activeStyle, draft.presetId)}
                    className="w-full py-2 text-xs font-medium text-[#F3F4F6] bg-[#1A1E27] hover:bg-[#232833] border border-[#2F3645] rounded-lg cursor-pointer"
                  >
                    Apply style to all clips in project
                  </button>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newPresetName}
                      onChange={(e) => setNewPresetName(e.target.value)}
                      placeholder="New preset name..."
                      className="flex-1 bg-[#0C0E12] border border-[#232833] rounded-lg px-2.5 py-1.5 text-xs text-[#F3F4F6] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSavePresetClick()}
                      disabled={!newPresetName.trim() || savingPreset}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#E04F3E] hover:bg-[#C84031] disabled:opacity-50 text-white rounded-lg cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save
                    </button>
                  </div>
                </div>
              </>
            )}

            {tab === 'publish' && (
              <>
                <div className="space-y-3">
                  <div>
                    <div className="flex items-center justify-between text-xs text-[#949DB0] mb-1">
                      <span>Shorts title</span>
                      <button
                        type="button"
                        onClick={() => void handleCopy('title', draft.title)}
                        className="inline-flex items-center gap-1 hover:text-[#F3F4F6] cursor-pointer"
                      >
                        {copiedField === 'title' ? <Check className="w-3 h-3 text-[#22C55E]" /> : <Copy className="w-3 h-3" />}
                        Copy
                      </button>
                    </div>
                    <p className="p-2.5 bg-[#0C0E12] border border-[#232833] rounded-lg text-sm text-[#F3F4F6]">
                      {draft.title}
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs text-[#949DB0] mb-1">
                      <span>Description & hashtags</span>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy('desc', `${draft.description}\n\n${draft.hashtags.join(' ')}`)
                        }
                        className="inline-flex items-center gap-1 hover:text-[#F3F4F6] cursor-pointer"
                      >
                        {copiedField === 'desc' ? <Check className="w-3 h-3 text-[#22C55E]" /> : <Copy className="w-3 h-3" />}
                        Copy
                      </button>
                    </div>
                    <textarea
                      value={draft.description}
                      onChange={(e) => patchDraft({ description: e.target.value })}
                      rows={4}
                      className="w-full bg-[#0C0E12] border border-[#232833] rounded-lg p-2.5 text-xs text-[#F3F4F6] outline-none resize-y"
                    />
                    <p className="mt-2 text-xs font-mono text-[#949DB0] break-words">
                      {draft.hashtags.join(' ')}
                    </p>
                  </div>
                </div>

                <div className="pt-4 border-t border-[#232833] space-y-2.5">
                  {canRenderDirect ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void onRenderClip(draft)}
                        disabled={latestClipJob?.status === 'rendering'}
                        className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-semibold text-white bg-[#E04F3E] hover:bg-[#C84031] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                      >
                        {latestClipJob?.status === 'rendering' ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Rendering MP4... {latestClipJob.progress}%</span>
                          </>
                        ) : (
                          <>
                            <Film className="w-4 h-4" />
                            <span>Render 9:16 MP4</span>
                          </>
                        )}
                      </button>

                      {latestClipJob?.status === 'completed' && latestClipJob.serverJobId && (
                        <a
                          href={`/api/render/${latestClipJob.serverJobId}/file`}
                          download={latestClipJob.outputFilename || 'clip-9x16.mp4'}
                          className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-medium text-[#22C55E] bg-[#22C55E]/10 hover:bg-[#22C55E]/15 border border-[#22C55E]/30 rounded-lg transition-colors"
                        >
                          <Download className="w-4 h-4" />
                          <span>Download MP4</span>
                        </a>
                      )}
                      {latestClipJob?.status === 'failed' && (
                        <p className="text-xs text-[#FCA5A5] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg p-2.5">
                          {latestClipJob.errorMessage || 'FFmpeg render failed.'}
                        </p>
                      )}
                    </>
                  ) : (
                    <div className="space-y-2.5">
                      <p className="text-xs text-[#949DB0] leading-relaxed">
                        Attach the local source video file to render MP4 clips inside ClipForge, or export the ready-to-run <span className="font-mono text-[#F3F4F6]">yt-dlp + ffmpeg</span> script with embedded captions.
                      </p>
                      <button
                        type="button"
                        onClick={() => attachInputRef.current?.click()}
                        className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-semibold text-white bg-[#E04F3E] hover:bg-[#C84031] rounded-lg cursor-pointer"
                      >
                        <Upload className="w-4 h-4" />
                        Attach Video to Render MP4
                      </button>
                      <button
                        type="button"
                        onClick={() => void onExportScript()}
                        className="w-full inline-flex items-center justify-center gap-2 py-2 text-xs font-medium text-[#F3F4F6] bg-[#1A1E27] hover:bg-[#232833] border border-[#2F3645] rounded-lg cursor-pointer"
                      >
                        <FileCode2 className="w-3.5 h-3.5" />
                        Download yt-dlp + ffmpeg Script
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
