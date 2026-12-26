import { ArrowRight, Captions, Languages, Scissors } from 'lucide-react';
import { STUDIO_IMAGES } from '../lib/constants';

interface SignInViewProps {
  onSignIn: () => void;
  signingIn: boolean;
  error?: string | null;
}

export function SignInView({ onSignIn, signingIn, error }: SignInViewProps) {
  return (
    <div className="relative min-h-screen bg-[#0C0E12] text-[#F3F4F6] flex flex-col overflow-hidden">
      {/* Subtle studio backdrop */}
      <div className="pointer-events-none absolute inset-0">
        <img
          src={STUDIO_IMAGES.heroBackdrop}
          alt=""
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover opacity-28"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-[#0C0E12] via-[#0C0E12]/90 to-[#0C0E12]/70" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0C0E12] via-transparent to-[#0C0E12]/60" />
      </div>

      {/* Top Bar Contract (3 zones) */}
      <header className="relative z-10 h-16 px-6 lg:px-12 flex items-center justify-between gap-8 border-b border-[#232833]/70">
        <span className="font-display text-lg font-bold tracking-tight text-[#F3F4F6] whitespace-nowrap shrink-0">
          ClipForge
        </span>

        <nav className="hidden md:flex items-center gap-7 text-sm text-[#949DB0]">
          <a href="#workflow" className="hover:text-[#F3F4F6] transition-colors whitespace-nowrap shrink-0">
            Workflow
          </a>
          <a href="#capabilities" className="hover:text-[#F3F4F6] transition-colors whitespace-nowrap shrink-0">
            Capabilities
          </a>
        </nav>

        <button
          type="button"
          onClick={onSignIn}
          disabled={signingIn}
          className="px-4 py-2 text-sm font-medium bg-[#E04F3E] hover:bg-[#C84031] disabled:opacity-60 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {signingIn ? 'Signing in...' : 'Sign in with Google'}
        </button>
      </header>

      {/* Main Split Hero */}
      <main className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-6 lg:px-12 py-12 lg:py-20 grid lg:grid-cols-12 gap-12 items-center">
        <div className="lg:col-span-7">
          <p className="text-xs font-medium text-[#E04F3E] mb-4">
            Multilingual Clipping Automation
          </p>
          <h1 className="font-display text-4xl sm:text-5xl lg:text-[3.5rem] font-bold tracking-tight leading-[1.08] text-balance text-[#F3F4F6] mb-6">
            Turn long videos into vertical clips in any language.
          </h1>
          <p className="text-base sm:text-lg text-[#949DB0] leading-relaxed max-w-xl mb-8">
            Paste a YouTube link or upload a video file. ClipForge detects the spoken language, finds self-contained moments, translates subtitles, and burns crisp captions directly into 9:16 MP4 exports.
          </p>

          <div className="flex flex-wrap items-center gap-4 mb-10">
            <button
              type="button"
              onClick={onSignIn}
              disabled={signingIn}
              className="inline-flex items-center gap-2.5 px-6 py-3 text-sm font-semibold bg-[#E04F3E] hover:bg-[#C84031] disabled:opacity-60 text-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{signingIn ? 'Connecting account...' : 'Continue with Google'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <span className="text-xs text-[#6B7487]">
              Cloud-synced projects, caption presets, and render queue
            </span>
          </div>

          {error && (
            <div className="max-w-lg mb-8 px-4 py-3 text-sm text-[#FCA5A5] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg">
              {error}
            </div>
          )}

          {/* Quiet capability strip */}
          <div id="capabilities" className="grid sm:grid-cols-3 gap-6 pt-8 border-t border-[#232833]">
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-[#F3F4F6] mb-1.5">
                <Scissors className="w-4 h-4 text-[#E04F3E]" />
                <span>Automated Clipping</span>
              </div>
              <p className="text-xs text-[#949DB0] leading-relaxed">
                Picks standalone hooks and cuts clean 1080×1920 MP4 segments with FFmpeg.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-[#F3F4F6] mb-1.5">
                <Languages className="w-4 h-4 text-[#E04F3E]" />
                <span>Any Source Language</span>
              </div>
              <p className="text-xs text-[#949DB0] leading-relaxed">
                Auto-detects spoken audio and translates timed captions into 18+ languages.
              </p>
            </div>
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-[#F3F4F6] mb-1.5">
                <Captions className="w-4 h-4 text-[#E04F3E]" />
                <span>Burned-In Subtitles</span>
              </div>
              <p className="text-xs text-[#949DB0] leading-relaxed">
                Style fonts, safe zones, and highlight colors once and reuse across projects.
              </p>
            </div>
          </div>
        </div>

        {/* Right: Clean illustrative 9:16 monitor pair */}
        <div id="workflow" className="lg:col-span-5 flex justify-center lg:justify-end">
          <div className="relative flex items-center gap-4">
            <div className="w-[215px] sm:w-[235px] aspect-[9/16] rounded-xl overflow-hidden border border-[#232833] bg-[#14171E] relative shadow-2xl">
              <img
                src={STUDIO_IMAGES.podcastPreview}
                alt="Vertical 9:16 podcast clip preview with burned captions"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/25" />
              <div className="absolute top-3 left-3 right-3 flex items-center justify-between text-[11px] font-mono tabular-nums text-white/85">
                <span>9:16 · 1080×1920</span>
                <span>00:38</span>
              </div>
              <div className="absolute bottom-8 left-4 right-4 text-center">
                <span className="inline-block px-2.5 py-1 bg-black/55 rounded text-sm font-bold text-white leading-snug">
                  Why most creators quit right before it works
                </span>
                <p className="mt-1.5 text-[10px] font-mono text-[#F59E0B]">
                  JA → EN · Translated
                </p>
              </div>
            </div>

            <div className="hidden sm:block w-[165px] aspect-[9/16] rounded-xl overflow-hidden border border-[#232833] bg-[#14171E] relative opacity-85 translate-y-6">
              <img
                src={STUDIO_IMAGES.stagePreview}
                alt="Vertical keynote clip preview"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/20" />
              <div className="absolute bottom-6 left-3 right-3 text-center">
                <span className="inline-block px-2 py-0.5 text-xs font-bold text-white uppercase tracking-tight drop-shadow">
                  Three rules for clear hooks
                </span>
                <p className="mt-1 text-[10px] font-mono text-white/75">
                  ES → EN
                </p>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
