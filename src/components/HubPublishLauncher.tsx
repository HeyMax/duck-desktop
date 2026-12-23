import { useState } from 'react';
import { Upload, AlertCircle, Sparkles } from 'lucide-react';
import { AnimatedModal } from './AnimatedModal';
import { Avatar } from './Avatar';
import { HubPublishDialog } from './HubPublishDialog';
import { generateHubMeta } from '../engine/hub/meta-generator';
import { buildInitialHub, hasCompleteHubMeta } from '../engine/hub/draft';
import type { Scene, LLMConfig, HubMeta } from '../engine/types';

interface HubPublishLauncherProps {
  roles: Scene[];
  llmConfig: LLMConfig;
  loggedIn: boolean;
  onClose: () => void;
}

type Stage = 'pick' | 'generating' | 'ready' | 'error';

export function HubPublishLauncher({ roles, llmConfig, loggedIn, onClose }: HubPublishLauncherProps) {
  const [stage, setStage] = useState<Stage>('pick');
  const [pickedName, setPickedName] = useState('');
  const [prepared, setPrepared] = useState<Scene | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  const handlePick = async (role: Scene) => {
    setPickedName(role.name);
    setErrorMsg('');

    if (hasCompleteHubMeta(role)) {
      setPrepared(role);
      setStage('ready');
      return;
    }

    setStage('generating');
    try {
      const generated = await generateHubMeta(role, llmConfig);
      const hub: Partial<HubMeta> = { ...buildInitialHub(role), ...generated };
      setPrepared({ ...role, hub: hub as HubMeta });
      setStage('ready');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStage('error');
    }
  };

  if (stage === 'ready' && prepared) {
    return (
      <HubPublishDialog
        role={prepared}
        llmConfig={llmConfig}
        startInPreview
        onClose={onClose}
      />
    );
  }

  return (
    <AnimatedModal open onClose={onClose} maxWidth={640}>
      <div className="rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden max-h-[80vh] flex flex-col">
        <div className="px-6 pt-5 pb-4 border-b border-[color:var(--color-line)] flex items-center gap-2">
          <Upload size={16} className="text-[color:var(--color-duck-500)]" />
          <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">发布到达巴扎</h2>
          <span className="ml-auto text-[11px] text-[color:var(--color-ink-300)]">选一个角色，系统替你填发布信息</span>
        </div>

        <div className="px-6 py-5 overflow-y-auto flex-1">
          {!loggedIn && (
            <div className="rounded-[10px] bg-amber-50 border border-amber-100 px-4 py-3 text-[12px] text-amber-800 mb-4">
              发布需要先登录达客账号，顶栏右上角「登录」。
            </div>
          )}

          {stage === 'pick' && (
            <>
              <p className="text-[12px] text-[color:var(--color-ink-500)] mb-3 leading-[1.65]">
                选一个你想发布的角色。下一步会用你的 LLM key 读它的系统提示词，自动生成定位句、能力和分类供你确认。
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {roles.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => handlePick(r)}
                    disabled={!loggedIn}
                    className="flex items-start gap-3 p-3 rounded-[14px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] hover:border-[color:var(--color-duck-500)] text-left disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Avatar src={r.icon} size={36} bgClassName="bg-[color:var(--color-surface)] shadow-[var(--shadow-card)]" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold text-[color:var(--color-ink-900)] truncate">{r.name}</div>
                      <div className="text-[11px] text-[color:var(--color-ink-500)] leading-[1.5] line-clamp-2 mt-0.5">
                        {r.description || r.hub?.tagline || '（没写描述）'}
                      </div>
                      {r.hub?.slug && (
                        <div className="text-[11px] text-[color:var(--color-duck-700)] mt-1 font-mono">{r.hub.slug}</div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}

          {stage === 'generating' && (
            <div className="text-center py-10">
              <div className="inline-flex items-center gap-2 text-[color:var(--color-duck-700)] mb-3">
                <Sparkles size={14} />
                <span className="text-[13px] font-medium">正在读「{pickedName}」的系统提示词…</span>
              </div>
              <div className="text-[12px] text-[color:var(--color-ink-500)] leading-[1.7]">
                让 LLM 基于真实能力生成定位句 / 分类 / 标签 / 能力 / 描述。10 秒内搞定。
              </div>
            </div>
          )}

          {stage === 'error' && (
            <div className="space-y-3">
              <div className="flex items-start gap-2 text-[13px] text-[color:var(--color-ink-700)]">
                <AlertCircle size={14} className="text-red-600 shrink-0 mt-0.5" />
                <span>自动生成失败：{errorMsg}。你可以重选一个角色或手动填写。</span>
              </div>
              <button
                type="button"
                onClick={() => { setPickedName(''); setStage('pick'); setErrorMsg(''); }}
                className="text-[12px] text-[color:var(--color-duck-700)] hover:text-[color:var(--color-duck-600)]"
              >
                回到角色列表
              </button>
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={onClose}
            className="w-full h-10 rounded-[10px] text-[13px] font-medium border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-900)]"
          >
            关闭
          </button>
        </div>
      </div>
    </AnimatedModal>
  );
}
