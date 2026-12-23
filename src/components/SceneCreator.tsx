import { useState } from 'react';
import { X, AlertCircle, User, Wrench, ListOrdered, Palette } from 'lucide-react';
import type { Scene, LLMConfig } from '../engine/types';
import { createSceneFromSpec, CREATION_GUIDE, type RoleSpec } from '../engine/scene-creator';
import { Avatar } from './Avatar';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface SceneCreatorProps {
  llmConfig: LLMConfig;
  onCreate: (scene: Scene) => void;
  onClose: () => void;
}

type Step = 'fill' | 'generating' | 'done';

export function SceneCreator({ llmConfig, onCreate, onClose }: SceneCreatorProps) {
  const t = useT();
  const [step, setStep] = useState<Step>('fill');
  const [spec, setSpec] = useState<RoleSpec>({
    name: '',
    skills: '',
    workflow: '',
    style: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [createdScene, setCreatedScene] = useState<Scene | null>(null);

  const canSubmit =
    spec.name.trim().length > 0 && spec.skills.trim().length > 0 && spec.workflow.trim().length > 0;

  const handleGenerate = async () => {
    if (!canSubmit) return;
    setStep('generating');
    setError(null);
    try {
      const scene = await createSceneFromSpec(spec, llmConfig);
      setCreatedScene(scene);
      setStep('done');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('sceneCreator.createFailed'));
      setStep('fill');
    }
  };

  const updateField = <K extends keyof RoleSpec>(k: K, v: RoleSpec[K]) =>
    setSpec((prev) => ({ ...prev, [k]: v }));

  // 生成中禁止任何方式关闭，避免点空白 / 点 logo / 误点 X 把 in-flight LLM 调用孤儿化
  const isLocked = step === 'generating';
  const safeClose = () => {
    if (isLocked) return;
    onClose();
  };
  useEscapeKey(safeClose, !isLocked);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in"
    >
      <div
        className="animate-scale-in w-full max-w-[560px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] max-h-[88vh] overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div>
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
              {CREATION_GUIDE.title}
            </h2>
            <p className="mt-0.5 text-[11px] text-[color:var(--color-ink-300)]">
              {CREATION_GUIDE.subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={safeClose}
            disabled={isLocked}
            title={isLocked ? t('sceneCreator.generating') : t('common.close')}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-[color:var(--color-ink-300)] disabled:cursor-not-allowed"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {step === 'fill' && (
            <div className="flex flex-col gap-5">
              <Field
                icon={<User size={13} />}
                label="角色名称"
                required
                hint="岗位 / 身份，决定这个角色是谁。例如「银行客户经理」、「市场分析师」"
              >
                <input
                  className="duck-input"
                  placeholder="银行客户经理"
                  value={spec.name}
                  onChange={(e) => updateField('name', e.target.value)}
                  autoFocus
                />
              </Field>

              <Field
                icon={<Wrench size={13} />}
                label="角色技能"
                required
                hint="他能干什么活？逗号分开写，越具体越好"
              >
                <textarea
                  className="duck-textarea min-h-[72px]"
                  placeholder="能写调查报告，能做客户背景调研，能估算授信风险，会查公开工商信息"
                  value={spec.skills}
                  onChange={(e) => updateField('skills', e.target.value)}
                />
              </Field>

              <Field
                icon={<ListOrdered size={13} />}
                label="工作模式（SOP）"
                required
                hint="详细的干活步骤。写得越细，他执行越稳。可以用分步、箭头、数字列表"
              >
                <textarea
                  className="duck-textarea min-h-[130px]"
                  placeholder={`接到任务后：
1. 先向用户确认客户名称 / 行业 / 关注点
2. 查公开资料（工商、官网、近期新闻）
3. 核对交叉数据，标明来源
4. 输出结构化报告：基本信息 / 经营情况 / 风险点 / 建议动作`}
                  value={spec.workflow}
                  onChange={(e) => updateField('workflow', e.target.value)}
                />
              </Field>

              <Field
                icon={<Palette size={13} />}
                label="说话风格"
                hint="选填。人设趣味项：语气、口头禅、表达习惯。留空走「专业易懂」默认"
              >
                <textarea
                  className="duck-textarea min-h-[60px]"
                  placeholder="稳重专业，讲数据，偶尔拿「按规矩办事」当口头禅；不确定的事会先说「这块得核实一下」"
                  value={spec.style || ''}
                  onChange={(e) => updateField('style', e.target.value)}
                />
              </Field>

              {error && (
                <div className="rounded-[10px] border border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger)]/5 px-4 py-3 flex items-start gap-2">
                  <AlertCircle size={14} className="text-[color:var(--color-danger)] shrink-0 mt-0.5" />
                  <div className="text-[12px] text-[color:var(--color-ink-500)]">{error}</div>
                </div>
              )}
            </div>
          )}

          {step === 'generating' && (
            <div className="flex flex-col items-center py-16 gap-3">
              <img
                src="/duck-logo.png"
                alt="达客"
                className="w-14 h-14 rounded-full animate-duck"
                draggable={false}
              />
              <div className="text-[13px] text-[color:var(--color-ink-500)]">
                正在给你造一个新角色...
              </div>
            </div>
          )}

          {step === 'done' && createdScene && (
            <>
              <div className="rounded-[14px] bg-[color:var(--color-duck-50)] border border-[color:var(--color-duck-200)] px-4 py-3 mb-4 text-[13px] text-[color:var(--color-duck-700)]">
                {CREATION_GUIDE.done(createdScene.name)}
              </div>

              <div className="rounded-[14px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] p-4 mb-1">
                <div className="flex items-center gap-3 mb-3">
                  <Avatar src={createdScene.icon} size={44} bgClassName="bg-[color:var(--color-surface)]" />
                  <div className="min-w-0">
                    <div className="font-semibold text-[14px] text-[color:var(--color-ink-900)] truncate">
                      {createdScene.name}
                    </div>
                    <div className="text-[12px] text-[color:var(--color-ink-300)] mt-0.5 truncate">
                      {createdScene.description}
                    </div>
                  </div>
                </div>

                {createdScene.intro && (
                  <div className="pt-3 border-t border-[color:var(--color-line)]">
                    <div className="text-[11px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
                      自我介绍预览
                    </div>
                    <div className="text-[12px] text-[color:var(--color-ink-500)] leading-[1.7] italic">
                      "{createdScene.intro.replace(/\{name\}/g, createdScene.name)}"
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {step === 'fill' && (
          <div className="px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
            <button
              type="button"
              disabled={!canSubmit}
              onClick={handleGenerate}
              className="duck-btn-primary w-full h-11 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              生成角色
            </button>
            {!canSubmit && (
              <p className="mt-2 text-[11px] text-[color:var(--color-ink-300)] text-center">
                名字、技能、工作模式 3 项必填
              </p>
            )}
          </div>
        )}

        {step === 'done' && createdScene && (
          <div className="flex gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
            <button
              type="button"
              onClick={() => onCreate(createdScene)}
              className="duck-btn-primary flex-1 h-11"
            >
              保存并去招聘
            </button>
            <button
              type="button"
              onClick={() => {
                setStep('fill');
                setCreatedScene(null);
              }}
              className="duck-btn-ghost h-11"
            >
              改一改
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Field({
  icon,
  label,
  hint,
  required,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 mb-1.5">
        <span className="text-[color:var(--color-ink-500)]">{icon}</span>
        <label className="text-[12px] font-semibold text-[color:var(--color-ink-900)]">
          {label}
          {required && <span className="text-[color:var(--color-danger)] ml-0.5">*</span>}
        </label>
      </div>
      {hint && (
        <p className="text-[11px] text-[color:var(--color-ink-300)] mb-1.5 leading-[1.5]">{hint}</p>
      )}
      {children}
    </div>
  );
}
