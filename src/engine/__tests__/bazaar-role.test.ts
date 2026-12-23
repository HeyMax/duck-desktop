/**
 * v0.5.2-ι bazaar.ts 角色 artifact 单测
 *
 * 覆盖：
 *   - listBazaarRoles mock 路径 + normalize（slug→name / is_official→trustTier）
 *   - fetchBazaarRole mock 路径 + 不存在返 null
 *   - installBazaarRole 落成 Scene + hub.installedAt 刷新 + 官方无 warning
 *   - 社区角色 warning 字段
 *   - id 冲突保护：不覆盖用户自建/改过的同 id 角色（改存独立 id）
 *   - mergeScene 兜底：content 缺字段仍产出合法 Scene
 *
 * storage mock 策略：importActual 保留真实 mergeScene（纯函数），仅把
 * loadScenes/saveScene 换成内存版，便于断言落地结果。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Scene } from '../types';

const h = vi.hoisted(() => ({ scenes: new Map<string, Scene>() }));

vi.mock('../storage', async (importActual) => {
  const actual = await importActual<typeof import('../storage')>();
  return {
    ...actual,
    loadScenes: vi.fn(async () => Array.from(h.scenes.values())),
    saveScene: vi.fn(async (s: Scene) => {
      h.scenes.set(s.id, s);
    }),
  };
});

import {
  setBazaarMockMode,
  listBazaarRoles,
  fetchBazaarRole,
  installBazaarRole,
  checkBazaarUpdates,
  type InstalledBazaarArtifact,
} from '../bazaar';

beforeEach(() => {
  h.scenes.clear();
  setBazaarMockMode(true);
});

describe('listBazaarRoles (mock)', () => {
  it('返回 mock 角色并 normalize 成 UI shape', async () => {
    const list = await listBazaarRoles();
    expect(list.length).toBeGreaterThanOrEqual(2);
    const novelist = list.find((r) => r.name === 'novelist-cn');
    expect(novelist).toBeTruthy();
    // name = 服务端 slug；title = 中文显示名
    expect(novelist!.title).toBe('中文小说家');
    // is_official=true → trustTier 'official'
    expect(novelist!.trustTier).toBe('official');
    expect(novelist!.author.verified).toBe(true);
    // 社区角色映射
    const indie = list.find((r) => r.name === 'indie-hacker-companion');
    expect(indie!.trustTier).toBe('community');
    expect(indie!.author.verified).toBe(false);
  });
});

describe('fetchBazaarRole (mock)', () => {
  it('拉到详情含完整 Scene content + hub version', async () => {
    const art = await fetchBazaarRole('novelist-cn');
    expect(art).toBeTruthy();
    expect(art!.kind).toBe('role');
    expect(art!.version).toBe('1.1.0');
    // content 是完整 Scene（含 hub）
    const content = art!.content as { id?: string; hub?: { slug?: string } };
    expect(content.id).toBe('novelist-cn');
    expect(content.hub?.slug).toBe('novelist-cn');
  });

  it('不存在的 slug 返回 null', async () => {
    expect(await fetchBazaarRole('does-not-exist')).toBeNull();
  });
});

describe('installBazaarRole', () => {
  it('官方角色落成 Scene，hub.installedAt 被刷新，无 warning', async () => {
    const art = await fetchBazaarRole('novelist-cn');
    const before = (art!.content as { hub: { installedAt: string } }).hub.installedAt;
    const result = await installBazaarRole(art!);

    expect(result.sceneId).toBe('novelist-cn');
    expect(result.sceneName).toBe('中文小说家');
    expect(result.warning).toBeUndefined();

    const saved = h.scenes.get('novelist-cn');
    expect(saved).toBeTruthy();
    // hub 元数据在，且 installedAt 已更新为安装时刻（不等于 mock 原值）
    expect(saved!.hub?.slug).toBe('novelist-cn');
    expect(saved!.hub?.installedAt).not.toBe(before);
    // 落地 Scene 合法：prompt.system 非空
    expect(saved!.prompt.system.length).toBeGreaterThan(0);
  });

  it('社区角色带审核提示 warning', async () => {
    const art = await fetchBazaarRole('indie-hacker-companion');
    const result = await installBazaarRole(art!);
    expect(result.warning).toContain('社区');
    expect(h.scenes.get('indie-hacker-companion')).toBeTruthy();
  });

  it('不覆盖用户自建/改过的同 id 角色，改存独立 id', async () => {
    // 预置一个用户改过、且非 hub 来源的同 id 角色
    h.scenes.set('novelist-cn', {
      id: 'novelist-cn',
      name: '我改过的小说家',
      userEdited: true,
    } as unknown as Scene);

    const art = await fetchBazaarRole('novelist-cn');
    const result = await installBazaarRole(art!);

    // 市场角色改存为 -hub 后缀，用户原角色不被覆盖
    expect(result.sceneId).toBe('novelist-cn-hub');
    expect(result.warning).toContain('避免覆盖');
    expect(h.scenes.get('novelist-cn')!.name).toBe('我改过的小说家');
    expect(h.scenes.get('novelist-cn-hub')).toBeTruthy();
  });

  it('升级检测：老版本角色报 hasUpdate，新版本/未知角色不报', async () => {
    const mk = (over: Partial<InstalledBazaarArtifact>): InstalledBazaarArtifact => ({
      kind: 'role',
      localName: 'novelist-cn',
      sourceName: 'novelist-cn',
      currentVersion: '1.0.0',
      sha256: '',
      trustTier: 'community',
      installedAt: '',
      ...over,
    });
    const results = await checkBazaarUpdates([
      mk({}),                                                        // 1.0.0 < mock list 1.1.0 → 有更新
      mk({ localName: 'nov-same', currentVersion: '1.1.0' }),        // 同版 → 无
      mk({ localName: 'gone', sourceName: 'not-on-server' }),        // server 查不到 → notFound
    ]);
    expect(results[0]).toMatchObject({ kind: 'role', hasUpdate: true, latestVersion: '1.1.0' });
    expect(results[1].hasUpdate).toBe(false);
    expect(results[2]).toMatchObject({ hasUpdate: false, notFound: true });
  });

  it('content 缺字段时 mergeScene 兜底仍产出合法 Scene', async () => {
    const result = await installBazaarRole({
      kind: 'role',
      name: 'minimal-role',
      title: '极简角色',
      version: '0.1.0',
      description: '仅 id+name 的最小角色',
      tags: [],
      author: { id: 'x', displayName: 'x', verified: false },
      trustTier: 'community',
      category: 'life',
      tagline: '最小角色',
      capabilities: ['a', 'b', 'c'],
      content: { id: 'minimal-role', name: '极简角色' },
      isOfficial: false,
      updatedAt: '2026-05-01T00:00:00.000Z',
    });
    const saved = h.scenes.get(result.sceneId);
    expect(saved).toBeTruthy();
    // DEFAULT_SCENE 兜底：output/memory/model 都有值
    expect(saved!.output.format).toBe('markdown');
    expect(saved!.model).toBe('auto');
    // hub 由 artifact 补齐
    expect(saved!.hub?.slug).toBe('minimal-role');
    expect(saved!.hub?.installedAt).toBeTruthy();
  });
});
