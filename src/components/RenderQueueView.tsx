import { AlertCircle, CheckCircle2, Clock, Download, Film, Loader2, Trash2 } from 'lucide-react';
import { formatTimecode } from '../lib/subtitles';
import type { RenderJobRecord } from '../types';

interface RenderQueueViewProps {
  jobs: RenderJobRecord[];
  onDeleteJob: (jobId: string) => Promise<void>;
  onOpenProject: (projectId: string) => void;
}

export function RenderQueueView({ jobs, onDeleteJob, onOpenProject }: RenderQueueViewProps) {
  return (
    <div className="p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-[#F3F4F6]">Render Queue</h2>
        <p className="text-sm text-[#949DB0] mt-1">
          Track server-side FFmpeg 9:16 MP4 exports and download finished clips.
        </p>
      </div>

      {jobs.length === 0 ? (
        <div className="bg-[#14171E] border border-[#232833] rounded-xl p-12 text-center">
          <Film className="w-8 h-8 text-[#6B7487] mx-auto mb-3" />
          <p className="text-sm font-medium text-[#F3F4F6]">No rendered clips yet</p>
          <p className="text-xs text-[#949DB0] mt-1 max-w-sm mx-auto">
            Open any project with an attached video file and click Render 9:16 MP4 to queue an export.
          </p>
        </div>
      ) : (
        <div className="bg-[#14171E] border border-[#232833] rounded-xl overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#232833] text-xs font-medium text-[#949DB0]">
                <th className="py-3 px-4">Clip</th>
                <th className="py-3 px-4">Language</th>
                <th className="py-3 px-4">Framing</th>
                <th className="py-3 px-4">Duration</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#232833]/70 text-sm">
              {jobs.map((job) => (
                <tr key={job.id} className="hover:bg-[#1A1E27]/50 transition-colors">
                  <td className="py-3 px-4 min-w-[200px]">
                    <button
                      type="button"
                      onClick={() => onOpenProject(job.projectId)}
                      className="text-left font-medium text-[#F3F4F6] hover:text-[#E04F3E] transition-colors line-clamp-1 cursor-pointer"
                    >
                      {job.clipTitle}
                    </button>
                  </td>
                  <td className="py-3 px-4 text-xs text-[#949DB0] whitespace-nowrap">
                    {job.targetLanguageName}
                  </td>
                  <td className="py-3 px-4 text-xs text-[#949DB0] whitespace-nowrap capitalize">
                    {job.framingMode.replace('_', ' ')}
                  </td>
                  <td className="py-3 px-4 text-xs font-mono tabular-nums text-[#949DB0] whitespace-nowrap">
                    {formatTimecode(job.duration ?? 0)}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    {job.status === 'completed' && (
                      <span className="inline-flex items-center gap-1.5 text-xs text-[#22C55E]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Ready
                        {job.fileSizeBytes
                          ? ` · ${(job.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB`
                          : ''}
                      </span>
                    )}
                    {job.status === 'rendering' && (
                      <div className="flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 text-[#F59E0B] animate-spin" />
                        <span className="text-xs font-mono tabular-nums text-[#F59E0B]">
                          {job.progress}%
                        </span>
                      </div>
                    )}
                    {job.status === 'queued' && (
                      <span className="inline-flex items-center gap-1.5 text-xs text-[#949DB0]">
                        <Clock className="w-3.5 h-3.5" />
                        Queued
                      </span>
                    )}
                    {job.status === 'failed' && (
                      <span
                        className="inline-flex items-center gap-1.5 text-xs text-[#EF4444]"
                        title={job.errorMessage}
                      >
                        <AlertCircle className="w-3.5 h-3.5" />
                        Failed
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      {job.status === 'completed' && job.serverJobId && (
                        <a
                          href={`/api/render/${job.serverJobId}/file`}
                          download={job.outputFilename || 'clip-9x16.mp4'}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#22C55E] border border-[#22C55E]/30 hover:bg-[#22C55E]/10 rounded-md"
                        >
                          <Download className="w-3 h-3" />
                          MP4
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => void onDeleteJob(job.id)}
                        className="p-1.5 text-[#6B7487] hover:text-[#EF4444] rounded-md cursor-pointer"
                        aria-label="Remove job"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
