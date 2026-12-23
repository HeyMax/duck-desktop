import { useState } from 'react';
import { Wrench, Lock, Brain, Rocket, ArrowRight, ArrowLeft, Check, AlertCircle, ShieldCheck, Sparkles } from 'lucide-react';
import type { DuckSettings } from '../engine/types';
import { LLM_PRESETS } from '../engine/llm';
import { createPasswordHash } from '../engine/security';
import { loadPetState, savePetState, applyPetWindow } from '../engine/pet-state';
import { useT } from '../i18n';
import { SecurityConfirmDialog } from './SecurityConfirmDialog';
import { LegalDialog } from './LegalDialog';

interface OnboardingProps {
  initial: DuckSettings;
  onFinish: (settings: DuckSettings) => void;
  onSkip: () => void;
}

const PRESET_LABEL_KEYS: Record<string, string> = {
  deepseek: 'DeepSeek', kimi: 'Kimi',
  glm: 'settings.providerGlm', minimax: 'MiniMax', openai: 'OpenAI',
  claude: 'Claude', ollama: 'settings.providerOllama', custom: 'settings.providerCustom',
};
const PRESET_HINT_KEYS: Record<string, string> = {
  deepseek: 'settings.hintDeepseek', kimi: 'settings.hintKimi',
  glm: 'settings.hintGlm', minimax: 'settings.hintMinimax', openai: 'settings.hintOpenai',
  claude: 'settings.hintClaude', ollama: 'settings.hintOllama', custom: 'settings.hintCustom',
};

function findPresetKey(provider: string, model: string): string {
  // 先严格匹配 provider + (默认 model 或 models 列表里的任一)
  for (const [key, preset] of Object.entries(LLM_PRESETS)) {
    if (key === 'custom') continue;
    if (preset.provider !== provider) continue;
    if (preset.model === model || preset.models.some((m) => m.id === model)) return key;
  }
  // 兜底：只看 provider 也行（用户从下拉选了 preset 没列的型号）
  for (const [key, preset] of Object.entries(LLM_PRESETS)) {
    if (key === 'custom') continue;
    if (preset.provider === provider) return key;
  }
  return 'custom';
}

export function Onboarding({ initial, onFinish, onSkip }: OnboardingProps) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<DuckSettings>({ ...initial });
  const t = useT();
  const [consented, setConsented] = useState(false);
  const [showLegal, setShowLegal] = useState<null | 'terms' | 'privacy' | 'disclaimer'>(null);
  // step 3 安全密码相关
  const [secPwd, setSecPwd] = useState('');
  const [secPwdConfirm, setSecPwdConfirm] = useState('');
  const [secErr, setSecErr] = useState<string | null>(null);
  const [showSecConfirm, setShowSecConfirm] = useState(false);
  const [secBusy, setSecBusy] = useState(false);

  const currentKey = findPresetKey(draft.llm.provider, draft.llm.model);
  const isCustom = currentKey === 'custom';
  const needKey = draft.llm.provider !== 'ollama';
  const customReady = !isCustom || (!!draft.llm.baseUrl.trim() && !!draft.llm.model.trim());
  const canNext =
    step === 0 ? consented :
    step === 1 ? (!needKey || draft.llm.apiKey.trim().length > 0) && customReady : true;

  const pickPreset = (key: string) => {
    const preset = LLM_PRESETS[key];
    if (!preset) return;
    if (key === 'custom') {
      setDraft((prev) => ({
        ...prev,
        llm: {
          ...prev.llm,
          provider: 'custom',
          baseUrl: prev.llm.provider === 'custom' ? prev.llm.baseUrl : '',
          model: prev.llm.provider === 'custom' ? prev.llm.model : '',
        },
      }));
      return;
    }
    setDraft((prev) => ({
      ...prev,
      llm: { ...preset, apiKey: prev.llm.apiKey },
    }));
  };

  const next = () => {
    if (step < 4) setStep(step + 1);
    else onFinish({ ...draft, onboardingDone: true, legalAcceptedVersion: '2026-04-15' });
  };
  const back = () => setStep(Math.max(0, step - 1));

  const enablePetAndAdvance = async () => {
    try {
      const cur = await loadPetState();
      const next = { ...cur, enabled: true };
      await savePetState(next);
      await applyPetWindow(true);
    } catch {
      /* 失败不阻塞 onboarding，桌宠保持 OFF 用户可去设置开 */
    }
    setStep(step + 1);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in">
      <div className="animate-scale-in w-full max-w-[520px] max-h-[min(720px,calc(100vh-64px))] flex flex-col rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden">
        {/* 顶部进度 */}
        <div className="shrink-0 flex items-center justify-between px-6 pt-5">
          <button
            type="button"
            onClick={onSkip}
            className="text-xs text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)] transition-colors"
          >
            {t('common.skip')}
          </button>
          <div className="flex items-center gap-1.5">
            {[0, 1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className={`h-1.5 rounded-full transition-all ${
                  i === step ? 'w-6 bg-[color:var(--color-duck-500)]' : 'w-1.5 bg-[color:var(--color-line)]'
                }`}
              />
            ))}
          </div>
        </div>

        {/* 内容区 —— 小窗口下滚动，footer 始终可见（#14） */}
        <div className="flex-1 overflow-y-auto px-8 pt-6 pb-8 min-h-0">
          {step === 0 && (
            <div className="animate-fade-up flex flex-col items-center text-center">
              <div className="relative mb-5">
                <div className="absolute inset-0 rounded-full bg-[color:var(--color-duck-100)] blur-xl" />
                <img
                  src="/duck-logo.png"
                  alt="达客"
                  className="relative w-24 h-24 rounded-full animate-duck"
                  draggable={false}
                />
              </div>
              <h2 className="text-[20px] font-semibold text-[color:var(--color-ink-900)] mb-2">
                {t('onboarding.hello')}
              </h2>
              <p className="text-[14px] leading-[1.75] text-[color:var(--color-ink-500)] max-w-[360px]">
                {t('onboarding.intro')}
              </p>
              <div className="mt-6 grid grid-cols-3 gap-3 w-full">
                {[
                  { icon: Wrench, label: t('onboarding.featureTools'), desc: t('onboarding.featureToolsDesc') },
                  { icon: Brain, label: t('onboarding.featureLearn'), desc: t('onboarding.featureLearnDesc') },
                  { icon: Lock, label: t('onboarding.featureLocal'), desc: t('onboarding.featureLocalDesc') },
                ].map(({ icon: Icon, label, desc }) => (
                  <div
                    key={label}
                    className="rounded-xl border border-[color:var(--color-line)] bg-[color:var(--color-canvas)] px-3 py-3 text-left"
                  >
                    <Icon size={16} className="text-[color:var(--color-duck-500)] mb-1.5" />
                    <div className="text-[12px] font-semibold text-[color:var(--color-ink-900)]">{label}</div>
                    <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">{desc}</div>
                  </div>
                ))}
              </div>

              {/* 合规同意框 —— 进{t('common.next')}的硬门槛 */}
              <label className="mt-6 w-full flex items-start gap-2.5 text-left cursor-pointer">
                <input
                  type="checkbox"
                  checked={consented}
                  onChange={(e) => setConsented(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-[color:var(--color-duck-500)] shrink-0"
                />
                <span className="text-[11px] text-[color:var(--color-ink-500)] leading-[1.7]">
                  {t('onboarding.consent')}{' '}
                  <button
                    type="button"
                    onClick={(e) => { e.preventDefault(); setShowLegal('terms'); }}
                    className="text-[color:var(--color-duck-700)] underline underline-offset-2 hover:text-[color:var(--color-duck-900)]"
                  >
                    {t('onboardingExtra.termsLink')}
                  </button>
                  、
                  <button
                    type="button"
                    onClick={(e) => { e.preventDefault(); setShowLegal('privacy'); }}
                    className="text-[color:var(--color-duck-700)] underline underline-offset-2 hover:text-[color:var(--color-duck-900)]"
                  >
                    {t('onboardingExtra.privacyLink')}
                  </button>
                  {' '}&amp;{' '}
                  <button
                    type="button"
                    onClick={(e) => { e.preventDefault(); setShowLegal('disclaimer'); }}
                    className="text-[color:var(--color-duck-700)] underline underline-offset-2 hover:text-[color:var(--color-duck-900)]"
                  >
                    {t('onboardingExtra.disclaimerLink')}
                  </button>
                  {t('onboarding.consentSuffix')}
                </span>
              </label>
            </div>
          )}

          {step === 1 && (
            <div className="animate-fade-up">
              <h2 className="text-[20px] font-semibold text-[color:var(--color-ink-900)] mb-1">
                {t('onboarding.modelStep')}
              </h2>
              <p className="text-[13px] text-[color:var(--color-ink-300)] mb-5">
                {t('onboarding.modelStepDesc')}
              </p>

              <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2">{t('onboardingExtra.providerLabel')}</label>
              <div className="grid grid-cols-3 gap-2 mb-4">
                {Object.keys(LLM_PRESETS).map((key) => {
                  const active = currentKey === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => pickPreset(key)}
                      className={`rounded-xl px-3 py-2.5 text-[12px] font-medium transition-all ${
                        active
                          ? 'bg-[color:var(--color-duck-50)] text-[color:var(--color-ink-900)] ring-2 ring-[color:var(--color-duck-500)]'
                          : 'bg-[color:var(--color-canvas)] text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)]'
                      }`}
                    >
                      {(() => { const k = PRESET_LABEL_KEYS[key]; return k?.startsWith('settings.') ? t(k) : (k || key); })()}
                    </button>
                  );
                })}
              </div>

              {/* 具体模型选择（非自定义时） */}
              {!isCustom && (LLM_PRESETS[currentKey]?.models?.length ?? 0) > 0 && (
                <div className="mb-4">
                  <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2">
                    {t('onboardingExtra.modelLabel')}
                  </label>
                  <div className="space-y-1.5">
                    {LLM_PRESETS[currentKey].models.map((m) => {
                      const selected = draft.llm.model === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({ ...prev, llm: { ...prev.llm, model: m.id } }))
                          }
                          className={`w-full text-left px-3 py-2 rounded-[10px] transition-all ${
                            selected
                              ? 'bg-[color:var(--color-duck-50)] ring-2 ring-[color:var(--color-duck-500)]'
                              : 'bg-[color:var(--color-canvas)] hover:bg-[color:var(--color-line-soft)]'
                          }`}
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span
                              className={`text-[12px] truncate ${
                                selected
                                  ? 'font-semibold text-[color:var(--color-ink-900)]'
                                  : 'text-[color:var(--color-ink-700)]'
                              }`}
                            >
                              {m.label}
                            </span>
                            {m.vision && (
                              <span className="shrink-0 px-1 py-0.5 rounded text-[11px] font-medium bg-[color:var(--color-duck-50)] text-[color:var(--color-duck-700)] border border-[color:var(--color-duck-200)]">
                                vision
                              </span>
                            )}
                          </div>
                          {m.note && (
                            <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">
                              {m.note}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {isCustom && (
                <div className="mb-4 flex flex-col gap-2 animate-fade-up">
                  <input
                    className="duck-input text-[12px]"
                    placeholder="API 地址，如 https://your-proxy.com/v1"
                    value={draft.llm.baseUrl}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, llm: { ...prev.llm, baseUrl: e.target.value } }))
                    }
                  />
                  <input
                    className="duck-input text-[12px]"
                    placeholder="模型名称，如 gpt-5-mini"
                    value={draft.llm.model}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, llm: { ...prev.llm, model: e.target.value } }))
                    }
                  />
                </div>
              )}

              <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-2">
                API Key
                {!needKey && <span className="text-[color:var(--color-ink-300)] font-normal">（本地模型不需要）</span>}
              </label>
              <input
                type="password"
                className="duck-input"
                placeholder={needKey ? t('settings.apiKeyPlaceholder') : t('settings.apiKeyPlaceholderLocal')}
                disabled={!needKey}
                value={draft.llm.apiKey}
                onChange={(e) => setDraft((prev) => ({ ...prev, llm: { ...prev.llm, apiKey: e.target.value } }))}
              />
              <p className="mt-2 text-[12px] text-[color:var(--color-ink-300)]">
                {PRESET_HINT_KEYS[currentKey] ? t(PRESET_HINT_KEYS[currentKey]) : ''}
              </p>
            </div>
          )}

          {step === 2 && (
            <div className="animate-fade-up flex flex-col items-center text-center">
              <div className="rounded-full bg-[color:var(--color-duck-50)] p-4 mb-4">
                <Check size={36} className="text-[color:var(--color-duck-500)]" strokeWidth={2.4} />
              </div>
              <h2 className="text-[20px] font-semibold text-[color:var(--color-ink-900)] mb-2">
                {t('onboardingExtra.roleVsEmployee')}
              </h2>
              <p className="text-[13px] leading-[1.8] text-[color:var(--color-ink-500)] max-w-[420px]">
                {t('onboardingExtra.roleVsEmployeeDesc')}
              </p>
              <div className="mt-4 rounded-xl bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] px-4 py-3 text-left w-full">
                <div className="text-[11px] font-semibold text-[color:var(--color-ink-500)] mb-2">
                  {t('onboardingExtra.multipleEmployees')}
                </div>
                <div className="space-y-1.5 text-[12px] text-[color:var(--color-ink-700)]">
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-full bg-[color:var(--color-duck-50)] flex items-center justify-center text-[11px] font-semibold text-[color:var(--color-duck-700)]">
                      前
                    </span>
                    <span>{t('onboardingExtra.exampleFrontend')}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-full bg-[color:var(--color-duck-50)] flex items-center justify-center text-[11px] font-semibold text-[color:var(--color-duck-700)]">
                      后
                    </span>
                    <span>{t('onboardingExtra.exampleBackend')}</span>
                  </div>
                </div>
                <div className="mt-2 text-[11px] text-[color:var(--color-ink-300)] leading-[1.6]">
                  {t('onboardingExtra.roleVsEmployeeEnd')}
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="animate-fade-up flex flex-col items-center text-center">
              <div className="rounded-full bg-[color:var(--color-duck-50)] p-4 mb-4">
                <Sparkles size={32} className="text-[color:var(--color-duck-500)]" strokeWidth={2} />
              </div>
              <h2 className="text-[20px] font-semibold text-[color:var(--color-ink-900)] mb-2">
                {t('settings.onbPetTitle')}
              </h2>
              <p className="text-[13px] leading-[1.8] text-[color:var(--color-ink-500)] max-w-[420px] mb-5">
                {t('settings.onbPetDesc')}
              </p>
              {/* 预览：鸭仔程序员 idle 第一帧 */}
              <div
                className="mb-5 rounded-[14px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] flex items-center justify-center"
                style={{ width: 144, height: 156 }}
              >
                <div
                  style={{
                    width: 96,
                    height: 104,
                    backgroundImage: 'url(/pets/rubber-duck-2-0/spritesheet.webp)',
                    backgroundPosition: '0px 0px',
                    backgroundSize: '768px 936px',
                    imageRendering: 'pixelated',
                  }}
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={enablePetAndAdvance}
                  className="duck-btn-primary h-9 text-[12px] px-4"
                >
                  <Sparkles size={12} />
                  {t('settings.onbPetTry')}
                </button>
                <button
                  type="button"
                  onClick={next}
                  className="duck-btn-ghost h-9 text-[12px] px-4"
                >
                  {t('settings.onbPetLater')}
                </button>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="animate-fade-up">
              <div className="flex items-center gap-2 mb-2">
                <ShieldCheck size={20} className="text-[color:var(--color-duck-700)]" />
                <h2 className="text-[20px] font-semibold text-[color:var(--color-ink-900)]">
                  {t('onboardingExtra.securityStep')}
                </h2>
              </div>
              <p className="text-[12px] text-[color:var(--color-ink-500)] mb-4 leading-[1.7]">
                {t('onboardingExtra.securityOps')}
                <br />
                <span className="text-[color:var(--color-ink-300)]">
                  {t('onboardingExtra.securityOptional')}
                </span>
              </p>

              <div className="space-y-2.5 mb-3">
                <input
                  type="password"
                  className="duck-input"
                  placeholder={t('onboardingExtra.securityPlaceholder')}
                  value={secPwd}
                  onChange={(e) => {
                    setSecPwd(e.target.value);
                    setSecErr(null);
                  }}
                />
                <input
                  type="password"
                  className="duck-input"
                  placeholder={t('onboardingExtra.securityConfirm')}
                  value={secPwdConfirm}
                  onChange={(e) => {
                    setSecPwdConfirm(e.target.value);
                    setSecErr(null);
                  }}
                />
                {secErr && (
                  <div className="flex items-center gap-1.5 text-[11px] text-[color:var(--color-danger)]">
                    <AlertCircle size={11} />
                    <span>{secErr}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSecErr(null);
                    if (secPwd.length < 4) {
                      setSecErr(t('onboardingExtra.errMinLength'));
                      return;
                    }
                    if (secPwd !== secPwdConfirm) {
                      setSecErr(t('onboardingExtra.errMismatch'));
                      return;
                    }
                    setShowSecConfirm(true);
                  }}
                  disabled={secBusy || !secPwd.trim()}
                  className="duck-btn-primary h-9 text-[12px] px-4 disabled:opacity-50"
                >
                  <Lock size={12} />
                  {t('onboardingExtra.setPassword')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    // 跳过：直接 finish，不写 hash
                    onFinish({ ...draft, onboardingDone: true, legalAcceptedVersion: '2026-04-15' });
                  }}
                  className="duck-btn-ghost h-9 text-[12px] px-4"
                >
                  {t('onboardingExtra.skipStep')}
                </button>
              </div>

              <div className="mt-4 rounded-[10px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] px-3 py-2 text-[11px] text-[color:var(--color-ink-300)] leading-[1.6]">
                {t('onboardingExtra.securityNote')}
              </div>
            </div>
          )}
        </div>

        {/* 二次确认对话框 */}
        {showSecConfirm && (
          <SecurityConfirmDialog
            passwordLength={secPwd.length}
            onConfirm={async () => {
              setShowSecConfirm(false);
              setSecBusy(true);
              try {
                const { hash, salt } = await createPasswordHash(secPwd);
                onFinish({
                  ...draft,
                  securityPasswordHash: hash,
                  securityPasswordSalt: salt,
                  onboardingDone: true,
                  legalAcceptedVersion: '2026-04-15',
                });
              } catch (err) {
                setSecErr(err instanceof Error ? err.message : t('settings.errSetFailed'));
                setSecBusy(false);
              }
            }}
            onCancel={() => setShowSecConfirm(false)}
          />
        )}

        {/* 底部按钮 */}
        <div className="shrink-0 flex items-center justify-between px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={back}
            disabled={step === 0}
            className={`duck-btn-ghost ${step === 0 ? 'invisible' : ''}`}
          >
            <ArrowLeft size={14} />
            {t('onboardingExtra.prevStep')}
          </button>
          {step !== 3 && step !== 4 ? (
            <button
              type="button"
              onClick={next}
              disabled={!canNext}
              className="duck-btn-primary disabled:opacity-50"
            >
              {t('onboardingExtra.nextStep')}
              <ArrowRight size={14} />
            </button>
          ) : (
            <span className="text-[11px] text-[color:var(--color-ink-300)] flex items-center gap-1.5">
              <Rocket size={11} />
              {t('onboardingExtra.pickOne')}
            </span>
          )}
        </div>
      </div>
      <LegalDialog doc={showLegal} onClose={() => setShowLegal(null)} />
    </div>
  );
}
