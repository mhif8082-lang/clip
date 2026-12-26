import type { CaptionCue, CaptionMode, CaptionStyle } from '../types';

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(remMins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(remMins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTimecodePrecise(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

export function formatSrtTimestamp(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(Math.min(ms, 999)).padStart(3, '0')}`;
}

export function formatAssTimestamp(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const cs = Math.round((safe - Math.floor(safe)) * 100);
  return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(Math.min(cs, 99)).padStart(2, '0')}`;
}

function hexToAssColor(hex: string, alpha = 0): string {
  const clean = /^#[0-9A-Fa-f]{6}$/.test(hex) ? hex.slice(1) : 'FFFFFF';
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

export function wrapCaptionText(text: string, maxWordsPerLine: number): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  // If CJK without spaces, wrap every ~14 characters
  const words = trimmed.split(/\s+/);
  if (words.length <= 1 && trimmed.length > 18) {
    const chunkSize = Math.max(8, maxWordsPerLine * 3);
    const lines: string[] = [];
    for (let i = 0; i < trimmed.length; i += chunkSize) {
      lines.push(trimmed.slice(i, i + chunkSize));
    }
    return lines.slice(0, 3).join('\\N');
  }
  const perLine = Math.max(2, Math.min(10, maxWordsPerLine));
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += perLine) {
    lines.push(words.slice(i, i + perLine).join(' '));
  }
  return lines.slice(0, 3).join('\\N');
}

function sanitizeAssText(text: string): string {
  return text.replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, ' ').trim();
}

export function getCueDisplayText(
  cue: CaptionCue,
  mode: CaptionMode,
): { primary: string; secondary?: string } {
  const orig = cue.originalText.trim();
  const trans = cue.translatedText.trim();
  if (mode === 'original') return { primary: orig || trans };
  if (mode === 'dual') {
    if (orig && trans && orig !== trans) {
      return { primary: trans, secondary: orig };
    }
    return { primary: trans || orig };
  }
  return { primary: trans || orig };
}

export function buildSrtContent(
  cues: CaptionCue[],
  clipStart: number,
  mode: CaptionMode,
): string {
  const lines: string[] = [];
  cues.forEach((cue, idx) => {
    const relStart = Math.max(0, cue.start - clipStart);
    const relEnd = Math.max(relStart + 0.3, cue.end - clipStart);
    const { primary, secondary } = getCueDisplayText(cue, mode);
    if (!primary) return;
    lines.push(String(idx + 1));
    lines.push(`${formatSrtTimestamp(relStart)} --> ${formatSrtTimestamp(relEnd)}`);
    lines.push(secondary ? `${primary}\n${secondary}` : primary);
    lines.push('');
  });
  return lines.join('\n');
}

export function buildAssContent(
  cues: CaptionCue[],
  clipStart: number,
  clipEnd: number,
  mode: CaptionMode,
  style: CaptionStyle,
): string {
  // Use DejaVu Sans / Noto Sans in libass for reliable cross-script rendering
  const assFont = style.fontFamily === 'Plus Jakarta Sans' || style.fontFamily === 'DM Sans'
    ? 'DejaVu Sans'
    : style.fontFamily;

  const primaryColor = hexToAssColor(style.textColor, 0);
  const secondaryColor = hexToAssColor(style.highlightColor, 0);
  const outlineColor = hexToAssColor(style.outlineColor, 0);
  const useBox = style.boxOpacity > 0.05;
  const borderStyle = useBox ? 3 : 1;
  const backAlpha = useBox ? 1 - style.boxOpacity : 1;
  const backColor = hexToAssColor(useBox ? '#0C0E12' : '#000000', backAlpha);

  // Alignment: 2=bottom-center, 5=mid-center, 8=top-center
  const alignment = style.position === 'upper' ? 8 : style.position === 'center' ? 5 : 2;
  const marginV = style.position === 'upper' ? 210 : style.position === 'center' ? 0 : 280;
  const dualFontSize = Math.max(30, Math.round(style.fontSize * 0.72));

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1080',
    'PlayResY: 1920',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Primary,${assFont},${style.fontSize},${primaryColor},${secondaryColor},${useBox ? backColor : outlineColor},${backColor},${style.bold ? -1 : 0},0,0,0,100,100,0,0,${borderStyle},${style.outlineWidth},${useBox ? 0 : 2},${alignment},84,84,${marginV},1`,
    `Style: Secondary,${assFont},${dualFontSize},${secondaryColor},${primaryColor},${useBox ? backColor : outlineColor},${backColor},0,0,0,0,100,100,0,0,${borderStyle},${Math.max(1, style.outlineWidth - 1)},1,${alignment},84,84,${Math.max(60, marginV - style.fontSize - 32)},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const clipDur = Math.max(1, clipEnd - clipStart);
  const events: string[] = [];

  for (const cue of cues) {
    const absStart = cue.start;
    const absEnd = cue.end;
    if (absEnd <= clipStart || absStart >= clipEnd) continue;

    const relStart = Math.max(0, absStart - clipStart);
    const relEnd = Math.min(clipDur, Math.max(relStart + 0.25, absEnd - clipStart));
    const { primary, secondary } = getCueDisplayText(cue, mode);
    if (!primary) continue;

    const formattedPrimary = style.uppercase ? primary.toUpperCase() : primary;
    const wrappedPrimary = wrapCaptionText(sanitizeAssText(formattedPrimary), style.maxWordsPerLine);
    events.push(
      `Dialogue: 0,${formatAssTimestamp(relStart)},${formatAssTimestamp(relEnd)},Primary,,0,0,0,,${wrappedPrimary}`,
    );

    if (secondary && mode === 'dual') {
      const wrappedSecondary = wrapCaptionText(sanitizeAssText(secondary), style.maxWordsPerLine + 2);
      events.push(
        `Dialogue: 0,${formatAssTimestamp(relStart)},${formatAssTimestamp(relEnd)},Secondary,,0,0,0,,${wrappedSecondary}`,
      );
    }
  }

  return [...header, ...events, ''].join('\n');
}

export function triggerFileDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
