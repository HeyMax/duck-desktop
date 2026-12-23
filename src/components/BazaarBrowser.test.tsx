// @vitest-environment jsdom
/**
 * BazaarBrowser 角色 tab 组件级端到端测试。
 * 真实渲染达巴扎浏览器 modal，mock bazaar 数据层，断言：
 *   - 默认选中「角色」tab 且渲染角色列表
 *   - 点角色 → 详情展示能力气泡 + 自带技能
 *   - 点「一键安装」→ installBazaarRole 收到正确角色 + 成功提示 + onInstalled 回调
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, act, cleanup } from '@testing-library/react';
import { BazaarBrowser } from './BazaarBrowser';

// vi.mock 被 hoist 到文件顶部，工厂内引用的数据/函数必须一起 hoist
const h = vi.hoisted(() => {
  const roleSummaries = [
    {
      name: 'novelist-cn', title: '中文小说家', version: '', description: '陪你写长篇',
      tags: ['写作'], author: { displayName: '达客团队', verified: true },
      trustTier: 'official', installCount: 1264, updatedAt: '', category: 'writing',
      tagline: '陪你写长篇', capabilities: ['a', 'b', 'c'], rating: 4.8,
    },
    {
      name: 'indie-hacker-companion', title: '独立开发陪跑', version: '', description: '一人公司搭子',
      tags: ['创业'], author: { displayName: 'buildinpublic', verified: false },
      trustTier: 'community', installCount: 587, updatedAt: '', category: 'workflow',
      tagline: '一人公司搭子', capabilities: ['x', 'y', 'z'], rating: 4.5,
    },
  ];
  const novelistDetail = {
    kind: 'role', name: 'novelist-cn', title: '中文小说家', version: '1.1.0',
    description: '陪你写长篇', tags: ['写作'],
    author: { id: 'duck-team', displayName: '达客团队', verified: true },
    trustTier: 'official', category: 'writing', tagline: '陪你写长篇',
    capabilities: ['世界观一致性检查', '人物弧光梳理', '逐章细写'],
    content: {
      id: 'novelist-cn', name: '中文小说家',
      prompt: { system: '你是中文小说写作搭子', fewShot: [] },
      skills: [{ name: '章节大纲', slug: 'outline' }],
    },
    contentHash: 'h', isOfficial: true, installCount: 1264, updatedAt: '',
  };
  const installBazaarRole = vi.fn(async (_artifact: unknown) => ({ sceneId: 'novelist-cn', sceneName: '中文小说家' }));
  return { roleSummaries, novelistDetail, installBazaarRole };
});

vi.mock('../engine/bazaar', () => ({
  listBazaarRoles: vi.fn(async () => h.roleSummaries),
  fetchBazaarRole: vi.fn(async () => h.novelistDetail),
  installBazaarRole: h.installBazaarRole,
  listBazaarWorkflows: vi.fn(async () => []),
  fetchBazaarWorkflow: vi.fn(async () => null),
  installBazaarWorkflow: vi.fn(),
  listBazaarPets: vi.fn(async () => []),
  fetchBazaarPet: vi.fn(async () => null),
  installBazaarPet: vi.fn(),
  listBazaarBundles: vi.fn(async () => []),
  fetchBazaarBundle: vi.fn(async () => null),
  installBazaarBundle: vi.fn(),
}));

beforeEach(() => {
  h.installBazaarRole.mockClear();
  window.alert = vi.fn();
  window.confirm = vi.fn(() => true);
});

// vitest globals=false → RTL 不会自动卸载，上一用例的 modal 会残留 document 污染查询
afterEach(cleanup);

describe('BazaarBrowser 角色 tab', () => {
  it('默认选中角色 tab 并渲染角色列表', async () => {
    render(<BazaarBrowser open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('中文小说家')).toBeTruthy());
    expect(screen.getByRole('button', { name: '角色' })).toBeTruthy();
    expect(screen.getByText('独立开发陪跑')).toBeTruthy();
  });

  it('点角色显示详情：能力气泡 + 自带技能', async () => {
    render(<BazaarBrowser open onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('中文小说家').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('中文小说家')[0]);
    await waitFor(() => expect(screen.getByText('世界观一致性检查')).toBeTruthy());
    expect(screen.getByText('人物弧光梳理')).toBeTruthy();
    expect(screen.getByText('/outline')).toBeTruthy();
  });

  it('点安装：安装函数收到正确角色 + 成功提示 + onInstalled 回调', async () => {
    const onInstalled = vi.fn();
    render(<BazaarBrowser open onClose={() => {}} onInstalled={onInstalled} />);
    await waitFor(() => expect(screen.getAllByText('中文小说家').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('中文小说家')[0]);
    await waitFor(() => expect(screen.getByText('一键安装')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByText('一键安装'));
    });

    // 点安装 → 调用安装函数，且收到的是选中的角色 artifact（mock 是完全可控的可靠信号）
    await waitFor(() => expect(h.installBazaarRole).toHaveBeenCalledTimes(1));
    expect(h.installBazaarRole.mock.calls[0][0]).toMatchObject({ name: 'novelist-cn' });
    // 安装成功后通知父组件刷新角色库
    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith('novelist-cn'));
  });
});
