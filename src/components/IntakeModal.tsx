import { useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, FileVideo, Link2, Loader2, Upload, X } from 'lucide-react';
import { CLIP_LENGTH_OPTIONS, TARGET_LANGUAGES } from '../lib/constants';
import { formatTimecode } from '../lib/subtitles';
import type {
  AnalyzeResponse,
  CaptionPreset,
  SourceType,
  UploadResponse,
  YouTubeInspectResponse,
} from '../types';

interface IntakeModalProps {
  presets: CaptionPreset[];
  onClose: () => void;
  onComplete: (payload: {
    sourceType: SourceType;
    title: string;
    sourceRef: string;
    channelName?: string;
    thumbnailUrl?: string;
    durationSec: number;
    width: number;
    height: number;
    mediaId?: string;
    presetId: string;
    analysis: AnalyzeResponse;
  }) => Promise<void>;
}

export function IntakeModal({ presets, onClose, onComplete }: IntakeModalProps) {
  const [sourceType, setSourceType] = useState<SourceType>('upload');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [ytInfo, setYtInfo] = useState<YouTubeInspectResponse | null>(null);
  const [pastedTranscript, setPastedTranscript] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadInfo, setUploadInfo] = useState<UploadResponse | null>(null);
  const [projectTitle, setProjectTitle] = useState('');

  const [targetLanguageCode, setTargetLanguageCode] = useState('en');
  const [lengthOptionId, setLengthOptionId] = useState<string>('standard');
  const [maxClips, setMaxClips] = useState(5);
  const [presetId, setPresetId] = useState<string>(presets[0]?.id ?? 'builtin-broadcast');

  const [analyzing, setAnalyzing] = useState(false);
  const [stageText, setStageText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const selectedLang =
    TARGET_LANGUAGES.find((l) => l.code === targetLanguageCode) ?? TARGET_LANGUAGES[1];
  const selectedLen =
    CLIP_LENGTH_OPTIONS.find((o) => o.id === lengthOptionId) ?? CLIP_LENGTH_OPTIONS[1];

  const handleInspectYouTube = async () => {
    setError(null);
    setYtInfo(null);
    if (!youtubeUrl.trim()) {
      setError('Paste a YouTube video or Shorts URL.');
      return;
    }
    setInspecting(true);
    try {
      const res = await fetch('/api/youtube/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: youtubeUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not fetch YouTube video details.');
      const info = data as YouTubeInspectResponse;
      setYtInfo(info);
      setProjectTitle(info.title);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect YouTube link.');
    } finally {
      setInspecting(false);
    }
  };

  const handleFileUpload = (file: File) => {
    setError(null);
    if (file.size > 250 * 1024 * 1024) {
      setError('File exceeds 250 MB upload limit.');
      return;
    }
    setUploading(true);
    setUploadProgress(5);
    const formData = new FormData();
    formData.append('video', file);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        setUploadProgress(Math.min(95, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      setUploading(false);
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status >= 200 && xhr.status < 300) {
          const info = data as UploadResponse;
          setUploadInfo(info);
          setUploadProgress(100);
          setProjectTitle((prev) => prev || info.originalName.replace(/\.[^.]+$/, ''));
        } else {
          setError(data.error || 'Video upload failed.');
        }
      } catch {
        setError('Unexpected response from upload server.');
      }
    };
    xhr.onerror = () => {
      setUploading(false);
      setError('Network error while uploading video.');
    };
    xhr.send(formData);
  };

  const canSubmit = (() => {
    if (analyzing || uploading || inspecting) return false;
    if (sourceType === 'upload') return Boolean(uploadInfo?.mediaId);
    if (!ytInfo) return false;
    return ytInfo.transcriptAvailable || pastedTranscript.trim().length > 20;
  })();

  const handleAnalyze = async () => {
    setError(null);
    setAnalyzing(true);
    setStageText(
      sourceType === 'upload' && !pastedTranscript.trim()
        ? 'Extracting audio & transcribing speech...'
        : 'Detecting language & identifying viral moments...',
    );

    try {
      const body = {
        mediaId: sourceType === 'upload' ? uploadInfo?.mediaId : undefined,
        title: projectTitle.trim() || ytInfo?.title || uploadInfo?.originalName || 'Untitled Video',
        targetLanguageCode: selectedLang.code,
        targetLanguageName: selectedLang.name,
        minClipSec: selectedLen.minSec,
        maxClipSec: selectedLen.maxSec,
        maxClips,
        pastedTranscript: pastedTranscript.trim() || undefined,
        youtubeCues: sourceType === 'youtube' && !pastedTranscript.trim() ? ytInfo?.cues : undefined,
        durationSec: sourceType === 'upload' ? uploadInfo?.durationSec : ytInfo?.durationSec,
      };

      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Automated analysis failed.');

      const analysis = data as AnalyzeResponse;
      setStageText('Saving project and clips to cloud...');
      await onComplete({
        sourceType,
        title: projectTitle.trim() || ytInfo?.title || uploadInfo?.originalName || 'Untitled Video',
        sourceRef: sourceType === 'youtube' ? ytInfo!.url : uploadInfo!.originalName,
        channelName: ytInfo?.channelName,
        thumbnailUrl: sourceType === 'youtube' ? ytInfo?.thumbnailUrl : uploadInfo?.thumbnailDataUrl,
        durationSec:
          sourceType === 'upload'
            ? uploadInfo!.durationSec
            : ytInfo?.durationSec ||
              analysis.clips[analysis.clips.length - 1]?.endTime ||
              60,
        width: sourceType === 'upload' ? uploadInfo!.width : 1920,
        height: sourceType === 'upload' ? uploadInfo!.height : 1080,
        mediaId: sourceType === 'upload' ? uploadInfo?.mediaId : undefined,
        presetId,
        analysis,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process video.');
      setAnalyzing(false);
      setStageText('');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
      <div className="w-full max-w-2xl bg-[#14171E] border border-[#232833] rounded-xl shadow-2xl my-auto">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#232833] flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#F3F4F6]">New Clipping Project</h2>
            <p className="text-xs text-[#949DB0] mt-0.5">
              Auto-detect spoken language, extract vertical moments, and burn translated captions.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={analyzing}
            className="p-2 text-[#949DB0] hover:text-[#F3F4F6] hover:bg-[#1A1E27] rounded-lg transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5">
          {/* Segmented Source Switch */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-[#0C0E12] border border-[#232833] rounded-lg">
            <button
              type="button"
              onClick={() => {
                setSourceType('upload');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-2 py-2 px-3 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                sourceType === 'upload'
                  ? 'bg-[#1A1E27] text-[#F3F4F6]'
                  : 'text-[#949DB0] hover:text-[#F3F4F6]'
              }`}
            >
              <FileVideo className="w-4 h-4" />
              <span>Upload Video</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceType('youtube');
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-2 py-2 px-3 text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                sourceType === 'youtube'
                  ? 'bg-[#1A1E27] text-[#F3F4F6]'
                  : 'text-[#949DB0] hover:text-[#F3F4F6]'
              }`}
            >
              <Link2 className="w-4 h-4" />
              <span>YouTube URL</span>
            </button>
          </div>

          {sourceType === 'upload' ? (
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileUpload(file);
                }}
              />
              {!uploadInfo ? (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const file = e.dataTransfer.files?.[0];
                    if (file) handleFileUpload(file);
                  }}
                  className="w-full border border-dashed border-[#2F3645] hover:border-[#E04F3E] bg-[#0C0E12] rounded-xl p-8 flex flex-col items-center justify-center text-center transition-colors cursor-pointer"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-7 h-7 text-[#E04F3E] animate-spin mb-3" />
                      <p className="text-sm font-medium text-[#F3F4F6]">Uploading video... {uploadProgress}%</p>
                      <div className="w-48 h-1.5 bg-[#232833] rounded-full overflow-hidden mt-3">
                        <div
                          className="h-full bg-[#E04F3E] transition-all duration-150"
                          style={{ width: `${uploadProgress}%` }}
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <Upload className="w-7 h-7 text-[#949DB0] mb-3" />
                      <p className="text-sm font-medium text-[#F3F4F6]">
                        Drop a video file or click to browse
                      </p>
                      <p className="text-xs text-[#6B7487] mt-1">
                        MP4, MOV, WebM, or MKV · up to 250 MB · full 9:16 MP4 rendering enabled
                      </p>
                    </>
                  )}
                </button>
              ) : (
                <div className="flex items-center gap-4 p-3.5 bg-[#0C0E12] border border-[#232833] rounded-xl">
                  {uploadInfo.thumbnailDataUrl ? (
                    <img
                      src={uploadInfo.thumbnailDataUrl}
                      alt={uploadInfo.originalName}
                      className="w-28 aspect-video object-cover rounded-lg border border-[#232833] shrink-0"
                    />
                  ) : (
                    <div className="w-28 aspect-video bg-[#1A1E27] rounded-lg flex items-center justify-center shrink-0">
                      <FileVideo className="w-5 h-5 text-[#949DB0]" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs text-[#22C55E] mb-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Uploaded & ready for MP4 rendering</span>
                    </div>
                    <p className="text-sm font-medium text-[#F3F4F6] truncate">{uploadInfo.originalName}</p>
                    <p className="text-xs font-mono tabular-nums text-[#949DB0] mt-0.5">
                      {formatTimecode(uploadInfo.durationSec)} · {uploadInfo.width}×{uploadInfo.height} ·{' '}
                      {(uploadInfo.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setUploadInfo(null);
                      setUploadProgress(0);
                    }}
                    className="px-3 py-1.5 text-xs text-[#949DB0] hover:text-[#F3F4F6] border border-[#232833] rounded-lg cursor-pointer"
                  >
                    Replace
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex gap-2">
                <input
                  type="url"
                  value={youtubeUrl}
                  onChange={(e) => setYoutubeUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleInspectYouTube();
                  }}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="flex-1 bg-[#0C0E12] border border-[#232833] focus:border-[#E04F3E] rounded-lg px-3.5 py-2.5 text-sm text-[#F3F4F6] placeholder-[#6B7487] outline-none"
                />
                <button
                  type="button"
                  onClick={handleInspectYouTube}
                  disabled={inspecting}
                  className="px-4 py-2.5 text-sm font-medium bg-[#1A1E27] hover:bg-[#232833] border border-[#2F3645] text-[#F3F4F6] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  {inspecting ? 'Fetching...' : 'Fetch Info'}
                </button>
              </div>

              {ytInfo && (
                <div className="space-y-3">
                  <div className="flex items-center gap-4 p-3.5 bg-[#0C0E12] border border-[#232833] rounded-xl">
                    <img
                      src={ytInfo.thumbnailUrl}
                      alt={ytInfo.title}
                      referrerPolicy="no-referrer"
                      className="w-28 aspect-video object-cover rounded-lg border border-[#232833] shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-[#F3F4F6] line-clamp-2">{ytInfo.title}</p>
                      <p className="text-xs text-[#949DB0] mt-1">
                        {ytInfo.channelName || 'YouTube'}
                        {ytInfo.durationSec > 0 ? ` · ${formatTimecode(ytInfo.durationSec)}` : ''}
                        {' · '}
                        {ytInfo.transcriptAvailable
                          ? `${ytInfo.cues.length} caption cues loaded`
                          : 'Captions unavailable automatically'}
                      </p>
                    </div>
                  </div>

                  {!ytInfo.transcriptAvailable && ytInfo.note && (
                    <div className="flex items-start gap-2.5 px-3.5 py-2.5 text-xs text-[#FCD34D] bg-[#F59E0B]/10 border border-[#F59E0B]/25 rounded-lg">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{ytInfo.note}</span>
                    </div>
                  )}

                  <p className="text-xs text-[#6B7487]">
                    URL projects generate full translated clips, previews, SRT/ASS subtitles, and a ready-to-run{' '}
                    <span className="font-mono text-[#949DB0]">yt-dlp + ffmpeg</span> script. Attach the local video anytime to render MP4s directly in ClipForge.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Optional/Fallback Transcript */}
          {(sourceType === 'youtube' && ytInfo) && (
            <div>
              <label className="block text-xs font-medium text-[#949DB0] mb-1.5">
                {ytInfo.transcriptAvailable
                  ? 'Override transcript or SRT captions (optional)'
                  : 'Paste transcript or SRT/VTT captions (required for this video)'}
              </label>
              <textarea
                value={pastedTranscript}
                onChange={(e) => setPastedTranscript(e.target.value)}
                rows={4}
                placeholder="Paste SRT, VTT, timestamped [01:24] lines, or plain transcript text in any language..."
                className="w-full bg-[#0C0E12] border border-[#232833] focus:border-[#E04F3E] rounded-lg px-3.5 py-2.5 text-xs font-mono text-[#F3F4F6] placeholder-[#6B7487] outline-none resize-y"
              />
            </div>
          )}

          {/* Project Title */}
          <div>
            <label className="block text-xs font-medium text-[#949DB0] mb-1.5">Project title</label>
            <input
              type="text"
              value={projectTitle}
              onChange={(e) => setProjectTitle(e.target.value)}
              placeholder="e.g. Founder Podcast Ep. 42"
              className="w-full bg-[#0C0E12] border border-[#232833] focus:border-[#E04F3E] rounded-lg px-3.5 py-2 text-sm text-[#F3F4F6] placeholder-[#6B7487] outline-none"
            />
          </div>

          {/* Pipeline Options Grid */}
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#949DB0] mb-1.5">
                Target caption language
              </label>
              <select
                value={targetLanguageCode}
                onChange={(e) => setTargetLanguageCode(e.target.value)}
                className="w-full bg-[#0C0E12] border border-[#232833] focus:border-[#E04F3E] rounded-lg px-3 py-2 text-sm text-[#F3F4F6] outline-none"
              >
                {TARGET_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#949DB0] mb-1.5">
                Caption style preset
              </label>
              <select
                value={presetId}
                onChange={(e) => setPresetId(e.target.value)}
                className="w-full bg-[#0C0E12] border border-[#232833] focus:border-[#E04F3E] rounded-lg px-3 py-2 text-sm text-[#F3F4F6] outline-none"
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#949DB0] mb-1.5">
                Preferred clip duration
              </label>
              <div className="grid grid-cols-3 gap-1 p-1 bg-[#0C0E12] border border-[#232833] rounded-lg">
                {CLIP_LENGTH_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLengthOptionId(opt.id)}
                    className={`py-1.5 text-xs font-mono tabular-nums rounded-md transition-colors cursor-pointer ${
                      lengthOptionId === opt.id
                        ? 'bg-[#1A1E27] text-[#F3F4F6] font-medium'
                        : 'text-[#949DB0] hover:text-[#F3F4F6]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#949DB0] mb-1.5">
                Max clips to generate
              </label>
              <input
                type="number"
                min={1}
                max={10}
                value={maxClips}
                onChange={(e) => setMaxClips(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                className="w-full bg-[#0C0E12] border border-[#232833] focus:border-[#E04F3E] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-[#F3F4F6] outline-none"
              />
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2.5 px-4 py-3 text-sm text-[#FCA5A5] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {analyzing && (
            <div className="flex items-center gap-3 px-4 py-3 bg-[#0C0E12] border border-[#232833] rounded-lg">
              <Loader2 className="w-4 h-4 text-[#E04F3E] animate-spin shrink-0" />
              <span className="text-sm text-[#F3F4F6]">{stageText}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-[#232833] flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={analyzing}
            className="px-4 py-2 text-sm text-[#949DB0] hover:text-[#F3F4F6] transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleAnalyze}
            disabled={!canSubmit}
            className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold bg-[#E04F3E] hover:bg-[#C84031] disabled:opacity-45 disabled:cursor-not-allowed text-white rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {analyzing && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{analyzing ? 'Processing...' : 'Analyze & Generate Clips'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
