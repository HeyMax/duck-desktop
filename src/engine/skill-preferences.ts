/**
 * v0.3.0 task #25：Skill 渐进解锁机制。
 *
 * 用户每次成功用某 skill → runCount++；连续 3 次未取消 → 自动升 mode 'silent'
 *   （C 模式静默执行）。任何一次取消 → cancelCount++ + mode 立即回滚 'confirm'
 *   （回到 B 模式弹卡片）。
 *
 * 信任档位**只能降不能瞬升**，对应"用户教 AI 哪些场景该 silent" 的累积信号。
 *
 * 存储：`.duck/skill-preferences/<employeeId>.json`（IO 在 storage.ts）。
 * 调用方：runtime.invoke_skill 特判 + confirmSkillInvocation / cancelSkillInvocation /
 *   rejectSkillInvocation。
 *
 * 注意：sideEffects='high' 的 skill **永远走 confirm**，不受偏好影响（task #21 已 gate）；
 * sideEffects='none' 的 skill **永远直接执行**（无副作用无需偏好）；
 * 偏好只对 sideEffects='low' 的 skill 起作用 — 这是用户最可能"教"的灰色地带。
 */
import { loadSkillPreferencesRaw, saveSkillPreferencesRaw } from './storage';

export interface SkillPreference {
  /** 成功执行次数 */
  runCount: number;
  /** 用户取消次数（C 模式角标取消 / B 模式跳过都算） */
  cancelCount: number;
  /** 最近一次成功执行时间 (epoch ms)；用于将来的"长时间未用→重新 confirm"扩展 */
  lastRunAt: number;
  /** 当前 mode（由 deriveMode 算出，存 JSON 方便外部读） */
  mode: 'confirm' | 'silent';
}

export type SkillPreferences = Record<string, SkillPreference>;

export const DEFAULT_PREFERENCE: SkillPreference = {
  runCount: 0,
  cancelCount: 0,
  lastRunAt: 0,
  mode: 'confirm',
};

/** 连续多少次成功（且 0 cancel）自动升 silent */
export const RUN_COUNT_FOR_AUTO_SILENT = 3;

/**
 * 根据 runCount / cancelCount 算当前 mode。
 *
 * 规则：
 *   - cancelCount > 0  → 永远 'confirm'（被拒过一次就回退，体现"信任只降不升"）
 *   - runCount ≥ 3 + 0 cancel → 'silent'
 *   - 其他 → 'confirm'
 */
export function deriveMode(pref: SkillPreference): 'confirm' | 'silent' {
  if (pref.cancelCount > 0) return 'confirm';
  if (pref.runCount >= RUN_COUNT_FOR_AUTO_SILENT) return 'silent';
  return 'confirm';
}

export async function loadSkillPreferences(employeeId: string): Promise<SkillPreferences> {
  try {
    const raw = await loadSkillPreferencesRaw(employeeId);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return parsed as SkillPreferences;
  } catch {
    return {};
  }
}

export async function saveSkillPreferences(
  employeeId: string,
  prefs: SkillPreferences,
): Promise<void> {
  await saveSkillPreferencesRaw(employeeId, JSON.stringify(prefs, null, 2));
}

/**
 * 记录一次成功执行：runCount++ / lastRunAt 更新 / mode 重算。
 * 返回更新后的 preference。
 */
export async function recordSkillRun(
  employeeId: string,
  slug: string,
): Promise<SkillPreference> {
  const prefs = await loadSkillPreferences(employeeId);
  const cur: SkillPreference = prefs[slug] ? { ...prefs[slug] } : { ...DEFAULT_PREFERENCE };
  cur.runCount += 1;
  cur.lastRunAt = Date.now();
  cur.mode = deriveMode(cur);
  prefs[slug] = cur;
  await saveSkillPreferences(employeeId, prefs);
  return cur;
}

/**
 * 记录一次取消：cancelCount++ / mode 立即回滚 confirm。
 * 返回更新后的 preference。
 */
export async function recordSkillRejection(
  employeeId: string,
  slug: string,
): Promise<SkillPreference> {
  const prefs = await loadSkillPreferences(employeeId);
  const cur: SkillPreference = prefs[slug] ? { ...prefs[slug] } : { ...DEFAULT_PREFERENCE };
  cur.cancelCount += 1;
  cur.mode = 'confirm'; // 立即降回
  prefs[slug] = cur;
  await saveSkillPreferences(employeeId, prefs);
  return cur;
}

/** 查询某 skill 当前 mode；没记录返回默认 'confirm' */
export async function getSkillMode(
  employeeId: string,
  slug: string,
): Promise<'confirm' | 'silent'> {
  const prefs = await loadSkillPreferences(employeeId);
  const cur = prefs[slug];
  if (!cur) return 'confirm';
  return cur.mode;
}
