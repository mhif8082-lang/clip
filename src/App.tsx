import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  Film,
  FolderOpen,
  Link2,
  ListVideo,
  LogOut,
  Menu,
  Palette,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ClipStudio } from './components/ClipStudio';
import { ErrorBoundary } from './components/ErrorBoundary';
import { IntakeModal } from './components/IntakeModal';
import { PresetsView } from './components/PresetsView';
import { RenderQueueView } from './components/RenderQueueView';
import { SignInView } from './components/SignInView';
import { BUILT_IN_PRESETS, DEFAULT_STYLE } from './lib/constants';
import {
  createProjectWithClips,
  createRenderJobRecord,
  deleteClip,
  deletePreset,
  deleteProject,
  deleteRenderJobRecord,
  fetchProjectClips,
  savePreset,
  subscribePresets,
  subscribeProjects,
  subscribeRenderJobs,
  updateClip,
  updateClipRenderState,
  updateProject,
  updateRenderJobRecord,
} from './lib/db';
import { auth, googleProvider, testConnection } from './lib/firebase';
import { formatTimecode, triggerFileDownload } from './lib/subtitles';
import type {
  AnalyzeResponse,
  CaptionPreset,
  CaptionStyle,
  ClipRecord,
  ProjectRecord,
  RenderJobRecord,
  SourceType,
  UploadResponse,
} from './types';

type ActiveView = 'projects' | 'queue' | 'presets' | 'studio';

interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

function ClipForgeShell() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [view, setView] = useState<ActiveView>('projects');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showIntake, setShowIntake] = useState(false);

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [customPresets, setCustomPresets] = useState<CaptionPreset[]>([]);
  const [renderJobs, setRenderJobs] = useState<RenderJobRecord[]>([]);

  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [activeClips, setActiveClips] = useState<ClipRecord[]>([]);
  const [clipsLoading, setClipsLoading] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | SourceType>('all');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef(1);

  const showToast = useCallback((message: string, tone: Toast['tone'] = 'info') => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  // Boot Firebase auth & connectivity check
  useEffect(() => {
    void testConnection();
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
      if (!u) {
        setProjects([]);
        setCustomPresets([]);
        setRenderJobs([]);
        setActiveProjectId(null);
        setActiveClips([]);
        setView('projects');
      }
    });
    return unsub;
  }, []);

  // Subscribe to cloud collections once signed in
  const uid = user?.uid ?? null;
  useEffect(() => {
    if (!authReady || !uid) return;
    setProjectsLoading(true);
    const unsubProjects = subscribeProjects(
      uid,
      (list) => {
        setProjects(list);
        setProjectsLoading(false);
      },
      (err) => {
        setProjectsLoading(false);
        showToast(err.message.slice(0, 160), 'error');
      },
    );
    const unsubPresets = subscribePresets(uid, setCustomPresets, () => {});
    const unsubJobs = subscribeRenderJobs(uid, setRenderJobs, () => {});
    return () => {
      unsubProjects();
      unsubPresets();
      unsubJobs();
    };
  }, [authReady, uid, showToast]);

  const allPresets = useMemo(
    () => [...customPresets, ...BUILT_IN_PRESETS],
    [customPresets],
  );

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );

  // Poll active server FFmpeg render jobs & sync status into Firestore
  const lastSyncedProgressRef = useRef<Record<string, { status: string; progress: number }>>({});
  const activeJobs = useMemo(
    () => renderJobs.filter((j) => (j.status === 'queued' || j.status === 'rendering') && j.serverJobId),
    [renderJobs],
  );

  useEffect(() => {
    if (!uid || activeJobs.length === 0) return;
    const timer = window.setInterval(() => {
      activeJobs.forEach(async (job) => {
        if (!job.serverJobId) return;
        try {
          const res = await fetch(`/api/render/${job.serverJobId}/status`);
          if (!res.ok) {
            if (res.status === 404) {
              await updateRenderJobRecord(uid, job.id, {
                status: 'failed',
                errorMessage: 'Render session expired on server. Please render again.',
              });
              await updateClipRenderState(uid, job.projectId, job.clipId, 'failed', job.id);
            }
            return;
          }
          const data = (await res.json()) as {
            status: RenderJobRecord['status'];
            progress: number;
            outputFilename?: string;
            fileSizeBytes?: number;
            errorMessage?: string;
          };
          const prev = lastSyncedProgressRef.current[job.id];
          const progressChanged =
            !prev || prev.status !== data.status || Math.abs(data.progress - prev.progress) >= 12;
          if (!progressChanged) return;
          lastSyncedProgressRef.current[job.id] = { status: data.status, progress: data.progress };

          await updateRenderJobRecord(uid, job.id, {
            status: data.status,
            progress: data.progress,
            outputFilename: data.outputFilename,
            fileSizeBytes: data.fileSizeBytes,
            errorMessage: data.errorMessage,
          });
          if (data.status === 'completed') {
            await updateClipRenderState(
              uid,
              job.projectId,
              job.clipId,
              'completed',
              job.id,
              data.outputFilename,
            );
            showToast(`"${job.clipTitle}" finished rendering.`, 'success');
          } else if (data.status === 'failed') {
            await updateClipRenderState(uid, job.projectId, job.clipId, 'failed', job.id);
            showToast(`Render failed for "${job.clipTitle}".`, 'error');
          } else if (data.status === 'rendering' && prev?.status !== 'rendering') {
            await updateClipRenderState(uid, job.projectId, job.clipId, 'rendering', job.id);
          }
        } catch {
          // transient poll failure retries next interval
        }
      });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [uid, activeJobs, showToast]);

  const handleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleOpenProject = async (projectId: string) => {
    if (!uid) return;
    setActiveProjectId(projectId);
    setView('studio');
    setMobileNavOpen(false);
    setClipsLoading(true);
    try {
      const clips = await fetchProjectClips(uid, projectId);
      setActiveClips(clips);
    } catch {
      showToast('Failed to load project clips.', 'error');
    } finally {
      setClipsLoading(false);
    }
  };

  const handleIntakeComplete = async (payload: {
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
  }) => {
    if (!uid) return;
    const chosenPreset = allPresets.find((p) => p.id === payload.presetId);
    const styleSnapshot: CaptionStyle = chosenPreset
      ? {
          fontFamily: chosenPreset.fontFamily,
          fontSize: chosenPreset.fontSize,
          bold: chosenPreset.bold,
          uppercase: chosenPreset.uppercase,
          textColor: chosenPreset.textColor,
          highlightColor: chosenPreset.highlightColor,
          outlineColor: chosenPreset.outlineColor,
          outlineWidth: chosenPreset.outlineWidth,
          boxOpacity: chosenPreset.boxOpacity,
          position: chosenPreset.position,
          maxWordsPerLine: chosenPreset.maxWordsPerLine,
        }
      : DEFAULT_STYLE;

    const { projectId } = await createProjectWithClips(
      uid,
      {
        title: payload.title,
        sourceType: payload.sourceType,
        sourceRef: payload.sourceRef,
        channelName: payload.channelName,
        thumbnailUrl: payload.thumbnailUrl,
        durationSec: payload.durationSec,
        width: payload.width,
        height: payload.height,
        sourceLanguageCode: payload.analysis.sourceLanguageCode,
        sourceLanguageName: payload.analysis.sourceLanguageName,
        targetLanguageCode: payload.analysis.targetLanguageCode,
        targetLanguageName: payload.analysis.targetLanguageName,
        status: 'ready',
        summary: payload.analysis.summary,
        mediaId: payload.mediaId,
        transcriptText: payload.analysis.transcriptText,
      },
      payload.analysis.clips.map((c) => ({
        ...c,
        framingMode: 'center',
        captionMode: 'translated',
        translatedLanguageCode: payload.analysis.targetLanguageCode,
        translatedLanguageName: payload.analysis.targetLanguageName,
        presetId: chosenPreset?.id,
        styleSnapshot,
      })),
    );

    setShowIntake(false);
    showToast(`Generated ${payload.analysis.clips.length} vertical clips.`, 'success');
    await handleOpenProject(projectId);
  };

  const handleUpdateClip = async (clipId: string, patch: Partial<ClipRecord>) => {
    if (!uid || !activeProjectId) return;
    setActiveClips((prev) => prev.map((c) => (c.id === clipId ? { ...c, ...patch } : c)));
    await updateClip(uid, activeProjectId, clipId, patch);
  };

  const handleDeleteClip = async (clipId: string) => {
    if (!uid || !activeProjectId) return;
    await deleteClip(uid, activeProjectId, clipId);
    setActiveClips((prev) => prev.filter((c) => c.id !== clipId));
    showToast('Clip removed from project.', 'info');
  };

  const handleApplyStyleAll = async (style: CaptionStyle, presetId?: string) => {
    if (!uid || !activeProjectId) return;
    setActiveClips((prev) => prev.map((c) => ({ ...c, styleSnapshot: style, presetId })));
    await Promise.all(
      activeClips.map((c) => updateClip(uid, activeProjectId, c.id, { styleSnapshot: style, presetId })),
    );
    showToast('Applied caption style to all clips.', 'success');
  };

  const handleSavePreset = async (name: string, style: CaptionStyle, existingId?: string) => {
    if (!uid) throw new Error('Not signed in.');
    return savePreset(uid, name, style, existingId);
  };

  const handleDeletePreset = async (presetId: string) => {
    if (!uid) return;
    await deletePreset(uid, presetId);
    showToast('Preset deleted.', 'info');
  };

  const handleAttachVideo = async (file: File) => {
    if (!uid || !activeProject) return;
    const formData = new FormData();
    formData.append('video', file);
    try {
      const res = await fetch('/api/upload', { method: 'POST', body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Video upload failed.');
      const uploaded = data as UploadResponse;
      await updateProject(uid, activeProject.id, {
        mediaId: uploaded.mediaId,
        width: uploaded.width,
        height: uploaded.height,
        durationSec: uploaded.durationSec || activeProject.durationSec,
      });
      showToast('Video attached. You can now render 9:16 MP4 clips directly.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not attach video.', 'error');
    }
  };

  const handleRenderClip = async (clip: ClipRecord) => {
    if (!uid || !activeProject?.mediaId) {
      showToast('Attach a local video file to render MP4 clips.', 'error');
      return;
    }
    try {
      const res = await fetch('/api/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mediaId: activeProject.mediaId,
          clipTitle: clip.title,
          startTime: clip.startTime,
          endTime: clip.endTime,
          framingMode: clip.framingMode,
          panX: clip.panX,
          captionMode: clip.captionMode,
          cues: clip.cues,
          style: clip.styleSnapshot ?? DEFAULT_STYLE,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start render.');

      const jobId = await createRenderJobRecord(uid, {
        projectId: activeProject.id,
        clipId: clip.id,
        clipTitle: clip.title,
        targetLanguageName: clip.translatedLanguageName || activeProject.targetLanguageName,
        framingMode: clip.framingMode,
        duration: clip.duration,
        serverJobId: data.serverJobId,
      });
      await updateClipRenderState(uid, activeProject.id, clip.id, 'rendering', jobId);
      setActiveClips((prev) =>
        prev.map((c) => (c.id === clip.id ? { ...c, renderStatus: 'rendering', latestRenderJobId: jobId } : c)),
      );
      showToast(`Rendering "${clip.title}"...`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Render request failed.', 'error');
    }
  };

  const handleRenderAll = async () => {
    if (!activeProject?.mediaId) {
      showToast('Attach a local video file to render all clips.', 'error');
      return;
    }
    for (const clip of activeClips) {
      await handleRenderClip(clip);
    }
    setView('queue');
  };

  const handleExportScript = async () => {
    if (!activeProject) return;
    try {
      const res = await fetch('/api/export/script', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectTitle: activeProject.title,
          youtubeUrl: activeProject.sourceType === 'youtube' ? activeProject.sourceRef : '',
          clips: activeClips.map((c) => ({
            title: c.title,
            startTime: c.startTime,
            endTime: c.endTime,
            framingMode: c.framingMode,
            panX: c.panX,
            captionMode: c.captionMode,
            cues: c.cues,
            style: c.styleSnapshot ?? DEFAULT_STYLE,
          })),
        }),
      });
      if (!res.ok) throw new Error('Could not generate batch script.');
      const scriptText = await res.text();
      const filename = `${activeProject.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'clipforge'}-batch.sh`;
      triggerFileDownload(scriptText, filename, 'text/x-shellscript');
      showToast('Downloaded yt-dlp + ffmpeg batch script.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Export failed.', 'error');
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    if (!uid) return;
    await deleteProject(uid, projectId);
    if (activeProjectId === projectId) {
      setActiveProjectId(null);
      setActiveClips([]);
      setView('projects');
    }
    showToast('Project deleted.', 'info');
  };

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return projects.filter((p) => {
      if (sourceFilter !== 'all' && p.sourceType !== sourceFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.sourceLanguageName.toLowerCase().includes(q) ||
        p.targetLanguageName.toLowerCase().includes(q) ||
        (p.channelName ?? '').toLowerCase().includes(q)
      );
    });
  }, [projects, searchQuery, sourceFilter]);

  // Loading gate
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0C0E12] flex items-center justify-center">
        <span className="font-display text-lg font-bold tracking-tight text-[#F3F4F6]">
          ClipForge
        </span>
      </div>
    );
  }

  if (!user) {
    return <SignInView onSignIn={() => void handleSignIn()} signingIn={signingIn} error={authError} />;
  }

  const navItems: Array<{ id: ActiveView; label: string; icon: typeof FolderOpen; count?: number }> = [
    { id: 'projects', label: 'Projects', icon: FolderOpen },
    { id: 'queue', label: 'Render Queue', icon: ListVideo, count: activeJobs.length || undefined },
    { id: 'presets', label: 'Caption Presets', icon: Palette },
  ];

  const breadcrumbTitle =
    view === 'studio' && activeProject
      ? `Projects / ${activeProject.title}`
      : view === 'queue'
        ? 'Render Queue'
        : view === 'presets'
          ? 'Caption Presets'
          : 'Projects';

  return (
    <div className="h-screen bg-[#0C0E12] text-[#F3F4F6] flex overflow-hidden">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/60 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Persistent Sidebar */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-[248px] shrink-0 bg-[#14171E] border-r border-[#232833] flex flex-col transition-transform duration-200 lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-5 border-b border-[#232833] flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setView('projects');
              setMobileNavOpen(false);
            }}
            className="font-display text-lg font-bold tracking-tight text-[#F3F4F6] whitespace-nowrap cursor-pointer"
          >
            ClipForge
          </button>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="lg:hidden p-1.5 text-[#949DB0] hover:text-[#F3F4F6]"
            aria-label="Close menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = view === item.id || (view === 'studio' && item.id === 'projects');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setView(item.id);
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#1A1E27] text-[#F3F4F6]'
                    : 'text-[#949DB0] hover:text-[#F3F4F6] hover:bg-[#1A1E27]/50'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className={`w-4 h-4 ${active ? 'text-[#E04F3E]' : ''}`} />
                  <span>{item.label}</span>
                </span>
                {item.count !== undefined && (
                  <span className="text-xs font-mono tabular-nums text-[#F59E0B]">{item.count}</span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Signed-in user footer */}
        <div className="p-3 border-t border-[#232833]">
          <div className="flex items-center gap-2.5 px-2 py-2">
            {user.photoURL ? (
              <img
                src={user.photoURL}
                alt=""
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-full object-cover border border-[#2F3645] shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-full bg-[#1A1E27] border border-[#2F3645] flex items-center justify-center text-xs font-semibold shrink-0">
                {(user.displayName || user.email || 'U')[0].toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[#F3F4F6] truncate">
                {user.displayName || 'Creator'}
              </p>
              <p className="text-[11px] text-[#6B7487] truncate">{user.email}</p>
            </div>
            <button
              type="button"
              onClick={() => void signOut(auth)}
              className="p-1.5 text-[#6B7487] hover:text-[#F3F4F6] rounded-md cursor-pointer"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Top Bar Contract */}
        <header className="shrink-0 h-14 px-4 sm:px-6 border-b border-[#232833] bg-[#0C0E12] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[#949DB0] hover:text-[#F3F4F6]"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="font-display text-sm font-semibold text-[#F3F4F6] truncate">
              {breadcrumbTitle}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => setShowIntake(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#E04F3E] hover:bg-[#C84031] text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Project</span>
          </button>
        </header>

        {/* Active View Surface */}
        <main className="flex-1 min-h-0 overflow-y-auto">
          {view === 'projects' && (
            <div className="p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h2 className="font-display text-2xl font-semibold text-[#F3F4F6]">Projects</h2>
                  <p className="text-sm text-[#949DB0] mt-1">
                    Ingest long-form videos in any language and manage your vertical clip pipelines.
                  </p>
                </div>

                {/* Live Search & Source Filter */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#6B7487] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search projects..."
                      className="w-48 sm:w-56 bg-[#14171E] border border-[#232833] focus:border-[#E04F3E] rounded-lg pl-8 pr-3 py-1.5 text-xs text-[#F3F4F6] placeholder-[#6B7487] outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-0.5 p-0.5 bg-[#14171E] border border-[#232833] rounded-lg">
                    {(['all', 'upload', 'youtube'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setSourceFilter(f)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap cursor-pointer ${
                          sourceFilter === f
                            ? 'bg-[#1A1E27] text-[#F3F4F6]'
                            : 'text-[#949DB0] hover:text-[#F3F4F6]'
                        }`}
                      >
                        {f === 'all' ? 'All' : f === 'upload' ? 'Uploads' : 'YouTube'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {projectsLoading ? (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {[1, 2, 3].map((n) => (
                    <div
                      key={n}
                      className="h-60 bg-[#14171E] border border-[#232833] rounded-xl animate-pulse"
                    />
                  ))}
                </div>
              ) : filteredProjects.length === 0 ? (
                <div className="bg-[#14171E] border border-[#232833] rounded-xl p-12 text-center">
                  <Film className="w-8 h-8 text-[#6B7487] mx-auto mb-3" />
                  <p className="text-sm font-medium text-[#F3F4F6]">
                    {projects.length === 0 ? 'No clipping projects yet' : 'No matching projects'}
                  </p>
                  <p className="text-xs text-[#949DB0] mt-1 max-w-sm mx-auto mb-5">
                    {projects.length === 0
                      ? 'Paste a YouTube link or upload a local video file to detect moments and burn translated 9:16 captions.'
                      : 'Try clearing your search or switching source filters.'}
                  </p>
                  {projects.length === 0 && (
                    <button
                      type="button"
                      onClick={() => setShowIntake(true)}
                      className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold bg-[#E04F3E] hover:bg-[#C84031] text-white rounded-lg cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      Create First Project
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {filteredProjects.map((project) => (
                    <article
                      key={project.id}
                      className="group bg-[#14171E] border border-[#232833] hover:border-[#2F3645] rounded-xl overflow-hidden flex flex-col transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenProject(project.id)}
                        className="relative aspect-video bg-[#0C0E12] overflow-hidden text-left cursor-pointer"
                      >
                        {project.thumbnailUrl ? (
                          <img
                            src={project.thumbnailUrl}
                            alt={project.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-[#1A1E27]">
                            {project.sourceType === 'youtube' ? (
                              <Link2 className="w-7 h-7 text-[#6B7487]" />
                            ) : (
                              <Film className="w-7 h-7 text-[#6B7487]" />
                            )}
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                        <span className="absolute bottom-2 right-2 text-[11px] font-mono tabular-nums text-white/90 bg-black/65 px-1.5 py-0.5 rounded">
                          {formatTimecode(project.durationSec)}
                        </span>
                      </button>

                      <div className="p-4 flex-1 flex flex-col">
                        <button
                          type="button"
                          onClick={() => void handleOpenProject(project.id)}
                          className="text-left cursor-pointer"
                        >
                          <h3 className="font-display text-sm font-semibold text-[#F3F4F6] group-hover:text-[#E04F3E] transition-colors line-clamp-2">
                            {project.title}
                          </h3>
                        </button>
                        <p className="text-xs text-[#949DB0] mt-1.5">
                          {project.sourceLanguageName} → {project.targetLanguageName} ·{' '}
                          <span className="font-mono tabular-nums">{project.clipCount}</span> clips
                        </p>
                        <div className="mt-auto pt-3 flex items-center justify-between text-xs text-[#6B7487]">
                          <span>{project.sourceType === 'youtube' ? 'YouTube URL' : 'Uploaded video'}</span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteProject(project.id)}
                            className="p-1 text-[#6B7487] hover:text-[#EF4444] rounded cursor-pointer"
                            aria-label="Delete project"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {view === 'studio' && activeProject && (
            clipsLoading ? (
              <div className="p-8 text-sm text-[#949DB0]">Loading project clips...</div>
            ) : (
              <ClipStudio
                project={activeProject}
                clips={activeClips}
                presets={allPresets}
                renderJobs={renderJobs}
                onBack={() => setView('projects')}
                onUpdateClip={handleUpdateClip}
                onDeleteClip={handleDeleteClip}
                onApplyStyleAll={handleApplyStyleAll}
                onSavePreset={(name, style) => handleSavePreset(name, style)}
                onAttachVideo={handleAttachVideo}
                onRenderClip={handleRenderClip}
                onRenderAll={handleRenderAll}
                onExportScript={handleExportScript}
                onToast={showToast}
              />
            )
          )}

          {view === 'queue' && (
            <RenderQueueView
              jobs={renderJobs}
              onDeleteJob={async (jobId) => {
                if (!uid) return;
                await deleteRenderJobRecord(uid, jobId);
                showToast('Removed from render queue.', 'info');
              }}
              onOpenProject={(projectId) => void handleOpenProject(projectId)}
            />
          )}

          {view === 'presets' && (
            <PresetsView
              presets={allPresets}
              onSavePreset={handleSavePreset}
              onDeletePreset={handleDeletePreset}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      {/* Intake Modal */}
      {showIntake && (
        <IntakeModal
          presets={allPresets}
          onClose={() => setShowIntake(false)}
          onComplete={handleIntakeComplete}
        />
      )}

      {/* Toasts */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`px-4 py-2.5 text-xs font-medium rounded-lg border shadow-xl ${
                t.tone === 'error'
                  ? 'bg-[#1F1416] border-[#EF4444]/40 text-[#FCA5A5]'
                  : t.tone === 'success'
                    ? 'bg-[#111E17] border-[#22C55E]/40 text-[#86EFAC]'
                    : 'bg-[#14171E] border-[#2F3645] text-[#F3F4F6]'
              }`}
            >
              {t.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ClipForgeShell />
    </ErrorBoundary>
  );
}
