import { useState } from 'react';
import { Sparkles, X, Loader2, AlertCircle, CheckCircle2 } from 'lucide-react';
import { AnimatedModal } from './AnimatedModal';
import { hatchPet } from '../engine/pet-hatch';
import type { DuckSettings } from '../engine/types';

interface HatchDialogProps {
  open: boolean;
  settings: DuckSettings;
  onClose: () => void;
  onSuccess: (petId: string) => void;
}

function slugify(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
}

export function HatchDialog({ open, settings, onClose, onSuccess }: HatchDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [stage, setStage] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName('');
    setDescription('');
    setStage(null);
    setErr(null);
    setBusy(false);
  };

  const handleClose = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const handleHatch = async () => {
    setErr(null);
    setStage(null);
    if (!settings.imageGen) {
      setErr('未配置 image gen —— 请在桌宠设置里填 OpenAI Images 兼容端点的 baseUrl + apiKey + 模型名');
      return;
    }
    const id = slugify(name);
    if (!id) {
      setErr('pet 名字至少含一个英文/数字字符');
      return;
    }
    setBusy(true);
    try {
      const r = await hatchPet(
        { name, id, description },
        settings,
        (s) => setStage(s),
      );
      if (r.ok) {
        setStage('完成');
        setTimeout(() => {
          onSuccess(r.petId!);
          reset();
        }, 800);
      } else {
        setErr(r.reason || '失败');
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatedModal open={open} onClose={handleClose} maxWidth={460}>
      <div className="rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden">
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-[color:var(--color-duck-500)]" />
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
              Hatch 一只新桌宠
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] disabled:opacity-30"
          >
            <X size={14} />
          </button>
        </div>

        <div className="px-6 py-5 flex flex-col gap-4">
          <div>
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              名字
            </label>
            <input
              className="duck-input text-[12px]"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
              placeholder="比如：黄鸭仔小弟、橘猫胖虎"
            />
            <p className="mt-1 text-[11px] text-[color:var(--color-ink-300)]">
              生成的 pet id：<span className="font-mono">{slugify(name) || '(空)'}</span>
            </p>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              一句话描述
            </label>
            <textarea
              className="duck-input text-[12px] min-h-[72px]"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={busy}
              rows={3}
              placeholder="例：戴着圆眼镜的橘猫，尾巴蓬松，眼神犯困。Pixel-art chibi 风格。"
            />
            <p className="mt-1 text-[11px] text-[color:var(--color-ink-300)]">
              描述里强调"transparent background / pixel-art chibi"出图最稳。
            </p>
          </div>

          {!settings.imageGen ? (
            <div className="rounded-[10px] bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-700 flex items-start gap-1.5">
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              <span>
                还没配置 image gen。请去 桌宠 → image gen 配置 填 OpenAI Images 兼容端点的 baseUrl /
                apiKey / 模型名（如 dall-e-3 / qwen-image）。
              </span>
            </div>
          ) : (
            <div className="rounded-[10px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] px-3 py-2 text-[11px] text-[color:var(--color-ink-500)]">
              用 <span className="font-mono">{settings.imageGen.model}</span> @{' '}
              <span className="font-mono">{settings.imageGen.baseUrl}</span> 生成
            </div>
          )}

          {stage && (
            <div className="rounded-[10px] bg-[color:var(--color-duck-50)] border border-[color:var(--color-duck-200)] px-3 py-2 text-[11px] text-[color:var(--color-duck-700)] flex items-center gap-1.5">
              {stage === '完成' ? <CheckCircle2 size={12} /> : <Loader2 size={12} className="animate-spin" />}
              <span>{stage}</span>
            </div>
          )}

          {err && (
            <div className="rounded-[10px] bg-red-50 border border-red-200 px-3 py-2 text-[11px] text-red-700 flex items-start gap-1.5">
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              <span className="break-words">{err}</span>
            </div>
          )}
        </div>

        <div className="flex gap-2 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={handleHatch}
            disabled={busy || !name.trim() || !description.trim() || !settings.imageGen}
            className="duck-btn-primary flex-1 h-9 text-[12px] disabled:opacity-50"
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
            {busy ? '生成中…' : '开始 Hatch'}
          </button>
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            className="duck-btn-ghost h-9 text-[12px]"
          >
            关闭
          </button>
        </div>
      </div>
    </AnimatedModal>
  );
}
