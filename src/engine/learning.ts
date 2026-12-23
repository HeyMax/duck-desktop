/**
 * 员工自学习闭环
 *
 * 设计灵感：Claude Code 的反思/持续改进 pattern
 *
 * 流程：
 * 1. 每次员工成功回复 → taskCount++
 * 2. 每 FEEDBACK_INTERVAL（5）次任务 → 触发询问用户满意度
 * 3. 用户给 positive / negative / skip
 * 4. positive：LLM 蒸馏最近 N 次对话，总结 "做得好的做法" 追加到 memory.learned_skills
 * 5. negative：蒸馏 "要避免的坑"
 * 6. skip：静默累积，下次还问
 *
 * 存储：.duck/learning/{empId}.json，和 history/memory 同一层
 */

import type { LLMConfig, Message } from './types';
import { chat, DuckLLMError } from './llm';
import { loadMemory, saveMemory } from './storage';
import { writeSingleMemory } from './memory';

export const FEEDBACK_INTERVAL = 5;

export type FeedbackRating = 'positive' | 'negative' | 'skip';

export interface LearningState {
  /** 总任务计数（assistant 回复次数）*/
  taskCount: number;
  /** 最后一次要到反馈的 taskCount */
  lastFeedbackAt: number;
  /** 历次反馈的简短日志 */
  feedbackLog: Array<{
    at: number;
    rating: FeedbackRating;
    comment?: string;
  }>;
}

const DEFAULT_STATE: LearningState = {
  taskCount: 0,
  lastFeedbackAt: 0,
  feedbackLog: [],
};

// ========== 存储读写 ==========
// learning state 寄生在 memory 文件里，用保留 key。这样不用单独开一个目录，
// storage.ts 的 dispatcher / 迁移 / fs 路径全部复用。

const RESERVED_MEMORY_KEY = '__learning__';

export async function loadLearningState(employeeId: string): Promise<LearningState> {
  const mem = await loadMemory(employeeId);
  const raw = mem[RESERVED_MEMORY_KEY];
  if (!raw) return { ...DEFAULT_STATE };
  try {
    const parsed = JSON.parse(raw) as LearningState;
    return {
      taskCount: parsed.taskCount ?? 0,
      lastFeedbackAt: parsed.lastFeedbackAt ?? 0,
      feedbackLog: Array.isArray(parsed.feedbackLog) ? parsed.feedbackLog : [],
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export async function saveLearningState(employeeId: string, state: LearningState): Promise<void> {
  const mem = await loadMemory(employeeId);
  mem[RESERVED_MEMORY_KEY] = JSON.stringify(state);
  await saveMemory(employeeId, mem);
}

/** 读干净的 memory（不含 __learning__ 键），用在 system prompt 注入时 */
export function stripReserved(memory: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(memory)) {
    if (k.startsWith('__')) continue; // 下划线开头都是保留字段
    out[k] = v;
  }
  return out;
}

// ========== 判断逻辑 ==========

export function shouldAskFeedback(state: LearningState): boolean {
  if (state.taskCount < FEEDBACK_INTERVAL) return false;
  return state.taskCount - state.lastFeedbackAt >= FEEDBACK_INTERVAL;
}

// ========== LLM 蒸馏 ==========

const DISTILL_SYSTEM_PROMPT = `你是一个工作复盘助手。你会拿到一位 AI 员工最近几次和用户的对话，以及用户对这一段的满意度（满意 / 不满意）。

你的任务：提炼出一条**可以写进员工长期记忆**的经验教训。

## 硬规则

- 必须返回严格的 JSON，不要 markdown 包裹
- 必须包含 rule / why / how_to_apply 三段
- 内容必须是**可复用的行为规则**，不是"本次对话很好"或"用户满意"这种废话
- 如果对话里看不出任何值得沉淀的规则（比如只是寒暄），返回 \`{"nothing": true}\`

## 输出格式

\`\`\`json
{
  "rule": "一句话规则（动词开头，比如「先确认...再动手」「拒绝在没有 X 的情况下给出 Y」）",
  "why": "用户给这条规则的原因——如果是 positive 反馈就写「用户确认了这个做法有效」，negative 就写用户不满的具体点",
  "how_to_apply": "下次遇到什么样的场景该应用这条规则"
}
\`\`\`

或者如果实在没东西可沉淀：

\`\`\`json
{"nothing": true}
\`\`\`
`;

function extractJson(text: string): unknown {
  const t = text.trim();
  try { return JSON.parse(t); } catch {}
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fence) { try { return JSON.parse(fence[1]); } catch {} }
  const first = t.indexOf('{');
  const last = t.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(t.slice(first, last + 1)); } catch {}
  }
  return null;
}

/**
 * 从用户反馈的一段对话里蒸馏一条"做对 / 做错"的经验规则，直接写入
 * 员工的 memdir/feedback_*.md 文件。跟 extractMemoriesFromTurn 走同一
 * 个存储位置，跟 recall 走同一个召回链路。
 *
 * 旧版本把输出塞进扁平 KV 的 `learned_good_practice_<date>` 键里，
 * 会在 buildSystemPrompt 的 Layer 2 里单独注入，但是不经过 memdir 的
 * 相关性筛选 —— 每次对话都会看到所有历史经验，上下文污染。
 * 现在换成 memdir feedback 类 → 跟其他记忆一起走两段式召回 → 只在
 * 当前 query 相关时才注入。
 */
export async function distillFeedback(
  employeeId: string,
  llmConfig: LLMConfig,
  rating: FeedbackRating,
  recentMessages: Message[],
  userComment?: string,
): Promise<void> {
  if (rating === 'skip') return;
  if (!llmConfig.apiKey?.trim() && llmConfig.provider !== 'ollama') return;
  if (recentMessages.length === 0) return;

  const convo = recentMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-10)
    .map((m) => `[${m.role === 'user' ? '用户' : '员工'}] ${m.content.slice(0, 500)}`)
    .join('\n');

  // 用户的具体反馈文本是最重要的信号 —— 如果用户写了"你编了不存在的酒店名"，
  // 这句话比 LLM 自己猜"哪里不好"准确得多
  const commentSection = userComment?.trim()
    ? `\n\n用户的具体反馈（最重要的信号，必须反映在提炼结果里）：\n"${userComment.trim()}"`
    : '';

  const userPrompt =
    `满意度：${rating === 'positive' ? '用户满意' : '用户不满意'}${commentSection}\n\n`
    + `最近对话：\n${convo}\n\n请按 system prompt 里的格式返回 JSON。`;

  try {
    const response = await chat(llmConfig, [
      { role: 'system', content: DISTILL_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ]);
    const parsed = extractJson(response) as {
      nothing?: boolean;
      rule?: string;
      why?: string;
      how_to_apply?: string;
    } | null;
    if (!parsed || parsed.nothing === true) return;
    const rule = (parsed.rule || '').trim();
    const why = (parsed.why || '').trim();
    const howToApply = (parsed.how_to_apply || '').trim();
    if (!rule || !why || !howToApply) return;

    // 把 rating 拼进文件名里，以便 UI 区分"做对"和"要避免"两类
    const tag = rating === 'positive' ? 'good-practice' : 'pitfall';
    const ts = new Date().toISOString().slice(0, 10);
    const name = `${tag}-${ts}`;
    const description =
      rating === 'positive'
        ? `用户确认有效的做法：${rule.slice(0, 50)}`
        : `用户不满的坑：${rule.slice(0, 50)}`;
    const body =
      `${rule}\n\n`
      + `**Why:** ${why}\n\n`
      + `**How to apply:** ${howToApply}`;

    await writeSingleMemory(employeeId, 'feedback', name, description, body);
  } catch (err) {
    if (err instanceof DuckLLMError) {
      console.warn('[duck] distill feedback failed:', err.message);
    }
  }
}
