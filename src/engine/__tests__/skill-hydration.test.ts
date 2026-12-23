/**
 * v0.3.0 Skill schema 升级的 hydration 单测。
 *
 * 验证 mergeSkill / mergeScene 对老 v0.2.x JSON 的兜底行为，
 * 确保升级到 v0.3.0 时：
 *   - 老 skill 缺 whenToUse / disableModelInvocation / userInvocable / sideEffects
 *     字段时，按 DEFAULT_SKILL 兜底，行为 100% 等同 v0.2.x（不自调 + 默认 confirm）
 *   - 已有字段不被覆盖
 *   - skills 数组在 Scene 层 hydrate 时每条 Skill 都过 mergeSkill
 *
 * 这是发版铁律 #8 的硬验证 — 升级 v0.3.0 数据零损失的保障。
 */
import { describe, it, expect } from 'vitest';
import { mergeSkill, mergeScene, DEFAULT_SKILL } from '../storage';
import type { Skill, Scene } from '../types';

describe('v0.3.0 mergeSkill — Skill hydration', () => {
  it('老 v0.2.x Skill（无 v0.3 新字段）补齐默认值', () => {
    const legacy: Partial<Skill> = {
      id: 'tour',
      name: '功能导览',
      slug: 'tour',
      description: '带用户快速了解达客的核心功能',
      promptTemplate: '请带我快速了解…',
      parameters: [],
      createdAt: '2026-05-12T00:00:00.000Z',
      updatedAt: '2026-05-12T00:00:00.000Z',
    };
    const hydrated = mergeSkill(legacy);
    expect(hydrated.id).toBe('tour');
    expect(hydrated.name).toBe('功能导览');
    expect(hydrated.whenToUse).toBeUndefined(); // 默认 undefined → 模型不自调
    expect(hydrated.disableModelInvocation).toBe(false);
    expect(hydrated.userInvocable).toBe(true);
    expect(hydrated.sideEffects).toBe('low');
  });

  it('完整 v0.3 Skill 所有字段原样保留', () => {
    const full: Skill = {
      id: 'deploy',
      name: '部署',
      slug: 'deploy',
      description: '一键部署到生产',
      whenToUse: '用户说"部署"/"上线"/"发版"等指令时使用',
      promptTemplate: '执行部署流程',
      parameters: [],
      disableModelInvocation: true,
      userInvocable: true,
      sideEffects: 'high',
      createdAt: '2026-05-25T00:00:00.000Z',
      updatedAt: '2026-05-25T00:00:00.000Z',
    };
    const hydrated = mergeSkill(full);
    expect(hydrated.whenToUse).toBe('用户说"部署"/"上线"/"发版"等指令时使用');
    expect(hydrated.disableModelInvocation).toBe(true);
    expect(hydrated.userInvocable).toBe(true);
    expect(hydrated.sideEffects).toBe('high');
  });

  it('部分字段升级（只填了 whenToUse）其他字段仍走默认', () => {
    const partial: Partial<Skill> = {
      id: 's',
      name: 's',
      slug: 's',
      description: '',
      promptTemplate: '',
      parameters: [],
      whenToUse: '某场景',
      createdAt: '2026-05-25T00:00:00.000Z',
      updatedAt: '2026-05-25T00:00:00.000Z',
    };
    const hydrated = mergeSkill(partial);
    expect(hydrated.whenToUse).toBe('某场景');
    expect(hydrated.disableModelInvocation).toBe(false); // 未填 → 默认
    expect(hydrated.userInvocable).toBe(true);
    expect(hydrated.sideEffects).toBe('low');
  });

  it('disableModelInvocation 显式 false 不被默认覆盖', () => {
    const explicit: Partial<Skill> = {
      id: 's',
      name: 's',
      slug: 's',
      description: '',
      promptTemplate: '',
      parameters: [],
      disableModelInvocation: false, // 显式 false
      createdAt: '2026-05-25T00:00:00.000Z',
      updatedAt: '2026-05-25T00:00:00.000Z',
    };
    expect(mergeSkill(explicit).disableModelInvocation).toBe(false);
  });

  it('DEFAULT_SKILL 默认策略保守（不自调 + confirm）', () => {
    expect(DEFAULT_SKILL.disableModelInvocation).toBe(false);
    expect(DEFAULT_SKILL.userInvocable).toBe(true);
    expect(DEFAULT_SKILL.sideEffects).toBe('low');
    expect(DEFAULT_SKILL.whenToUse).toBeUndefined();
  });
});

describe('v0.3.0 mergeScene — Skills 数组 hydration', () => {
  it('Scene.skills 每条都过 mergeSkill 补齐', () => {
    const legacyScene: Partial<Scene> = {
      id: 'helper',
      name: '全职助手',
      icon: '🤖',
      description: '...',
      createdAt: '2026-05-12T00:00:00.000Z',
      updatedAt: '2026-05-12T00:00:00.000Z',
      prompt: { system: '...', fewShot: [] },
      memory: {},
      skills: [
        {
          id: 'a',
          name: 'A',
          slug: 'a',
          description: '',
          promptTemplate: '',
          parameters: [],
          createdAt: '',
          updatedAt: '',
        },
        {
          id: 'b',
          name: 'B',
          slug: 'b',
          description: '',
          promptTemplate: '',
          parameters: [],
          createdAt: '',
          updatedAt: '',
        },
      ],
    };
    const hydrated = mergeScene(legacyScene);
    expect(hydrated.skills).toHaveLength(2);
    // 每条都补齐 v0.3 默认字段
    for (const s of hydrated.skills!) {
      expect(s.disableModelInvocation).toBe(false);
      expect(s.userInvocable).toBe(true);
      expect(s.sideEffects).toBe('low');
    }
  });

  it('Scene 无 skills 字段时 hydrate 后仍是 undefined（不强制变 []）', () => {
    const noSkills: Partial<Scene> = {
      id: 'x',
      name: 'x',
      icon: '',
      description: '',
      createdAt: '',
      updatedAt: '',
      prompt: { system: '', fewShot: [] },
      memory: {},
    };
    expect(mergeScene(noSkills).skills).toBeUndefined();
  });
});
