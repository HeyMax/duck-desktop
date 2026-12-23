import { useEffect, useState } from 'react';
import { CheckCircle2, AlertCircle, ShoppingBag } from 'lucide-react';
import { AnimatedModal } from './AnimatedModal';
import { downloadRoleJson, type HubRoleDetail } from '../engine/hub/api';
import { installSceneFromHub, findInstalledByContent, type InstallResult } from '../engine/hub/install';
import { getCurrentAccount } from '../engine/auth';

interface HubInstallDialogProps {
  /** 已通过白名单的 role JSON URL */
  roleUrl: string | null;
  onClose: () => void;
  /** 安装完成后宿主刷新 scenes list + 可选跳转 */
  onInstalled?: (result: InstallResult) => void;
}

type Stage = 'loading' | 'preview' | 'installing' | 'done' | 'error';

export function HubInstallDialog({ roleUrl, onClose, onInstalled }: HubInstallDialogProps) {
  const [detail, setDetail] = useState<HubRoleDetail | null>(null);
  const [stage, setStage] = useState<Stage>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [installed, setInstalled] = useState<InstallResult | null>(null);
  const [alreadyInstalledName, setAlreadyInstalledName] = useState<string | null>(null);
  const loggedIn = !!getCurrentAccount();

  useEffect(() => {
    if (!roleUrl) return;
    let cancelled = false;
    setStage('loading');
    setDetail(null);
    setErrorMsg('');
    setInstalled(null);
    setAlreadyInstalledName(null);
    (async () => {
      try {
        const d = await downloadRoleJson(roleUrl);
        if (cancelled) return;
        if (!d.content) {
          setErrorMsg('这个角色在服务端找不到原始内容，可能还没审核通过');
          setStage('error');
          return;
        }
        setDetail(d);
        const dup = await findInstalledByContent(d.content);
        if (!cancelled && dup) setAlreadyInstalledName(dup.name);
        setStage('preview');
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
        setStage('error');
      }
    })();
    return () => { cancelled = true; };
  }, [roleUrl]);

  if (!roleUrl) return null;

  const handleInstall = async () => {
    if (!detail?.content) return;
    setStage('installing');
    try {
      const result = await installSceneFromHub(detail.content);
      setInstalled(result);
      setStage('done');
      onInstalled?.(result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStage('error');
    }
  };

  return (
    <AnimatedModal open={true} onClose={onClose} maxWidth={480}>
      <div className="rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden max-h-[calc(100vh-64px)] flex flex-col">
        <div className="shrink-0 px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2 mb-1">
            <ShoppingBag size={16} className="text-[color:var(--color-duck-500)]" />
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">来自达巴扎的角色</h2>
          </div>
          <p className="text-[12px] text-[color:var(--color-ink-500)]">
            装进客户端之前可以先看下它是谁做的、能帮你什么。
          </p>
        </div>

        <div className="flex-1 overflow-y-auto min-h-0 px-6 py-5">
          {stage === 'loading' && (
            <div className="text-[13px] text-[color:var(--color-ink-300)] text-center py-8">
              正在从达巴扎加载角色信息…
            </div>
          )}

          {stage === 'error' && (
            <div className="flex gap-2 items-start text-[13px] text-[color:var(--color-ink-700)]">
              <AlertCircle size={14} className="text-red-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {(stage === 'preview' || stage === 'installing') && detail && (
            <>
              <RolePreview detail={detail} />
              {!loggedIn && (
                <div className="mt-3 rounded-[10px] bg-amber-50 border border-amber-100 px-4 py-3 text-[12px] text-amber-800 leading-[1.55]">
                  你还没登录达客账号。装角色需要先登录 — 关闭这个弹窗，点顶栏右上角「登录」。
                </div>
              )}
              {loggedIn && alreadyInstalledName && (
                <div className="mt-3 rounded-[10px] bg-amber-50 border border-amber-100 px-4 py-3 text-[12px] text-amber-800 leading-[1.55]">
                  你的角色库里已经有「{alreadyInstalledName}」了，不再重复安装。<br />
                  想用它做不同的事 → 去角色库点这个角色，给它派多个员工。
                </div>
              )}
            </>
          )}

          {stage === 'done' && installed && (
            <div className="flex gap-2 items-start text-[13px] text-[color:var(--color-ink-700)]">
              <CheckCircle2 size={14} className="text-[color:var(--color-duck-600)] shrink-0 mt-0.5" />
              <div>
                <div className="font-medium text-[color:var(--color-ink-900)] mb-1">
                  装好了：{installed.scene.name}
                </div>
                <div className="text-[12px] text-[color:var(--color-ink-500)] leading-[1.6]">
                  {installed.isNew
                    ? '已经加进你的角色列表，可以从这里派员工给它打工。'
                    : '这个角色之前装过，已经更新到最新版本。'}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="shrink-0 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          {stage === 'preview' && detail && (() => {
            const blocked = !loggedIn || !!alreadyInstalledName;
            const label = !loggedIn
              ? '请先登录'
              : alreadyInstalledName
              ? '已经装过了'
              : '装进来';
            const closeLabel = blocked ? '关闭' : '暂不安装';
            return (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-10 rounded-[10px] text-[13px] font-medium border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-900)]"
                >
                  {closeLabel}
                </button>
                <button
                  type="button"
                  onClick={handleInstall}
                  disabled={blocked}
                  className={`h-10 rounded-[10px] text-[13px] font-medium ${
                    blocked
                      ? 'bg-[color:var(--color-ink-300)] text-white cursor-not-allowed'
                      : 'bg-[color:var(--color-duck-500)] hover:bg-[color:var(--color-duck-600)] text-[color:var(--color-on-brand)]'
                  }`}
                >
                  {label}
                </button>
              </div>
            );
          })()}

          {stage === 'installing' && (
            <button disabled className="w-full h-10 rounded-[10px] text-[13px] font-medium bg-[color:var(--color-ink-300)] text-white">
              正在写入本地…
            </button>
          )}

          {(stage === 'error' || stage === 'loading') && (
            <button
              type="button"
              onClick={onClose}
              className="w-full h-10 rounded-[10px] text-[13px] font-medium border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-900)]"
            >
              关闭
            </button>
          )}

          {stage === 'done' && (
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

function RolePreview({ detail }: { detail: HubRoleDetail }) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-[11px] text-[color:var(--color-ink-500)]">
        <span className="px-2 py-0.5 rounded-full bg-[color:var(--color-line-soft)]">
          {detail.category}
        </span>
        {detail.is_official && (
          <span className="px-2 py-0.5 rounded-full bg-[color:var(--color-duck-50)] text-[color:var(--color-duck-700)] font-medium">
            官方
          </span>
        )}
        <span>{detail.downloads ?? 0} 下载</span>
      </div>

      <div>
        <div className="text-[20px] font-semibold text-[color:var(--color-ink-900)] leading-tight">
          {detail.name}
        </div>
        <div className="text-[13px] text-[color:var(--color-ink-500)] leading-[1.55] mt-1">
          {detail.tagline}
        </div>
      </div>

      {detail.capabilities && detail.capabilities.length > 0 && (
        <div className="rounded-[10px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] px-4 py-3">
          <div className="text-[11px] uppercase tracking-wider text-[color:var(--color-ink-300)] mb-2">
            我能帮你
          </div>
          <ul className="space-y-1">
            {detail.capabilities.map((c, i) => (
              <li key={i} className="text-[12px] text-[color:var(--color-ink-700)] leading-[1.55] pl-3 relative before:content-['·'] before:absolute before:left-0 before:text-[color:var(--color-ink-300)]">
                {c}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="text-[11px] text-[color:var(--color-ink-500)]">
        作者：<span className="font-medium text-[color:var(--color-ink-700)]">{detail.author?.name || '匿名'}</span>
      </div>
    </div>
  );
}
