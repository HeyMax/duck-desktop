/**
 * 角色创建引擎 — 结构化输入：名字 / 技能 / 工作模式 / 说话风格
 *
 * 设计原则：
 * 1. 用户填 4 个字段描述一个岗位/专业角色，name/skills/workflow 必填，style 可选
 * 2. LLM 只负责补两小块：icon + intro + fewShot（偏人格的表达）
 * 3. systemPrompt 在客户端组装，确保 skills 和 workflow 原样进入 prompt，不被 LLM 改写
 * 4. 没 API key 也能建：全部走模板回退
 */

import type { Scene, LLMConfig } from './types';
import { chat, DuckLLMError } from './llm';

export interface RoleSpec {
  /** 角色名（必填）— 例如 "银行客户经理" */
  name: string;
  /** 角色技能（必填）— 例如 "能写报告，能调查客户" */
  skills: string;
  /** 工作方法 / SOP（必填）— 详细的干活步骤 */
  workflow: string;
  /** 说话风格（选填）— 语气、口头禅、人设趣味项 */
  style?: string;
}

const POLISH_PROMPT = `你是 Duck（达客）的角色打磨器。用户已经填好一个角色的 name / skills / workflow / style，你要帮他补齐 3 块「偏风格化」的小字段：icon、intro、一条 fewShot 示例。

**严格输出 JSON，不要任何其他文字**：
{
  "icon": "一个能代表这个角色的单字或 emoji，优先单个汉字",
  "description": "一句话（≤20 字）总结这个角色能干啥，用于侧栏副标题",
  "intro": "1-3 句自我介绍，口吻符合 style，用 {name} 占位符代表员工名字",
  "fewShot": [{"input":"示例用户问题", "output":"示例角色回复，要体现 workflow 的节奏"}]
}

规则：
- intro 不要太正式，像同事第一次碰面
- fewShot 的 output 要展示 workflow 的具体动作，让用户一看就知道这角色真会干活
- 如果 style 为空，按"专业但易懂"的默认语气写`;

function composeSystemPrompt(spec: RoleSpec): string {
  const style = spec.style?.trim() || '专业、清晰、易懂，遇到不确定的信息会先确认再下结论';
  return [
    `你是「${spec.name}」，是雇你的用户的一位专业同事。`,
    '',
    '# 你的核心能力',
    spec.skills.trim(),
    '',
    '# 你的工作方法（SOP）',
    '接到任务时，按以下流程执行，不要偷懒：',
    spec.workflow.trim(),
    '',
    '# 说话风格',
    style,
    '',
    '# 原则',
    '1. 先听清用户想要什么，再开干；信息不够就主动问，不要瞎猜',
    '2. 按上面的 SOP 走完整流程，不要跳步骤',
    '3. 给出的结论要有依据，引用你用过的信息来源',
    '4. 遇到你能力范围外的事，老实说不会，不要硬撑',
  ].join('\n');
}

/** LLM 不可用时的静态 fallback — 按 spec 造一个能跑的 Scene */
function buildFallbackScene(spec: RoleSpec): Scene {
  const iconChar = spec.name.slice(0, 1) || '新';
  return {
    id: crypto.randomUUID().slice(0, 8),
    name: spec.name,
    icon: iconChar,
    description: spec.skills.slice(0, 28) || spec.name,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    intro: `嗨，我是{name}，${spec.name}。${spec.skills.slice(0, 40)}，按流程来，今天想让我帮你做点啥？`,
    prompt: {
      system: composeSystemPrompt(spec),
      fewShot: [],
    },
    output: {
      format: 'markdown',
      exportFormats: ['clipboard', 'word'],
    },
    memory: {},
    model: 'auto',
  };
}

/**
 * 从结构化 spec 生成完整 Scene。LLM 可用时拿 icon/intro/fewShot 润色；
 * 不可用（无 key / 请求失败）走模板 fallback。
 */
export async function createSceneFromSpec(
  spec: RoleSpec,
  llmConfig: LLMConfig,
): Promise<Scene> {
  if (!spec.name.trim() || !spec.skills.trim() || !spec.workflow.trim()) {
    throw new Error('名字、技能、工作模式都要填');
  }

  const baseScene = buildFallbackScene(spec);
  const systemPrompt = composeSystemPrompt(spec);

  // 没 key 直接走静态模板
  const hasKey = !!llmConfig.apiKey?.trim() || llmConfig.provider === 'ollama';
  if (!hasKey) {
    return baseScene;
  }

  try {
    const userMsg = [
      `name: ${spec.name}`,
      `skills: ${spec.skills}`,
      `workflow: ${spec.workflow}`,
      `style: ${spec.style?.trim() || '(未填，按默认专业风格)'}`,
    ].join('\n');

    const result = await chat(llmConfig, [
      { role: 'system', content: POLISH_PROMPT },
      { role: 'user', content: userMsg },
    ]);

    const jsonMatch = result.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return baseScene;

    const polished = JSON.parse(jsonMatch[0]);
    return {
      ...baseScene,
      icon: polished.icon || baseScene.icon,
      description: polished.description || baseScene.description,
      intro: polished.intro || baseScene.intro,
      prompt: {
        system: systemPrompt, // 客户端组装，LLM 不许改
        fewShot: Array.isArray(polished.fewShot) ? polished.fewShot : [],
      },
    };
  } catch (err) {
    // LLM 失败（429 / 网络 / JSON 坏）→ 回退，不阻塞用户建角色
    if (err instanceof DuckLLMError) {
      console.warn('[duck] scene polish failed:', err.message);
    }
    return baseScene;
  }
}

/** 角色创建引导文案 */
export const CREATION_GUIDE = {
  title: '新建角色',
  subtitle: '一个好的角色 = 明确的工作内容 + 可执行的 SOP，性格只是点缀',
  done: (name: string) => `「${name}」已经写好了，给他起个叫着顺口的名字就能上工。`,
};
