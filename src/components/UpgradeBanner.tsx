import { Sparkles, X, ArrowRight } from 'lucide-react';
import { useT } from '../i18n';

interface UpgradeBannerProps {
  onOpenPetSettings: () => void;
  onDismiss: () => void;
}

/**
 * v0.2.0 升级 banner —— 顶部 slim 条，引导老用户去看新功能（桌宠 + 模型刷新）。
 *
 * 显示条件：settings.petUpgradeBannerDismissed !== true。
 * dismiss 后永不再现（一次性引导）。
 */
export function UpgradeBanner({ onOpenPetSettings, onDismiss }: UpgradeBannerProps) {
  const t = useT();
  return (
    <div
      className="flex items-center gap-3 px-4 h-9 bg-[color:var(--color-sidebar)] text-[12px]"
      data-upgrade-banner
    >
      <Sparkles size={13} className="text-[color:var(--color-duck-600)] shrink-0" />
      <span className="flex-1 truncate text-[color:var(--color-ink-700)]">
        {t('upgradeBanner.text')}
      </span>
      <button
        type="button"
        onClick={onOpenPetSettings}
        className="inline-flex items-center gap-1 px-1.5 h-6 rounded-md text-[11px] font-medium text-[color:var(--color-duck-700)] hover:text-[color:var(--color-duck-600)] hover:bg-[color:var(--color-line-soft)] transition-colors"
      >
        {t('upgradeBanner.cta')}
        <ArrowRight size={11} />
      </button>
      <button
        type="button"
        onClick={onDismiss}
        title={t('common.dismiss') || 'Dismiss'}
        className="p-1 rounded hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-300)]"
      >
        <X size={12} />
      </button>
    </div>
  );
}
