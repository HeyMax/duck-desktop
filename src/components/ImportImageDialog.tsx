import { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, X, Loader2, AlertCircle, CheckCircle2, Upload } from 'lucide-react';
import { AnimatedModal } from './AnimatedModal';
import { installPetFromLocalImage } from '../engine/pet-hatch';

interface ImportImageDialogProps {
  open: boolean;
  /** 默认填入的名字（凉子等场景预填）*/
  defaultName?: string;
  /** 默认填入的 id slug */
  defaultId?: string;
  /** 默认描述 */
  defaultDescription?: string;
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

/**
 * 把一个 File 对象转成 data URL。
 */
function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = () => reject(fr.error || new Error('read file failed'));
    fr.readAsDataURL(file);
  });
}

/**
 * 「导入角色图新建桌宠」弹窗 —— 跳过 image gen API，给"我已经从 ChatGPT /
 *  画师 / 别处拿到一张角色图"的场景用。
 *
 *  流程：选名字 + 选 PNG/WebP 文件 → file 转 dataURL → invoke cu_compose_pet_atlas
 *  → atlas 落盘到 .duck/pets/<id>/。完成后回调 onSuccess。
 *
 *  尺寸建议：1024×1024 透明背景 PNG（GPT Image 1 / DALL-E 3 默认尺寸）。
 *  Rust 端会缩放到 192×208 cell 放进 9 行 atlas，所以非方形也支持。
 */
export function ImportImageDialog({
  open,
  defaultName = '',
  defaultId = '',
  defaultDescription = '',
  onClose,
  onSuccess,
}: ImportImageDialogProps) {
  const [name, setName] = useState(defaultName);
  const [description, setDescription] = useState(defaultDescription);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewDim, setPreviewDim] = useState<{ w: number; h: number } | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // open 翻新时按 default* 重置（凉子默认名字注入用）
  useEffect(() => {
    if (open) {
      setName(defaultName);
      setDescription(defaultDescription);
      setFile(null);
      setPreviewUrl(null);
      setPreviewDim(null);
      setStage(null);
      setErr(null);
      setBusy(false);
    }
  }, [open, defaultName, defaultDescription]);

  // 切换 file 时刷预览
  useEffect(() => {
    if (!file) {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      setPreviewDim(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    const img = new Image();
    img.onload = () => setPreviewDim({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => setPreviewDim(null);
    img.src = url;
    return () => {
      URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  const idSlug = defaultId || slugify(name);

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleConfirm = async () => {
    setErr(null);
    setStage(null);
    if (!file) {
      setErr('请先选一张角色图（PNG / WebP / JPEG）');
      return;
    }
    if (!idSlug || idSlug.length < 2) {
      setErr('pet 名字至少含 2 个英文/数字字符（用于生成 id）');
      return;
    }
    setBusy(true);
    try {
      setStage('读取图片…');
      const dataUrl = await readFileAsDataURL(file);
      setStage('拼合 atlas…');
      const r = await installPetFromLocalImage({
        name: name.trim(),
        id: idSlug,
        description: description.trim(),
        characterDataUrl: dataUrl,
      });
      if (r.ok) {
        setStage('完成');
        setTimeout(() => onSuccess(r.petId!), 600);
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
    <AnimatedModal open={open} onClose={handleClose} maxWidth={500}>
      <div className="rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden">
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2">
            <ImageIcon size={16} className="text-[color:var(--color-duck-500)]" />
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
              用一张角色图新建桌宠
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
              placeholder="比如：凉子、小奶、橘猫胖虎"
            />
            <p className="mt-1 text-[11px] text-[color:var(--color-ink-300)]">
              生成的 pet id：<span className="font-mono">{idSlug || '(空)'}</span>
            </p>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              一句话描述（可选）
            </label>
            <input
              className="duck-input text-[12px]"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={busy}
              placeholder="例：戴绿色西瓜皮的奶牛色短毛猫"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              角色图（PNG / WebP / JPEG，建议 1024×1024 透明背景）
            </label>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3 h-9 rounded-md bg-[color:var(--color-surface)] border border-[color:var(--color-line)] text-[12px] hover:bg-[color:var(--color-line-soft)] disabled:opacity-50"
              >
                <Upload size={12} />
                {file ? '换一张' : '选择文件'}
              </button>
              {file && (
                <span className="text-[11px] text-[color:var(--color-ink-500)] truncate max-w-[280px]">
                  {file.name}
                  {previewDim && (
                    <span className="ml-2 text-[color:var(--color-ink-300)]">
                      {previewDim.w}×{previewDim.h}
                    </span>
                  )}
                </span>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/webp,image/jpeg"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) setFile(f);
              }}
            />
            {previewUrl && (
              <div className="mt-3 rounded-[10px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] p-3 flex items-center justify-center">
                <img
                  src={previewUrl}
                  alt="预览"
                  style={{
                    maxHeight: 160,
                    maxWidth: '100%',
                    imageRendering: 'pixelated',
                  }}
                />
              </div>
            )}
          </div>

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
            onClick={handleConfirm}
            disabled={busy || !name.trim() || !file}
            className="duck-btn-primary flex-1 h-9 text-[12px] disabled:opacity-50"
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
            {busy ? '处理中…' : '导入并切换'}
          </button>
          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            className="duck-btn-ghost h-9 text-[12px]"
          >
            取消
          </button>
        </div>
      </div>
    </AnimatedModal>
  );
}
