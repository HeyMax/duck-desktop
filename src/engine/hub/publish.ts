/**
 * 达巴扎发布流程编排。
 * 步骤：本地校验 → smoke test → 确保公钥已上传 → 签名 → POST /roles/submit → 返回审核状态。
 *
 * 调用方（UI 层）应负责：
 *   - LLM config 提取（从 settings）
 *   - 错误提示展示（validator/smoke-test 的 errors 数组直接弹给用户）
 *   - 成功后的导航（跳 /dabazaar/#/role/:slug 或展示 pending 状态）
 */

import type { Scene, LLMConfig } from '../types';
import { validateForPublish, type ValidationResult } from './validator';
import { runSmokeTest, type SmokeResult } from './smoke-test';
import { ensureAuthorKey, signSceneJson, uploadAuthorPubkey } from './signature';
import { safeFetch } from '../safe-fetch';
import { getAuthToken } from '../auth';

const HUB_API = 'https://dairadar.cn/dabazaar/api/v1';

export interface PublishServerResult {
  ok: true;
  id: string;
  slug: string;
  status: 'pending' | 'approved' | 'rejected';
  eta_seconds: number;
  warnings?: string[];
}

export interface PublishFailure {
  ok: false;
  stage: 'auth' | 'validation' | 'smoke-test' | 'keys' | 'upload' | 'server';
  errors: string[];
  /** 服务端或 smoke test 的原始结果，UI 需要详细视图时可展开 */
  details?: ValidationResult | SmokeResult | { status?: number; body?: unknown };
}

export type PublishOutcome = PublishServerResult | PublishFailure;

export const STAGE_LABELS: Record<PublishFailure['stage'], string> = {
  auth: '登录',
  validation: '本地校验',
  'smoke-test': 'Smoke test',
  keys: '作者密钥',
  upload: '网络上传',
  server: '服务端',
};

/** 跳 smoke test 选项 —— 作者在 UI 上可以勾"我相信我自己"。服务端无论如何都会审。 */
export interface PublishOptions {
  skipSmokeTest?: boolean;
}

/**
 * 一键发布。调用方在 UI 层 try/catch，这里内部把各阶段错误都包成 PublishFailure。
 * 真抛异常的情况只有：网络完全不通 / 本地存储写失败 / 其他非预期错。
 */
export async function publishSceneToHub(
  scene: Scene,
  llmConfig: LLMConfig,
  options: PublishOptions = {},
): Promise<PublishOutcome> {
  const token = getAuthToken();
  if (!token) {
    return { ok: false, stage: 'auth', errors: ['请先登录达客账号'] };
  }

  const validation = validateForPublish(scene);
  if (!validation.ok) {
    return { ok: false, stage: 'validation', errors: validation.errors, details: validation };
  }
  const sceneJson = JSON.stringify(scene);

  if (!options.skipSmokeTest) {
    if (!llmConfig.apiKey) {
      return {
        ok: false,
        stage: 'smoke-test',
        errors: ['Smoke test 需要有效的 LLM key；请先在设置里配好，或勾"跳过本地试跑"'],
      };
    }
    const smoke = await runSmokeTest(scene, llmConfig);
    if (!smoke.ok) {
      const errs = [
        ...smoke.errors,
        ...smoke.cases.filter(c => !c.ok).flatMap(c => c.reasons.map(r => `${c.name}: ${r}`)),
      ];
      return { ok: false, stage: 'smoke-test', errors: errs, details: smoke };
    }
  }

  try {
    await ensureAuthorKey();
    await uploadAuthorPubkey();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, stage: 'keys', errors: [`作者密钥准备失败：${msg}`] };
  }

  let signature: string;
  try {
    signature = await signSceneJson(sceneJson);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, stage: 'keys', errors: [`签名失败：${msg}`] };
  }

  try {
    const doFetch = await safeFetch();
    const res = await doFetch(`${HUB_API}/roles/submit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ scene_json: sceneJson, signature, algorithm: 'ed25519' }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const details = Array.isArray(data?.details) ? data.details : [];
      return {
        ok: false,
        stage: 'server',
        errors: [data?.error || `服务端 ${res.status}`, ...details],
        details: { status: res.status, body: data },
      };
    }
    return {
      ok: true,
      id: data.id,
      slug: data.slug,
      status: data.status,
      eta_seconds: data.eta_seconds ?? 20,
      warnings: Array.isArray(data.warnings) ? data.warnings : undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, stage: 'upload', errors: [`网络或上传失败：${msg}`] };
  }
}
