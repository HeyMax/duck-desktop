/**
 * Scene 兼容性测试 —— D7 Phase 0 要求项。
 *
 * 验证 loadScenes 的兜底合并能安全处理：
 *   1. v0.1.3 格式的 Scene JSON（不含 Hub 字段）
 *   2. Phase 2+ 格式的 Scene JSON（含 HubMeta 嵌套字段）
 *   3. 跨版本交叉加载（老读新 / 新读老）
 *
 * 策略：不跑完整 loadScenes（它依赖 Tauri fs），直接测 storage.ts 里的
 * mergeScene 纯函数。为此要 export 这个函数。
 *
 * 铁律 #2（接口只加可选）和 #8（loadXxx 兜底）的回归保障。
 */

import { describe, it, expect } from 'vitest';
import { mergeScene, DEFAULT_SCENE } from '../storage';
import type { Scene } from '../types';

describe('scene compat: mergeScene', () => {
  it('接受 v0.1.3 格式（无 hub 字段）', () => {
    const legacy = {
      id: 'role-legacy',
      name: '法务',
      icon: '⚖️',
      description: '帮你起草合同',
      createdAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-15T12:00:00.000Z',
      prompt: {
        system: 'You are a lawyer.',
        fewShot: [{ input: 'Help me', output: 'Sure' }],
      },
      output: {
        format: 'markdown' as const,
        exportFormats: ['clipboard', 'word'] as Array<'clipboard' | 'word' | 'pdf'>,
      },
      memory: { toneOfVoice: 'formal' },
      model: 'deepseek-chat',
    };

    const result = mergeScene(legacy);

    expect(result.id).toBe('role-legacy');
    expect(result.name).toBe('法务');
    expect(result.prompt.system).toBe('You are a lawyer.');
    expect(result.prompt.fewShot).toHaveLength(1);
    expect(result.memory.toneOfVoice).toBe('formal');
    expect(result.hub).toBeUndefined();
  });

  it('接受 Phase 2 格式（带 hub 嵌套字段）', () => {
    const phase2 = {
      id: 'role-phase2',
      name: '全栈鸭',
      icon: '🦆',
      description: '代码审查搭子',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-02T00:00:00.000Z',
      prompt: { system: '你是一个 code review 伙伴', fewShot: [] },
      output: {
        format: 'markdown' as const,
        exportFormats: ['clipboard'] as Array<'clipboard' | 'word' | 'pdf'>,
      },
      memory: {},
      model: 'auto',
      hub: {
        id: 'hub-uuid-111',
        slug: 'yellow-duck-coder',
        version: '1.0.0',
        tagline: '你的第二个代码审查员，专治看着没问题但跑不起来',
        category: 'coding' as const,
        tags: ['code-review', 'react'],
        capabilities: [
          'Review 你的 PR，指出潜在 bug 和性能坑',
          '把 jQuery 老代码改写成 React Hooks',
          '用一张图解释一个你不懂的框架',
        ] as [string, string, string],
        author: { name: 'dada', email: 'dada@example.com' },
        installedAt: '2026-05-02T00:00:00.000Z',
      },
    };

    const result = mergeScene(phase2);

    expect(result.hub).toBeDefined();
    expect(result.hub?.slug).toBe('yellow-duck-coder');
    expect(result.hub?.category).toBe('coding');
    expect(result.hub?.capabilities).toHaveLength(3);
    expect(result.hub?.author.name).toBe('dada');
  });

  it('老客户端读新格式：passthrough 未知字段', () => {
    // 模拟"未来版本"多加了一个字段 hub.verified 和一个顶层字段 experimentalFlag
    // 这些字段在当前 TS 类型定义里不存在，但 JSON.parse 会带进来
    // runtime 层面 spread 必须保留它们，避免老客户端保存回去时丢失
    const future = {
      id: 'role-future',
      name: '未来角色',
      icon: '🚀',
      description: 'x',
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
      prompt: { system: '', fewShot: [] },
      output: { format: 'markdown' as const, exportFormats: ['clipboard'] as Array<'clipboard' | 'word' | 'pdf'> },
      memory: {},
      model: 'auto',
      hub: {
        id: 'hub-x',
        slug: 'future',
        version: '2.0.0',
        tagline: '未来未来未来未来未来未来未来未来未来未来',
        category: 'other' as const,
        tags: ['future'],
        capabilities: ['帮你穿越', '帮你回去', '帮你再穿越'] as [string, string, string],
        author: { name: 'time-lord' },
        installedAt: '2027-01-01T00:00:00.000Z',
        // 未来字段：
        verified: true,
      } as unknown as Scene['hub'],
      // 顶层未来字段：
      experimentalFlag: true,
    } as unknown as Partial<Scene>;

    const result = mergeScene(future) as unknown as Record<string, unknown>;

    // 未知顶层字段保留（passthrough）
    expect(result.experimentalFlag).toBe(true);
    // 未知 hub 字段保留（spread 的天然行为）
    const hub = result.hub as unknown as Record<string, unknown>;
    expect(hub?.verified).toBe(true);
    // 已知字段正常
    expect(hub?.slug).toBe('future');
  });

  it('缺字段时用 DEFAULT_SCENE 兜底', () => {
    // 模拟一个损坏或很老的 Scene，缺 output 和 memory
    const broken = {
      id: 'role-broken',
      name: 'Broken',
      icon: '?',
      description: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      prompt: { system: 'hi', fewShot: [] },
      model: 'auto',
      // output / memory 缺失
    };

    const result = mergeScene(broken as Partial<Scene>);

    expect(result.output.format).toBe(DEFAULT_SCENE.output.format);
    expect(result.output.exportFormats).toEqual(DEFAULT_SCENE.output.exportFormats);
    expect(result.memory).toEqual({});
  });

  it('prompt 嵌套字段深合并：只有 system 时 fewShot 兜底为 []', () => {
    const partialPrompt = {
      id: 'role-partial',
      name: 'Partial',
      icon: '?',
      description: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      prompt: { system: 'only system' },
      output: { format: 'markdown' as const, exportFormats: ['clipboard'] as Array<'clipboard' | 'word' | 'pdf'> },
      memory: {},
      model: 'auto',
    } as unknown as Partial<Scene>;

    const result = mergeScene(partialPrompt);

    expect(result.prompt.system).toBe('only system');
    expect(result.prompt.fewShot).toEqual([]);
  });
});
