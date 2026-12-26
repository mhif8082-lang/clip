import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import { execFile, spawn } from 'child_process';
import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { promisify } from 'util';
import { createServer as createViteServer } from 'vite';
import { buildAssContent } from './src/lib/subtitles.ts';
import type { CaptionCue, CaptionMode, CaptionStyle, FramingMode, HookCategory } from './src/types.ts';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;
const BASE_TEMP_DIR = path.resolve('/tmp/clipforge-media');
const UPLOADS_DIR = path.join(BASE_TEMP_DIR, 'uploads');
const RENDERS_DIR = path.join(BASE_TEMP_DIR, 'renders');
const SUBS_DIR = path.join(BASE_TEMP_DIR, 'subs');

for (const dir of [UPLOADS_DIR, RENDERS_DIR, SUBS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// --- Gemini Clients (Server-Side Only) ---
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// --- Media & Render Job Stores ---
interface MediaMeta {
  mediaId: string;
  filePath: string;
  mimeType: string;
  originalName: string;
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
  createdAt: number;
}

interface ServerRenderJob {
  serverJobId: string;
  status: 'queued' | 'rendering' | 'completed' | 'failed';
  progress: number;
  outputPath?: string;
  outputFilename: string;
  fileSizeBytes?: number;
  errorMessage?: string;
  createdAt: number;
}

const mediaStore = new Map<string, MediaMeta>();
const renderJobStore = new Map<string, ServerRenderJob>();

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

function makeSafeId(): string {
  return crypto.randomBytes(12).toString('hex');
}

function escapeShellSingle(str: string): string {
  return `'${str.replace(/'/g, `'\\''`)}'`;
}

function escapeAssFilterPath(filePath: string): string {
  return filePath.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function getMediaMeta(mediaId: string): MediaMeta | null {
  if (!SAFE_ID_RE.test(mediaId)) return null;
  const cached = mediaStore.get(mediaId);
  if (cached && fs.existsSync(cached.filePath)) return cached;
  const metaPath = path.join(UPLOADS_DIR, `${mediaId}.meta.json`);
  if (fs.existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as MediaMeta;
      if (fs.existsSync(parsed.filePath)) {
        mediaStore.set(mediaId, parsed);
        return parsed;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function persistMediaMeta(meta: MediaMeta): void {
  mediaStore.set(meta.mediaId, meta);
  fs.writeFileSync(path.join(UPLOADS_DIR, `${meta.mediaId}.meta.json`), JSON.stringify(meta));
}

// Cleanup temporary files older than 6 hours every 30 minutes
setInterval(() => {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const [id, meta] of mediaStore.entries()) {
    if (meta.createdAt < cutoff) {
      fs.rmSync(meta.filePath, { force: true });
      fs.rmSync(path.join(UPLOADS_DIR, `${id}.meta.json`), { force: true });
      mediaStore.delete(id);
    }
  }
  for (const [id, job] of renderJobStore.entries()) {
    if (job.createdAt < cutoff) {
      if (job.outputPath) fs.rmSync(job.outputPath, { force: true });
      renderJobStore.delete(id);
    }
  }
}, 30 * 60 * 1000).unref();

// --- Multer Upload Storage ---
const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const id = makeSafeId();
    const ext = path.extname(file.originalname || '').toLowerCase();
    const allowedExt = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'].includes(ext) ? ext : '.mp4';
    cb(null, `${id}${allowedExt}`);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: 250 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const isVideoMime = file.mimetype.startsWith('video/') || file.mimetype === 'application/octet-stream';
    const isVideoExt = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'].includes(ext);
    if (isVideoMime || isVideoExt) cb(null, true);
    else cb(new Error('Unsupported file type. Upload MP4, MOV, WebM, or MKV video.'));
  },
});

// --- Media Helpers ---
async function probeVideo(filePath: string): Promise<{ durationSec: number; width: number; height: number; hasAudio: boolean }> {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);
  const info = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }>;
  };
  const videoStream = info.streams?.find((s) => s.codec_type === 'video');
  const audioStream = info.streams?.find((s) => s.codec_type === 'audio');
  const durationSec = Number(info.format?.duration || videoStream?.duration || 0);
  return {
    durationSec: Number.isFinite(durationSec) ? Math.max(0, durationSec) : 0,
    width: Number(videoStream?.width || 1920),
    height: Number(videoStream?.height || 1080),
    hasAudio: Boolean(audioStream),
  };
}

async function extractThumbnailDataUrl(filePath: string, durationSec: number): Promise<string> {
  const outPath = path.join(SUBS_DIR, `thumb_${makeSafeId()}.jpg`);
  const seekAt = durationSec > 4 ? Math.min(durationSec * 0.15, 10) : 0;
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss', seekAt.toFixed(2),
      '-i', filePath,
      '-vframes', '1',
      '-vf', 'scale=480:-2',
      '-q:v', '6',
      outPath,
    ]);
    if (fs.existsSync(outPath)) {
      const buf = fs.readFileSync(outPath);
      if (buf.length <= 100_000) {
        return `data:image/jpeg;base64,${buf.toString('base64')}`;
      }
    }
    return '';
  } catch {
    return '';
  } finally {
    fs.rmSync(outPath, { force: true });
  }
}

async function extractAudioMp3(filePath: string, durationSec: number): Promise<string> {
  const outPath = path.join(SUBS_DIR, `audio_${makeSafeId()}.mp3`);
  // Keep extracted audio compact (<= 20 minutes, 16kHz mono 48kbps) for reliable API upload
  const maxSeconds = Math.min(Math.max(durationSec, 1), 1200);
  await execFileAsync('ffmpeg', [
    '-y',
    '-i', filePath,
    '-t', maxSeconds.toFixed(2),
    '-vn',
    '-ac', '1',
    '-ar', '16000',
    '-b:a', '48k',
    outPath,
  ]);
  return outPath;
}

// --- YouTube Inspection Helpers ---
function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = u.pathname.replace(/^\//, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed') && parts[1]) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTimedTextXml(xml: string): Array<{ start: number; end: number; text: string }> {
  const cues: Array<{ start: number; end: number; text: string }> = [];
  const regex = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const start = Number(match[1]);
    const dur = Number(match[2] || 2.5);
    const text = decodeXmlEntities(match[3].replace(/<[^>]+>/g, ''));
    if (text && Number.isFinite(start)) {
      cues.push({
        start: Number(start.toFixed(2)),
        end: Number((start + Math.max(0.5, dur)).toFixed(2)),
        text,
      });
    }
  }
  return cues;
}

function parseManualTranscript(text: string, fallbackDurationSec: number): Array<{ start: number; end: number; text: string }> {
  const cleaned = text.trim();
  if (!cleaned) return [];

  // Attempt SRT / VTT block parsing first
  const timeRangeRe = /(\d{1,2}:)?(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[,.](\d{3})/;
  if (timeRangeRe.test(cleaned)) {
    const blocks = cleaned.split(/\r?\n\r?\n/);
    const cues: Array<{ start: number; end: number; text: string }> = [];
    for (const block of blocks) {
      const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const tIdx = lines.findIndex((l) => timeRangeRe.test(l));
      if (tIdx === -1) continue;
      const m = lines[tIdx].match(timeRangeRe);
      if (!m) continue;
      const start =
        (m[1] ? Number(m[1].replace(':', '')) : 0) * 3600 +
        Number(m[2]) * 60 +
        Number(m[3]) +
        Number(m[4]) / 1000;
      const end =
        (m[5] ? Number(m[5].replace(':', '')) : 0) * 3600 +
        Number(m[6]) * 60 +
        Number(m[7]) +
        Number(m[8]) / 1000;
      const body = lines.slice(tIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (body && end > start) {
        cues.push({ start: Number(start.toFixed(2)), end: Number(end.toFixed(2)), text: body });
      }
    }
    if (cues.length > 0) return cues;
  }

  // Fallback: inline timestamps like [01:24] or 01:24 text
  const lineRe = /^\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?\s+(.+)$/;
  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const inlineCues: Array<{ start: number; text: string }> = [];
  for (const line of lines) {
    const m = line.match(lineRe);
    if (m) {
      const start = m[3] !== undefined
        ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
        : Number(m[1]) * 60 + Number(m[2]);
      inlineCues.push({ start, text: m[4].trim() });
    }
  }
  if (inlineCues.length >= 2) {
    return inlineCues.map((c, idx) => ({
      start: c.start,
      end: idx + 1 < inlineCues.length ? Math.max(c.start + 1, inlineCues[idx + 1].start) : c.start + 4,
      text: c.text,
    }));
  }

  // Plain prose fallback spread evenly across duration
  const sentences = cleaned.split(/(?<=[.!?।。！？])\s+/).filter(Boolean);
  const totalDur = Math.max(30, fallbackDurationSec || sentences.length * 4);
  const step = totalDur / Math.max(1, sentences.length);
  return sentences.slice(0, 180).map((s, i) => ({
    start: Number((i * step).toFixed(2)),
    end: Number(((i + 1) * step).toFixed(2)),
    text: s.trim(),
  }));
}

function formatCuesForPrompt(cues: Array<{ start: number; end: number; text: string }>): string {
  return cues
    .slice(0, 400)
    .map((c) => `[${c.start.toFixed(1)}s - ${c.end.toFixed(1)}s] ${c.text}`)
    .join('\n');
}

function formatGeminiError(error: unknown): { status: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API key is missing or invalid. Please check your key in Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Gemini API rate limit or quota reached. Please wait a moment and try again.',
    };
  }
  return {
    status: 500,
    message: raw.slice(0, 300) || 'Gemini request failed.',
  };
}

function extractBalancedJson(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return trimmed;
}

// --- Express App ---
const app = express();
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, ffmpeg: true });
});

app.post('/api/upload', upload.single('video'), async (req: Request, res: Response) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'No video file uploaded.' });
    return;
  }
  try {
    const mediaId = path.basename(file.filename, path.extname(file.filename));
    const probe = await probeVideo(file.path);
    const thumbnailDataUrl = await extractThumbnailDataUrl(file.path, probe.durationSec);
    const meta: MediaMeta = {
      mediaId,
      filePath: file.path,
      mimeType: file.mimetype || 'video/mp4',
      originalName: file.originalname || file.filename,
      durationSec: probe.durationSec,
      width: probe.width,
      height: probe.height,
      sizeBytes: file.size,
      createdAt: Date.now(),
    };
    persistMediaMeta(meta);
    res.json({
      mediaId: meta.mediaId,
      originalName: meta.originalName,
      durationSec: meta.durationSec,
      width: meta.width,
      height: meta.height,
      sizeBytes: meta.sizeBytes,
      thumbnailDataUrl,
    });
  } catch (err) {
    fs.rmSync(file.path, { force: true });
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to inspect uploaded video.' });
  }
});

app.get('/api/media/:mediaId', (req: Request, res: Response) => {
  const meta = getMediaMeta(req.params.mediaId);
  if (!meta) {
    res.status(404).json({ error: 'Video file not found or expired. Re-upload the video to preview and render.' });
    return;
  }
  const stat = fs.statSync(meta.filePath);
  const fileSize = stat.size;
  const range = req.headers.range;
  const ext = path.extname(meta.filePath).toLowerCase();
  const contentType =
    ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : ext === '.mkv' ? 'video/x-matroska' : 'video/mp4';

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + 2 * 1024 * 1024 - 1, fileSize - 1);
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });
    fs.createReadStream(meta.filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(meta.filePath).pipe(res);
  }
});

app.post('/api/youtube/inspect', async (req: Request, res: Response) => {
  const url = String(req.body?.url || '').trim();
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) {
    res.status(400).json({ error: 'Enter a valid YouTube video, Shorts, or live URL.' });
    return;
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let title = `YouTube Video (${videoId})`;
  let channelName = '';
  let thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  try {
    const oembedRes = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
      { signal: AbortSignal.timeout(8000) },
    );
    if (oembedRes.ok) {
      const oembed = (await oembedRes.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
      if (oembed.title) title = oembed.title;
      if (oembed.author_name) channelName = oembed.author_name;
      if (oembed.thumbnail_url) thumbnailUrl = oembed.thumbnail_url;
    }
  } catch {
    // Metadata fetch fallback keeps canonical thumbnail
  }

  // Attempt to pull public caption track from YouTube watch page
  let cues: Array<{ start: number; end: number; text: string }> = [];
  let durationSec = 0;
  const availableLanguages: Array<{ code: string; name: string }> = [];
  let note: string | undefined;

  try {
    const pageRes = await fetch(canonicalUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (pageRes.ok) {
      const html = await pageRes.text();
      const durMatch = html.match(/"lengthSeconds":"(\d+)"/);
      if (durMatch) durationSec = Number(durMatch[1]);

      const tracksMatch = html.match(/"captionTracks":(\[[\s\S]*?\])/);
      if (tracksMatch) {
        const tracks = JSON.parse(tracksMatch[1]) as Array<{
          baseUrl?: string;
          languageCode?: string;
          name?: { simpleText?: string };
          kind?: string;
        }>;
        for (const t of tracks) {
          if (t.languageCode) {
            availableLanguages.push({
              code: t.languageCode,
              name: t.name?.simpleText || t.languageCode,
            });
          }
        }
        const preferred = tracks.find((t) => t.kind !== 'asr' && t.baseUrl) || tracks.find((t) => t.baseUrl);
        if (preferred?.baseUrl) {
          const capRes = await fetch(preferred.baseUrl, { signal: AbortSignal.timeout(8000) });
          if (capRes.ok) {
            const xml = await capRes.text();
            cues = parseTimedTextXml(xml);
          }
        }
      }
    }
  } catch {
    // Gracefully report unavailable captions below
  }

  if (cues.length === 0) {
    note =
      'Public captions could not be fetched automatically for this video. Paste the transcript or SRT captions below, or upload the local video file for automatic speech transcription.';
  } else if (durationSec === 0) {
    durationSec = cues[cues.length - 1].end;
  }

  res.json({
    videoId,
    url: canonicalUrl,
    title,
    channelName,
    thumbnailUrl,
    transcriptAvailable: cues.length > 0,
    transcriptText: cues.map((c) => c.text).join(' '),
    cues,
    durationSec,
    availableLanguages,
    note,
  });
});

app.post('/api/analyze', async (req: Request, res: Response) => {
  const {
    mediaId,
    title = 'Untitled Video',
    targetLanguageCode = 'en',
    targetLanguageName = 'English',
    minClipSec = 25,
    maxClipSec = 60,
    maxClips = 5,
    pastedTranscript = '',
    youtubeCues = [],
    durationSec: inputDurationSec = 0,
  } = req.body as {
    mediaId?: string;
    title?: string;
    targetLanguageCode?: string;
    targetLanguageName?: string;
    minClipSec?: number;
    maxClipSec?: number;
    maxClips?: number;
    pastedTranscript?: string;
    youtubeCues?: Array<{ start: number; end: number; text: string }>;
    durationSec?: number;
  };

  if (!process.env.GEMINI_API_KEY) {
    res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
    return;
  }

  const safeMin = Math.max(10, Math.min(120, Number(minClipSec) || 25));
  const safeMax = Math.max(safeMin + 5, Math.min(180, Number(maxClipSec) || 60));
  const safeMaxClips = Math.max(1, Math.min(12, Math.round(Number(maxClips) || 5)));

  let durationSec = Number(inputDurationSec) || 0;
  let transcriptSourceCues: Array<{ start: number; end: number; text: string }> = [];
  let rawTranscriptText = String(pastedTranscript || '').trim();
  let tempAudioPath: string | null = null;

  try {
    if (Array.isArray(youtubeCues) && youtubeCues.length > 0) {
      transcriptSourceCues = youtubeCues
        .filter((c) => c && typeof c.text === 'string' && c.text.trim().length > 0)
        .map((c) => ({
          start: Math.max(0, Number(c.start) || 0),
          end: Math.max((Number(c.start) || 0) + 0.5, Number(c.end) || (Number(c.start) || 0) + 2.5),
          text: c.text.trim(),
        }));
      if (durationSec <= 0 && transcriptSourceCues.length > 0) {
        durationSec = transcriptSourceCues[transcriptSourceCues.length - 1].end;
      }
      rawTranscriptText = transcriptSourceCues.map((c) => c.text).join(' ');
    } else if (rawTranscriptText.length > 0) {
      transcriptSourceCues = parseManualTranscript(rawTranscriptText, durationSec);
      if (durationSec <= 0 && transcriptSourceCues.length > 0) {
        durationSec = transcriptSourceCues[transcriptSourceCues.length - 1].end;
      }
    } else if (mediaId) {
      const meta = getMediaMeta(mediaId);
      if (!meta) {
        res.status(404).json({ error: 'Uploaded video not found. Please upload the file again.' });
        return;
      }
      durationSec = meta.durationSec;
      const probe = await probeVideo(meta.filePath);
      if (!probe.hasAudio) {
        res.status(400).json({ error: 'This video has no audio track to transcribe. Paste a transcript or SRT file instead.' });
        return;
      }
      tempAudioPath = await extractAudioMp3(meta.filePath, durationSec);
      const audioBytes = fs.readFileSync(tempAudioPath);
      if (audioBytes.length > 18 * 1024 * 1024) {
        res.status(400).json({
          error: 'Extracted audio exceeds size limit. Please upload a shorter clip or paste an SRT transcript.',
        });
        return;
      }
      const transcription = await audioAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          {
            type: 'audio',
            mime_type: 'audio/mp3',
            data: audioBytes.toString('base64'),
          },
          {
            type: 'text',
            text:
              'Transcribe the spoken audio faithfully in its original language(s). ' +
              'Break into natural short caption sentences with approximate timestamps formatted as [MM:SS] at the start of each line. ' +
              'Do not translate yet.',
          },
        ],
        store: false,
      });

      rawTranscriptText = (transcription.output_text || '').trim();
      if (!rawTranscriptText) {
        res.status(422).json({ error: 'No speech could be transcribed from the uploaded video audio.' });
        return;
      }
      transcriptSourceCues = parseManualTranscript(rawTranscriptText, Math.min(durationSec, 1200));
    } else {
      res.status(400).json({ error: 'Provide either an uploaded video, YouTube captions, or pasted transcript.' });
      return;
    }

    const keepOriginal = targetLanguageCode === 'original';
    const maxAllowedEnd = Math.max(15, Math.min(durationSec || 600, 3600));
    const promptBody = formatCuesForPrompt(transcriptSourceCues);

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        'You are an expert multilingual short-form video editor and clipping automation engine. ' +
        'Your job is to auto-detect the spoken language(s) of a video transcript, pick the strongest self-contained moments for vertical 9:16 YouTube Shorts / Reels / TikTok, ' +
        'and produce tightly timed original + translated caption cues.\n' +
        'Rules:\n' +
        '- Detect the primary spoken language accurately (ISO 639-1 code + English name).\n' +
        '- Select non-overlapping, self-contained moments with a clear hook, payoff, or insight.\n' +
        `- Respect total video duration: every startTime >= 0 and every endTime <= ${maxAllowedEnd.toFixed(1)}.\n` +
        `- Target clip length between ${safeMin}s and ${safeMax}s (if the whole video is shorter than ${safeMin}s, produce 1 clip spanning the best segment).\n` +
        '- Every cue inside a clip must have absolute video timestamps inside [startTime, endTime] (each cue 1.5s to 4.5s, natural phrase length for vertical captions).\n' +
        (keepOriginal
          ? '- Keep translatedText equal to originalText (no translation requested).\n'
          : `- Translate translatedText, title, hookLine, description, and hashtags naturally into ${targetLanguageName} (${targetLanguageCode}), preserving tone, punchiness, and spoken pacing.\n`) +
        '- Keep titles punchy (under 70 characters) and avoid clickbait falsehoods.\n' +
        '- Respond strictly with JSON matching the provided schema.',
      input:
        `Video title: ${title}\n` +
        `Video duration: ${durationSec.toFixed(1)} seconds\n` +
        `Requested max clips: ${safeMaxClips}\n` +
        `Target caption language: ${keepOriginal ? 'Original (keep native language)' : `${targetLanguageName} (${targetLanguageCode})`}\n\n` +
        `Timestamped Transcript:\n${promptBody.slice(0, 60000)}`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            sourceLanguageCode: { type: 'string' },
            sourceLanguageName: { type: 'string' },
            summary: { type: 'string' },
            clips: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  hookLine: { type: 'string' },
                  hookCategory: {
                    type: 'string',
                    enum: ['Story', 'Insight', 'Contrarian', 'How-To', 'Highlight'],
                  },
                  rationale: { type: 'string' },
                  startTime: { type: 'number' },
                  endTime: { type: 'number' },
                  description: { type: 'string' },
                  hashtags: { type: 'array', items: { type: 'string' } },
                  cues: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        start: { type: 'number' },
                        end: { type: 'number' },
                        originalText: { type: 'string' },
                        translatedText: { type: 'string' },
                      },
                      required: ['start', 'end', 'originalText', 'translatedText'],
                    },
                  },
                },
                required: [
                  'title',
                  'hookLine',
                  'hookCategory',
                  'rationale',
                  'startTime',
                  'endTime',
                  'description',
                  'hashtags',
                  'cues',
                ],
              },
            },
          },
          required: ['sourceLanguageCode', 'sourceLanguageName', 'summary', 'clips'],
        },
      },
    });

    const jsonStr = extractBalancedJson(interaction.output_text || '{}');
    const parsed = JSON.parse(jsonStr) as {
      sourceLanguageCode?: string;
      sourceLanguageName?: string;
      summary?: string;
      clips?: Array<{
        title: string;
        hookLine: string;
        hookCategory: HookCategory;
        rationale: string;
        startTime: number;
        endTime: number;
        description: string;
        hashtags: string[];
        cues: CaptionCue[];
      }>;
    };

    const allowedCategories: HookCategory[] = ['Story', 'Insight', 'Contrarian', 'How-To', 'Highlight'];
    const normalizedClips = (parsed.clips || []).slice(0, safeMaxClips).map((c, idx) => {
      const startTime = Math.max(0, Math.min(maxAllowedEnd - 2, Number(c.startTime) || 0));
      const endTime = Math.max(startTime + 2, Math.min(maxAllowedEnd, Number(c.endTime) || startTime + 30));
      const hookCategory: HookCategory = allowedCategories.includes(c.hookCategory) ? c.hookCategory : 'Highlight';
      const cues: CaptionCue[] = (Array.isArray(c.cues) ? c.cues : []).slice(0, 120).map((cue) => {
        const s = Math.max(startTime, Math.min(endTime - 0.3, Number(cue.start) || startTime));
        const e = Math.max(s + 0.3, Math.min(endTime, Number(cue.end) || s + 2));
        return {
          start: Number(s.toFixed(2)),
          end: Number(e.toFixed(2)),
          originalText: String(cue.originalText || '').trim(),
          translatedText: keepOriginal
            ? String(cue.originalText || cue.translatedText || '').trim()
            : String(cue.translatedText || cue.originalText || '').trim(),
        };
      });
      return {
        title: String(c.title || `Clip ${idx + 1}`).trim(),
        hookLine: String(c.hookLine || '').trim(),
        hookCategory,
        rationale: String(c.rationale || '').trim(),
        startTime: Number(startTime.toFixed(2)),
        endTime: Number(endTime.toFixed(2)),
        duration: Number((endTime - startTime).toFixed(2)),
        description: String(c.description || '').trim(),
        hashtags: Array.isArray(c.hashtags) ? c.hashtags.map(String).slice(0, 15) : [],
        cues,
      };
    });

    if (normalizedClips.length === 0) {
      res.status(422).json({ error: 'No clippable segments were returned. Try a longer transcript or adjust clip length.' });
      return;
    }

    res.json({
      sourceLanguageCode: parsed.sourceLanguageCode || 'und',
      sourceLanguageName: parsed.sourceLanguageName || 'Auto-detected',
      targetLanguageCode: keepOriginal ? (parsed.sourceLanguageCode || 'original') : targetLanguageCode,
      targetLanguageName: keepOriginal ? (parsed.sourceLanguageName || 'Original') : targetLanguageName,
      summary: parsed.summary || '',
      transcriptText: rawTranscriptText.slice(0, 200000),
      clips: normalizedClips,
    });
  } catch (err) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  } finally {
    if (tempAudioPath) fs.rmSync(tempAudioPath, { force: true });
  }
});

app.post('/api/clips/translate', async (req: Request, res: Response) => {
  const {
    title,
    hookLine,
    description,
    hashtags,
    cues,
    targetLanguageCode,
    targetLanguageName,
  } = req.body as {
    title: string;
    hookLine: string;
    description: string;
    hashtags: string[];
    cues: CaptionCue[];
    targetLanguageCode: string;
    targetLanguageName: string;
  };

  if (!Array.isArray(cues) || cues.length === 0) {
    res.status(400).json({ error: 'No caption cues provided to translate.' });
    return;
  }

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        `You are a native-level short-form video subtitle translator. Translate the provided clip metadata and EVERY caption cue's originalText into ${targetLanguageName} (${targetLanguageCode}). ` +
        'Preserve natural spoken phrasing, punchy hook energy, and return the EXACT same number of cues with identical start/end timestamps.',
      input: JSON.stringify({
        title,
        hookLine,
        description,
        hashtags,
        cues: cues.map((c) => ({ start: c.start, end: c.end, originalText: c.originalText })),
      }),
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            hookLine: { type: 'string' },
            description: { type: 'string' },
            hashtags: { type: 'array', items: { type: 'string' } },
            cues: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  start: { type: 'number' },
                  end: { type: 'number' },
                  originalText: { type: 'string' },
                  translatedText: { type: 'string' },
                },
                required: ['start', 'end', 'originalText', 'translatedText'],
              },
            },
          },
          required: ['title', 'hookLine', 'description', 'hashtags', 'cues'],
        },
      },
    });
    const parsed = JSON.parse(extractBalancedJson(interaction.output_text || '{}'));
    res.json(parsed);
  } catch (err) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

// --- Server-Side FFmpeg 9:16 Burned-In Caption Render ---
app.post('/api/render', async (req: Request, res: Response) => {
  const {
    mediaId,
    clipTitle = 'clip',
    startTime,
    endTime,
    framingMode = 'center',
    panX = 0,
    captionMode = 'translated',
    cues = [],
    style,
  } = req.body as {
    mediaId: string;
    clipTitle?: string;
    startTime: number;
    endTime: number;
    framingMode?: FramingMode;
    panX?: number;
    captionMode?: CaptionMode;
    cues: CaptionCue[];
    style: CaptionStyle;
  };

  const meta = getMediaMeta(String(mediaId || ''));
  if (!meta) {
    res.status(404).json({
      error: 'Source video file is not on the server. Upload or re-attach the local video file to render MP4 clips.',
    });
    return;
  }

  const start = Math.max(0, Number(startTime) || 0);
  const end = Math.min(meta.durationSec || 86400, Math.max(start + 1, Number(endTime) || start + 10));
  const duration = Math.max(1, end - start);

  const serverJobId = makeSafeId();
  const safeSlug = clipTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'clip';
  const outputFilename = `${safeSlug}-9x16.mp4`;
  const outputPath = path.join(RENDERS_DIR, `${serverJobId}.mp4`);
  const assPath = path.join(SUBS_DIR, `${serverJobId}.ass`);

  const assContent = buildAssContent(cues, start, end, captionMode, style);
  fs.writeFileSync(assPath, assContent, 'utf-8');

  const job: ServerRenderJob = {
    serverJobId,
    status: 'rendering',
    progress: 2,
    outputPath,
    outputFilename,
    createdAt: Date.now(),
  };
  renderJobStore.set(serverJobId, job);

  // Build 1080x1920 vertical filtergraph + burned-in ASS subtitles
  const escapedAss = escapeAssFilterPath(assPath);
  const clampedPan = Math.max(-1, Math.min(1, Number(panX) || 0));
  const panFraction = ((clampedPan + 1) / 2).toFixed(3); // 0.0 left -> 0.5 center -> 1.0 right

  let args: string[];
  if (framingMode === 'blur_bg') {
    const filterComplex =
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:4[bg];` +
      `[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg];` +
      `[bg][fg]overlay=(W-w)/2:(H-h)/2,ass='${escapedAss}'[v]`;
    args = [
      '-y',
      '-ss', start.toFixed(2),
      '-i', meta.filePath,
      '-t', duration.toFixed(2),
      '-filter_complex', filterComplex,
      '-map', '[v]',
      '-map', '0:a?',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '22',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      outputPath,
    ];
  } else {
    const xExpr = framingMode === 'pan' ? `(iw-1080)*${panFraction}` : '(iw-1080)/2';
    const vf = `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:${xExpr}:(ih-1920)/2,ass='${escapedAss}'`;
    args = [
      '-y',
      '-ss', start.toFixed(2),
      '-i', meta.filePath,
      '-t', duration.toFixed(2),
      '-vf', vf,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '22',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      outputPath,
    ];
  }

  const proc = spawn('ffmpeg', args);
  let stderrTail = '';

  proc.stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    stderrTail = (stderrTail + text).slice(-1200);
    const timeMatch = text.match(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
    if (timeMatch) {
      const elapsed =
        Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
      job.progress = Math.max(job.progress, Math.min(98, Math.round((elapsed / duration) * 100)));
    }
  });

  proc.on('close', (code) => {
    fs.rmSync(assPath, { force: true });
    if (code === 0 && fs.existsSync(outputPath)) {
      const stat = fs.statSync(outputPath);
      job.status = 'completed';
      job.progress = 100;
      job.fileSizeBytes = stat.size;
    } else {
      job.status = 'failed';
      job.errorMessage = stderrTail.trim().slice(-400) || `FFmpeg exited with code ${code}`;
      fs.rmSync(outputPath, { force: true });
    }
  });

  proc.on('error', (err) => {
    fs.rmSync(assPath, { force: true });
    job.status = 'failed';
    job.errorMessage = err.message;
  });

  res.json({ serverJobId, outputFilename });
});

app.get('/api/render/:serverJobId/status', (req: Request, res: Response) => {
  const id = req.params.serverJobId;
  const job = SAFE_ID_RE.test(id) ? renderJobStore.get(id) : undefined;
  if (!job) {
    res.status(404).json({ error: 'Render job not found or expired.' });
    return;
  }
  res.json({
    serverJobId: job.serverJobId,
    status: job.status,
    progress: job.progress,
    outputFilename: job.outputFilename,
    fileSizeBytes: job.fileSizeBytes,
    errorMessage: job.errorMessage,
  });
});

app.get('/api/render/:serverJobId/file', (req: Request, res: Response) => {
  const id = req.params.serverJobId;
  const job = SAFE_ID_RE.test(id) ? renderJobStore.get(id) : undefined;
  if (!job || job.status !== 'completed' || !job.outputPath || !fs.existsSync(job.outputPath)) {
    res.status(404).json({ error: 'Rendered MP4 file is not available.' });
    return;
  }
  const inline = req.query.inline === '1';
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${job.outputFilename.replace(/"/g, '')}"`,
  );
  fs.createReadStream(job.outputPath).pipe(res);
});

// --- Export yt-dlp + ffmpeg Batch Automation Script ---
app.post('/api/export/script', (req: Request, res: Response) => {
  const { projectTitle = 'clipforge-batch', youtubeUrl = '', clips = [] } = req.body as {
    projectTitle: string;
    youtubeUrl: string;
    clips: Array<{
      title: string;
      startTime: number;
      endTime: number;
      framingMode: FramingMode;
      panX: number;
      captionMode: CaptionMode;
      cues: CaptionCue[];
      style: CaptionStyle;
    }>;
  };

  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `# ClipForge 9:16 Batch Render Script — ${projectTitle.replace(/\n/g, ' ')}`,
    '# Requirements: yt-dlp and ffmpeg (with libass)',
    'SOURCE_FILE="source.mp4"',
    'OUT_DIR="clipforge_exports"',
    'mkdir -p "$OUT_DIR" "$OUT_DIR/subs"',
    '',
    youtubeUrl
      ? `if [ ! -f "$SOURCE_FILE" ]; then\n  yt-dlp -f "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b" --merge-output-format mp4 -o "$SOURCE_FILE" ${escapeShellSingle(youtubeUrl)}\nfi`
      : '# Place your source video at ./source.mp4 before running this script.',
    '',
  ];

  clips.forEach((clip, idx) => {
    const slug =
      clip.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || `clip-${idx + 1}`;
    const num = String(idx + 1).padStart(2, '0');
    const assFile = `$OUT_DIR/subs/${num}-${slug}.ass`;
    const mp4File = `$OUT_DIR/${num}-${slug}-9x16.mp4`;
    const assContent = buildAssContent(clip.cues, clip.startTime, clip.endTime, clip.captionMode, clip.style);
    const dur = Math.max(1, clip.endTime - clip.startTime).toFixed(2);
    const panFraction = ((Math.max(-1, Math.min(1, clip.panX || 0)) + 1) / 2).toFixed(3);

    lines.push(`echo "Rendering ${num}/${clips.length}: ${clip.title.replace(/"/g, '')}..."`);
    lines.push(`cat << 'CLIPFORGE_ASS_EOF' > "${assFile}"`);
    lines.push(assContent.trimEnd());
    lines.push('CLIPFORGE_ASS_EOF');

    if (clip.framingMode === 'blur_bg') {
      lines.push(
        `ffmpeg -y -ss ${clip.startTime.toFixed(2)} -i "$SOURCE_FILE" -t ${dur} ` +
          `-filter_complex "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:4[bg];[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,ass=${assFile}[v]" ` +
          `-map "[v]" -map "0:a?" -c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p -c:a aac -b:a 128k "${mp4File}"`,
      );
    } else {
      const xExpr = clip.framingMode === 'pan' ? `(iw-1080)*${panFraction}` : '(iw-1080)/2';
      lines.push(
        `ffmpeg -y -ss ${clip.startTime.toFixed(2)} -i "$SOURCE_FILE" -t ${dur} ` +
          `-vf "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:${xExpr}:(ih-1920)/2,ass=${assFile}" ` +
          `-c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p -c:a aac -b:a 128k "${mp4File}"`,
      );
    }
    lines.push('');
  });

  lines.push('echo "All clips rendered to $OUT_DIR"');

  const scriptName = `${projectTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'clipforge'}-batch.sh`;
  res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${scriptName}"`);
  res.send(lines.join('\n'));
});

// --- Multer / JSON Error Handler ---
app.use((err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
  res.status(400).json({ error: err.message || 'Bad request' });
});

// --- Vite Middleware (Dev) or Static Dist (Prod) ---
async function start() {
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClipForge server listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
