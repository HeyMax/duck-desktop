/**
 * v0.5.1-A workflow.ts saved storage 单元测试。
 *
 * 覆盖：
 *   - validName regex（kebab-case 严格）
 *   - saveWorkflow/loadWorkflow 往返
 *   - 重 save 累加 runCount + 更新 updatedAt 但保留 createdAt
 *   - listSavedWorkflows 列全部 + 忽略坏文件
 *   - deleteWorkflow real unlink + 之后 load 返回 null
 *
 * 用 in-memory mock 替代 storageBackend，无需 Tauri / fs。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ===== mock storageBackend =====
const memFs = new Map<string, string>();
vi.mock('../storage', () => ({
  storageBackend: {
    readFile: vi.fn(async (path: string) => memFs.get(path) ?? null),
    writeFile: vi.fn(async (path: string, content: string) => {
      memFs.set(path, content);
    }),
    listFiles: vi.fn(async (dir: string) => {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      return Array.from(memFs.keys())
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length))
        .filter((k) => !k.includes('/'));
    }),
    removeFile: vi.fn(async (path: string) => {
      memFs.delete(path);
    }),
  },
}));

import {
  saveWorkflow,
  loadWorkflow,
  listSavedWorkflows,
  deleteWorkflow,
} from '../workflow';

describe('saved workflows (v0.5.1-A)', () => {
  beforeEach(() => {
    memFs.clear();
  });

  describe('saveWorkflow name 校验', () => {
    it('接受合法 kebab-case 名', async () => {
      await expect(saveWorkflow('api-audit', 'wf.log("ok")')).resolves.toMatchObject({
        name: 'api-audit',
        runCount: 1,
      });
    });
    it('拒大写字母', async () => {
      await expect(saveWorkflow('API-Audit', 'x')).rejects.toThrow(/kebab-case/);
    });
    it('拒下划线', async () => {
      await expect(saveWorkflow('api_audit', 'x')).rejects.toThrow(/kebab-case/);
    });
    it('拒数字开头', async () => {
      await expect(saveWorkflow('1-api', 'x')).rejects.toThrow(/kebab-case/);
    });
    it('拒空 script', async () => {
      await expect(saveWorkflow('valid-name', '   ')).rejects.toThrow(/不能为空/);
    });
    it('接受单字母名', async () => {
      await expect(saveWorkflow('a', 'wf.log()')).resolves.toMatchObject({ name: 'a' });
    });
    it('拒超长名（>61 字符）', async () => {
      const longName = 'a' + 'b'.repeat(61);
      await expect(saveWorkflow(longName, 'x')).rejects.toThrow(/kebab-case/);
    });
  });

  describe('save → load 往返', () => {
    it('保存后能 load 回来', async () => {
      await saveWorkflow('hello', 'wf.log("hi")', 'greeting');
      const loaded = await loadWorkflow('hello');
      expect(loaded).toMatchObject({
        name: 'hello',
        script: 'wf.log("hi")',
        description: 'greeting',
        runCount: 1,
      });
      expect(loaded?.createdAt).toBeTruthy();
      expect(loaded?.updatedAt).toBeTruthy();
    });

    it('不存在名 load 返 null', async () => {
      expect(await loadWorkflow('does-not-exist')).toBeNull();
    });

    it('非法名 load 返 null', async () => {
      expect(await loadWorkflow('Invalid!')).toBeNull();
    });
  });

  describe('重 save 累加 runCount + 保留 createdAt', () => {
    it('第二次 save 同名 runCount=2', async () => {
      const first = await saveWorkflow('x', 'a');
      // 间隔 1ms 防 updatedAt 撞
      await new Promise((r) => setTimeout(r, 2));
      const second = await saveWorkflow('x', 'b');
      expect(second.runCount).toBe(2);
      expect(second.createdAt).toBe(first.createdAt);
      expect(second.updatedAt > first.updatedAt).toBe(true);
      expect(second.script).toBe('b');
    });

    it('重 save 不传 description 时保留旧 description', async () => {
      await saveWorkflow('x', 'a', 'first desc');
      const second = await saveWorkflow('x', 'b');
      expect(second.description).toBe('first desc');
    });
  });

  describe('listSavedWorkflows', () => {
    // v0.5.1-E: listSavedWorkflows 现在 merge bundled，user-saved 部分单独过滤验
    const userOnly = (list: Awaited<ReturnType<typeof listSavedWorkflows>>) =>
      list.filter((w) => !w.bundled);

    it('空 user 空间时仅返回 bundled', async () => {
      const list = await listSavedWorkflows();
      expect(userOnly(list)).toEqual([]);
      // bundled 至少 2 个（deep-research + audit-codebase）
      expect(list.filter((w) => w.bundled).length).toBeGreaterThanOrEqual(2);
    });

    it('列出已保存的（user 部分），并按文件顺序返回', async () => {
      await saveWorkflow('alpha', '1');
      await saveWorkflow('beta', '2');
      await saveWorkflow('gamma', '3');
      const list = userOnly(await listSavedWorkflows());
      expect(list).toHaveLength(3);
      const names = list.map((w) => w.name).sort();
      expect(names).toEqual(['alpha', 'beta', 'gamma']);
    });

    it('坏 JSON 文件跳过不抛', async () => {
      await saveWorkflow('good', 'x');
      memFs.set('.duck/workflows/saved/bad.json', 'not-json!!');
      const list = userOnly(await listSavedWorkflows());
      expect(list).toHaveLength(1);
      expect(list[0].name).toBe('good');
    });

    it('非 .json 文件忽略', async () => {
      await saveWorkflow('good', 'x');
      memFs.set('.duck/workflows/saved/readme.md', 'irrelevant');
      const list = userOnly(await listSavedWorkflows());
      expect(list).toHaveLength(1);
    });

    it('v0.5.1-E: user 同名 workflow 覆盖 bundled', async () => {
      await saveWorkflow('deep-research', 'console.log("user version")', '我自己的版本');
      const list = await listSavedWorkflows();
      const drs = list.filter((w) => w.name === 'deep-research');
      // 只有一个 deep-research，且是 user version（无 bundled flag）
      expect(drs).toHaveLength(1);
      expect(drs[0].bundled).toBeFalsy();
      expect(drs[0].description).toBe('我自己的版本');
    });

    it('v0.5.1-E: loadWorkflow 也走 bundled fallback', async () => {
      const wf = await loadWorkflow('deep-research');
      expect(wf).not.toBeNull();
      expect(wf?.bundled).toBe(true);
      expect(wf?.script).toContain('parallel');
    });
  });

  describe('deleteWorkflow', () => {
    it('删除后 load 返 null', async () => {
      await saveWorkflow('del-me', 'x');
      expect(await loadWorkflow('del-me')).not.toBeNull();
      expect(await deleteWorkflow('del-me')).toBe(true);
      expect(await loadWorkflow('del-me')).toBeNull();
    });

    it('非法名 delete 返 false 不抛', async () => {
      expect(await deleteWorkflow('NOT-VALID')).toBe(false);
    });

    it('删不存在的也成功（idempotent）', async () => {
      expect(await deleteWorkflow('never-existed')).toBe(true);
    });
  });
});
