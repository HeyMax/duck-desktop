import { Shield, Globe, Download, Pencil, AlertTriangle } from 'lucide-react';
import { AnimatedModal } from './AnimatedModal';
import { useT } from '../i18n';
import type { ToolDefinition } from '../engine/tools';

export interface PermissionRequest {
  tool: ToolDefinition;
  args: Record<string, unknown>;
  employeeName: string;
  resolve: (state: 'allow-once' | 'allow-always' | 'deny-once' | 'deny-always') => void;
}

interface PermissionDialogProps {
  request: PermissionRequest | null;
}

const TOOL_ICONS: Record<string, React.ReactNode> = {
  web_search: <Globe size={16} className="text-[color:var(--color-duck-600)]" />,
  web_fetch: <Download size={16} className="text-[color:var(--color-duck-600)]" />,
  save_note: <Pencil size={16} className="text-[color:var(--color-duck-600)]" />,
};

export function PermissionDialog({ request }: PermissionDialogProps) {
  const t = useT();
  if (!request) return null;
  const { tool, args, employeeName, resolve } = request;

  const TOOL_LABELS: Record<string, string> = {
    web_search: t('workspace.toolWebSearch'),
    web_fetch: t('workspace.toolWebFetch'),
    save_note: t('workspace.toolSaveNote'),
  };

  const label = TOOL_LABELS[tool.name] || tool.name;
  const icon = TOOL_ICONS[tool.name] || <Shield size={16} className="text-[color:var(--color-duck-600)]" />;
  const argsPretty = prettyArgs(args);

  return (
    <AnimatedModal open={true} onClose={() => resolve('deny-once')} maxWidth={460}>
      <div className="rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden max-h-[calc(100vh-64px)] flex flex-col">
        <div className="shrink-0 px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2 mb-1">
            <Shield size={16} className="text-[color:var(--color-duck-500)]" />
            <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
              {t('permission.title')}
            </h2>
          </div>
          <p className="text-[12px] text-[color:var(--color-ink-500)]">
            <span className="font-medium text-[color:var(--color-ink-900)]">{employeeName}</span>{' '}
            {t('permission.desc', employeeName)}
          </p>
        </div>

        <div className="flex-1 overflow-y-auto min-h-0 px-6 py-5">
          <div className="rounded-[14px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] px-4 py-3 mb-3">
            <div className="flex items-center gap-2 mb-1.5">
              {icon}
              <span className="font-semibold text-[13px] text-[color:var(--color-ink-900)]">
                {label}
              </span>
              <span className="font-mono text-[11px] text-[color:var(--color-ink-300)]">
                {tool.name}
              </span>
            </div>
            <p className="text-[11px] text-[color:var(--color-ink-500)] leading-[1.6] mb-2">
              {shortDescription(tool.description)}
            </p>
            {argsPretty && (
              <div className="rounded-[8px] bg-[color:var(--color-surface)] border border-[color:var(--color-line)] px-3 py-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-300)] mb-1">
                  参数
                </div>
                <pre className="text-[11px] font-mono text-[color:var(--color-ink-700)] whitespace-pre-wrap break-all max-h-[240px] overflow-y-auto">
                  {argsPretty}
                </pre>
              </div>
            )}
          </div>

          <div className="flex items-start gap-2 text-[11px] text-[color:var(--color-ink-300)] leading-[1.6]">
            <AlertTriangle size={12} className="shrink-0 mt-0.5" />
            <span>
              你可以选择只允许这次，或"{t('permission.allowAlways')}"让这个员工以后直接用这个工具，不用每次都问你。
            </span>
          </div>
        </div>

        <div className="shrink-0 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <div className="grid grid-cols-2 gap-2 mb-2">
            <button
              type="button"
              onClick={() => resolve('allow-once')}
              className="h-10 rounded-[10px] text-[13px] font-medium border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-900)]"
            >
              {t('permission.allowOnce')}
            </button>
            <button
              type="button"
              onClick={() => resolve('allow-always')}
              className="h-10 rounded-[10px] text-[13px] font-medium bg-[color:var(--color-duck-500)] hover:bg-[color:var(--color-duck-600)] text-[color:var(--color-on-brand)]"
            >
              {t('permission.allowAlways')}
            </button>
          </div>
          <button
            type="button"
            onClick={() => resolve('deny-once')}
            className="w-full h-9 rounded-[10px] text-[12px] text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)]"
          >
            {t('permission.deny')}
          </button>
        </div>
      </div>
    </AnimatedModal>
  );
}

function prettyArgs(args: Record<string, unknown>): string | null {
  const keys = Object.keys(args);
  if (keys.length === 0) return null;
  return keys
    .map((k) => {
      const v = args[k];
      const str = typeof v === 'string' ? v : JSON.stringify(v);
      return `${k}: ${str.length > 120 ? str.slice(0, 120) + '…' : str}`;
    })
    .join('\n');
}

function shortDescription(desc: string): string {
  // 拿第一句或前 100 字
  const firstSentence = desc.split(/[。\n]/)[0];
  return firstSentence.length > 100 ? firstSentence.slice(0, 100) + '...' : firstSentence;
}
