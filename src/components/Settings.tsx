import { useState, useEffect } from 'react';
import {
  Settings as SettingsIcon,
  X,
  ChevronDown,
  Image as ImageIcon,
  Keyboard,
  Cpu,
  Stethoscope,
  Loader2,
  CheckCircle2,
  XCircle,
  Download,
  RefreshCw,
  Lock,
  FolderOpen,
  RotateCcw,
  Info,
  FileText,
  Shield,
  Scale,
  Globe,
  Sparkles,
  Plug,
  Smartphone,
} from 'lucide-react';
import { LegalDialog, type LegalDoc } from './LegalDialog';
import { PetTab } from './PetTab';
import { ConnectorsTab } from './ConnectorsTab';
import { RemoteTab } from './RemoteTab';
import { useT } from '../i18n';
import { useEscapeKey } from '../hooks/useEscapeKey';
import type { DuckSettings } from '../engine/types';
import { LLM_PRESETS, chat } from '../engine/llm';
import { BUILTIN_TOOLS } from '../engine/tools';
import {
  checkForUpdate,
  downloadAndInstall,
  getCurrentVersion,
  isAutoUpdatablePlatform,
  MANUAL_DOWNLOAD_URL,
  type UpdateInfo,
  type UpdateProgressEvent,
} from '../engine/updater';
import {
  isSecurityEnabled,
  createPasswordHash,
  verifyPassword,
  lock as lockSecurity,
} from '../engine/security';
import { SecurityConfirmDialog } from './SecurityConfirmDialog';

interface SettingsProps {
  settings: DuckSettings;
  onSave: (settings: DuckSettings) => void;
  onClose: () => void;
  /** 持久化但不关弹窗 —— 即时生效开关用（远程访问）。缺省回退到 onSave */
  onPersist?: (settings: DuckSettings) => void;
  /** 当前激活员工的角色（PetTab 用来显示"恢复跟员工角色"按钮 + 立即套用） */
  activeRole?: import('../engine/types').Role | null;
  /** v0.5.2-κ「立即使用」：达巴扎装完角色一键雇员工，App 负责切到该员工对话 */
  onUseRole?: (employee: import('../engine/types').Employee) => void;
}

type TabKey = 'model' | 'pet' | 'connectors' | 'remote' | 'shortcuts' | 'diagnostics' | 'update' | 'security' | 'about';

interface TabDef {
  key: TabKey;
  label: string;
  icon: React.ReactNode;
  hint: string;
}

function getTabs(t: ReturnType<typeof useT>): TabDef[] {
  return [
    { key: 'model', label: t('settings.tabModel'), icon: <Cpu size={14} />, hint: 'Model + API Key' },
    { key: 'pet', label: t('settings.tabPet'), icon: <Sparkles size={14} />, hint: '' },
    { key: 'connectors', label: t('settings.tabConnectors'), icon: <Plug size={14} />, hint: 'MCP / 定时 / Hooks' },
    { key: 'remote', label: t('settings.tabRemote'), icon: <Smartphone size={14} />, hint: '远程访问' },
    { key: 'security', label: t('settings.tabSecurity'), icon: <Lock size={14} />, hint: '' },
    { key: 'shortcuts', label: t('settings.tabShortcuts'), icon: <Keyboard size={14} />, hint: '' },
    { key: 'update', label: t('settings.tabGeneral'), icon: <Download size={14} />, hint: '' },
    { key: 'diagnostics', label: t('settings.tabDiagnostics'), icon: <Stethoscope size={14} />, hint: '' },
    { key: 'about', label: t('settings.tabAbout'), icon: <Info size={14} />, hint: '' },
  ];
}

const PRESET_LABEL_KEYS: Record<string, string> = {
  deepseek: 'DeepSeek',
  kimi: 'Kimi',
  glm: 'settings.providerGlm',
  qwen: 'settings.providerQwen',
  minimax: 'MiniMax',
  openai: 'OpenAI',
  claude: 'Claude',
  ollama: 'settings.providerOllama',
  custom: 'settings.providerCustom',
};

const PRESET_HINT_KEYS: Record<string, string> = {
  deepseek: 'settings.hintDeepseek',
  kimi: 'settings.hintKimi',
  glm: 'settings.hintGlm',
  qwen: 'settings.hintQwen',
  minimax: 'settings.hintMinimax',
  openai: 'settings.hintOpenai',
  claude: 'settings.hintClaude',
  ollama: 'settings.hintOllama',
  custom: 'settings.hintCustom',
};

function getPresetLabel(t: ReturnType<typeof useT>, key: string): string {
  const k = PRESET_LABEL_KEYS[key];
  if (!k) return key;
  return k.startsWith('settings.') ? t(k) : k;
}

function getPresetHint(t: ReturnType<typeof useT>, key: string): string {
  const k = PRESET_HINT_KEYS[key];
  return k ? t(k) : '';
}

function matchPresetKey(provider: string, model: string): string {
  for (const [key, preset] of Object.entries(LLM_PRESETS)) {
    if (key === 'custom') continue;
    if (preset.provider !== provider) continue;
    if (preset.models.some((m) => m.id === model) || preset.model === model) return key;
  }
  for (const [key, preset] of Object.entries(LLM_PRESETS)) {
    if (key === 'custom') continue;
    if (preset.provider === provider) return key;
  }
  return 'custom';
}

export function Settings({ settings, onSave, onClose, onPersist, activeRole, onUseRole }: SettingsProps) {
  const t = useT();
  useEscapeKey(onClose);
  const [draft, setDraft] = useState<DuckSettings>({ ...settings });
  const initialTab: TabKey =
    (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_DUCK_AUTO_DIAG === '1'
      ? 'diagnostics'
      : 'model';
  const [activeTab, setActiveTab] = useState<TabKey>(initialTab);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-scale-in w-full max-w-[760px] h-[78vh] max-h-[640px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden flex flex-col"
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between px-6 pt-5 pb-4">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-[color:var(--color-ink-900)]">
            <SettingsIcon size={18} className="text-[color:var(--color-ink-500)]" /> {t('settings.title')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* 主体：左 rail + 右内容 */}
        <div className="flex flex-1 overflow-hidden">
          {/* 左侧分页 rail */}
          <nav className="shrink-0 w-[168px] bg-[color:var(--color-surface-alt)] py-3 px-2 flex flex-col gap-0.5">
            {getTabs(t).map((tab) => {
              const active = tab.key === activeTab;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`flex items-center gap-2 px-3 h-9 rounded-[10px] text-[13px] transition-all ${
                    active
                      ? 'bg-[color:var(--color-surface)] font-semibold text-[color:var(--color-ink-900)] shadow-[var(--shadow-card)]'
                      : 'text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-surface)]/60 hover:text-[color:var(--color-ink-900)]'
                  }`}
                >
                  <span
                    className={
                      active ? 'text-[color:var(--color-duck-500)]' : 'text-[color:var(--color-ink-300)]'
                    }
                  >
                    {tab.icon}
                  </span>
                  {tab.label}
                </button>
              );
            })}
            <div className="mt-auto px-3 pt-3 text-[11px] text-[color:var(--color-ink-300)] leading-[1.6]">
              {t('settings.dataLocal')}
            </div>
          </nav>

          {/* 右侧内容 */}
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {activeTab === 'model' && <ModelTab draft={draft} setDraft={setDraft} />}
            {activeTab === 'pet' && <PetTab draft={draft} setDraft={setDraft} activeRole={activeRole} />}
            {activeTab === 'connectors' && <ConnectorsTab draft={draft} setDraft={setDraft} onUseRole={onUseRole} />}
            {activeTab === 'remote' && <RemoteTab draft={draft} setDraft={setDraft} onSave={onPersist ?? onSave} />}
            {activeTab === 'security' && <SecurityTab draft={draft} setDraft={setDraft} />}
            {activeTab === 'shortcuts' && <ShortcutsTab />}
            {activeTab === 'update' && <UpdateTab draft={draft} setDraft={setDraft} />}
            {activeTab === 'diagnostics' && <DiagnosticsTab settings={draft} />}
            {activeTab === 'about' && <AboutTab />}
          </div>
        </div>

        {/* 底部 */}
        <div className="flex justify-end gap-2 px-6 py-4 bg-[color:var(--color-canvas)]">
          <button type="button" onClick={onClose} className="duck-btn-ghost h-9 px-4 text-[13px]">
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={() => onSave(draft)}
            className="duck-btn-primary h-9 px-6 text-[13px]"
          >
            {t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ========== 模型 tab ==========

function ModelTab({
  draft,
  setDraft,
}: {
  draft: DuckSettings;
  setDraft: React.Dispatch<React.SetStateAction<DuckSettings>>;
}) {
  const t = useT();
  const [selectedPreset, setSelectedPreset] = useState(() =>
    matchPresetKey(draft.llm.provider, draft.llm.model),
  );
  const [showAdvanced, setShowAdvanced] = useState(false);

  const handlePresetChange = (presetKey: string) => {
    setSelectedPreset(presetKey);
    const preset = LLM_PRESETS[presetKey];
    if (preset) {
      const keepCustom = presetKey === 'custom' && draft.llm.provider === 'custom';
      setDraft((prev) => ({
        ...prev,
        llm: keepCustom
          ? { ...prev.llm, provider: 'custom' }
          : {
              provider: preset.provider,
              baseUrl: preset.baseUrl,
              model: preset.model,
              apiKey: prev.llm.apiKey,
            },
      }));
    }
  };

  const handleModelChange = (modelId: string) => {
    setDraft((prev) => ({ ...prev, llm: { ...prev.llm, model: modelId } }));
  };

  const isCustom = selectedPreset === 'custom';
  const currentPreset = LLM_PRESETS[selectedPreset];
  const availableModels = !isCustom ? currentPreset?.models || [] : [];

  return (
    <div className="flex flex-col gap-5">
      {/* Provider grid */}
      <section>
        <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2.5">
          {t('settings.provider')}
        </label>
        <div className="grid grid-cols-3 gap-2">
          {Object.keys(LLM_PRESETS).map((key) => {
            const isSelected = selectedPreset === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handlePresetChange(key)}
                className={`rounded-[10px] px-3 py-2.5 text-[12px] transition-all ${
                  isSelected
                    ? 'bg-[color:var(--color-surface)] font-medium text-[color:var(--color-ink-900)] shadow-[0_0_0_1.5px_var(--color-duck-500)]'
                    : 'bg-[color:var(--color-surface-alt)] text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)]'
                }`}
              >
                {getPresetLabel(t, key)}
              </button>
            );
          })}
        </div>
      </section>

      {/* 预置 provider 的 model 列表 */}
      {!isCustom && availableModels.length > 0 && (
        <section className="animate-fade-up">
          <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2.5">
            {t('settings.model')}
          </label>
          <div className="flex flex-col gap-1.5">
            {availableModels.map((m) => {
              const isSelected = draft.llm.model === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleModelChange(m.id)}
                  className={`text-left rounded-[10px] px-3 py-2.5 text-[12px] transition-all ${
                    isSelected
                      ? 'bg-[color:var(--color-surface)] shadow-[0_0_0_1.5px_var(--color-duck-500)]'
                      : 'bg-[color:var(--color-surface-alt)] hover:bg-[color:var(--color-line-soft)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-medium text-[color:var(--color-ink-900)] truncate">
                        {m.label}
                      </span>
                      {m.vision && (
                        <span
                          title={t('settings.visionTitle')}
                          className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-[color:var(--color-duck-50)] text-[11px] text-[color:var(--color-duck-600)] font-semibold"
                        >
                          <ImageIcon size={9} />
                          {t('settings.vision')}
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 text-[11px] font-mono text-[color:var(--color-ink-300)]">
                      {m.id}
                    </span>
                  </div>
                  {m.note && (
                    <div className="mt-0.5 text-[11px] text-[color:var(--color-ink-300)]">
                      {m.note}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* 自定义模式的 baseUrl / model */}
      {isCustom && (
        <section className="flex flex-col gap-3 animate-fade-up">
          <div>
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              {t('settings.baseUrl')}
            </label>
            <input
              className="duck-input text-[12px]"
              placeholder="https://your-proxy.com/v1"
              value={draft.llm.baseUrl}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  llm: { ...prev.llm, baseUrl: e.target.value },
                }))
              }
            />
            <p className="mt-1 text-[11px] text-[color:var(--color-ink-300)]">
              {t('settings.baseUrlHint')}
            </p>
          </div>
          <div>
            <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
              {t('settings.modelName')}
            </label>
            <input
              className="duck-input text-[12px]"
              placeholder={t('settings.modelPlaceholder')}
              value={draft.llm.model}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, llm: { ...prev.llm, model: e.target.value } }))
              }
            />
          </div>
        </section>
      )}

      {/* API Key */}
      <section>
        <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
          {t('settings.apiKey')}
          {selectedPreset === 'ollama' && (
            <span className="text-[color:var(--color-ink-300)] font-normal">{t('settings.apiKeyLocal')}</span>
          )}
        </label>
        <input
          type="password"
          className="duck-input"
          placeholder={selectedPreset === 'ollama' ? t('settings.apiKeyPlaceholderLocal') : t('settings.apiKeyPlaceholder')}
          disabled={selectedPreset === 'ollama'}
          value={draft.llm.apiKey}
          onChange={(e) =>
            setDraft((prev) => ({ ...prev, llm: { ...prev.llm, apiKey: e.target.value } }))
          }
        />
        <p className="mt-2 text-[11px] text-[color:var(--color-ink-300)]">
          {getPresetHint(t, selectedPreset)}
        </p>
        {/* v0.5-β: Claude 原生 API toggle（拿 prompt caching） */}
        {(draft.llm.provider === 'claude' || draft.llm.baseUrl.includes('anthropic.com')) && (
          <label className="mt-3 flex items-start gap-2 text-[11px] text-[color:var(--color-ink-500)] cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={!!draft.llm.useClaudeNativeAPI}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, llm: { ...prev.llm, useClaudeNativeAPI: e.target.checked } }))
              }
            />
            <span>
              <strong className="text-[color:var(--color-ink-900)]">用 Anthropic 原生 Messages API</strong>（拿 prompt caching，5min TTL，长 system / 历史对话能省 90% 输入 token cost）
              <span className="block text-[color:var(--color-ink-300)] mt-0.5">
                关闭则走 OpenAI 兼容端点（无 caching 但兼容性好；其他 provider 此项无效）
              </span>
            </span>
          </label>
        )}
      </section>

      {/* 高级设置（非自定义时可手动覆盖 url/model） */}
      {!isCustom && (
        <section>
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="flex items-center gap-1 text-[12px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)] transition-colors"
          >
            <ChevronDown
              size={13}
              className={`transition-transform ${showAdvanced ? 'rotate-0' : '-rotate-90'}`}
            />
            {t('settings.advanced')}
          </button>
          {showAdvanced && (
            <div className="mt-3 flex flex-col gap-3 animate-fade-up">
              <div>
                <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
                  {t('settings.apiAddress')}
                </label>
                <input
                  className="duck-input text-[12px]"
                  value={draft.llm.baseUrl}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      llm: { ...prev.llm, baseUrl: e.target.value },
                    }))
                  }
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
                  {t('settings.modelName')}
                </label>
                <input
                  className="duck-input text-[12px]"
                  value={draft.llm.model}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, llm: { ...prev.llm, model: e.target.value } }))
                  }
                />
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ========== 快捷键 tab ==========

function ShortcutsTab() {
  const t = useT();
  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const mod = isMac ? '⌘' : 'Ctrl';
  const groups: Array<{
    title: string;
    rows: Array<{ keys: string; desc: string }>;
  }> = [
    {
      title: t('settings.scGroup1'),
      rows: [
        { keys: `${mod}K`, desc: t('settings.scQuickSwitch') },
        { keys: `${mod}1 - ${mod}9`, desc: t('settings.scSwitchN') },
        { keys: `${mod}N`, desc: t('settings.scNewRole') },
        { keys: `${mod}D`, desc: t('settings.scDuplicate') },
      ],
    },
    {
      title: t('settings.scGroup2'),
      rows: [
        { keys: t('settings.scEnter'), desc: t('settings.scSend') },
        { keys: t('settings.scShiftEnter'), desc: t('settings.scNewline') },
        { keys: `${mod}Shift+E`, desc: t('settings.scExport') },
      ],
    },
    {
      title: t('settings.scGroup3'),
      rows: [
        { keys: `${mod},`, desc: t('settings.scOpenSettings') },
        { keys: `${mod}/`, desc: t('settings.scOpenHelp') },
        { keys: 'Esc', desc: t('settings.scCloseModal') },
      ],
    },
  ];
  return (
    <div className="flex flex-col gap-5">
      <div className="text-[11px] text-[color:var(--color-ink-300)]">
        {t('settings.scHint', mod)}
      </div>
      {groups.map((g) => (
        <section key={g.title}>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-300)] mb-1.5">
            {g.title}
          </div>
          <div className="rounded-[10px] border border-[color:var(--color-line)] divide-y divide-[color:var(--color-line)] overflow-hidden">
            {g.rows.map((r) => (
              <div
                key={r.keys}
                className="flex items-center justify-between gap-4 px-3 py-2 bg-[color:var(--color-surface)]"
              >
                <span className="text-[12px] text-[color:var(--color-ink-700)]">{r.desc}</span>
                <kbd className="shrink-0 font-mono text-[11px] px-2 py-0.5 rounded bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] text-[color:var(--color-ink-700)]">
                  {r.keys}
                </kbd>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

// ========== 诊断 tab ==========

interface CheckResult {
  name: string;
  status: 'pending' | 'pass' | 'fail';
  detail: string;
}

function DiagnosticsTab({ settings }: { settings: DuckSettings }) {
  const t = useT();
  const [results, setResults] = useState<CheckResult[]>([]);
  const [running, setRunning] = useState(false);
  const [autoRan, setAutoRan] = useState(false);

  const updateResult = (idx: number, patch: Partial<CheckResult>) => {
    setResults((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  async function runAll() {
    setRunning(true);
    const initial: CheckResult[] = [
      { name: t('settings.diagCalc'), status: 'pending', detail: '...' },
      { name: t('settings.diagDatetime'), status: 'pending', detail: '...' },
      { name: t('settings.diagCurl'), status: 'pending', detail: '...' },
      { name: t('settings.diagWebFetch'), status: 'pending', detail: '...' },
      { name: t('settings.diagWebSearch'), status: 'pending', detail: '...' },
      { name: t('settings.diagRunCmd'), status: 'pending', detail: '...' },
      { name: t('settings.diagListDir'), status: 'pending', detail: '...' },
      { name: t('settings.diagLlm'), status: 'pending', detail: '...' },
    ];
    setResults(initial);

    const ctx = {
      employeeId: 'diag',
      llmConfig: settings.llm,
      requestPermission: async () => true,
    };
    const safeRun = async (
      idx: number,
      toolName: string,
      args: Record<string, unknown>,
      check: (out: string) => { ok: boolean; msg: string },
    ) => {
      try {
        const tool = BUILTIN_TOOLS[toolName];
        if (!tool?.handler) {
          updateResult(idx, { status: 'fail', detail: t('settings.diagToolNotFound', toolName) });
          return;
        }
        const out = await tool.handler(args, ctx);
        const verdict = check(out);
        updateResult(idx, {
          status: verdict.ok ? 'pass' : 'fail',
          detail: verdict.msg + (out.length > 80 ? ` ｜ ${out.slice(0, 80)}…` : ` ｜ ${out}`),
        });
      } catch (err) {
        updateResult(idx, { status: 'fail', detail: (err as Error).message });
      }
    };

    await safeRun(0, 'calculator', { expression: '(123+456)*7' }, (out) => ({
      ok: out.includes('4053'),
      msg: out.includes('4053') ? '4053' : t('settings.diagWrongResult'),
    }));

    await safeRun(1, 'current_datetime', {}, (out) => ({
      ok: /\d{4}/.test(out),
      msg: out.match(/\d{4}-\d{2}-\d{2}[^\s]*/)?.[0] || out.slice(0, 40),
    }));

    // curl 对照测试：用 run_command 直接调 curl，验证网络/TLS 层是否通畅
    // 如果 curl 通而 plugin-http 不通 → 100% 是 plugin-http 配置问题
    await safeRun(
      2,
      'run_command',
      { command: 'curl -sS -o /dev/null -w "HTTP=%{http_code} SIZE=%{size_download} TIME=%{time_total}s" --max-time 10 https://example.com 2>&1' },
      (out) => ({
        ok: /HTTP=200/.test(out),
        msg: /HTTP=200/.test(out)
          ? t('settings.diagCurlOk')
          : t('settings.diagCurlFail', out.slice(0, 120)),
      }),
    );

    await safeRun(3, 'web_fetch', { url: 'https://example.com' }, (out) => ({
      ok: out.includes('Example Domain'),
      msg: out.includes('Example Domain') ? t('settings.diagFetchOk') : t('settings.diagFetchFail'),
    }));

    await safeRun(4, 'web_search', { query: 'tauri rust desktop' }, (out) => ({
      ok: !out.startsWith('错误') && !out.startsWith('搜索失败') && !out.startsWith('没搜到') && !out.startsWith('Error') && !out.startsWith('No results'),
      msg: out.startsWith('错误') || out.startsWith('搜索失败') || out.startsWith('没搜到') || out.startsWith('Error') || out.startsWith('No results')
        ? out.slice(0, 60)
        : t('settings.diagSearchOk'),
    }));

    await safeRun(5, 'run_command', { command: 'echo duck-diag-ok && uname -s' }, (out) => ({
      ok: /duck-diag-ok/.test(out) && /Darwin|Linux/i.test(out),
      msg: out.includes('duck-diag-ok') ? t('settings.diagCmdOk') : t('settings.diagCmdFail'),
    }));

    await safeRun(6, 'list_directory', { path: '~' }, (out) => ({
      ok: !out.startsWith('错误') && !out.startsWith('Error') && out.length > 10,
      msg: out.startsWith('错误') || out.startsWith('Error') ? out.slice(0, 60) : t('settings.diagFsOk'),
    }));

    // LLM
    try {
      const text = await chat(settings.llm, [
        { role: 'system', content: t('settings.diagLlmSystem') },
        { role: 'user', content: t('settings.diagLlmUser') },
      ]);
      const cleaned = text.trim();
      updateResult(7, {
        status: cleaned.length > 0 ? 'pass' : 'fail',
        detail: cleaned.slice(0, 80) || t('settings.diagLlmEmpty'),
      });
    } catch (err) {
      updateResult(7, { status: 'fail', detail: (err as Error).message });
    }

    setRunning(false);

    // 把结果落盘，方便外部脚本核验
    try {
      const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
      if (isTauri) {
        const fs = await import('@tauri-apps/plugin-fs');
        // results 在闭包里是 stale 的，直接读 setResults 的最新值不行；
        // 用 setResults((cur) => { ...保留； 同时落盘 cur }) 模式
        setResults((cur) => {
          fs.writeTextFile(
            'diag.json',
            JSON.stringify(
              {
                ranAt: new Date().toISOString(),
                provider: settings.llm.provider,
                model: settings.llm.model,
                results: cur,
              },
              null,
              2,
            ),
            { baseDir: fs.BaseDirectory.AppData },
          ).catch(() => {});
          return cur;
        });
      }
    } catch {
      // 落盘失败不影响 UI
    }
  }

  // 自动运行：用 VITE_DUCK_AUTO_DIAG=1 启动 dev/tauri，会自动跑一次诊断并落盘
  useEffect(() => {
    if (autoRan) return;
    const flag = (import.meta as { env?: Record<string, string | undefined> }).env
      ?.VITE_DUCK_AUTO_DIAG;
    if (flag === '1') {
      setAutoRan(true);
      runAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const passed = results.filter((r) => r.status === 'pass').length;
  const failed = results.filter((r) => r.status === 'fail').length;

  return (
    <div className="flex flex-col gap-4">
      <div className="text-[12px] text-[color:var(--color-ink-500)] leading-relaxed">
        {t('settings.diagDesc')}
      </div>

      <button
        type="button"
        onClick={runAll}
        disabled={running}
        className="duck-btn-primary h-10 text-[13px] disabled:opacity-50 self-start px-4"
      >
        {running ? (
          <span className="flex items-center gap-1.5">
            <Loader2 size={14} className="animate-spin" />
            {t('settings.diagRunning')}
          </span>
        ) : (
          t('settings.diagRun')
        )}
      </button>

      {results.length > 0 && (
        <div className="rounded-[10px] border border-[color:var(--color-line)] divide-y divide-[color:var(--color-line)] overflow-hidden">
          {results.map((r, i) => (
            <div key={i} className="flex items-start gap-3 px-3 py-2.5 bg-[color:var(--color-surface)]">
              <div className="shrink-0 mt-0.5">
                {r.status === 'pending' && (
                  <Loader2
                    size={14}
                    className="animate-spin text-[color:var(--color-ink-300)]"
                  />
                )}
                {r.status === 'pass' && (
                  <CheckCircle2 size={14} className="text-[color:var(--color-success)]" />
                )}
                {r.status === 'fail' && <XCircle size={14} className="text-[color:var(--color-danger)]" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
                  {r.name}
                </div>
                <div className="text-[11px] text-[color:var(--color-ink-500)] mt-0.5 break-all">
                  {r.detail}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {!running && results.length > 0 && (
        <div className="text-[12px]">
          {t('settings.diagPassed')} <span className="font-semibold text-[color:var(--color-success)]">{passed}</span>
          {' / '}
          {t('settings.diagFailed')} <span className="font-semibold text-[color:var(--color-danger)]">{failed}</span>
        </div>
      )}
    </div>
  );
}

// ========== 更新 tab ==========

type UpdateStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'uptodate'; currentVersion: string }
  | { kind: 'available'; info: UpdateInfo }
  | { kind: 'downloading'; percent: number; info: UpdateInfo }
  | { kind: 'installing'; info: UpdateInfo }
  | { kind: 'error'; message: string };

function ThemeRow({
  draft,
  setDraft,
}: {
  draft: DuckSettings;
  setDraft: React.Dispatch<React.SetStateAction<DuckSettings>>;
}) {
  const t = useT();
  const current: 'light' | 'dark' = draft.theme === 'dark' ? 'dark' : 'light';
  const setTheme = (next: 'light' | 'dark') => {
    setDraft((prev) => ({ ...prev, theme: next }));
    // 立即切，让用户能预览而不是等保存后才生效
    document.documentElement.dataset.theme = next;
  };
  return (
    <div className="rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-3">
      <div className="flex items-start gap-3">
        <ImageIcon size={16} className="text-[color:var(--color-duck-600)] mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
            {t('settings.themeTitle')}
          </div>
          <div className="text-[11px] text-[color:var(--color-ink-300)] mt-1 leading-[1.5]">
            {t('settings.themeDesc')}
          </div>
          <div className="mt-3 inline-flex rounded-[10px] border border-[color:var(--color-line)] p-0.5 bg-[color:var(--color-canvas)]">
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={`px-4 h-8 rounded-[8px] text-[12px] font-medium transition-all ${
                current === 'light'
                  ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] shadow-[var(--shadow-card)]'
                  : 'text-[color:var(--color-ink-500)]'
              }`}
            >
              {t('settings.themeLight')}
            </button>
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={`px-4 h-8 rounded-[8px] text-[12px] font-medium transition-all ${
                current === 'dark'
                  ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] shadow-[var(--shadow-card)]'
                  : 'text-[color:var(--color-ink-500)]'
              }`}
            >
              {t('settings.themeDark')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ExportDirRow({
  draft,
  setDraft,
}: {
  draft: DuckSettings;
  setDraft: React.Dispatch<React.SetStateAction<DuckSettings>>;
}) {
  const t = useT();
  const [defaultDir, setDefaultDir] = useState<string>('…');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const { downloadDir } = await import('@tauri-apps/api/path');
        setDefaultDir(await downloadDir());
      } catch {
        setDefaultDir(t('settings.browserDownloads'));
      }
    })();
  }, []);

  const current = draft.exportDir && draft.exportDir.trim() ? draft.exportDir.trim() : '';
  const effective = current || defaultDir;

  const pickDir = async () => {
    setError(null);
    try {
      // Tauri 没装 plugin-dialog，所以用原生 input[type=file] 拿不到目录路径。
      // 方案：让用户手动粘贴绝对路径，或者弹个 prompt。
      const input = window.prompt(
        t('settings.exportDirPrompt'),
        current || defaultDir,
      );
      if (input == null) return;
      const trimmed = input.trim();
      if (!trimmed) {
        setDraft((prev) => ({ ...prev, exportDir: undefined }));
        return;
      }
      // 简单校验：绝对路径
      const looksAbsolute = trimmed.startsWith('/') || /^[A-Za-z]:[/\\]/.test(trimmed);
      if (!looksAbsolute) {
        setError(t('settings.exportDirError'));
        return;
      }
      setDraft((prev) => ({ ...prev, exportDir: trimmed }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const resetDir = () => {
    setDraft((prev) => ({ ...prev, exportDir: undefined }));
  };

  const openDir = async () => {
    try {
      const { openPath } = await import('@tauri-apps/plugin-opener');
      await openPath(effective);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-3">
      <div className="flex items-start gap-3">
        <FolderOpen size={16} className="text-[color:var(--color-duck-600)] mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
            {t('settings.exportDir')}
          </div>
          <div className="text-[11px] text-[color:var(--color-ink-300)] mt-1 leading-[1.5]">
            {t('settings.exportDirDesc')}
          </div>
          <div className="mt-2 text-[11px] font-mono text-[color:var(--color-ink-700)] break-all">
            {effective}
            {!current && <span className="ml-2 text-[color:var(--color-ink-300)] font-sans">{t('settings.exportDirDefault')}</span>}
          </div>
          {error && (
            <div className="mt-2 text-[11px] text-[color:var(--color-danger)]">{error}</div>
          )}
          <div className="flex items-center gap-2 mt-3">
            <button
              type="button"
              onClick={pickDir}
              className="duck-btn-ghost h-8 text-[11px] px-3"
            >
              {t('settings.changeDir')}
            </button>
            {current && (
              <button
                type="button"
                onClick={resetDir}
                title={t('settings.resetDirTitle')}
                className="duck-btn-ghost h-8 text-[11px] px-3"
              >
                <RotateCcw size={11} />
                {t('settings.resetDefault')}
              </button>
            )}
            <button
              type="button"
              onClick={openDir}
              className="duck-btn-ghost h-8 text-[11px] px-3"
            >
              {t('settings.openInFinder')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function UpdateTab({
  draft,
  setDraft,
}: {
  draft: DuckSettings;
  setDraft: React.Dispatch<React.SetStateAction<DuckSettings>>;
}) {
  const [currentVersion, setCurrentVersion] = useState<string>('...');
  const [status, setStatus] = useState<UpdateStatus>({ kind: 'idle' });
  const t = useT();
  const autoCheck = draft.autoCheckUpdates !== false; // 默认 true

  useEffect(() => {
    getCurrentVersion().then(setCurrentVersion);
  }, []);

  const runCheck = async () => {
    // Windows 还没接通 Tauri auto-updater：直接跳官网升级指引页，不绕弯。
    if (!isAutoUpdatablePlatform()) {
      try {
        const { openUrl } = await import('@tauri-apps/plugin-opener');
        await openUrl(MANUAL_DOWNLOAD_URL + '#upgrade');
      } catch {
        window.open(MANUAL_DOWNLOAD_URL + '#upgrade', '_blank', 'noopener');
      }
      return;
    }
    setStatus({ kind: 'checking' });
    try {
      const info = await checkForUpdate();
      if (!info) {
        const v = await getCurrentVersion();
        setStatus({ kind: 'uptodate', currentVersion: v });
      } else {
        setStatus({ kind: 'available', info });
      }
    } catch (err) {
      setStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const runInstall = async () => {
    if (status.kind !== 'available') return;
    const info = status.info;
    setStatus({ kind: 'downloading', percent: 0, info });
    try {
      await downloadAndInstall((evt: UpdateProgressEvent) => {
        if (evt.kind === 'started') {
          setStatus({ kind: 'downloading', percent: 0, info });
        } else if (evt.kind === 'progress') {
          const pct = evt.total ? Math.round((evt.downloaded / evt.total) * 100) : 0;
          setStatus({ kind: 'downloading', percent: pct, info });
        } else if (evt.kind === 'finished') {
          setStatus({ kind: 'installing', info });
        }
      });
      // relaunch 应该已经触发，这里一般跑不到
    } catch (err) {
      setStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* {t('settings.currentVersion')} */}
      <div className="flex items-center justify-between rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-3">
        <div>
          <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
            {t('settings.currentVersion')}
          </div>
          <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">
            {currentVersion}
          </div>
        </div>
        <button
          type="button"
          onClick={runCheck}
          disabled={status.kind === 'checking' || status.kind === 'downloading' || status.kind === 'installing'}
          className="duck-btn-ghost h-8 text-[12px] px-3 disabled:opacity-50"
        >
          {status.kind === 'checking' ? (
            <>
              <Loader2 size={12} className="animate-spin" />
              {t('settings.checking')}
            </>
          ) : (
            <>
              <RefreshCw size={12} />
              {t('settings.checkUpdate')}
            </>
          )}
        </button>
      </div>

      {/* 自动检查开关 */}
      <label className="flex items-start gap-3 rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-3 cursor-pointer hover:bg-[color:var(--color-canvas)] transition-colors">
        <input
          type="checkbox"
          checked={autoCheck}
          onChange={(e) => setDraft((prev) => ({ ...prev, autoCheckUpdates: e.target.checked }))}
          className="mt-0.5 w-4 h-4 accent-[color:var(--color-duck-500)]"
        />
        <div className="flex-1 min-w-0">
          <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
            {t('settings.autoUpdate')}
          </div>
          <div className="text-[11px] text-[color:var(--color-ink-300)] mt-1 leading-[1.5]">
            {t('settings.autoUpdateDescFull', t('settings.checkUpdate'))}
          </div>
        </div>
      </label>

      {/* 状态反馈 */}
      {status.kind === 'uptodate' && (
        <div className="rounded-[14px] border border-[color:var(--color-success)]/30 bg-[color:var(--color-success)]/5 px-4 py-3 flex items-center gap-2.5">
          <CheckCircle2 size={14} className="text-[color:var(--color-success)] shrink-0" />
          <span className="text-[12px] text-[color:var(--color-ink-700)]">
            {t('settings.upToDate', status.currentVersion)}
          </span>
        </div>
      )}

      {status.kind === 'error' && (
        <div className="rounded-[14px] border border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger)]/5 px-4 py-3 flex items-start gap-2.5">
          <XCircle size={14} className="text-[color:var(--color-danger)] shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
              {t('settings.checkFailed')}
            </div>
            <div className="text-[11px] text-[color:var(--color-ink-500)] mt-0.5 break-all">
              {status.message}
            </div>
          </div>
        </div>
      )}

      {status.kind === 'available' && (
        <div className="rounded-[14px] border border-[color:var(--color-duck-500)]/40 bg-[color:var(--color-duck-50)] px-4 py-4 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Download size={14} className="text-[color:var(--color-duck-700)]" />
            <span className="text-[13px] font-semibold text-[color:var(--color-ink-900)]">
              {t('settings.newVersion', status.info.version)}
            </span>
          </div>
          {status.info.notes && (
            <div className="text-[11px] text-[color:var(--color-ink-500)] leading-[1.6] whitespace-pre-wrap max-h-[160px] overflow-y-auto">
              {status.info.notes}
            </div>
          )}
          <button
            type="button"
            onClick={runInstall}
            className="duck-btn-primary h-9 text-[12px] self-start px-4"
          >
            <Download size={12} />
            {t('settings.downloadInstall')}
          </button>
        </div>
      )}

      {status.kind === 'downloading' && (
        <div className="rounded-[14px] border border-[color:var(--color-duck-500)]/40 bg-[color:var(--color-duck-50)] px-4 py-3 flex flex-col gap-2">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium text-[color:var(--color-ink-900)]">
              {t('settings.downloading', status.info.version)}
            </span>
            <span className="text-[color:var(--color-ink-500)]">{status.percent}%</span>
          </div>
          <div className="h-1.5 rounded-full bg-[color:var(--color-surface)] overflow-hidden">
            <div
              className="h-full bg-[color:var(--color-duck-500)] transition-all"
              style={{ width: `${status.percent}%` }}
            />
          </div>
        </div>
      )}

      {status.kind === 'installing' && (
        <div className="rounded-[14px] border border-[color:var(--color-duck-500)]/40 bg-[color:var(--color-duck-50)] px-4 py-3 flex items-center gap-2.5">
          <Loader2 size={14} className="animate-spin text-[color:var(--color-duck-700)] shrink-0" />
          <span className="text-[12px] text-[color:var(--color-ink-700)]">
            {t('settings.installing')}
          </span>
        </div>
      )}

      {/* 说明 */}
      <div className="text-[11px] text-[color:var(--color-ink-300)] leading-[1.7]">
        {t('settings.updateNote')}
      </div>

      {/* {t('settings.themeTitle')} */}
      <div className="mt-2 pt-5">
        <ThemeRow draft={draft} setDraft={setDraft} />
      </div>

      {/* 语言 */}
      <div className="mt-2 pt-5">
        <div className="rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-3">
          <div className="flex items-start gap-3">
            <Globe size={16} className="text-[color:var(--color-duck-600)] mt-0.5 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
                Language / 语言
              </div>
              <div className="text-[11px] text-[color:var(--color-ink-300)] mt-1 leading-[1.5]">
                Switch the interface language. AI responses follow the model&apos;s own language behavior.
              </div>
              <div className="mt-3 inline-flex rounded-[10px] border border-[color:var(--color-line)] p-0.5 bg-[color:var(--color-canvas)]">
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, locale: 'zh-CN' }))}
                  className={`px-4 h-8 rounded-[8px] text-[12px] font-medium transition-all ${
                    (draft.locale || 'zh-CN') === 'zh-CN'
                      ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] shadow-[var(--shadow-card)]'
                      : 'text-[color:var(--color-ink-500)]'
                  }`}
                >
                  中文
                </button>
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, locale: 'en' }))}
                  className={`px-4 h-8 rounded-[8px] text-[12px] font-medium transition-all ${
                    draft.locale === 'en'
                      ? 'bg-[color:var(--color-surface)] text-[color:var(--color-ink-900)] shadow-[var(--shadow-card)]'
                      : 'text-[color:var(--color-ink-500)]'
                  }`}
                >
                  English
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* {t('settings.exportDir')} */}
      <div className="mt-2 pt-5">
        <ExportDirRow draft={draft} setDraft={setDraft} />
      </div>

      {/* 匿名使用统计开关 */}
      <div className="mt-2 pt-5">
        <label className="flex items-start gap-3 rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-3 cursor-pointer hover:bg-[color:var(--color-canvas)] transition-colors">
          <input
            type="checkbox"
            checked={draft.telemetryEnabled !== false}
            onChange={(e) => {
              const next = e.target.checked;
              setDraft((prev) => ({ ...prev, telemetryEnabled: next }));
              void import('../engine/telemetry').then(({ setTelemetryEnabled }) => setTelemetryEnabled(next));
            }}
            className="mt-0.5 w-4 h-4 accent-[color:var(--color-duck-500)]"
          />
          <div className="flex-1 min-w-0">
            <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
              {t('settings.telemetry')}
            </div>
            <div className="text-[11px] text-[color:var(--color-ink-300)] mt-1 leading-[1.5]">
              {t('settings.telemetryDescFull')}
            </div>
          </div>
        </label>
      </div>
    </div>
  );
}

// ========== 安全 tab ==========

function SecurityTab({
  draft,
  setDraft,
}: {
  draft: DuckSettings;
  setDraft: React.Dispatch<React.SetStateAction<DuckSettings>>;
}) {
  const t = useT();
  const enabled = isSecurityEnabled(draft);
  const [mode, setMode] = useState<'idle' | 'set' | 'change' | 'remove'>('idle');
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  /** 二次确认通过后真正写入 hash 用的 pending password */
  const [pendingApply, setPendingApply] = useState<string | null>(null);

  const reset = () => {
    setMode('idle');
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setError(null);
    setShowConfirm(false);
    setPendingApply(null);
  };

  /** 校验输入 → 弹二次确认 */
  const handleSet = () => {
    setError(null);
    if (newPassword.length < 4) {
      setError(t('settings.errMinLength'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('settings.errMismatch'));
      return;
    }
    setPendingApply(newPassword);
    setShowConfirm(true);
  };

  /** 用户在二次确认里点 "确认设置" 后真正写入 hash */
  const applyPendingSet = async () => {
    if (!pendingApply) return;
    setShowConfirm(false);
    setBusy(true);
    try {
      const { hash, salt } = await createPasswordHash(pendingApply);
      setDraft((prev) => ({
        ...prev,
        securityPasswordHash: hash,
        securityPasswordSalt: salt,
      }));
      setSuccess(t('settings.successSet'));
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.errSetFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleChange = async () => {
    setError(null);
    if (!oldPassword) {
      setError(t('settings.errOldRequired'));
      return;
    }
    if (newPassword.length < 4) {
      setError(t('settings.errNewMinLength'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('settings.errMismatch'));
      return;
    }
    setBusy(true);
    try {
      const ok = await verifyPassword(draft, oldPassword);
      if (!ok) {
        setError(t('settings.errOldWrong'));
        setBusy(false);
        return;
      }
      const { hash, salt } = await createPasswordHash(newPassword);
      setDraft((prev) => ({
        ...prev,
        securityPasswordHash: hash,
        securityPasswordSalt: salt,
      }));
      setSuccess(t('settings.successChange'));
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.errChangeFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    setError(null);
    if (!oldPassword) {
      setError(t('settings.errOldRequired'));
      return;
    }
    setBusy(true);
    try {
      const ok = await verifyPassword(draft, oldPassword);
      if (!ok) {
        setError(t('settings.errPasswordWrong'));
        setBusy(false);
        return;
      }
      setDraft((prev) => ({
        ...prev,
        securityPasswordHash: undefined,
        securityPasswordSalt: undefined,
      }));
      lockSecurity();
      setSuccess(t('settings.successRemove'));
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.errRemoveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="text-[12px] text-[color:var(--color-ink-500)] leading-relaxed">
        {t('settings.securityDesc')}
        <ul className="mt-2 ml-4 list-disc space-y-0.5 text-[11px]">
          <li>{t('settings.securityItem1')}</li>
          <li>{t('settings.securityItem2')}</li>
          <li>{t('settings.securityItem3')}</li>
          <li>{t('settings.securityItem4')}</li>
        </ul>
      </div>

      <div className="text-[11px] text-[color:var(--color-ink-300)] leading-relaxed bg-[color:var(--color-canvas)] rounded-[10px] p-3 border border-[color:var(--color-line)]">
        {t('settings.securityWarning')}
      </div>

      <div className="flex items-center justify-between rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-3">
        <div>
          <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">
            {t('settings.securityStatus')}
          </div>
          <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">
            {enabled ? t('settings.securityEnabled') : t('settings.securityDisabled')}
          </div>
        </div>
        <div className="flex gap-2">
          {!enabled && mode === 'idle' && (
            <button type="button" onClick={() => setMode('set')} className="duck-btn-primary h-8 text-[12px] px-3">
              <Lock size={12} /> {t('settings.setPassword')}
            </button>
          )}
          {enabled && mode === 'idle' && (
            <>
              <button type="button" onClick={() => setMode('change')} className="duck-btn-ghost h-8 text-[12px] px-3">
                {t('settings.changePassword')}
              </button>
              <button type="button" onClick={() => setMode('remove')} className="duck-btn-ghost h-8 text-[12px] px-3 text-[color:var(--color-danger)]">
                {t('settings.removePassword')}
              </button>
            </>
          )}
        </div>
      </div>

      {mode === 'set' && (
        <div className="rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-4 space-y-3">
          <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">{t('settings.setPasswordTitle')}</div>
          <input type="password" className="duck-input" placeholder={t('settings.newPasswordPlaceholder')} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoFocus />
          <input type="password" className="duck-input" placeholder={t('settings.confirmPasswordPlaceholder')} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
          {error && <div className="text-[11px] text-[color:var(--color-danger)] flex items-center gap-1"><XCircle size={11} />{error}</div>}
          <div className="flex gap-2">
            <button type="button" onClick={handleSet} disabled={busy} className="duck-btn-primary h-8 text-[12px] px-3 disabled:opacity-50">{busy ? t('settings.processing') : t('settings.ok')}</button>
            <button type="button" onClick={reset} className="duck-btn-ghost h-8 text-[12px] px-3">{t('common.cancel')}</button>
          </div>
        </div>
      )}

      {mode === 'change' && (
        <div className="rounded-[14px] bg-[color:var(--color-surface-alt)] px-4 py-4 space-y-3">
          <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">{t('settings.changePasswordTitle')}</div>
          <input type="password" className="duck-input" placeholder={t('settings.currentPasswordPlaceholder')} value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} autoFocus />
          <input type="password" className="duck-input" placeholder={t('settings.newPasswordPlaceholder2')} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          <input type="password" className="duck-input" placeholder={t('settings.confirmNewPasswordPlaceholder')} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
          {error && <div className="text-[11px] text-[color:var(--color-danger)] flex items-center gap-1"><XCircle size={11} />{error}</div>}
          <div className="flex gap-2">
            <button type="button" onClick={handleChange} disabled={busy} className="duck-btn-primary h-8 text-[12px] px-3 disabled:opacity-50">{busy ? t('settings.processing') : t('settings.ok')}</button>
            <button type="button" onClick={reset} className="duck-btn-ghost h-8 text-[12px] px-3">{t('common.cancel')}</button>
          </div>
        </div>
      )}

      {mode === 'remove' && (
        <div className="rounded-[14px] border border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger)]/5 px-4 py-4 space-y-3">
          <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">{t('settings.removePasswordTitle')}</div>
          <div className="text-[11px] text-[color:var(--color-ink-500)] leading-[1.5]">{t('settings.removePasswordDesc')}</div>
          <input type="password" className="duck-input" placeholder={t('settings.currentPasswordPlaceholder')} value={oldPassword} onChange={(e) => setOldPassword(e.target.value)} autoFocus />
          {error && <div className="text-[11px] text-[color:var(--color-danger)] flex items-center gap-1"><XCircle size={11} />{error}</div>}
          <div className="flex gap-2">
            <button type="button" onClick={handleRemove} disabled={busy} className="duck-btn-primary h-8 text-[12px] px-3 bg-[color:var(--color-danger)] hover:bg-[color:var(--color-danger)] disabled:opacity-50">{busy ? t('settings.processing') : t('settings.confirmRemove')}</button>
            <button type="button" onClick={reset} className="duck-btn-ghost h-8 text-[12px] px-3">{t('common.cancel')}</button>
          </div>
        </div>
      )}

      {success && (
        <div className="rounded-[10px] border border-[color:var(--color-success)]/30 bg-[color:var(--color-success)]/5 px-3 py-2 flex items-center gap-2 text-[11px] text-[color:var(--color-ink-700)]">
          <CheckCircle2 size={12} className="text-[color:var(--color-success)]" />
          {success}
        </div>
      )}

      {showConfirm && pendingApply && (
        <SecurityConfirmDialog
          passwordLength={pendingApply.length}
          onConfirm={applyPendingSet}
          onCancel={() => {
            setShowConfirm(false);
            setPendingApply(null);
          }}
        />
      )}
    </div>
  );
}

// ========== 关于 tab ==========

function AboutTab() {
  const t = useT();
  const [version, setVersion] = useState('...');
  const [legalDoc, setLegalDoc] = useState<LegalDoc | null>(null);

  useEffect(() => {
    getCurrentVersion().then(setVersion);
  }, []);

  const docLinks: Array<{ key: LegalDoc; icon: React.ReactNode; label: string; hint: string }> = [
    { key: 'terms', icon: <FileText size={14} />, label: t('settings.terms'), hint: t('settings.termsHint') },
    { key: 'privacy', icon: <Shield size={14} />, label: t('settings.privacy'), hint: t('settings.privacyHint') },
    { key: 'disclaimer', icon: <Scale size={14} />, label: t('settings.disclaimer'), hint: t('settings.disclaimerHint') },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-[14px] bg-[color:var(--color-surface-alt)] p-5 flex items-start gap-4">
        <img src="/duck-logo.png" alt="Duck" className="w-14 h-14 rounded-full shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">{t('settings.aboutTitle')}</div>
          <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">{t('settings.aboutSubtitle', version)}</div>
          <div className="text-[11px] text-[color:var(--color-ink-500)] mt-2 leading-[1.6]">
            {t('settings.aboutDesc')}
          </div>
        </div>
      </div>

      <div className="rounded-[14px] bg-[color:var(--color-surface-alt)] overflow-hidden">
        <div className="px-4 py-2.5 bg-[color:var(--color-canvas)]">
          <div className="text-[11px] font-semibold text-[color:var(--color-ink-700)]">{t('settings.legalTitle')}</div>
        </div>
        {docLinks.map((d, i) => (
          <button
            key={d.key}
            type="button"
            onClick={() => setLegalDoc(d.key)}
            className={`w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-[color:var(--color-canvas)] transition-colors ${
              i < docLinks.length - 1 ? 'border-b border-[color:var(--color-line-soft)]' : ''
            }`}
          >
            <div className="text-[color:var(--color-duck-600)] shrink-0">{d.icon}</div>
            <div className="flex-1 min-w-0">
              <div className="text-[12px] font-medium text-[color:var(--color-ink-900)]">{d.label}</div>
              <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">{d.hint}</div>
            </div>
            <ChevronDown size={14} className="text-[color:var(--color-ink-300)] -rotate-90 shrink-0" />
          </button>
        ))}
      </div>

      <div className="rounded-[14px] border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] p-4">
        <div className="text-[11px] text-[color:var(--color-ink-500)] leading-[1.7]">
          <div className="font-medium text-[color:var(--color-ink-700)] mb-1">{t('settings.contact')}</div>
          {t('settings.homepage')}<span className="font-mono">https://dairadar.cn/duck</span><br />
          {t('settings.email')}<span className="font-mono">cartkbackville@163.com</span><br />
          {t('settings.inAppFeedback')}
        </div>
      </div>

      <div className="text-center text-[11px] text-[color:var(--color-ink-300)] pt-2">
        {t('settings.icpLabel')}
        <a
          href="https://beian.miit.gov.cn"
          target="_blank"
          rel="noreferrer noopener"
          className="hover:text-[color:var(--color-duck-600)] underline-offset-2 hover:underline"
        >
          蜀ICP备2026012585号-1
        </a>
      </div>

      <LegalDialog doc={legalDoc} onClose={() => setLegalDoc(null)} />
    </div>
  );
}
