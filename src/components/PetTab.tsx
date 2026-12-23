import { useEffect, useRef, useState } from 'react';
import { Sparkles, Loader2, Upload, Link as LinkIcon } from 'lucide-react';
import { useT } from '../i18n';
import { loadPetState, savePetState, applyPetWindow, pickPetForRole } from '../engine/pet-state';
import { importCodexPetZip } from '../engine/pet-zip-import';
import { listInstalledPets, type InstalledPet } from '../engine/pet-import';
import type { PetState, DuckSettings, Role } from '../engine/types';

interface PetTabProps {
  draft: DuckSettings;
  setDraft: React.Dispatch<React.SetStateAction<DuckSettings>>;
  /** 当前激活员工的角色 — 给"恢复跟员工角色"按钮用 */
  activeRole?: Role | null;
}

const BUILTIN_PETS: Array<{ id: string; nameKey: string; ext: 'webp' | 'png' }> = [
  { id: 'rubber-duck-2-0', nameKey: 'settings.petPresetRubberDuck',    ext: 'webp' },
  { id: 'review-owl',      nameKey: 'settings.petPresetReviewOwl',     ext: 'webp' },
  { id: 'terminal-ghost',  nameKey: 'settings.petPresetTerminalGhost', ext: 'webp' },
];

/** atlas 尺寸 = 1536×1872，单元 192×208，缩到 96×104 即一半。 */
const THUMB_WIDTH = 96;
const THUMB_HEIGHT = 104;
const THUMB_SCALED_ATLAS = '768px 936px';

const SIZE_OPTIONS: Array<{ value: 0.75 | 1.0 | 1.25; labelKey: string }> = [
  { value: 0.75, labelKey: 'settings.petSizeSmall' },
  { value: 1.0,  labelKey: 'settings.petSizeNormal' },
  { value: 1.25, labelKey: 'settings.petSizeLarge' },
];

export function PetTab({ draft: _draft, setDraft: _setDraft, activeRole }: PetTabProps) {
  const t = useT();
  const [state, setState] = useState<PetState | null>(null);
  const [busy, setBusy] = useState(false);
  const [importMsg, setImportMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [userPets, setUserPets] = useState<InstalledPet[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function refreshUserPets() {
    const all = await listInstalledPets();
    setUserPets(all.filter((p) => p.source === 'user'));
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const s = await loadPetState();
      if (cancelled) return;
      setState(s);
      await refreshUserPets();
    })();
    return () => { cancelled = true; };
  }, []);

  if (!state) {
    return (
      <div className="flex items-center justify-center py-12 text-[color:var(--color-ink-300)]">
        <Loader2 size={16} className="animate-spin mr-2" />
        <span className="text-[12px]">{t('common.loading') || 'Loading...'}</span>
      </div>
    );
  }

  const update = async (patch: Partial<PetState>) => {
    const next: PetState = { ...state, ...patch };
    setState(next);
    setBusy(true);
    try {
      await savePetState(next);
      if (patch.enabled !== undefined) {
        await applyPetWindow(next.enabled);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* 标题 + 总开关 */}
      <section>
        <div className="flex items-center gap-2 mb-2">
          <Sparkles size={16} className="text-[color:var(--color-duck-500)]" />
          <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
            {t('settings.petTitle')}
          </h2>
        </div>
        <p className="text-[12px] text-[color:var(--color-ink-500)] leading-[1.7]">
          {t('settings.petDesc')}
        </p>
      </section>

      <section className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] px-4 py-3 flex items-center justify-between">
        <div className="flex flex-col">
          <span className="text-[13px] font-medium text-[color:var(--color-ink-900)]">
            {t('settings.petEnable')}
          </span>
          <span className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">
            {t('settings.petEnableHint')}
          </span>
        </div>
        <label className="inline-flex items-center cursor-pointer">
          <input
            type="checkbox"
            checked={state.enabled}
            disabled={busy}
            onChange={(e) => update({ enabled: e.target.checked })}
            className="sr-only peer"
          />
          <div className="w-10 h-6 bg-[color:var(--color-line)] peer-checked:bg-[color:var(--color-duck-500)] rounded-full relative transition-colors peer-disabled:opacity-50">
            <div className="absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform peer-checked:translate-x-4" />
          </div>
        </label>
      </section>

      {/* 形象选择 */}
      <section>
        <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2.5">
          {t('settings.petCurrentForm')}
        </label>
        <div className="grid grid-cols-3 gap-2">
          {BUILTIN_PETS.map((p) => {
            const active = state.currentPetId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                disabled={busy || !state.enabled}
                onClick={() => update({ currentPetId: p.id, petPinnedByUser: true })}
                className={`group relative rounded-[14px] px-3 py-3 text-[12px] border transition-all ${
                  active
                    ? 'bg-[color:var(--color-duck-50)] border-[color:var(--color-duck-500)] ring-1 ring-[color:var(--color-duck-500)]'
                    : 'bg-[color:var(--color-surface)] border-[color:var(--color-line)] hover:bg-[color:var(--color-line-soft)]'
                } disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                <div className="aspect-square mb-1.5 rounded-lg bg-[color:var(--color-line-soft)] overflow-hidden flex items-center justify-center">
                  <div
                    style={{
                      width: THUMB_WIDTH,
                      height: THUMB_HEIGHT,
                      backgroundImage: `url(/pets/${p.id}/spritesheet.${p.ext})`,
                      backgroundPosition: '0px 0px',
                      backgroundSize: THUMB_SCALED_ATLAS,
                      imageRendering: 'pixelated',
                    }}
                  />
                </div>
                <span className={`text-[12px] ${active ? 'font-semibold text-[color:var(--color-ink-900)]' : 'text-[color:var(--color-ink-700)]'}`}>
                  {t(p.nameKey)}
                </span>
              </button>
            );
          })}
          {userPets.map((p) => {
            const active = state.currentPetId === p.manifest.id;
            return (
              <button
                key={p.manifest.id}
                type="button"
                disabled={busy || !state.enabled}
                onClick={() => update({ currentPetId: p.manifest.id, petPinnedByUser: true })}
                className={`group relative rounded-[14px] px-3 py-3 text-[12px] border transition-all ${
                  active
                    ? 'bg-[color:var(--color-duck-50)] border-[color:var(--color-duck-500)] ring-1 ring-[color:var(--color-duck-500)]'
                    : 'bg-[color:var(--color-surface)] border-[color:var(--color-line)] hover:bg-[color:var(--color-line-soft)]'
                } disabled:opacity-50 disabled:cursor-not-allowed`}
                title={`${p.manifest.displayName}（导入）`}
              >
                <div className="aspect-square mb-1.5 rounded-lg bg-[color:var(--color-line-soft)] overflow-hidden flex items-center justify-center">
                  {p.atlasUrl ? (
                    <div
                      style={{
                        width: THUMB_WIDTH,
                        height: THUMB_HEIGHT,
                        backgroundImage: `url(${p.atlasUrl})`,
                        backgroundPosition: '0px 0px',
                        backgroundSize: THUMB_SCALED_ATLAS,
                        imageRendering: 'pixelated',
                      }}
                    />
                  ) : (
                    <Sparkles size={20} className="text-[color:var(--color-ink-300)]" />
                  )}
                </div>
                <span className={`text-[12px] truncate ${active ? 'font-semibold text-[color:var(--color-ink-900)]' : 'text-[color:var(--color-ink-700)]'}`}>
                  {p.manifest.displayName}
                </span>
              </button>
            );
          })}
        </div>
        <div className="mt-2 flex flex-col gap-2">
          {state.petPinnedByUser && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[color:var(--color-line-soft)] text-[11px] text-[color:var(--color-ink-500)]">
              <span className="leading-[1.5]">
                已 pin 当前形象，切员工不再自动改桌宠。恢复跟员工后，会自动使用角色指定的桌宠。
              </span>
              <button
                type="button"
                onClick={async () => {
                  const next: PetState = { ...state, petPinnedByUser: false };
                  setState(next);
                  setBusy(true);
                  try {
                    await savePetState(next);
                    if (activeRole?.defaultPetId) {
                      const decision = pickPetForRole(next, activeRole);
                      if (decision.changed) {
                        const applied: PetState = { ...next, currentPetId: decision.nextPetId };
                        setState(applied);
                        await savePetState(applied);
                        const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
                        if (isTauri) {
                          try {
                            const { emit } = await import('@tauri-apps/api/event');
                            await emit('pet:reload-atlas', { petId: decision.nextPetId });
                          } catch { /* ignore */ }
                        }
                      }
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
                disabled={busy}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 h-7 rounded-md bg-[color:var(--color-surface)] border border-[color:var(--color-line)] text-[color:var(--color-ink-700)] text-[11px] font-medium hover:bg-[color:var(--color-canvas)] disabled:opacity-50 transition-colors"
                title="清除手动 pin，让桌宠形象自动跟当前员工的角色"
              >
                <LinkIcon size={11} />
                恢复跟员工
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 显示尺寸 */}
      <section>
        <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2.5">
          {t('settings.petSize')}
        </label>
        <div className="grid grid-cols-3 gap-2">
          {SIZE_OPTIONS.map((opt) => {
            const active = state.sizeScale === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={busy || !state.enabled}
                onClick={() => update({ sizeScale: opt.value })}
                className={`rounded-[10px] px-3 py-2.5 text-[12px] border transition-all ${
                  active
                    ? 'bg-[color:var(--color-duck-50)] border-[color:var(--color-duck-500)] ring-1 ring-[color:var(--color-duck-500)] font-semibold text-[color:var(--color-ink-900)]'
                    : 'bg-[color:var(--color-surface)] border-[color:var(--color-line)] text-[color:var(--color-ink-700)] hover:bg-[color:var(--color-line-soft)]'
                } disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                {t(opt.labelKey)}
              </button>
            );
          })}
        </div>
      </section>

      {/* 静音 */}
      <section className="flex items-center justify-between rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] px-4 py-3">
        <span className="text-[13px] font-medium text-[color:var(--color-ink-900)]">
          {t('settings.petMute')}
        </span>
        <input
          type="checkbox"
          checked={state.muted}
          disabled={busy || !state.enabled}
          onChange={(e) => update({ muted: e.target.checked })}
          className="w-4 h-4 accent-[color:var(--color-duck-500)] disabled:opacity-50"
        />
      </section>

      {/* 导入 Codex pet 包 */}
      <section className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col">
            <span className="text-[13px] font-medium text-[color:var(--color-ink-900)]">
              导入 Codex pet 包 (.zip)
            </span>
            <span className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">
              达客与 OpenAI Codex pet 格式兼容，可直接拖入 Petdex / 社区分享的 .zip
            </span>
          </div>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3 h-8 rounded-md bg-[color:var(--color-surface)] border border-[color:var(--color-line)] text-[12px] hover:bg-[color:var(--color-line-soft)] disabled:opacity-50"
          >
            <Upload size={12} />
            选择 .zip
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = ''; // 让同一文件能再选
              if (!f) return;
              setBusy(true);
              setImportMsg(null);
              try {
                const buf = await f.arrayBuffer();
                const r = await importCodexPetZip(new Uint8Array(buf));
                if (r.ok) {
                  setImportMsg({ kind: 'ok', text: `导入成功：${r.displayName}（${r.petId}）` });
                  await refreshUserPets();
                  if (r.petId) await update({ currentPetId: r.petId, petPinnedByUser: true });
                } else {
                  setImportMsg({ kind: 'err', text: r.reason || '导入失败' });
                }
              } catch (err) {
                setImportMsg({ kind: 'err', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
          />
        </div>
        {importMsg && (
          <div
            className={`mt-2 text-[11px] px-2 py-1 rounded ${
              importMsg.kind === 'ok'
                ? 'bg-[color:var(--color-duck-50)] text-[color:var(--color-duck-700)]'
                : 'bg-red-50 text-red-700'
            }`}
          >
            {importMsg.text}
          </div>
        )}
      </section>

    </div>
  );
}
