import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { DEFAULT_STYLE, LIMITS } from './constants';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  CaptionCue,
  CaptionPreset,
  CaptionStyle,
  ClipRecord,
  FramingMode,
  HookCategory,
  ProjectRecord,
  RenderJobRecord,
} from '../types';

function clampStr(val: string | undefined, max: number, fallback = ''): string {
  const s = (val ?? fallback).trim();
  return s.length > max ? s.slice(0, max) : s;
}

function clampNum(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function safeId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/[^a-zA-Z0-9_-]/g, '')
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return raw.slice(0, 64);
}

function sanitizeStyle(style: CaptionStyle): CaptionStyle {
  return {
    fontFamily: clampStr(style.fontFamily, 80, DEFAULT_STYLE.fontFamily),
    fontSize: Math.round(clampNum(style.fontSize, 20, 120)),
    bold: Boolean(style.bold),
    uppercase: Boolean(style.uppercase),
    textColor: LIMITS.HEX_PATTERN.test(style.textColor) ? style.textColor : '#FFFFFF',
    highlightColor: LIMITS.HEX_PATTERN.test(style.highlightColor) ? style.highlightColor : '#F59E0B',
    outlineColor: LIMITS.HEX_PATTERN.test(style.outlineColor) ? style.outlineColor : '#000000',
    outlineWidth: Number(clampNum(style.outlineWidth, 0, 12).toFixed(1)),
    boxOpacity: Number(clampNum(style.boxOpacity, 0, 1).toFixed(2)),
    position: style.position === 'upper' || style.position === 'center' ? style.position : 'lower',
    maxWordsPerLine: Math.round(clampNum(style.maxWordsPerLine, 1, 12)),
  };
}

function sanitizeCues(cues: CaptionCue[]): CaptionCue[] {
  return cues.slice(0, LIMITS.MAX_CUES).map((c) => {
    const start = Math.max(0, Number.isFinite(c.start) ? Number(c.start.toFixed(2)) : 0);
    const end = Math.max(start + 0.2, Number.isFinite(c.end) ? Number(c.end.toFixed(2)) : start + 2);
    return {
      start,
      end,
      originalText: clampStr(c.originalText, 500),
      translatedText: clampStr(c.translatedText, 500),
    };
  });
}

function sanitizeHashtags(tags: string[]): string[] {
  return tags
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, LIMITS.MAX_HASHTAGS)
    .map((t) => (t.startsWith('#') ? t.slice(0, 60) : `#${t}`.slice(0, 60)));
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// --- Projects ---
export function subscribeProjects(
  uid: string,
  onData: (projects: ProjectRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = `users/${uid}/projects`;
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc'),
    limit(50),
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ProjectRecord, 'id'>) })));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function createProjectWithClips(
  uid: string,
  projectInput: Omit<ProjectRecord, 'id' | 'ownerId' | 'createdAt' | 'updatedAt' | 'clipCount'>,
  clipsInput: Array<{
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
    framingMode?: FramingMode;
    styleSnapshot?: CaptionStyle;
    presetId?: string;
    translatedLanguageCode?: string;
    translatedLanguageName?: string;
    captionMode?: 'translated' | 'original' | 'dual';
  }>,
): Promise<{ projectId: string }> {
  const projectId = safeId();
  const projectPath = `users/${uid}/projects/${projectId}`;

  const projectPayload = stripUndefined({
    ownerId: uid,
    title: clampStr(projectInput.title, LIMITS.TITLE_MAX, 'Untitled Project'),
    sourceType: projectInput.sourceType,
    sourceRef: clampStr(projectInput.sourceRef, LIMITS.SOURCE_REF_MAX, 'local-upload'),
    channelName: projectInput.channelName ? clampStr(projectInput.channelName, LIMITS.CHANNEL_MAX) : undefined,
    thumbnailUrl:
      projectInput.thumbnailUrl && projectInput.thumbnailUrl.length <= LIMITS.THUMBNAIL_MAX
        ? projectInput.thumbnailUrl
        : undefined,
    durationSec: clampNum(projectInput.durationSec, 0, 86400),
    width: Math.round(clampNum(projectInput.width, 0, 10000)),
    height: Math.round(clampNum(projectInput.height, 0, 10000)),
    sourceLanguageCode: clampStr(projectInput.sourceLanguageCode, LIMITS.LANG_CODE_MAX, 'und'),
    sourceLanguageName: clampStr(projectInput.sourceLanguageName, LIMITS.LANG_NAME_MAX, 'Auto-detected'),
    targetLanguageCode: clampStr(projectInput.targetLanguageCode, LIMITS.LANG_CODE_MAX, 'en'),
    targetLanguageName: clampStr(projectInput.targetLanguageName, LIMITS.LANG_NAME_MAX, 'English'),
    status: projectInput.status,
    summary: clampStr(projectInput.summary, LIMITS.SUMMARY_MAX),
    clipCount: Math.min(100, clipsInput.length),
    mediaId: projectInput.mediaId ? clampStr(projectInput.mediaId, 128) : undefined,
    transcriptText: projectInput.transcriptText
      ? clampStr(projectInput.transcriptText, LIMITS.TRANSCRIPT_MAX)
      : undefined,
    errorMessage: projectInput.errorMessage ? clampStr(projectInput.errorMessage, LIMITS.ERROR_MAX) : undefined,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await setDoc(doc(db, projectPath), projectPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, projectPath);
  }

  // Write clips in a batch after parent project exists (satisfies Master Gate exists() rule)
  if (clipsInput.length > 0) {
    const batch = writeBatch(db);
    clipsInput.slice(0, 30).forEach((clip, idx) => {
      const clipId = safeId();
      const clipRef = doc(db, `users/${uid}/projects/${projectId}/clips/${clipId}`);
      const startTime = clampNum(clip.startTime, 0, 86399);
      const endTime = clampNum(Math.max(startTime + 1, clip.endTime), startTime + 1, 86400);
      const duration = clampNum(endTime - startTime, 1, 600);
      const clipData = stripUndefined({
        ownerId: uid,
        projectId,
        orderIndex: idx,
        title: clampStr(clip.title, LIMITS.CLIP_TITLE_MAX, `Clip ${idx + 1}`),
        hookLine: clampStr(clip.hookLine, LIMITS.HOOK_LINE_MAX),
        hookCategory: clip.hookCategory,
        rationale: clampStr(clip.rationale, LIMITS.RATIONALE_MAX),
        startTime: Number(startTime.toFixed(2)),
        endTime: Number(endTime.toFixed(2)),
        duration: Number(duration.toFixed(2)),
        framingMode: clip.framingMode ?? 'center',
        panX: 0,
        captionMode: clip.captionMode ?? 'translated',
        translatedLanguageCode: clip.translatedLanguageCode
          ? clampStr(clip.translatedLanguageCode, LIMITS.LANG_CODE_MAX)
          : undefined,
        translatedLanguageName: clip.translatedLanguageName
          ? clampStr(clip.translatedLanguageName, LIMITS.LANG_NAME_MAX)
          : undefined,
        presetId: clip.presetId ? clampStr(clip.presetId, 128) : undefined,
        styleSnapshot: clip.styleSnapshot ? sanitizeStyle(clip.styleSnapshot) : sanitizeStyle(DEFAULT_STYLE),
        cues: sanitizeCues(clip.cues),
        description: clampStr(clip.description, LIMITS.DESC_MAX),
        hashtags: sanitizeHashtags(clip.hashtags),
        renderStatus: 'idle',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(clipRef, clipData);
    });
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${uid}/projects/${projectId}/clips`);
    }
  }

  return { projectId };
}

export async function updateProject(
  uid: string,
  projectId: string,
  patch: Partial<
    Pick<
      ProjectRecord,
      'title' | 'mediaId' | 'thumbnailUrl' | 'durationSec' | 'width' | 'height' | 'status' | 'errorMessage'
    >
  >,
): Promise<void> {
  const path = `users/${uid}/projects/${projectId}`;
  const clean = stripUndefined({
    ...patch,
    title: patch.title !== undefined ? clampStr(patch.title, LIMITS.TITLE_MAX, 'Untitled') : undefined,
    thumbnailUrl:
      patch.thumbnailUrl !== undefined && patch.thumbnailUrl.length <= LIMITS.THUMBNAIL_MAX
        ? patch.thumbnailUrl
        : undefined,
    updatedAt: serverTimestamp(),
  });
  try {
    await updateDoc(doc(db, path), clean);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteProject(uid: string, projectId: string): Promise<void> {
  const clipsPath = `users/${uid}/projects/${projectId}/clips`;
  try {
    const snap = await getDocs(query(collection(db, clipsPath), where('ownerId', '==', uid), limit(100)));
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, `users/${uid}/projects/${projectId}`));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}/projects/${projectId}`);
  }
}

// --- Clips ---
export async function fetchProjectClips(uid: string, projectId: string): Promise<ClipRecord[]> {
  const path = `users/${uid}/projects/${projectId}/clips`;
  try {
    const snap = await getDocs(
      query(
        collection(db, path),
        where('ownerId', '==', uid),
        orderBy('orderIndex', 'asc'),
        limit(100),
      ),
    );
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ClipRecord, 'id'>) }));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateClip(
  uid: string,
  projectId: string,
  clipId: string,
  patch: Partial<
    Pick<
      ClipRecord,
      | 'title'
      | 'hookLine'
      | 'hookCategory'
      | 'rationale'
      | 'startTime'
      | 'endTime'
      | 'duration'
      | 'framingMode'
      | 'panX'
      | 'captionMode'
      | 'translatedLanguageCode'
      | 'translatedLanguageName'
      | 'presetId'
      | 'styleSnapshot'
      | 'cues'
      | 'description'
      | 'hashtags'
    >
  >,
): Promise<void> {
  const path = `users/${uid}/projects/${projectId}/clips/${clipId}`;
  const clean = stripUndefined({
    title: patch.title !== undefined ? clampStr(patch.title, LIMITS.CLIP_TITLE_MAX, 'Clip') : undefined,
    hookLine: patch.hookLine !== undefined ? clampStr(patch.hookLine, LIMITS.HOOK_LINE_MAX) : undefined,
    hookCategory: patch.hookCategory,
    rationale: patch.rationale !== undefined ? clampStr(patch.rationale, LIMITS.RATIONALE_MAX) : undefined,
    startTime: patch.startTime !== undefined ? Number(clampNum(patch.startTime, 0, 86399).toFixed(2)) : undefined,
    endTime: patch.endTime !== undefined ? Number(clampNum(patch.endTime, 1, 86400).toFixed(2)) : undefined,
    duration: patch.duration !== undefined ? Number(clampNum(patch.duration, 1, 600).toFixed(2)) : undefined,
    framingMode: patch.framingMode,
    panX: patch.panX !== undefined ? Number(clampNum(patch.panX, -1, 1).toFixed(2)) : undefined,
    captionMode: patch.captionMode,
    translatedLanguageCode:
      patch.translatedLanguageCode !== undefined
        ? clampStr(patch.translatedLanguageCode, LIMITS.LANG_CODE_MAX)
        : undefined,
    translatedLanguageName:
      patch.translatedLanguageName !== undefined
        ? clampStr(patch.translatedLanguageName, LIMITS.LANG_NAME_MAX)
        : undefined,
    presetId: patch.presetId !== undefined ? clampStr(patch.presetId, 128) : undefined,
    styleSnapshot: patch.styleSnapshot !== undefined ? sanitizeStyle(patch.styleSnapshot) : undefined,
    cues: patch.cues !== undefined ? sanitizeCues(patch.cues) : undefined,
    description: patch.description !== undefined ? clampStr(patch.description, LIMITS.DESC_MAX) : undefined,
    hashtags: patch.hashtags !== undefined ? sanitizeHashtags(patch.hashtags) : undefined,
    updatedAt: serverTimestamp(),
  });
  try {
    await updateDoc(doc(db, path), clean);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateClipRenderState(
  uid: string,
  projectId: string,
  clipId: string,
  renderStatus: ClipRecord['renderStatus'],
  latestRenderJobId?: string,
  latestRenderFile?: string,
): Promise<void> {
  const path = `users/${uid}/projects/${projectId}/clips/${clipId}`;
  const clean = stripUndefined({
    renderStatus,
    latestRenderJobId: latestRenderJobId ? clampStr(latestRenderJobId, 128) : undefined,
    latestRenderFile: latestRenderFile ? clampStr(latestRenderFile, 260) : undefined,
    updatedAt: serverTimestamp(),
  });
  try {
    await updateDoc(doc(db, path), clean);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteClip(uid: string, projectId: string, clipId: string): Promise<void> {
  const path = `users/${uid}/projects/${projectId}/clips/${clipId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// --- Presets ---
export function subscribePresets(
  uid: string,
  onData: (presets: CaptionPreset[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = `users/${uid}/presets`;
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('updatedAt', 'desc'),
    limit(50),
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CaptionPreset, 'id'>) })));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function savePreset(
  uid: string,
  name: string,
  style: CaptionStyle,
  existingId?: string,
): Promise<string> {
  const presetId = existingId && !existingId.startsWith('builtin-') ? existingId : safeId();
  const path = `users/${uid}/presets/${presetId}`;
  const cleanStyle = sanitizeStyle(style);
  try {
    if (existingId && !existingId.startsWith('builtin-')) {
      await updateDoc(doc(db, path), {
        name: clampStr(name, LIMITS.PRESET_NAME_MAX, 'Custom Preset'),
        ...cleanStyle,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, path), {
        ownerId: uid,
        name: clampStr(name, LIMITS.PRESET_NAME_MAX, 'Custom Preset'),
        ...cleanStyle,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return presetId;
  } catch (error) {
    handleFirestoreError(error, existingId ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deletePreset(uid: string, presetId: string): Promise<void> {
  const path = `users/${uid}/presets/${presetId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// --- Render Jobs ---
export function subscribeRenderJobs(
  uid: string,
  onData: (jobs: RenderJobRecord[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const path = `users/${uid}/renderJobs`;
  const q = query(
    collection(db, path),
    where('ownerId', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(50),
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RenderJobRecord, 'id'>) })));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function createRenderJobRecord(
  uid: string,
  input: {
    projectId: string;
    clipId: string;
    clipTitle: string;
    targetLanguageName: string;
    framingMode: FramingMode;
    duration: number;
    serverJobId: string;
  },
): Promise<string> {
  const jobId = safeId();
  const path = `users/${uid}/renderJobs/${jobId}`;
  try {
    await setDoc(doc(db, path), {
      ownerId: uid,
      projectId: input.projectId,
      clipId: input.clipId,
      clipTitle: clampStr(input.clipTitle, LIMITS.CLIP_TITLE_MAX, 'Clip'),
      targetLanguageName: clampStr(input.targetLanguageName, LIMITS.LANG_NAME_MAX, 'English'),
      framingMode: input.framingMode,
      status: 'queued',
      progress: 0,
      duration: Number(clampNum(input.duration, 0, 600).toFixed(2)),
      serverJobId: clampStr(input.serverJobId, 128),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return jobId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateRenderJobRecord(
  uid: string,
  jobId: string,
  patch: Partial<
    Pick<RenderJobRecord, 'status' | 'progress' | 'outputFilename' | 'fileSizeBytes' | 'errorMessage'>
  >,
): Promise<void> {
  const path = `users/${uid}/renderJobs/${jobId}`;
  const clean = stripUndefined({
    status: patch.status,
    progress: patch.progress !== undefined ? Math.round(clampNum(patch.progress, 0, 100)) : undefined,
    outputFilename: patch.outputFilename ? clampStr(patch.outputFilename, 260) : undefined,
    fileSizeBytes:
      patch.fileSizeBytes !== undefined ? Math.max(0, Math.round(patch.fileSizeBytes)) : undefined,
    errorMessage: patch.errorMessage ? clampStr(patch.errorMessage, LIMITS.ERROR_MAX) : undefined,
    updatedAt: serverTimestamp(),
  });
  try {
    await updateDoc(doc(db, path), clean);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteRenderJobRecord(uid: string, jobId: string): Promise<void> {
  const path = `users/${uid}/renderJobs/${jobId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
