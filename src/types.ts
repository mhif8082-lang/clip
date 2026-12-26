export type SourceType = 'youtube' | 'upload';
export type ProjectStatus = 'draft' | 'analyzing' | 'ready' | 'error';
export type HookCategory = 'Story' | 'Insight' | 'Contrarian' | 'How-To' | 'Highlight';
export type FramingMode = 'center' | 'blur_bg' | 'pan';
export type CaptionMode = 'translated' | 'original' | 'dual';
export type RenderStatus = 'idle' | 'queued' | 'rendering' | 'completed' | 'failed';
export type JobStatus = 'queued' | 'rendering' | 'completed' | 'failed';
export type CaptionPosition = 'lower' | 'center' | 'upper';

export interface CaptionCue {
  start: number;
  end: number;
  originalText: string;
  translatedText: string;
}

export interface CaptionStyle {
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  uppercase: boolean;
  textColor: string;
  highlightColor: string;
  outlineColor: string;
  outlineWidth: number;
  boxOpacity: number;
  position: CaptionPosition;
  maxWordsPerLine: number;
}

export interface CaptionPreset extends CaptionStyle {
  id: string;
  ownerId: string;
  name: string;
  isBuiltIn?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ProjectRecord {
  id: string;
  ownerId: string;
  title: string;
  sourceType: SourceType;
  sourceRef: string;
  channelName?: string;
  thumbnailUrl?: string;
  durationSec: number;
  width: number;
  height: number;
  sourceLanguageCode: string;
  sourceLanguageName: string;
  targetLanguageCode: string;
  targetLanguageName: string;
  status: ProjectStatus;
  summary: string;
  clipCount: number;
  mediaId?: string;
  transcriptText?: string;
  errorMessage?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ClipRecord {
  id: string;
  ownerId: string;
  projectId: string;
  orderIndex: number;
  title: string;
  hookLine: string;
  hookCategory: HookCategory;
  rationale: string;
  startTime: number;
  endTime: number;
  duration: number;
  framingMode: FramingMode;
  panX: number;
  captionMode: CaptionMode;
  translatedLanguageCode?: string;
  translatedLanguageName?: string;
  presetId?: string;
  styleSnapshot?: CaptionStyle;
  cues: CaptionCue[];
  description: string;
  hashtags: string[];
  renderStatus: RenderStatus;
  latestRenderJobId?: string;
  latestRenderFile?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface RenderJobRecord {
  id: string;
  ownerId: string;
  projectId: string;
  clipId: string;
  clipTitle: string;
  targetLanguageName: string;
  framingMode: FramingMode;
  status: JobStatus;
  progress: number;
  serverJobId?: string;
  outputFilename?: string;
  fileSizeBytes?: number;
  duration?: number;
  errorMessage?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface YouTubeInspectResponse {
  videoId: string;
  url: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  transcriptAvailable: boolean;
  transcriptText: string;
  cues: Array<{ start: number; end: number; text: string }>;
  durationSec: number;
  availableLanguages: Array<{ code: string; name: string }>;
  note?: string;
}

export interface UploadResponse {
  mediaId: string;
  originalName: string;
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
  thumbnailDataUrl: string;
}

export interface AnalyzeResponse {
  sourceLanguageCode: string;
  sourceLanguageName: string;
  targetLanguageCode: string;
  targetLanguageName: string;
  summary: string;
  transcriptText: string;
  clips: Array<{
    title: string;
    hookLine: string;
    hookCategory: HookCategory;
    rationale: string;
    startTime: number;
    endTime: number;
    duration: number;
    description: string;
    hashtags: string[];
    cues: CaptionCue[];
  }>;
}
