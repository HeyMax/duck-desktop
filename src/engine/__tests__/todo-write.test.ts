/**
 * v0.4 G：applyTodoWrite 纯函数单测。
 *
 * 覆盖语义：
 * - 空 existing + 完整 inputs → 全新建
 * - 带 id 匹配 existing → 更新 + preserve createdAt
 * - 带 id 不匹配 existing → 新建（用提供 id）
 * - 不带 id → 新建（auto uuid）
 * - existing 中 id 不在 inputs → 删除
 * - subject 空 / 缺失 / 非 string → 跳过
 * - status 非法值 → 默认 pending
 * - description 空字符串 trim 后 fallback prev
 * - removed 计数正确
 */
import { describe, it, expect } from 'vitest';
import { applyTodoWrite, reconcileFinishedTodos, type Todo } from '../todos';

const NOW = '2026-05-27T12:00:00.000Z';
const PAST = '2026-05-25T10:00:00.000Z';

function mkTodo(id: string, subject: string, status: 'pending' | 'in_progress' | 'completed' = 'pending'): Todo {
  return {
    id,
    subject,
    status,
    createdAt: PAST,
    updatedAt: PAST,
  };
}

describe('v0.4 G applyTodoWrite', () => {
  it('空 existing + 完整 inputs → 全新建', () => {
    const r = applyTodoWrite(
      [],
      [
        { subject: '步骤 1：调研' },
        { subject: '步骤 2：实现', status: 'in_progress' },
        { subject: '步骤 3：测试' },
      ],
      NOW,
    );
    expect(r.created).toBe(3);
    expect(r.updated).toBe(0);
    expect(r.removed).toBe(0);
    expect(r.next.length).toBe(3);
    expect(r.next[0].subject).toBe('步骤 1：调研');
    expect(r.next[0].status).toBe('pending');
    expect(r.next[1].status).toBe('in_progress');
    expect(r.next[0].createdAt).toBe(NOW);
    expect(r.next[0].updatedAt).toBe(NOW);
    // 每条 id 都生成了
    for (const t of r.next) {
      expect(typeof t.id).toBe('string');
      expect(t.id.length).toBeGreaterThan(0);
    }
  });

  it('带 id 匹配 existing → 更新 + preserve createdAt 但刷 updatedAt', () => {
    const existing = [mkTodo('a', '原标题', 'pending')];
    const r = applyTodoWrite(
      existing,
      [{ id: 'a', subject: '新标题', status: 'completed' }],
      NOW,
    );
    expect(r.created).toBe(0);
    expect(r.updated).toBe(1);
    expect(r.removed).toBe(0);
    expect(r.next[0]).toEqual({
      id: 'a',
      subject: '新标题',
      description: undefined,
      status: 'completed',
      createdAt: PAST, // 保留
      updatedAt: NOW,  // 刷新
    });
  });

  it('带 id 不匹配 existing → 新建（保留提供的 id）', () => {
    const r = applyTodoWrite([], [{ id: 'custom-id', subject: 'X' }], NOW);
    expect(r.created).toBe(1);
    expect(r.next[0].id).toBe('custom-id');
    expect(r.next[0].createdAt).toBe(NOW);
  });

  it('不带 id → auto uuid', () => {
    const r = applyTodoWrite([], [{ subject: 'X' }], NOW);
    expect(r.next[0].id).toMatch(/[0-9a-f-]{36}/);
  });

  it('existing 中 id 不在 inputs → 删除（核心原子语义）', () => {
    const existing = [
      mkTodo('a', 'A'),
      mkTodo('b', 'B'),
      mkTodo('c', 'C'),
    ];
    const r = applyTodoWrite(
      existing,
      [{ id: 'a', subject: 'A' }], // 只保留 a，b 和 c 删除
      NOW,
    );
    expect(r.updated).toBe(1);
    expect(r.removed).toBe(2);
    expect(r.next.length).toBe(1);
    expect(r.next[0].id).toBe('a');
  });

  it('subject 空 / 缺失 / 非 string → 跳过', () => {
    const r = applyTodoWrite(
      [],
      [
        { subject: '' },
        { subject: '   ' }, // 全空白
        { subject: undefined as unknown as string },
        { subject: 123 as unknown as string }, // 非 string
        { subject: '有效条目' },
      ],
      NOW,
    );
    expect(r.created).toBe(1);
    expect(r.next.length).toBe(1);
    expect(r.next[0].subject).toBe('有效条目');
  });

  it('status 非法值 → 默认 pending', () => {
    const r = applyTodoWrite(
      [],
      [{ subject: 'X', status: 'weird' as 'pending' }],
      NOW,
    );
    expect(r.next[0].status).toBe('pending');
  });

  it('description trim 后为空 → 更新时保留 prev.description', () => {
    const existing = [{ ...mkTodo('a', 'X'), description: '原 description' }];
    const r = applyTodoWrite(
      existing,
      [{ id: 'a', subject: 'X', description: '   ' }], // trim 后空
      NOW,
    );
    expect(r.next[0].description).toBe('原 description');
  });

  it('description 非空 → 覆盖 prev', () => {
    const existing = [{ ...mkTodo('a', 'X'), description: '原' }];
    const r = applyTodoWrite(
      existing,
      [{ id: 'a', subject: 'X', description: '新' }],
      NOW,
    );
    expect(r.next[0].description).toBe('新');
  });

  it('混合：更新 + 新建 + 删除', () => {
    const existing = [
      mkTodo('a', 'A'),
      mkTodo('b', 'B'),
      mkTodo('c', 'C'),
    ];
    const r = applyTodoWrite(
      existing,
      [
        { id: 'a', subject: 'A 改', status: 'completed' },
        { id: 'b', subject: 'B' }, // 标题没变但仍走更新（updatedAt 刷新）
        { subject: 'D 新增' },
        // c 不在 → 删除
      ],
      NOW,
    );
    expect(r.updated).toBe(2);
    expect(r.created).toBe(1);
    expect(r.removed).toBe(1);
    expect(r.next.length).toBe(3);
    const subjects = r.next.map((t) => t.subject).sort();
    expect(subjects).toEqual(['A 改', 'B', 'D 新增']);
  });

  it('全空 inputs → 清空所有 todo', () => {
    const existing = [mkTodo('a', 'A'), mkTodo('b', 'B')];
    const r = applyTodoWrite(existing, [], NOW);
    expect(r.next).toEqual([]);
    expect(r.created).toBe(0);
    expect(r.updated).toBe(0);
    expect(r.removed).toBe(2);
  });

  it('inputs 不是 object → 跳过该条', () => {
    const r = applyTodoWrite(
      [],
      [
        null as unknown as { subject: string },
        undefined as unknown as { subject: string },
        'string' as unknown as { subject: string },
        { subject: 'valid' },
      ],
      NOW,
    );
    expect(r.next.length).toBe(1);
    expect(r.next[0].subject).toBe('valid');
  });
});

describe('Bug A reconcileFinishedTodos（收尾兜底）', () => {
  it('in_progress → completed，刷新 updatedAt，promoted 计数正确', () => {
    const existing = [
      mkTodo('a', '第一步', 'completed'),
      mkTodo('b', '第二步', 'in_progress'),
      mkTodo('c', '第三步', 'in_progress'),
    ];
    const r = reconcileFinishedTodos(existing, NOW);
    expect(r.promoted).toBe(2);
    expect(r.next.find((t) => t.id === 'b')?.status).toBe('completed');
    expect(r.next.find((t) => t.id === 'c')?.status).toBe('completed');
    expect(r.next.find((t) => t.id === 'b')?.updatedAt).toBe(NOW);
    // 已 completed 的不动
    expect(r.next.find((t) => t.id === 'a')?.status).toBe('completed');
    expect(r.next.find((t) => t.id === 'a')?.updatedAt).toBe(PAST);
  });

  it('pending 绝不自动完成（可能模型真没做）', () => {
    const existing = [
      mkTodo('a', '在做', 'in_progress'),
      mkTodo('b', '还没做', 'pending'),
    ];
    const r = reconcileFinishedTodos(existing, NOW);
    expect(r.promoted).toBe(1);
    expect(r.next.find((t) => t.id === 'a')?.status).toBe('completed');
    expect(r.next.find((t) => t.id === 'b')?.status).toBe('pending');
    expect(r.next.find((t) => t.id === 'b')?.updatedAt).toBe(PAST);
  });

  it('无 in_progress → promoted 0，列表不变（免落盘）', () => {
    const existing = [mkTodo('a', 'x', 'pending'), mkTodo('b', 'y', 'completed')];
    const r = reconcileFinishedTodos(existing, NOW);
    expect(r.promoted).toBe(0);
    expect(r.next).toEqual(existing);
  });

  it('空列表安全', () => {
    const r = reconcileFinishedTodos([], NOW);
    expect(r.promoted).toBe(0);
    expect(r.next).toEqual([]);
  });
});
