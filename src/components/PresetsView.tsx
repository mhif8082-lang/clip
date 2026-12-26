import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { DEFAULT_STYLE, FONT_OPTIONS, STUDIO_IMAGES } from '../lib/constants';
import type { CaptionPreset, CaptionStyle } from '../types';

interface PresetsViewProps {
  presets: CaptionPreset[];
  onSavePreset: (name: string, style: CaptionStyle, existingId?: string) => Promise<string>;
  onDeletePreset: (id: string) => Promise<void>;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

export function PresetsView({ presets, onSavePreset, onDeletePreset, onToast }: PresetsViewProps) {
  const [editingName, setEditingName] = useState('');
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [style, setStyle] = useState<CaptionStyle>(DEFAULT_STYLE);
  const [saving, setSaving] = useState(false);

  const loadPreset = (preset: CaptionPreset) => {
    setEditingId(preset.isBuiltIn ? undefined : preset.id);
    setEditingName(preset.isBuiltIn ? `${preset.name} Copy` : preset.name);
    setStyle({
      fontFamily: preset.fontFamily,
      fontSize: preset.fontSize,
      bold: preset.bold,
      uppercase: preset.uppercase,
      textColor: preset.textColor,
      highlightColor: preset.highlightColor,
      outlineColor: preset.outlineColor,
      outlineWidth: preset.outlineWidth,
      boxOpacity: preset.boxOpacity,
      position: preset.position,
      maxWordsPerLine: preset.maxWordsPerLine,
    });
  };

  const handleSave = async () => {
    if (!editingName.trim()) return;
    setSaving(true);
    try {
      await onSavePreset(editingName.trim(), style, editingId);
      onToast(editingId ? 'Preset updated.' : 'Preset saved to cloud.', 'success');
      if (!editingId) setEditingName('');
    } catch {
      onToast('Failed to save preset.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const posClass =
    style.position === 'upper'
      ? 'top-[14%]'
      : style.position === 'center'
        ? 'top-1/2 -translate-y-1/2'
        : 'bottom-[16%]';

  return (
    <div className="p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-[#F3F4F6]">Caption Presets</h2>
        <p className="text-sm text-[#949DB0] mt-1">
          Build reusable subtitle styles synced across projects and applied directly to FFmpeg ASS burn-in exports.
        </p>
      </div>

      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Preset List */}
        <div className="lg:col-span-5 bg-[#14171E] border border-[#232833] rounded-xl divide-y divide-[#232833]">
          <div className="px-4 py-3 flex items-center justify-between">
            <span className="text-xs font-medium text-[#949DB0]">Saved & Built-In Styles</span>
            <button
              type="button"
              onClick={() => {
                setEditingId(undefined);
                setEditingName('');
                setStyle(DEFAULT_STYLE);
              }}
              className="inline-flex items-center gap-1 text-xs text-[#E04F3E] hover:text-[#F3F4F6] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New preset
            </button>
          </div>
          {presets.map((p) => (
            <div
              key={p.id}
              className="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-[#1A1E27]/60 transition-colors"
            >
              <button
                type="button"
                onClick={() => loadPreset(p)}
                className="text-left min-w-0 flex-1 cursor-pointer"
              >
                <p className="text-sm font-medium text-[#F3F4F6] truncate">{p.name}</p>
                <p className="text-xs text-[#6B7487] mt-0.5 font-mono tabular-nums">
                  {p.fontSize}px · {p.position} · {p.isBuiltIn ? 'Built-in' : 'Cloud saved'}
                </p>
              </button>
              {!p.isBuiltIn && (
                <button
                  type="button"
                  onClick={() => void onDeletePreset(p.id)}
                  className="p-1.5 text-[#6B7487] hover:text-[#EF4444] rounded-lg cursor-pointer"
                  aria-label="Delete preset"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </div>

        {/* Live Editor + Mini 9:16 Preview */}
        <div className="lg:col-span-7 bg-[#14171E] border border-[#232833] rounded-xl p-6 grid sm:grid-cols-[190px_minmax(0,1fr)] gap-6">
          <div className="relative aspect-[9/16] rounded-xl overflow-hidden border border-[#232833] bg-black mx-auto w-full max-w-[190px]">
            <img
              src={STUDIO_IMAGES.stagePreview}
              alt="Caption preset preview"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/20" />
            <div className={`absolute left-3 right-3 text-center ${posClass}`}>
              <span
                className="inline-block px-2 py-0.5 rounded leading-tight"
                style={{
                  fontFamily: style.fontFamily,
                  fontSize: `${Math.max(10, Math.round(style.fontSize * 0.22))}px`,
                  fontWeight: style.bold ? 800 : 500,
                  textTransform: style.uppercase ? 'uppercase' : 'none',
                  color: style.textColor,
                  backgroundColor:
                    style.boxOpacity > 0.05 ? `rgba(12,14,18,${style.boxOpacity})` : 'transparent',
                  textShadow:
                    style.boxOpacity <= 0.05 ? `0 2px 6px rgba(0,0,0,0.85), 1px 1px 0 ${style.outlineColor}` : 'none',
                }}
              >
                Sample translated caption line
              </span>
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#949DB0] mb-1">Preset name</label>
              <input
                type="text"
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                placeholder="e.g. Clean Podcast Lower-Third"
                className="w-full bg-[#0C0E12] border border-[#232833] focus:border-[#E04F3E] rounded-lg px-3 py-2 text-sm text-[#F3F4F6] outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#949DB0] mb-1">Font</label>
                <select
                  value={style.fontFamily}
                  onChange={(e) => setStyle({ ...style, fontFamily: e.target.value })}
                  className="w-full bg-[#0C0E12] border border-[#232833] rounded-lg px-2.5 py-2 text-xs text-[#F3F4F6] outline-none"
                >
                  {FONT_OPTIONS.map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#949DB0] mb-1">Safe zone</label>
                <select
                  value={style.position}
                  onChange={(e) => setStyle({ ...style, position: e.target.value as CaptionStyle['position'] })}
                  className="w-full bg-[#0C0E12] border border-[#232833] rounded-lg px-2.5 py-2 text-xs text-[#F3F4F6] outline-none"
                >
                  <option value="lower">Lower</option>
                  <option value="center">Center</option>
                  <option value="upper">Upper</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#949DB0] mb-1">Size ({style.fontSize}px)</label>
                <input
                  type="range"
                  min={28}
                  max={88}
                  value={style.fontSize}
                  onChange={(e) => setStyle({ ...style, fontSize: Number(e.target.value) })}
                  className="studio-slider w-full"
                />
              </div>
              <div>
                <label className="block text-xs text-[#949DB0] mb-1">
                  Box ({Math.round(style.boxOpacity * 100)}%)
                </label>
                <input
                  type="range"
                  min={0}
                  max={0.95}
                  step={0.05}
                  value={style.boxOpacity}
                  onChange={(e) => setStyle({ ...style, boxOpacity: Number(e.target.value) })}
                  className="studio-slider w-full"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="text-[11px] text-[#949DB0]">
                Text
                <input
                  type="color"
                  value={style.textColor}
                  onChange={(e) => setStyle({ ...style, textColor: e.target.value })}
                  className="mt-1 w-full h-8 rounded bg-[#0C0E12] border border-[#232833] cursor-pointer"
                />
              </label>
              <label className="text-[11px] text-[#949DB0]">
                Dual
                <input
                  type="color"
                  value={style.highlightColor}
                  onChange={(e) => setStyle({ ...style, highlightColor: e.target.value })}
                  className="mt-1 w-full h-8 rounded bg-[#0C0E12] border border-[#232833] cursor-pointer"
                />
              </label>
              <label className="text-[11px] text-[#949DB0]">
                Outline
                <input
                  type="color"
                  value={style.outlineColor}
                  onChange={(e) => setStyle({ ...style, outlineColor: e.target.value })}
                  className="mt-1 w-full h-8 rounded bg-[#0C0E12] border border-[#232833] cursor-pointer"
                />
              </label>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setStyle({ ...style, bold: !style.bold })}
                className={`flex-1 py-1.5 text-xs rounded-lg border cursor-pointer ${
                  style.bold ? 'bg-[#1A1E27] border-[#E04F3E] text-[#F3F4F6]' : 'bg-[#0C0E12] border-[#232833] text-[#949DB0]'
                }`}
              >
                Bold
              </button>
              <button
                type="button"
                onClick={() => setStyle({ ...style, uppercase: !style.uppercase })}
                className={`flex-1 py-1.5 text-xs rounded-lg border cursor-pointer ${
                  style.uppercase ? 'bg-[#1A1E27] border-[#E04F3E] text-[#F3F4F6]' : 'bg-[#0C0E12] border-[#232833] text-[#949DB0]'
                }`}
              >
                Uppercase
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!editingName.trim() || saving}
              className="w-full py-2.5 text-sm font-semibold bg-[#E04F3E] hover:bg-[#C84031] disabled:opacity-50 text-white rounded-lg transition-colors cursor-pointer"
            >
              {saving ? 'Saving...' : editingId ? 'Update Preset' : 'Save Preset'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
