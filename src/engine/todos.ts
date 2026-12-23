/**
 * 任务清单（Todo）— agent 的多步规划 scratchpad
 *
 * 每个员工独立的 todo 列表，存在 .duck/todos/{employeeId}.json
 * agent 通过 todo_add / todo_update / todo_list 工具增删改查
 * Workspace 右侧 TodoPanel 实时展示
 *
 * 数据结构类似 Claude Code 的 Task 系统，但简化：
 * - id / subject / description? / status(pending|in_progress|completed) / createdAt / updatedAt
 * - 不做 blocks/blockedBy 依赖图，保持简单
 */

import { loadTodoFile, saveTodoFile } from './storage';

export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export interface Todo {
  id: string;
  subject: string;
  description?: string;
  status: TodoStatus;
  createdAt: string;
  updatedAt: string;
}

export async function loadTodos(employeeId: string, conversationId?: string): Promise<Todo[]> {
  const raw = await loadTodoFile(employeeId, conversationId);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((t): t is Todo => !!t && typeof t.id === 'string' && typeof t.subject === 'string');
  } catch {
    return [];
  }
}

export async function saveTodos(employeeId: string, todos: Todo[], conversationId?: string): Promise<void> {
  // 只保留最近 100 条防爆
  const trimmed = todos.slice(-100);
  await saveTodoFile(employeeId, JSON.stringify(trimmed, null, 2), conversationId);
}

export async function addTodo(
  employeeId: string,
  input: { subject: string; description?: string },
  conversationId?: string,
): Promise<Todo> {
  const todos = await loadTodos(employeeId, conversationId);
  const now = new Date().toISOString();
  const todo: Todo = {
    id: crypto.randomUUID(),
    subject: input.subject.trim(),
    description: input.description?.trim() || undefined,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };
  todos.push(todo);
  await saveTodos(employeeId, todos, conversationId);
  return todo;
}

export async function updateTodo(
  employeeId: string,
  id: string,
  patch: Partial<Pick<Todo, 'subject' | 'description' | 'status'>>,
  conversationId?: string,
): Promise<Todo | null> {
  const todos = await loadTodos(employeeId, conversationId);
  const idx = todos.findIndex((t) => t.id === id);
  if (idx === -1) return null;
  const next: Todo = {
    ...todos[idx],
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  todos[idx] = next;
  await saveTodos(employeeId, todos, conversationId);
  return next;
}

export async function deleteTodo(employeeId: string, id: string, conversationId?: string): Promise<boolean> {
  const todos = await loadTodos(employeeId, conversationId);
  const next = todos.filter((t) => t.id !== id);
  if (next.length === todos.length) return false;
  await saveTodos(employeeId, next, conversationId);
  return true;
}

export async function clearCompleted(employeeId: string, conversationId?: string): Promise<number> {
  const todos = await loadTodos(employeeId, conversationId);
  const next = todos.filter((t) => t.status !== 'completed');
  const removed = todos.length - next.length;
  if (removed > 0) await saveTodos(employeeId, next, conversationId);
  return removed;
}

/** 全部清空 —— 清掉该会话所有 todo（含 pending/in_progress 残留），返回清掉的条数。 */
export async function clearAllTodos(employeeId: string, conversationId?: string): Promise<number> {
  const todos = await loadTodos(employeeId, conversationId);
  if (todos.length === 0) return 0;
  await saveTodos(employeeId, [], conversationId);
  return todos.length;
}

/**
 * v0.4 G：原子替换 todo 列表的纯转换函数（pure，便于单测）。
 *
 * 语义（对标 Claude Code TodoWrite）：
 * - 输入 inputs 是完整目标 todo 列表
 * - 带 id 且匹配 existing → 更新（preserve createdAt + updatedAt 刷新）
 * - 带 id 不匹配 existing → 新建（用提供的 id）
 * - 不带 id → 新建（auto-generate uuid）
 * - existing 中 id 不在 inputs → 删除
 * - subject 空 / 缺失 → 跳过该条
 *
 * 返回 { next, created, updated, removed } 给 runtime 回报给 LLM。
 */
export interface TodoWriteInput {
  id?: string;
  subject: string;
  description?: string;
  status?: TodoStatus;
}

export interface TodoWriteResult {
  next: Todo[];
  created: number;
  updated: number;
  removed: number;
}

export function applyTodoWrite(
  existing: Todo[],
  inputs: TodoWriteInput[],
  now: string = new Date().toISOString(),
): TodoWriteResult {
  const existingById = new Map(existing.map((t) => [t.id, t]));
  const next: Todo[] = [];
  let created = 0;
  let updated = 0;
  for (const item of inputs) {
    if (!item || typeof item !== 'object') continue;
    const subject = typeof item.subject === 'string' ? item.subject.trim() : '';
    if (!subject) continue;
    const description = typeof item.description === 'string' ? item.description.trim() || undefined : undefined;
    const status: TodoStatus = item.status && ['pending', 'in_progress', 'completed'].includes(item.status)
      ? item.status
      : 'pending';
    const id = typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID();
    const prev = existingById.get(id);
    if (prev) {
      updated += 1;
      next.push({
        ...prev,
        subject,
        description: description ?? prev.description,
        status,
        updatedAt: now,
      });
    } else {
      created += 1;
      next.push({
        id,
        subject,
        description,
        status,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
  const nextIds = new Set(next.map((t) => t.id));
  const removed = existing.filter((t) => !nextIds.has(t.id)).length;
  return { next, created, updated, removed };
}

/**
 * Bug A 收尾兜底（纯函数便于单测）：一个 run/turn 正常结束时，把 in_progress 的
 * todo 视为已完成收尾。
 *
 * 语义：
 * - in_progress → completed —— in_progress 表示"正在做的最后一步"，turn 正常结束即完成。
 * - pending **不动** —— 可能是模型真没做的，绝不能瞎标完成造成"假完成"。
 * - completed 不动。
 *
 * 返回 { next, promoted }：promoted = 本次被收尾的条数（0 表示无需落盘）。
 */
export function reconcileFinishedTodos(
  todos: Todo[],
  now: string = new Date().toISOString(),
): { next: Todo[]; promoted: number } {
  let promoted = 0;
  const next = todos.map((t) => {
    if (t.status === 'in_progress') {
      promoted += 1;
      return { ...t, status: 'completed' as TodoStatus, updatedAt: now };
    }
    return t;
  });
  return { next, promoted };
}
