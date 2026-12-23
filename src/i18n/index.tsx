/**
 * 达客 i18n 系统 —— 零依赖，React Context + useT() hook
 *
 * 用法：
 *   1. App 顶层 <I18nProvider locale={settings.locale}>
 *   2. 组件里 const t = useT()
 *   3. t('chat.send') → '发送' 或 'Send'
 *   4. t('chat.placeholder', '达达') → 带参数替换 {0}
 *
 * 嵌套 key 通过 dot notation 访问：
 *   t('settings.themeTitle') → '外观主题' / 'Appearance'
 *
 * 找不到 key 时返回 key 本身（方便开发时发现遗漏）
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import zhCN from './zh-CN';
import en from './en';

export type Locale = 'zh-CN' | 'en';

const LOCALES: Record<Locale, Record<string, unknown>> = {
  'zh-CN': zhCN,
  en,
};

/**
 * 从嵌套对象里按 dot path 取值。
 * get(obj, 'settings.themeTitle') → obj.settings.themeTitle
 */
function get(obj: Record<string, unknown>, path: string): string | undefined {
  const parts = path.split('.');
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return typeof cur === 'string' ? cur : undefined;
}

export type TFunction = (key: string, ...args: Array<string | number>) => string;

function createT(locale: Locale): TFunction {
  const dict = LOCALES[locale] || LOCALES['zh-CN'];
  const fallback = LOCALES['zh-CN'];

  return (key: string, ...args: Array<string | number>): string => {
    let value = get(dict, key) ?? get(fallback, key) ?? key;
    // 参数替换：{0} {1} {2}...
    for (let i = 0; i < args.length; i++) {
      value = value.replace(`{${i}}`, String(args[i]));
    }
    return value;
  };
}

// ===== React Context =====

const I18nContext = createContext<TFunction>(createT('zh-CN'));

export function I18nProvider({
  locale,
  children,
}: {
  locale: Locale;
  children: ReactNode;
}) {
  const t = useMemo(() => createT(locale), [locale]);
  return <I18nContext.Provider value={t}>{children}</I18nContext.Provider>;
}

/**
 * 在组件里用：const t = useT(); t('chat.send')
 */
export function useT(): TFunction {
  return useContext(I18nContext);
}

/**
 * 非 React 环境直接用（比如 engine 层的 error message）
 */
export function getT(locale: Locale): TFunction {
  return createT(locale);
}
