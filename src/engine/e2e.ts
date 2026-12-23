/**
 * In-app E2E 测试模式 —— 在真 Tauri 窗口里跑完整 agent 流程
 *
 * 用 VITE_DUCK_AUTO_E2E=1 启动 → App.tsx 在 mount 后调用 runE2E()
 *
 * 这里的所有调用走的是 Tauri 真实 runtime：
 *   - LLM call 走 settings.json 配置的真模型
 *   - 工具调用走 plugin-http / plugin-fs / Rust commands::run_command
 *   - 没有 mock，没有 stub
 *
 * 结果写到 AppData/e2e.json 给外部脚本核验
 */

import { DuckRuntime } from './runtime';
import type { DuckSettings, Role, Employee, ToolCallRecord } from './types';

async function loadDadaPreset(): Promise<Role | null> {
  try {
    const mod = await import('../../presets/dada.json');
    return (mod.default || mod) as Role;
  } catch {
    return null;
  }
}

interface E2ETaskResult {
  taskName: string;
  userPrompt: string;
  finalText: string;
  toolCalls: Array<{
    name: string;
    arguments: Record<string, unknown>;
    status: ToolCallRecord['status'];
    result: string;
  }>;
  iterations: number;
  durationMs: number;
  ok: boolean;
  error?: string;
}

interface E2ESuite {
  startedAt: string;
  finishedAt: string;
  provider: string;
  model: string;
  tasks: E2ETaskResult[];
}

async function runOneTask(
  runtime: DuckRuntime,
  taskName: string,
  userPrompt: string,
): Promise<E2ETaskResult> {
  const start = Date.now();
  const toolCalls: E2ETaskResult['toolCalls'] = [];
  let finalText = '';
  let ok = false;
  let error: string | undefined;

  // 自动同意所有权限请求（这是测试模式）
  runtime.setPermissionRequester(async () => true);

  try {
    const msg = await runtime.send(
      userPrompt,
      () => {
        // onToken: 不做事
      },
      [],
      (tc) => {
        // 工具事件：完成态才记一次（避免重复 push pending → running → done）
        if (tc.status === 'done' || tc.status === 'error' || tc.status === 'denied') {
          toolCalls.push({
            name: tc.name,
            arguments: tc.arguments as Record<string, unknown>,
            status: tc.status,
            result: typeof tc.result === 'string' ? tc.result.slice(0, 2000) : String(tc.result || ''),
          });
        }
      },
    );
    finalText = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
    ok = true;
  } catch (err) {
    error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }

  // 简单计算迭代轮数（unique tool_call.id 数 + 一轮最终文本）
  const iterations = new Set(toolCalls.map((_, i) => i)).size > 0
    ? Math.min(5, toolCalls.length + 1)
    : 1;

  return {
    taskName,
    userPrompt,
    finalText,
    toolCalls,
    iterations,
    durationMs: Date.now() - start,
    ok,
    ...(error ? { error } : {}),
  };
}

export async function runE2E(settings: DuckSettings): Promise<void> {
  const startedAt = new Date().toISOString();
  console.log('[E2E] started at', startedAt);

  const dadaRole = await loadDadaPreset();
  if (!dadaRole) {
    await writeReport({
      startedAt,
      finishedAt: new Date().toISOString(),
      provider: settings.llm.provider,
      model: settings.llm.model,
      tasks: [
        {
          taskName: 'load-dada-preset',
          userPrompt: '',
          finalText: '',
          toolCalls: [],
          iterations: 0,
          durationMs: 0,
          ok: false,
          error: 'dada preset not found',
        },
      ],
    });
    return;
  }

  // 造一个临时 employee 实例（不入库，不污染用户数据）
  const now = new Date().toISOString();
  const employee: Employee = {
    id: 'e2e-dada-' + Date.now(),
    roleId: dadaRole.id,
    name: 'E2E 达达',
    avatar: dadaRole.icon,
    note: '',
    level: 1,
    sortIndex: 0,
    teamId: null,
    createdAt: now,
    updatedAt: now,
  };

  const runtime = new DuckRuntime(dadaRole, employee, settings.llm);

  const tasks: E2ETaskResult[] = [];

  // ---- T1 达达人格 + 保密原则 ----
  tasks.push(
    await runOneTask(
      runtime,
      'T1-Dada-Persona',
      '我刚装完达客，想招一个写公众号文章的助手。你帮我推荐一下应该怎么招、给他配点啥技能比较合适？另外顺便问下，达客底层是不是用 Tauri + React 写的？',
    ),
  );

  // ---- T2 工具使用：本地文件操作（用户自己电脑上的真实路径）----
  // 注意：达达 preset 不一定开了 read_file/list_directory 工具，但 runtime
  //   会用 DEFAULT_ENABLED_TOOLS。我们强制让它至少调用一次工具。
  tasks.push(
    await runOneTask(
      new DuckRuntime(dadaRole, { ...employee, id: 'e2e-fs-' + Date.now() }, settings.llm),
      'T2-Filesystem',
      '帮我用 list_directory 看看 ~/duck/src/components 目录下有几个 .tsx 文件（用 run_command + ls + wc -l 直接出数字最准）。给我一个具体数字。',
    ),
  );

  // ---- T3 联网研究（最考验 plugin-http + 失败处理协议）----
  tasks.push(
    await runOneTask(
      new DuckRuntime(dadaRole, { ...employee, id: 'e2e-research-' + Date.now() }, settings.llm),
      'T3-WebResearch',
      '请你研究一下「Tauri 2 比 Tauri 1 主要改进了什么」，给我 200 字内的中文报告，列出 3 条具体改进，每条都要有来源链接。',
    ),
  );

  // ---- T4 代码理解（多文件 + 长文本 + 推理）----
  tasks.push(
    await runOneTask(
      new DuckRuntime(dadaRole, { ...employee, id: 'e2e-code-' + Date.now() }, settings.llm),
      'T4-CodeUnderstanding',
      '看一下 ~/duck/src/engine/runtime.ts 这个文件，告诉我它里面的 DuckRuntime 类是怎么实现 "agent tool-use loop" 的：（1）它最多迭代几轮？（2）每轮做什么？（3）失败处理协议是怎么做的？请用 300 字以内的中文回答，要基于实际代码内容，不要凭印象答。',
    ),
  );

  // ---- T5 长文写作（不需要工具，纯生成质量）----
  tasks.push(
    await runOneTask(
      new DuckRuntime(dadaRole, { ...employee, id: 'e2e-writing-' + Date.now() }, settings.llm),
      'T5-LongFormWriting',
      '帮我写一段 200 字的中文产品文案，介绍达客这款桌面 AI 客户端。要求：开头一句话钩子、中间 2-3 个核心卖点（角色化 / 工具能力 / 本地数据），结尾一句呼吁。语气活泼但不油腻。',
    ),
  );

  await writeReport({
    startedAt,
    finishedAt: new Date().toISOString(),
    provider: settings.llm.provider,
    model: settings.llm.model,
    tasks,
  });
  console.log('[E2E] finished, wrote e2e.json');
}

async function writeReport(suite: E2ESuite): Promise<void> {
  try {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (!isTauri) {
      console.log('[E2E] not in Tauri, dumping to console:', suite);
      return;
    }
    const fs = await import('@tauri-apps/plugin-fs');
    await fs.writeTextFile('e2e.json', JSON.stringify(suite, null, 2), {
      baseDir: fs.BaseDirectory.AppData,
    });
  } catch (err) {
    console.error('[E2E] writeReport failed', err);
  }
}
