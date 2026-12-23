import { useRef, useState } from 'react';
import { X, Plus, Trash2, RotateCcw, Upload, Download, Wrench, ChevronDown, ChevronRight, Zap } from 'lucide-react';
import type { Role, Skill, SkillParameter } from '../engine/types';
import { Avatar, isImageData } from './Avatar';
import { readImageFileAsCompressedDataUrl, IMAGE_ACCEPT_ATTR } from '../engine/image';
import { BUILTIN_TOOLS } from '../engine/tools';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface RoleEditorProps {
  role: Role;
  /** 是否是内置角色（决定是否显示"重置为默认"按钮） */
  isBuiltin: boolean;
  onSave: (role: Role) => void;
  onReset?: (roleId: string) => void;
  onClose: () => void;
}

export function RoleEditor({ role, isBuiltin, onSave, onReset, onClose }: RoleEditorProps) {
  const t = useT();
  useEscapeKey(onClose);
  const [draft, setDraft] = useState<Role>(() => ({
    ...role,
    prompt: {
      system: role.prompt.system,
      fewShot: role.prompt.fewShot ? [...role.prompt.fewShot] : [],
    },
  }));
  const [confirmReset, setConfirmReset] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      const dataUrl = await readImageFileAsCompressedDataUrl(file);
      setDraft((p) => ({ ...p, icon: dataUrl }));
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : t('editor.imageError'));
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const updateField = <K extends keyof Role>(key: K, value: Role[K]) => {
    setDraft((p) => ({ ...p, [key]: value }));
  };

  const updateSystemPrompt = (value: string) => {
    setDraft((p) => ({
      ...p,
      prompt: { ...p.prompt, system: value },
    }));
  };

  const updateFewShot = (idx: number, key: 'input' | 'output', value: string) => {
    setDraft((p) => {
      const next = [...(p.prompt.fewShot || [])];
      next[idx] = { ...next[idx], [key]: value };
      return { ...p, prompt: { ...p.prompt, fewShot: next } };
    });
  };

  const addFewShot = () => {
    setDraft((p) => ({
      ...p,
      prompt: {
        ...p.prompt,
        fewShot: [...(p.prompt.fewShot || []), { input: '', output: '' }],
      },
    }));
  };

  const removeFewShot = (idx: number) => {
    setDraft((p) => ({
      ...p,
      prompt: {
        ...p.prompt,
        fewShot: (p.prompt.fewShot || []).filter((_, i) => i !== idx),
      },
    }));
  };

  // ========== Skills ==========

  const addSkill = () => {
    const now = new Date().toISOString();
    const newSkill: Skill = {
      id: crypto.randomUUID(),
      name: t('editor.newSkill'),
      slug: `skill-${Date.now().toString(36).slice(-4)}`,
      description: '',
      whenToUse: '', // v0.3.0：留空 → 模型默认不自调
      promptTemplate: '',
      parameters: [],
      allowedTools: undefined,
      outputFormat: '',
      disableModelInvocation: false, // v0.3.0：允许模型自调（前提是 whenToUse 非空）
      userInvocable: true, // v0.3.0：用户可 /<slug> 召唤
      sideEffects: 'low', // v0.3.0：默认轻副作用（看用户偏好决定 silent / confirm）
      createdAt: now,
      updatedAt: now,
    };
    setDraft((p) => ({ ...p, skills: [...(p.skills || []), newSkill] }));
  };

  const updateSkill = (id: string, patch: Partial<Skill>) => {
    setDraft((p) => ({
      ...p,
      skills: (p.skills || []).map((s) =>
        s.id === id ? { ...s, ...patch, updatedAt: new Date().toISOString() } : s,
      ),
    }));
  };

  const removeSkill = (id: string) => {
    setDraft((p) => ({
      ...p,
      skills: (p.skills || []).filter((s) => s.id !== id),
    }));
  };

  const handleSave = () => {
    onSave({
      ...draft,
      userEdited: true,
      updatedAt: new Date().toISOString(),
    });
  };

  const handleReset = () => {
    if (onReset) onReset(role.id);
  };

  const handleExport = () => {
    // 导出时去掉 userEdited 标记，让对方拿到的是干净版本
    const exportable = { ...draft };
    delete exportable.userEdited;
    const json = JSON.stringify(exportable, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${draft.id}.duck-role.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in"
    >
      <div
        className="animate-scale-in w-full max-w-[680px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] max-h-[88vh] overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-3 min-w-0">
            <Avatar src={draft.icon} size={40} />
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)] truncate">
                编辑角色
              </h2>
              <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
                {isBuiltin ? t('editor.builtinRole') : t('editor.customRole')}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* 基本信息 */}
          <Section title="基本信息">
            <div className="flex items-start gap-4">
              <div className="flex flex-col items-center gap-2">
                <Avatar
                  src={draft.icon}
                  size={64}
                  ringClassName="ring-2 ring-[color:var(--color-line)]"
                />
                <input
                  ref={fileRef}
                  type="file"
                  accept={IMAGE_ACCEPT_ATTR}
                  className="hidden"
                  onChange={handleUpload}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="text-[11px] text-[color:var(--color-duck-700)] hover:text-[color:var(--color-duck-600)] flex items-center gap-1"
                >
                  <Upload size={11} />
                  上传
                </button>
                {isImageData(draft.icon) && (
                  <button
                    type="button"
                    onClick={() => updateField('icon', draft.name?.[0] || '?')}
                    className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)] flex items-center gap-1"
                  >
                    清除
                  </button>
                )}
              </div>
              <div className="flex-1 min-w-0">
                <Label>名字</Label>
                <input
                  type="text"
                  className="duck-input"
                  value={draft.name}
                  onChange={(e) => updateField('name', e.target.value)}
                />
                <div className="mt-3">
                  <Label>能干什么（一句话）</Label>
                  <input
                    type="text"
                    className="duck-input"
                    placeholder="比如：写代码 / Debug / 重构 / 性能优化"
                    value={draft.description}
                    onChange={(e) => updateField('description', e.target.value)}
                  />
                </div>
              </div>
            </div>
            {uploadError && (
              <div className="mt-2 text-[11px] text-[color:var(--color-danger)]">{uploadError}</div>
            )}
          </Section>

          {/* 自我介绍 */}
          <Section title="自我介绍" hint="员工首次见用户时说的话。用 {name} 占位符自动替换成员工名字">
            <textarea
              className="duck-textarea"
              rows={3}
              placeholder="嗨，我是「{name}」，今天想干点啥？"
              value={draft.intro || ''}
              onChange={(e) => updateField('intro', e.target.value)}
            />
          </Section>

          {/* 工作能力 / system prompt */}
          <Section
            title="工作能力 + 工作方法"
            hint="角色的核心能力和 SOP。建议结构：## 工作能力 → ## 工作方法 → ## 输出原则 → ## 性格风格"
          >
            <textarea
              className="duck-textarea font-mono text-[12px] leading-[1.6]"
              rows={14}
              placeholder="你是一个专业的 XX，能干这些活：..."
              value={draft.prompt.system}
              onChange={(e) => updateSystemPrompt(e.target.value)}
            />
            <div className="mt-1.5 text-[11px] text-[color:var(--color-ink-300)]">
              {draft.prompt.system.length} 字
            </div>
          </Section>

          {/* Few-shot 示例对话 */}
          <Section
            title="示例对话"
            hint="给角色看几个范例，让他学会怎么回答（可选，但有了大幅提升效果）"
          >
            <div className="space-y-3">
              {(draft.prompt.fewShot || []).map((ex, idx) => (
                <div
                  key={idx}
                  className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] p-3"
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="text-[11px] font-medium text-[color:var(--color-ink-500)]">
                      示例 {idx + 1}
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFewShot(idx)}
                      className="text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)] transition-colors"
                      title="删除这条示例"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <div className="space-y-2">
                    <div>
                      <div className="text-[11px] font-medium text-[color:var(--color-ink-300)] mb-1">
                        用户说
                      </div>
                      <textarea
                        className="duck-textarea text-[12px] !min-h-[50px]"
                        rows={2}
                        value={ex.input}
                        onChange={(e) => updateFewShot(idx, 'input', e.target.value)}
                      />
                    </div>
                    <div>
                      <div className="text-[11px] font-medium text-[color:var(--color-ink-300)] mb-1">
                        角色回
                      </div>
                      <textarea
                        className="duck-textarea text-[12px] !min-h-[80px]"
                        rows={4}
                        value={ex.output}
                        onChange={(e) => updateFewShot(idx, 'output', e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={addFewShot}
                className="w-full flex items-center justify-center gap-1.5 h-10 rounded-[10px] text-[12px] font-medium text-[color:var(--color-ink-500)] bg-[color:var(--color-canvas)] hover:bg-[color:var(--color-line-soft)] border border-dashed border-[color:var(--color-line)] transition-colors"
              >
                <Plus size={13} />
                添加一条示例
              </button>
            </div>
          </Section>

          {/* 技能（Skills）*/}
          <Section
            title="技能（Skills）"
            hint="命名的任务模板，对齐 Claude Code 的 skill。用 /slug 触发，参数槽位用 {{name}} 占位"
          >
            <div className="space-y-3">
              {(draft.skills || []).map((skill) => (
                <SkillCard
                  key={skill.id}
                  skill={skill}
                  onUpdate={(patch) => updateSkill(skill.id, patch)}
                  onRemove={() => removeSkill(skill.id)}
                />
              ))}
              <button
                type="button"
                onClick={addSkill}
                className="w-full flex items-center justify-center gap-1.5 h-10 rounded-[10px] text-[12px] font-medium text-[color:var(--color-duck-700)] bg-[color:var(--color-duck-50)] hover:bg-[color:var(--color-duck-100)] transition-colors"
              >
                <Wrench size={13} />
                添加一个技能
              </button>
            </div>
          </Section>

          {/* 重置区（仅内置角色） */}
          {isBuiltin && draft.userEdited && onReset && (
            <Section title="危险区">
              {!confirmReset ? (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="text-[12px] text-[color:var(--color-ink-500)] hover:text-[color:var(--color-danger)] transition-colors flex items-center gap-1.5"
                >
                  <RotateCcw size={12} />
                  重置为默认（会丢失你对这个角色的所有改动）
                </button>
              ) : (
                <div className="flex items-center justify-between rounded-[10px] bg-[color:var(--color-danger)]/5 border border-[color:var(--color-danger)]/30 px-3 py-2.5">
                  <div className="text-[12px] text-[color:var(--color-ink-700)]">
                    确认重置？你的修改会永久丢失
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmReset(false)}
                      className="text-[11px] px-2 py-1 rounded text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-surface)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={handleReset}
                      className="text-[11px] px-2 py-1 rounded text-white bg-[color:var(--color-danger)]"
                    >
                      确认重置
                    </button>
                  </div>
                </div>
              )}
            </Section>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={handleExport}
            className="duck-btn-ghost h-10 text-[12px]"
            title="导出 JSON 文件，可以发给别人导入"
          >
            <Download size={13} />
            导出
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="duck-btn-ghost h-10 text-[13px]">
              取消
            </button>
            <button type="button" onClick={handleSave} className="duck-btn-primary h-10 text-[13px]">
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between mb-2">
        <h3 className="text-[13px] font-semibold text-[color:var(--color-ink-900)]">{title}</h3>
        {hint && (
          <div className="text-[11px] text-[color:var(--color-ink-300)] ml-3 text-right max-w-[60%]">
            {hint}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
      {children}
    </label>
  );
}

// ========== SkillCard ==========

function SkillCard({
  skill,
  onUpdate,
  onRemove,
}: {
  skill: Skill;
  onUpdate: (patch: Partial<Skill>) => void;
  onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  const updateParam = (idx: number, patch: Partial<SkillParameter>) => {
    const next = [...skill.parameters];
    next[idx] = { ...next[idx], ...patch };
    onUpdate({ parameters: next });
  };
  const addParam = () => {
    onUpdate({
      parameters: [
        ...skill.parameters,
        { name: `param_${skill.parameters.length + 1}`, label: '', type: 'text' },
      ],
    });
  };
  const removeParam = (idx: number) => {
    onUpdate({ parameters: skill.parameters.filter((_, i) => i !== idx) });
  };

  const toolNames = Object.keys(BUILTIN_TOOLS);
  const allowed = skill.allowedTools;
  const toggleTool = (name: string) => {
    // undefined = 继承角色，点任意工具时切到 explicit 白名单模式
    const current = allowed ?? [];
    const next = current.includes(name)
      ? current.filter((n) => n !== name)
      : [...current, name];
    onUpdate({ allowedTools: next });
  };
  const resetToolsInherit = () => onUpdate({ allowedTools: undefined });

  return (
    <div className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] p-3">
      {/* 卡片头 */}
      <div className="flex items-start gap-2 mb-2">
        <button
          type="button"
          onClick={() => setExpanded((x) => !x)}
          className="shrink-0 p-0.5 text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)]"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <div className="flex-1 grid grid-cols-[1fr_auto] gap-2 items-center">
          <input
            type="text"
            className="duck-input text-[13px] font-semibold"
            value={skill.name}
            onChange={(e) => onUpdate({ name: e.target.value })}
            placeholder="技能名称"
          />
          <div className="text-[11px] text-[color:var(--color-ink-300)] whitespace-nowrap px-2">
            /
            <input
              type="text"
              className="inline-block bg-transparent border-b border-[color:var(--color-line)] text-[11px] text-[color:var(--color-ink-500)] outline-none w-[100px]"
              value={skill.slug}
              onChange={(e) => onUpdate({ slug: e.target.value.trim().replace(/\s+/g, '-') })}
              placeholder="slug"
            />
          </div>
        </div>
        <button
          type="button"
          onClick={onRemove}
          className="shrink-0 p-1 text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)]"
          title="删除技能"
        >
          <Trash2 size={12} />
        </button>
      </div>

      <input
        type="text"
        className="duck-input text-[12px] mb-2"
        placeholder="一句话描述：这个技能能干啥"
        value={skill.description}
        onChange={(e) => onUpdate({ description: e.target.value })}
      />

      {expanded && (
        <div className="space-y-3 pt-2 border-t border-[color:var(--color-line)]">
          {/* Prompt 模板 */}
          <div>
            <Label>Prompt 模板</Label>
            <textarea
              className="duck-textarea font-mono text-[11px] !min-h-[100px]"
              rows={6}
              value={skill.promptTemplate}
              onChange={(e) => onUpdate({ promptTemplate: e.target.value })}
              placeholder={`示例：\n请对以下 PRD 文档做一次结构化 review：\n\n文档：\n{{document}}\n\n重点检查：{{focus}}`}
            />
            <div className="mt-1 text-[11px] text-[color:var(--color-ink-300)]">
              用 {'{{param_name}}'} 占位，运行时会被参数值替换
            </div>
          </div>

          {/* 参数 */}
          <div>
            <Label>参数</Label>
            <div className="space-y-2">
              {skill.parameters.map((p, idx) => (
                <div
                  key={idx}
                  className="rounded-[8px] bg-[color:var(--color-surface)] border border-[color:var(--color-line)] p-2 grid grid-cols-[1fr_1fr_auto_auto] gap-1.5 items-center"
                >
                  <input
                    type="text"
                    className="duck-input text-[11px] !h-8"
                    placeholder="name"
                    value={p.name}
                    onChange={(e) => updateParam(idx, { name: e.target.value })}
                  />
                  <input
                    type="text"
                    className="duck-input text-[11px] !h-8"
                    placeholder="Label"
                    value={p.label}
                    onChange={(e) => updateParam(idx, { label: e.target.value })}
                  />
                  <select
                    className="duck-input text-[11px] !h-8 !w-[90px]"
                    value={p.type}
                    onChange={(e) =>
                      updateParam(idx, { type: e.target.value as SkillParameter['type'] })
                    }
                  >
                    <option value="text">短文本</option>
                    <option value="textarea">长文本</option>
                    <option value="number">数字</option>
                    <option value="select">选择</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => removeParam(idx)}
                    className="p-1 text-[color:var(--color-ink-300)] hover:text-[color:var(--color-danger)]"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={addParam}
                className="w-full py-1.5 text-[11px] text-[color:var(--color-ink-500)] bg-[color:var(--color-surface)] border border-dashed border-[color:var(--color-line)] rounded-[8px] hover:border-[color:var(--color-duck-500)] hover:text-[color:var(--color-duck-700)] transition-colors"
              >
                + 添加参数
              </button>
            </div>
          </div>

          {/* 允许的工具 */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <Label>允许调用的工具</Label>
              {allowed !== undefined && (
                <button
                  type="button"
                  onClick={resetToolsInherit}
                  className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)]"
                >
                  恢复继承角色
                </button>
              )}
            </div>
            {allowed === undefined ? (
              <div className="text-[11px] text-[color:var(--color-ink-300)] px-2 py-1.5 bg-[color:var(--color-surface)] border border-[color:var(--color-line)] rounded-[8px]">
                继承角色的工具集（点任意工具切换到白名单模式）
              </div>
            ) : null}
            <div className="mt-1.5 flex flex-wrap gap-1">
              {toolNames.map((n) => {
                const active = (allowed ?? []).includes(n);
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => toggleTool(n)}
                    className={`px-2 py-0.5 text-[11px] rounded-full border transition-colors ${
                      active
                        ? 'bg-[color:var(--color-duck-50)] border-[color:var(--color-duck-500)] text-[color:var(--color-duck-700)] font-medium'
                        : 'bg-[color:var(--color-surface)] border-[color:var(--color-line)] text-[color:var(--color-ink-500)] hover:border-[color:var(--color-duck-500)]'
                    }`}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 输出格式 */}
          <div>
            <Label>输出格式要求（可选）</Label>
            <textarea
              className="duck-textarea text-[11px] !min-h-[50px]"
              rows={2}
              value={skill.outputFormat || ''}
              onChange={(e) => onUpdate({ outputFormat: e.target.value })}
              placeholder="例如：用 markdown 输出，包含 摘要 / 关键问题 / 建议 三个板块"
            />
          </div>

          {/* v0.3.0：AI 智能调用配置 */}
          <div className="pt-3 border-t border-[color:var(--color-line)] space-y-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[color:var(--color-ink-700)]">
              <Zap size={12} className="text-[color:var(--color-duck-500)]" />
              AI 智能调用（v0.3.0）
            </div>

            {/* whenToUse —— 给模型读的触发场景 */}
            <div>
              <Label>什么场景该用（给 AI 读）</Label>
              <textarea
                className="duck-textarea text-[11px] !min-h-[60px]"
                rows={3}
                value={skill.whenToUse || ''}
                onChange={(e) => onUpdate({ whenToUse: e.target.value })}
                placeholder={`用户问 'X' / 说 'Y' / 描述 'Z' 等场景时使用…\n（写清楚 AI 才知道何时该主动调用；留空 = AI 不自动调，仅用户 /${skill.slug} 召唤）`}
              />
            </div>

            {/* 权限 toggle */}
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-start gap-1.5 cursor-pointer p-2 rounded-[8px] border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:border-[color:var(--color-duck-500)] transition-colors">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-[color:var(--color-duck-500)]"
                  checked={!skill.disableModelInvocation}
                  onChange={(e) => onUpdate({ disableModelInvocation: !e.target.checked })}
                />
                <div className="flex-1">
                  <div className="text-[11px] font-medium text-[color:var(--color-ink-700)]">AI 可自主调用</div>
                  <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">AI 看到上面场景时自动触发</div>
                </div>
              </label>
              <label className="flex items-start gap-1.5 cursor-pointer p-2 rounded-[8px] border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:border-[color:var(--color-duck-500)] transition-colors">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-[color:var(--color-duck-500)]"
                  checked={skill.userInvocable !== false}
                  onChange={(e) => onUpdate({ userInvocable: e.target.checked })}
                />
                <div className="flex-1">
                  <div className="text-[11px] font-medium text-[color:var(--color-ink-700)]">用户可 /{skill.slug} 召唤</div>
                  <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">SlashMenu 显示此技能</div>
                </div>
              </label>
            </div>

            {/* sideEffects radio */}
            <div>
              <Label>副作用等级（决定 AI 自调时是否需要你确认）</Label>
              <div className="flex gap-1.5">
                {[
                  { v: 'none' as const, label: '无副作用', desc: '纯文本生成，AI 直接跑' },
                  { v: 'low' as const, label: '轻副作用', desc: '读文件/搜索，看偏好决定' },
                  { v: 'high' as const, label: '强副作用', desc: '改文件/发消息，必须确认' },
                ].map(({ v, label, desc }) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => onUpdate({ sideEffects: v })}
                    className={`flex-1 p-2 rounded-[8px] border text-left transition-colors ${
                      (skill.sideEffects || 'low') === v
                        ? 'bg-[color:var(--color-duck-50)] border-[color:var(--color-duck-500)]'
                        : 'bg-[color:var(--color-surface)] border-[color:var(--color-line)] hover:border-[color:var(--color-duck-500)]'
                    }`}
                  >
                    <div className={`text-[11px] font-medium ${
                      (skill.sideEffects || 'low') === v
                        ? 'text-[color:var(--color-duck-700)]'
                        : 'text-[color:var(--color-ink-700)]'
                    }`}>{label}</div>
                    <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">{desc}</div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
