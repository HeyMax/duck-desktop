import { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Upload, Pencil } from 'lucide-react';
import { AnimatedModal } from './AnimatedModal';
import type { Scene, HubCategory, LLMConfig, HubMeta } from '../engine/types';
import { validateForPublish, HUB_CATEGORIES } from '../engine/hub/validator';
import { publishSceneToHub, STAGE_LABELS, type PublishOutcome } from '../engine/hub/publish';
import { buildInitialHub } from '../engine/hub/draft';

interface HubPublishDialogProps {
  role: Scene;
  llmConfig: LLMConfig;
  /** true = 默认展示卡片预览（由 launcher 带来已 LLM 预填的 hub 元数据），用户一键提交；
   *  false（默认）= 展开完整表单（适合直接从 RoleEditor 入口进来手填） */
  startInPreview?: boolean;
  onClose: () => void;
  onPublished?: (result: Extract<PublishOutcome, { ok: true }>) => void;
}

const CATEGORY_LABELS: Record<HubCategory, string> = {
  coding: '编程',
  writing: '写作',
  workflow: '工作流',
  life: '生活',
  emotion: '情感',
  study: '学习',
  legal: '法务',
  other: '其他',
};

type Stage = 'preview' | 'form' | 'publishing' | 'done' | 'error';

export function HubPublishDialog({ role, llmConfig, startInPreview, onClose, onPublished }: HubPublishDialogProps) {
  const [hub, setHub] = useState<Partial<HubMeta>>(() => buildInitialHub(role));
  const [skipSmoke, setSkipSmoke] = useState(false);
  const [stage, setStage] = useState<Stage>(startInPreview ? 'preview' : 'form');
  const [result, setResult] = useState<PublishOutcome | null>(null);

  const draftScene = useMemo<Scene>(() => ({ ...role, hub: hub as HubMeta }), [role, hub]);
  const validation = useMemo(() => validateForPublish(draftScene), [draftScene]);
  const canSubmit = validation.ok && (stage === 'form' || stage === 'preview');

  const handlePublish = async () => {
    setStage('publishing');
    const outcome = await publishSceneToHub(draftScene, llmConfig, { skipSmokeTest: skipSmoke });
    setResult(outcome);
    if (outcome.ok) {
      setStage('done');
      onPublished?.(outcome);
    } else {
      setStage('error');
    }
  };

  return (
    <AnimatedModal open onClose={stage === 'publishing' ? () => {} : onClose} maxWidth={560}>
      <div className="rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden max-h-[85vh] flex flex-col">
        <div className="px-6 pt-5 pb-4 border-b border-[color:var(--color-line)] flex items-center gap-2">
          <Upload size={16} className="text-[color:var(--color-duck-500)]" />
          <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">发布到达巴扎</h2>
          <span className="ml-auto text-[11px] text-[color:var(--color-ink-300)]">达客社区角色市场</span>
        </div>

        <div className="px-6 py-5 overflow-y-auto flex-1">
          {stage === 'preview' && (
            <PreviewCard
              role={role}
              hub={hub}
              validation={validation}
              skipSmoke={skipSmoke}
              onSkipSmokeChange={setSkipSmoke}
            />
          )}

          {stage === 'form' && (
            <PublishForm
              hub={hub}
              setHub={setHub}
              validation={validation}
              skipSmoke={skipSmoke}
              onSkipSmokeChange={setSkipSmoke}
            />
          )}

          {stage === 'publishing' && (
            <div className="text-center py-10">
              <div className="text-[13px] text-[color:var(--color-ink-700)] font-medium mb-1">正在发布…</div>
              <div className="text-[12px] text-[color:var(--color-ink-500)]">
                {skipSmoke
                  ? '签名 → 上传 → AI 审核员跑'
                  : '本地校验 → smoke test → 签名 → 上传 → AI 审核员跑'}
              </div>
            </div>
          )}

          {stage === 'done' && result?.ok && <PublishSuccess result={result} />}
          {stage === 'error' && result && !result.ok && (
            <PublishError result={result} onRetry={() => setStage('form')} />
          )}
        </div>

        <div className="px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          {stage === 'preview' && (
            <div className="grid grid-cols-[auto_1fr] gap-2">
              <button
                type="button"
                onClick={() => setStage('form')}
                className="h-10 px-4 rounded-[10px] text-[13px] font-medium border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-900)] inline-flex items-center gap-1.5"
              >
                <Pencil size={13} />
                改一下
              </button>
              <SubmitButton
                disabled={!canSubmit}
                onClick={handlePublish}
                label={validation.ok ? '提交审核' : '还有字段不合规（点改一下修一下）'}
              />
            </div>
          )}

          {stage === 'form' && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-10 rounded-[10px] text-[13px] font-medium border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-900)]"
              >
                取消
              </button>
              <SubmitButton disabled={!canSubmit} onClick={handlePublish} label="提交审核" />
            </div>
          )}
          {stage === 'publishing' && (
            <button disabled className="w-full h-10 rounded-[10px] text-[13px] font-medium bg-[color:var(--color-ink-300)] text-white">
              请稍候…
            </button>
          )}
          {(stage === 'done' || stage === 'error') && (
            <button
              type="button"
              onClick={onClose}
              className="w-full h-10 rounded-[10px] text-[13px] font-medium bg-[color:var(--color-duck-500)] hover:bg-[color:var(--color-duck-600)] text-[color:var(--color-on-brand)]"
            >
              好的
            </button>
          )}
        </div>
      </div>
    </AnimatedModal>
  );
}

function SubmitButton({ disabled, onClick, label }: { disabled: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`h-10 rounded-[10px] text-[13px] font-medium ${
        disabled
          ? 'bg-[color:var(--color-ink-300)] text-white cursor-not-allowed'
          : 'bg-[color:var(--color-duck-500)] hover:bg-[color:var(--color-duck-600)] text-[color:var(--color-on-brand)]'
      }`}
    >
      {label}
    </button>
  );
}

interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

function ValidationBanner({ validation, truncate }: { validation: ValidationResult; truncate?: number }) {
  if (validation.errors.length > 0) {
    const shown = truncate ? validation.errors.slice(0, truncate) : validation.errors;
    const hidden = truncate && validation.errors.length > truncate ? validation.errors.length - truncate : 0;
    return (
      <div className="rounded-[10px] bg-red-50 border border-red-100 px-4 py-3">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-red-800 mb-1.5">
          <AlertCircle size={12} /> {truncate ? `${validation.errors.length} 处需微调` : `还不能提交 · ${validation.errors.length} 处需修改`}
        </div>
        <ul className="space-y-0.5 text-[11px] text-red-800">
          {shown.map((e, i) => (
            <li key={i} className="pl-4 relative before:content-['·'] before:absolute before:left-1">{e}</li>
          ))}
          {hidden > 0 && (
            <li className="pl-4 text-red-600/80">… 还有 {hidden} 项，点「改一下」查看全部</li>
          )}
        </ul>
      </div>
    );
  }
  if (validation.warnings.length > 0) {
    return (
      <div className="rounded-[10px] bg-amber-50 border border-amber-100 px-4 py-3 text-[11px] text-amber-800">
        <div className="font-medium mb-0.5">服务端审核员会重点看：</div>
        <ul className="space-y-0.5">
          {validation.warnings.map((w, i) => <li key={i}>· {w}</li>)}
        </ul>
      </div>
    );
  }
  return null;
}

function SkipSmokeToggle({
  checked, onChange, dense,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  dense?: boolean;
}) {
  return (
    <label className={`flex items-start gap-2 cursor-pointer ${dense ? 'text-[11px] pt-1' : 'text-[12px]'} text-[color:var(--color-ink-500)]`}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5" />
      <div>
        <div className="text-[color:var(--color-ink-700)]">跳过本地 smoke test</div>
        <div className={dense ? 'leading-[1.5]' : 'text-[11px] leading-[1.5]'}>
          {dense
            ? '默认会用你自己的 LLM key 跑 3 个问题。跳过发布会更快但可能审核被拒。'
            : '默认会用你自己的 LLM key 跑 3 个问题（角色扮演/领域题/拒答边界）看输出是否异常。跳过会快点但可能审核被拒。'}
        </div>
      </div>
    </label>
  );
}

function PreviewCard({
  role, hub, validation, skipSmoke, onSkipSmokeChange,
}: {
  role: Scene;
  hub: Partial<HubMeta>;
  validation: ValidationResult;
  skipSmoke: boolean;
  onSkipSmokeChange: (v: boolean) => void;
}) {
  const catLabel = (hub.category && CATEGORY_LABELS[hub.category]) || '其他';
  return (
    <div className="space-y-3">
      <div className="text-[11px] text-[color:var(--color-ink-300)]">
        我们让 AI 读了「{role.name}」的系统提示词，生成了下面这份发布信息。你检查一下：
      </div>

      <div className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] p-5 space-y-3">
        <div className="flex items-center gap-2 text-[11px]">
          <span className="px-2 py-0.5 rounded-full bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-500)]">{catLabel}</span>
          {(hub.tags || []).slice(0, 3).map((t) => (
            <span key={t} className="text-[color:var(--color-ink-300)]">· {t}</span>
          ))}
        </div>
        <div>
          <div className="text-[20px] font-semibold text-[color:var(--color-ink-900)] leading-tight">{role.name}</div>
          <div className="text-[13px] text-[color:var(--color-ink-500)] leading-[1.55] mt-1">{hub.tagline || '（还没写定位句）'}</div>
        </div>
        {(hub.capabilities || []).filter(Boolean).length > 0 && (
          <div className="pt-1">
            <div className="text-[11px] uppercase tracking-wider text-[color:var(--color-ink-300)] mb-1.5">我能帮你</div>
            <ul className="space-y-1">
              {(hub.capabilities || []).map((c, i) => (
                <li key={i} className="text-[12px] text-[color:var(--color-ink-700)] leading-[1.55] pl-3 relative before:content-['·'] before:absolute before:left-0 before:text-[color:var(--color-ink-300)]">
                  {c || <span className="text-[color:var(--color-ink-300)]">（还没写能力 {i + 1}）</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {hub.description && (
          <div className="text-[12px] text-[color:var(--color-ink-500)] leading-[1.65] pt-1 border-t border-[color:var(--color-line)]">
            {hub.description}
          </div>
        )}
        <div className="text-[11px] text-[color:var(--color-ink-300)]">
          作者：{hub.author?.name || '（还没填作者昵称，点改一下补一下）'}
        </div>
      </div>

      <ValidationBanner validation={validation} truncate={5} />
      <SkipSmokeToggle checked={skipSmoke} onChange={onSkipSmokeChange} dense />
    </div>
  );
}

function PublishForm({
  hub, setHub, validation, skipSmoke, onSkipSmokeChange,
}: {
  hub: Partial<HubMeta>;
  setHub: (updater: (p: Partial<HubMeta>) => Partial<HubMeta>) => void;
  validation: ValidationResult;
  skipSmoke: boolean;
  onSkipSmokeChange: (v: boolean) => void;
}) {
  const [tagInput, setTagInput] = useState('');
  const tagline = hub.tagline || '';
  const description = hub.description || '';
  const caps = hub.capabilities || ['', '', ''];

  const addTag = () => {
    const t = tagInput.trim();
    if (!t) return;
    const existing = hub.tags || [];
    if (existing.includes(t) || existing.length >= 5) return;
    setHub((p) => ({ ...p, tags: [...(p.tags || []), t] }));
    setTagInput('');
  };

  const removeTag = (t: string) => {
    setHub((p) => ({ ...p, tags: (p.tags || []).filter((x) => x !== t) }));
  };

  const updateCap = (idx: number, value: string) => {
    setHub((p) => {
      const next = [...((p.capabilities as string[]) || ['', '', ''])];
      next[idx] = value;
      return { ...p, capabilities: next as unknown as [string, string, string] };
    });
  };

  return (
    <div className="space-y-4">
      <FieldRow label="定位句" hint={`${tagline.length}/50 字 · 20-50，写具体问题或场景，别堆「智能高效」`}>
        <input
          type="text"
          value={tagline}
          onChange={(e) => setHub((p) => ({ ...p, tagline: e.target.value }))}
          className="duck-input w-full text-[13px]"
          placeholder="例：后端面试准备搭子，八股+system design+简历全覆盖"
          maxLength={60}
        />
      </FieldRow>

      <FieldRow label="分类" hint="决定达巴扎里角色归到哪个类目">
        <div className="flex flex-wrap gap-1.5">
          {HUB_CATEGORIES.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setHub((p) => ({ ...p, category: id }))}
              className={`px-3 py-1 text-[12px] rounded-full border ${
                hub.category === id
                  ? 'bg-[color:var(--color-duck-50)] border-[color:var(--color-duck-500)] text-[color:var(--color-duck-700)] font-medium'
                  : 'bg-[color:var(--color-surface)] border-[color:var(--color-line)] text-[color:var(--color-ink-500)]'
              }`}
            >
              {CATEGORY_LABELS[id]}
            </button>
          ))}
        </div>
      </FieldRow>

      <FieldRow label="标签" hint={`${(hub.tags || []).length}/5 · 1-5 个，2-10 字`}>
        <div className="flex flex-wrap gap-1.5 mb-1.5">
          {(hub.tags || []).map((t) => (
            <span
              key={t}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[color:var(--color-line-soft)] text-[12px] text-[color:var(--color-ink-700)]"
            >
              {t}
              <button type="button" onClick={() => removeTag(t)} className="text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-900)]">×</button>
            </span>
          ))}
        </div>
        <div className="flex gap-1.5">
          <input
            type="text"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }}
            className="duck-input flex-1 text-[12px]"
            placeholder="输入标签按回车添加"
            maxLength={12}
          />
          <button type="button" onClick={addTag} className="duck-btn-ghost h-9 px-3 text-[12px]">加</button>
        </div>
      </FieldRow>

      <FieldRow label="三条能力" hint="每条 15-40 字，动词开头，用户视角，别说「可以」「能够」「擅长」">
        <div className="space-y-1.5">
          {[0, 1, 2].map((i) => (
            <input
              key={i}
              type="text"
              value={caps[i] || ''}
              onChange={(e) => updateCap(i, e.target.value)}
              className="duck-input w-full text-[12px]"
              placeholder={`能力 ${i + 1}：${i === 0 ? '例：Review 你的 PR 指出潜在 bug 和性能坑' : ''}`}
              maxLength={50}
            />
          ))}
        </div>
      </FieldRow>

      <FieldRow label="详细描述" hint={`${description.length}/500 字 · 50-500，让用户知道这角色适合谁、能做什么`}>
        <textarea
          value={description}
          onChange={(e) => setHub((p) => ({ ...p, description: e.target.value }))}
          rows={4}
          className="duck-textarea w-full text-[12px] !min-h-[84px]"
          placeholder="比如：专治…的毛病。用…方法…。先问…再给…。不做…。"
          maxLength={600}
        />
      </FieldRow>

      <FieldRow label="作者信息（发布后公开展示）" hint="">
        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            value={hub.author?.name || ''}
            onChange={(e) => setHub((p) => ({ ...p, author: { ...(p.author || { name: '' }), name: e.target.value } }))}
            className="duck-input text-[12px]"
            placeholder="昵称"
            maxLength={20}
          />
          <input
            type="text"
            value={hub.author?.link || ''}
            onChange={(e) => setHub((p) => ({ ...p, author: { ...(p.author || { name: '' }), link: e.target.value } }))}
            className="duck-input text-[12px]"
            placeholder="个人主页链接（可选）"
            maxLength={200}
          />
        </div>
      </FieldRow>

      <SkipSmokeToggle checked={skipSmoke} onChange={onSkipSmokeChange} />
      <ValidationBanner validation={validation} />
    </div>
  );
}

function FieldRow({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-baseline justify-between mb-1.5">
        <label className="text-[12px] font-medium text-[color:var(--color-ink-700)]">{label}</label>
        {hint && <span className="text-[11px] text-[color:var(--color-ink-300)]">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function PublishSuccess({ result }: { result: Extract<PublishOutcome, { ok: true }> }) {
  const webUrl = `https://dairadar.cn/dabazaar/#/role/${encodeURIComponent(result.slug)}`;
  const statusLabel = result.status === 'approved'
    ? '已通过审核，上架中'
    : result.status === 'rejected'
    ? '被审核员拒绝'
    : '审核中';

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <CheckCircle2 size={16} className="text-[color:var(--color-duck-600)] mt-0.5 shrink-0" />
        <div>
          <div className="text-[14px] font-semibold text-[color:var(--color-ink-900)] mb-0.5">
            提交成功
          </div>
          <div className="text-[12px] text-[color:var(--color-ink-500)] leading-[1.6]">
            <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[color:var(--color-line-soft)]">{result.slug}</span> · 状态：{statusLabel}
          </div>
        </div>
      </div>
      <div className="rounded-[10px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] px-4 py-3 text-[12px] text-[color:var(--color-ink-700)] leading-[1.65]">
        {result.status === 'pending'
          ? <>DeepSeek AI 审核员会在 ~{result.eta_seconds ?? 20} 秒内判断。通过后自动上架，你可以在网页 Hub 看到。</>
          : result.status === 'approved'
          ? '已上架。复制链接分享给朋友让他装这个角色。'
          : '审核员认为这个角色暂时不适合上架，原因一般在邮件里告诉你。改完可重新提交（slug 可保留）。'}
      </div>
      {result.warnings && result.warnings.length > 0 && (
        <div className="text-[11px] text-[color:var(--color-ink-500)]">
          本地 validator 提醒：{result.warnings.join('；')}
        </div>
      )}
      <a
        href={webUrl}
        target="_blank"
        rel="noopener"
        className="inline-flex items-center gap-1.5 text-[12px] text-[color:var(--color-duck-700)] hover:text-[color:var(--color-duck-600)]"
      >
        在网页 Hub 看 <ExternalLink size={11} />
      </a>
    </div>
  );
}

function PublishError({ result, onRetry }: { result: Extract<PublishOutcome, { ok: false }>; onRetry: () => void }) {
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <AlertCircle size={16} className="text-red-600 mt-0.5 shrink-0" />
        <div>
          <div className="text-[14px] font-semibold text-[color:var(--color-ink-900)] mb-0.5">
            发布失败（{STAGE_LABELS[result.stage]}）
          </div>
          <div className="text-[12px] text-[color:var(--color-ink-500)]">
            修完下面的问题再重试。
          </div>
        </div>
      </div>
      <ul className="space-y-1 text-[12px] text-[color:var(--color-ink-700)]">
        {result.errors.map((e, i) => (
          <li key={i} className="pl-4 relative before:content-['·'] before:absolute before:left-1">{e}</li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onRetry}
        className="text-[12px] text-[color:var(--color-duck-700)] hover:text-[color:var(--color-duck-600)]"
      >
        回去修改重试
      </button>
    </div>
  );
}
