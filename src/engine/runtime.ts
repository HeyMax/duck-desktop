/**
 * Agent Runtime — Duck 的核心引擎
 *
 * 职责：
 * 1. 基于角色（Role）+ 员工（Employee）组装 system prompt（含 memory + few-shot）
 * 2. 用户输入 → 调 LLM → 流式输出
 * 3. 首次打开员工自动触发自我介绍
 * 4. 对话结束后自动提取 memory
 */

import type { Role, Employee, Message, LLMConfig, Attachment, ToolCallRecord, ActivityEntry, TouchedFile, FileVersionSnapshot } from './types';
import { previewKind } from './preview-kind';
import groundingPreamble from '../../presets/grounding-preamble.md?raw';
import { recallRelevantMemories, extractMemoriesFromTurn } from './memory';
import { autoCompactIfNeeded } from './compact';
import { track } from './telemetry';
import { logger, setLogEmployee } from './logger';
import {
  streamChat,
  supportsVision,
  DuckLLMError,
  type MessageContent,
  type ImagePart,
  type TextPart,
  type StreamedToolCall,
} from './llm';
import { loadMemory, saveMemory, loadHistory, saveHistory, loadGoalFile, saveGoalFile, deleteGoalFile, cleanupEphemeralEmployeeData } from './storage';
import {
  BUILTIN_TOOLS,
  resolveEnabledTools,
  SCREENSHOT_INLINE_MARKER,
  toOpenAITools,
  getToolDef,
  type ToolContext,
  type ToolDefinition,
} from './tools';
import {
  parseMcpToolName,
  callMcpTool,
  mcpCallResultToText,
  getCachedMcpToolDefinitions,
  getAllCachedMcpResources,
  getAllCachedMcpPrompts,
  readMcpResource,
  getMcpPrompt,
} from './mcp';
import { runHooks } from './hooks';
import {
  loadLearningState,
  saveLearningState,
  stripReserved,
  shouldAskFeedback,
  distillFeedback,
  type LearningState,
  type FeedbackRating,
} from './learning';
import {
  addTodo,
  updateTodo,
  loadTodos,
  saveTodos,
  applyTodoWrite,
  reconcileFinishedTodos,
  type TodoStatus,
  type Todo,
} from './todos';
import {
  emitPetState,
  petStateForTool,
  emitPetAssistantStart,
  emitPetAssistantStream,
  emitPetAssistantDone,
  emitPetWorkflowStart,
  emitPetWorkflowProgress,
  emitPetWorkflowDone,
  emitPetWorkflowError,
  emitPetHookDenied,
  emitPetBgTaskDone,
} from './pet-emit';

const MAX_TOOL_ITERATIONS = 200;
const PROGRESS_CHECK_INTERVAL = 20;
const MAX_DELEGATE_DEPTH = 2;
/** /goal 持续目标：单次 send 里目标未达成最多自动续跑几轮（防无限烧 token） */
const MAX_GOAL_ROUNDS = 6;

/**
 * v0.3.0 task #20：L1 skill 索引 token budget。
 *
 * Claude Code 用 `skillListingBudgetFraction`（默认 1% 上下文）控制 skill 索引段
 * 的占用。达客不依赖 prompt caching（vendor portability 优先），所以走硬 char cap：
 * 4500 char ≈ 1500 token（保守估 3 char/token）。
 * 超出此 cap 的 skill 会被截断并在尾部加 "未列出 N 个" 提示。
 */
export const SKILL_INDEX_MAX_CHARS = 4500;

/**
 * v0.4 Agent 心法 A5：检测用户输入是否多步任务意图。模块级纯函数便于单测。
 *
 * 命中时 send() 在 pendingVerificationHints 推一条 plan-first 提示，下一轮
 * LLM 看到后倾向先 todo_add 拆解再 execute（对标 Claude Code TodoWrite 工作流）。
 *
 * Heuristic：≥ 50 字符 + 含多步动词关键词。简单短问"几点了"不触发。
 * 用 length gate 防止误伤陪聊角色（凉子收到 17 字符"帮我推个剧"不会触发）。
 */
export const MULTI_STEP_INTENT_MIN_LEN = 50;
export const MULTI_STEP_INTENT_KEYWORDS = [
  '帮我', '分析', '调研', '做一份', '写一份', '对比', '总结',
  '全部', '逐个', '批量', '整理', '调查', '检查', '审查',
  '梳理', '盘点', '汇总', 'scan', 'audit', 'refactor',
  '排查', '复盘', '生成报告', '产出',
] as const;

export function detectMultiStepIntent(text: string): boolean {
  if (!text || text.length < MULTI_STEP_INTENT_MIN_LEN) return false;
  return MULTI_STEP_INTENT_KEYWORDS.some((k) => text.includes(k));
}

/**
 * v0.3.0：构建系统 prompt 里的 L1 skill 索引段。
 *
 * 入选条件（L1 暴露给模型）：
 *   - skill.whenToUse 非空 — 没写"何时用"模型不会自调，留 L1 也是浪费
 *   - !skill.disableModelInvocation — 显式禁止模型调
 *
 * 不入选的 skill 仍保留"用户 /<slug> 显式召唤"路径（SlashMenu 里有），
 * 模型不知道它存在但用户可触发。
 *
 * Token budget 算法：累加 char 数直到 maxChars，超出则截断 + 在尾部加 "未列出 N 个"。
 * 极端：第一个 skill 就超 budget → 返回空（不抛错）。
 *
 * 返回空串表示"无需注入" — 调用方应 if 判断后再 push 到 parts。
 *
 * @param skills 角色挂着的全部 skill
 * @param maxChars 字符上限，默认 SKILL_INDEX_MAX_CHARS（4500 ≈ 1500 token）
 */
export function buildSkillIndexBlock(
  skills: import('./types').Skill[] | undefined,
  maxChars: number = SKILL_INDEX_MAX_CHARS,
): string {
  if (!skills || skills.length === 0) return '';

  const eligible = skills.filter(
    (s) => !!s.whenToUse && s.whenToUse.trim() !== '' && !s.disableModelInvocation,
  );
  if (eligible.length === 0) return '';

  const header
    = '## 你挂着的 skills（智能调用清单）\n\n'
    + '下面是你工具箱里的 skill — 用户场景匹配"何时用"时，你可以通过 `invoke_skill` 工具'
    + '主动触发；也可以用自然语言建议用户用某个 skill，让用户决定（"我可以用 /xxx 帮你…要走吗"）。\n\n';

  let body = '';
  let included = 0;
  let charsUsed = header.length;

  for (const s of eligible) {
    const entry = `- /${s.slug} — ${s.description}\n  何时用：${s.whenToUse}\n\n`;
    if (charsUsed + entry.length > maxChars) break;
    body += entry;
    charsUsed += entry.length;
    included += 1;
  }

  if (included === 0) return ''; // 第一个就超 budget（极端：whenToUse 写得超长）

  let result = header + body;
  if (included < eligible.length) {
    const omitted = eligible.length - included;
    result += `（共 ${eligible.length} 个 skill，因 token budget 截断了 ${omitted} 个 — 这些仍可被用户 /<slug> 主动召唤。）\n`;
  }
  return result;
}

/** 注入到 runtime 的外部依赖，主要给 delegate_to_employee 用 */
export interface RuntimeDeps {
  /** 全量员工列表（用于 delegate 查目标） */
  getAllEmployees?: () => Employee[];
  /** 全量角色列表 */
  getAllRoles?: () => Role[];
  /** 被委派员工执行完后的 event（UI 可以挂一个"员工 X 替 Y 干了活"提示） */
  onDelegateStart?: (from: Employee, to: Employee, task: string) => void;
  onDelegateDone?: (from: Employee, to: Employee, task: string, result: string) => void;
  /** v0.5.1-I：拿全局 settings（runtime 判断 mcpLazyLoad 等开关） */
  getSettings?: () => import('./types').DuckSettings | undefined;
}

/** 由 Workspace 注入的权限请求回调 —— 弹 dialog */
export type PermissionRequester = (
  tool: ToolDefinition,
  args: Record<string, unknown>,
  employeeId: string,
) => Promise<boolean>;

/**
 * Runtime UI 状态 —— 给 Workspace 订阅用。
 *
 * 这是 runtime 自己持有的"视图状态"，让 Workspace 退化成纯订阅的瘦视图层，
 * runtime 实例可以脱离任何 UI 组件持续在后台运行。
 */
export interface RuntimeUIState {
  /** 持久化历史 + 任何已 commit 的消息 */
  messages: Message[];
  /** 当前是否在 LLM 流式生成 / 工具调用循环中 */
  streaming: boolean;
  /** 流式 token 累加（送出最终 message 后清空） */
  streamText: string;
  /** 当前 in-flight 工具调用 */
  activeToolCalls: ToolCallRecord[];
  /** 最近一次错误（NO_API_KEY/AUTH/NETWORK 等） */
  error: { message: string; code?: string } | null;
  /** 自学习反馈条状态 */
  feedbackPrompt: { taskCount: number } | null;
  /** init() 是否完成 */
  ready: boolean;
  /**
   * v0.2.6 live-injection：当前 streaming turn 期间用户追加的消息条数。
   * 用户消息本身已经 append 到 messages[]（聊天里立刻可见），这个计数
   * 用来给 UI 显示 "X 条等下一轮 LLM" 的轻量徽章。drain 后归零。
   */
  pendingInjectCount: number;
  /**
   * v0.3.0 skill 智能调用：模型调 invoke_skill 触发 high sideEffects skill 时，
   * 不立即执行而是登记到这里 — UI 在 B 模式渲染卡片让用户点同意 / 跳过。
   * confirmSkillInvocation / cancelSkillInvocation 处理用户决定（task #23 接 UI）。
   */
  pendingSkillConfirms: Array<{
    tcId: string;          // tool call id
    slug: string;
    name: string;
    description: string;
    params: Record<string, string>;
  }>;
  /**
   * v0.5.1-F：当前在跑的 workflow 进度（live transcript 流）。
   * runtime.runSavedWorkflowDirect 启动时 set，结束时 reset null。
   * UI 在 streaming 区下方渲染 live 卡片：spawnAgent 累计 / 最近 checkpoint / 已用时。
   * 旧版本无此字段；老 UI 不显示也不出错。
   */
  workflowProgress: {
    name: string;
    startedAt: number;
    agentCount: number;
    lastEntry: string;
    transcript: Array<{ ts: number; level: string; message: string }>;
  } | null;
  /**
   * v0.8 工作台：本会话动作流（主 agent + 所有子 agent/委派 的工具动作，带 persona 归属）。
   * 升序累积，封顶 ACTIVITY_CAP 条。旧 UI 不读不报错（守铁律 #2）。
   */
  activity: ActivityEntry[];
  /** v0.8 工作台：本会话被触碰的文件（预览面板用），由 activity 派生去重。 */
  touchedFiles: TouchedFile[];
  /**
   * v0.8 工作台预览：文本类可预览文件的历史版本快照（预览画布「历史版本 + 对比」用）。
   * key=文件路径（工具传入的原始路径），value=按时间升序的快照数组，每文件封顶 FILE_VERSIONS_CAP 条。
   * 纯内部态、不持久化；只对 html/md/svg/text 捕获，图片/pdf/docx 不做。旧 UI 不读不报错（守铁律 #2）。
   */
  fileVersions: Record<string, FileVersionSnapshot[]>;
  /**
   * v0.8 /goal：当前会话的持续目标文本（null = 未设）。UI 顶部显示一条 goal 条，
   * agent turn 收尾时目标未达成会自动续跑。旧 UI 不读不报错（守铁律 #2）。
   */
  goal: string | null;
}

/** activity 流封顶，防长任务无限增长 */
const ACTIVITY_CAP = 300;
/** 每个文件保留的历史版本快照上限，超出丢最老 */
const FILE_VERSIONS_CAP = 20;
/** 单版本内容体积上限（对齐预览 2MB 截断），防内存膨胀 */
const FILE_VERSION_MAX_BYTES = 2_000_000;

/**
 * v0.8 预览版本：判断一个路径是否是「文本类可做版本快照」的可预览文件。
 * 只对 html/markdown/svg/text 捕获版本；图片/文档（pdf/docx/xlsx）不做。纯函数便于单测。
 */
export function isVersionableTextFile(path: string): boolean {
  const kind = previewKind(path);
  return kind === 'html' || kind === 'markdown' || kind === 'svg' || kind === 'text';
}

const INITIAL_UI_STATE: RuntimeUIState = {
  messages: [],
  streaming: false,
  streamText: '',
  activeToolCalls: [],
  error: null,
  feedbackPrompt: null,
  ready: false,
  pendingInjectCount: 0,
  pendingSkillConfirms: [],
  workflowProgress: null,
  activity: [],
  touchedFiles: [],
  fileVersions: {},
  goal: null,
};

/** v0.8 工作台：从一条「已完成的文件类工具」活动派生 TouchedFile（否则 undefined）。纯函数便于单测。 */
export function touchedFileFromActivity(entry: ActivityEntry): TouchedFile | undefined {
  if (
    entry.kind !== 'tool' ||
    entry.status !== 'done' ||
    !entry.path ||
    (entry.toolName !== 'read_file' && entry.toolName !== 'write_file' && entry.toolName !== 'edit_file')
  ) {
    return undefined;
  }
  const op: TouchedFile['op'] =
    entry.toolName === 'write_file' ? 'write' : entry.toolName === 'edit_file' ? 'edit' : 'read';
  return { path: entry.path, op, ts: entry.ts, agentId: entry.agentId, agentName: entry.agentName };
}

/** v0.8 角色飞轮：spawn_subagent 带 persona_name+persona_prompt 时抽出提案，供「另存为角色」 */
export function toolPersonaProposal(rec: ToolCallRecord): { name: string; prompt: string } | undefined {
  if (rec.name !== 'spawn_subagent') return undefined;
  const name = rec.arguments?.persona_name;
  const prompt = rec.arguments?.persona_prompt;
  if (typeof name === 'string' && name.trim() && typeof prompt === 'string' && prompt.trim()) {
    return { name: name.trim(), prompt: prompt.trim() };
  }
  return undefined;
}

/** 可交付文件扩展名（run_command 产物识别用） */
const DELIVERABLE_EXT = 'docx|xlsx|pptx|pdf|csv|md|txt|json|html|png|jpe?g|pages|key|numbers';
const WRITTEN_PATH_RE = new RegExp(`(?:~|\\.?/)[^\\s"'\`\\n]*\\.(?:${DELIVERABLE_EXT})\\b`, 'g');

/**
 * v0.8：从 run_command(_bg) 的命令 + 结果里 best-effort 扫出产出的可交付文件路径。
 * agent 常用脚本（python-docx 等）写文档，这类不走 write_file，文件面板会漏。
 * 只认带 ~ / / / ./ 前缀 + 可交付扩展名的路径，去重。
 */
export function extractWrittenPaths(rec: ToolCallRecord): string[] {
  if (rec.name !== 'run_command' && rec.name !== 'run_command_bg') return [];
  const cmd = typeof rec.arguments?.command === 'string' ? rec.arguments.command : '';
  const res = typeof rec.result === 'string' ? rec.result : '';
  const hits = `${cmd}\n${res}`.match(WRITTEN_PATH_RE) || [];
  return [...new Set(hits)];
}

/** v0.8 工作台：从工具参数里抽文件路径（仅文件类工具） */
export function toolFilePath(rec: ToolCallRecord): string | undefined {
  if (rec.name !== 'read_file' && rec.name !== 'write_file' && rec.name !== 'edit_file') return undefined;
  const p = rec.arguments?.path ?? rec.arguments?.file_path ?? rec.arguments?.file;
  return typeof p === 'string' && p.trim() ? p : undefined;
}

/** v0.8 工作台：把工具调用压成人话一行（动作流摘要）。无 emoji（守规范）。 */
export function summarizeToolCall(rec: ToolCallRecord): string {
  const a = rec.arguments || {};
  const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
  switch (rec.name) {
    case 'read_file':
      return `读取 ${str(a.path)}`;
    case 'write_file':
      return `写入 ${str(a.path)}`;
    case 'edit_file':
      return `编辑 ${str(a.path)}`;
    case 'list_directory':
      return `列目录 ${str(a.path)}`;
    case 'glob_files':
      return `查找文件 ${str(a.pattern)}`;
    case 'grep_content':
      return `搜索内容 ${str(a.pattern)}`;
    case 'web_search':
      return `联网搜索 ${str(a.query)}`;
    case 'web_fetch':
      return `抓取网页 ${str(a.url)}`;
    case 'run_command':
    case 'run_command_bg':
      return `执行命令 ${str(a.command).slice(0, 80)}`;
    case 'save_note':
      return `记笔记 ${str(a.key)}`;
    case 'invoke_skill':
      return `调用技能 /${str(a.slug)}`;
    case 'delegate_to_employee':
      return `委派给 ${str(a.employee_name || a.employee_id)}`;
    case 'spawn_subagent':
      return a.persona_name
        ? `组建临时成员「${str(a.persona_name)}」`
        : `启动子 agent（${str(a.subagent_type) || 'general'}）`;
    case 'screen_capture':
      return '截屏';
    case 'mouse_click':
      return '鼠标点击';
    case 'keyboard_type':
      return `键盘输入 ${str(a.text).slice(0, 40)}`;
    default:
      return rec.name;
  }
}

export class DuckRuntime {
  private role: Role;
  private employee: Employee;
  /** 当前会话 id（员工下的二级对话）。history + todo 按它隔离；memory/skill-pref 仍员工级。 */
  private conversationId: string;
  private messages: Message[] = [];
  private memory: Record<string, string> = {};
  private learningState: LearningState = { taskCount: 0, lastFeedbackAt: 0, feedbackLog: [] };
  private llmConfig: LLMConfig;
  private abortController: AbortController | null = null;
  /** v0.5.1-G: workflow 跑期间的独立 abort 控制器，UI "取消" 按钮触发 */
  private workflowAbortController: AbortController | null = null;
  private permissionRequester: PermissionRequester | null = null;
  /** v0.2.0 权限模式（外部 setPermissionMode 注入；默认 suggest）*/
  private permissionMode: 'suggest' | 'auto-edit' | 'yolo' | 'plan' = 'auto-edit';
  /** 工位：会话绑定的工作区文件夹（绝对路径）。App 在 getRuntime/换绑时注入。
   *  影响：system prompt 工位块 + run_command 默认 work_dir + 文件工具相对路径锚定。 */
  private workspaceDir: string | null = null;
  // /goal：当前会话的持续目标。turn 收尾时若目标未达成，注入提示继续干（不 break）。
  // 存 .duck/goals/{convKey}.json，init 时 load，跨 turn 持续到达成或用户清除。
  private currentGoal: { text: string; createdAt: number } | null = null;
  /**
   * v0.4-K：当前 user 配置的 hooks（settings.hooks），3 个事件
   * UserPromptSubmit / PreToolUse / PostToolUse 触发 user 定义的 shell 命令。
   * App.tsx 监听 settings 变化时调 setHooksConfig 同步过来。
   */
  private hooksConfig: import('./hooks').HookConfig extends never ? never :
    {
      UserPromptSubmit?: import('./hooks').HookConfig[];
      PreToolUse?: import('./hooks').HookConfig[];
      PostToolUse?: import('./hooks').HookConfig[];
      // v0.4-V
      Stop?: import('./hooks').HookConfig[];
      SessionStart?: import('./hooks').HookConfig[];
      SubagentStop?: import('./hooks').HookConfig[];
    } | undefined = undefined;
  private deps: RuntimeDeps = {};
  /** 调用链追踪：每次顶层 send() 生成一个 chainId，委派时子 runtime 继承
   * 父的 chainId + depth+1。所有 telemetry 事件都带上 chainId + chainDepth，
   * 让日志可以跨 runtime 拼成一条完整的调用链，便于 debug 跨员工协作 */
  private currentChainId: string = '';
  private currentChainDepth: number = 0;
  /** todo 变更时的回调（UI 可以订阅，刷新 TodoPanel） */
  private onTodosChanged: ((todos: Todo[]) => void) | null = null;
  /** 当前 turn 的记忆召回结果（memdir 4 类 taxonomy）。
   * send() 入口处填充，buildSystemPrompt() 读取注入。 */
  private cachedRecallBlock: string = '';
  /**
   * v0.4 Agent 心法 A2：tool 跑完后注入下轮 system prompt 的 verification hint。
   * 一次性消费 — buildSystemPrompt 读取后立刻清空，下轮工具又重新填充。
   * 设计仅对"做了副作用 / 拿到结果待验证"的 tool 注入，不污染所有 tool。
   */
  private pendingVerificationHints: string[] = [];
  /**
   * v0.2.6 live-injection 缓冲：streaming 期间用户/桌宠通过 send() 追加的消息
   * 在这里排队。Agent loop 的下一次 streamOnce 调用前把它们 drain 成 user
   * message append 到 llmMessages（同一个 turn 的上下文，等于"在我刚说的基础上
   * 再补一句"）。tool-use 之间也会 drain。stop() 会清空它。
   * 不持久化（重启清空，messages[] 里已经有这些 user msg 的拷贝）。
   */
  private pendingInjects: Array<{ content: string; attachments: Attachment[] }> = [];
  /**
   * v0.3.0：模型 invoke_skill 触发 high sideEffects skill 时登记的待确认项。
   * UI 在 B 模式渲染确认卡片让用户点同意 / 跳过。
   * 用户点同意 → confirmSkillInvocation(tcId) → runtime 真正执行 skill；
   * 用户点跳过 → cancelSkillInvocation(tcId) → 删除条目 + 写 memdir feedback。
   */
  private pendingSkillConfirms: Array<{
    tcId: string;
    slug: string;
    name: string;
    description: string;
    params: Record<string, string>;
  }> = [];

  // ===== UI store =====
  private uiState: RuntimeUIState = INITIAL_UI_STATE;
  private listeners: Set<() => void> = new Set();
  /** 防止 init 重复触发 */
  private initPromise: Promise<Message[]> | null = null;

  /**
   * v0.8 工作台：活动外冒接收器。子 agent / 委派的 runtime 由父级 setActivitySink，
   * 自己的动作不写本地（ephemeral，UI 不显示）而是冒泡给父级，最终汇到可见 root runtime。
   * null = 这是可见 runtime（主对话），活动写本地 uiState。
   */
  private activitySink: ((e: ActivityEntry) => void) | null = null;
  /** v0.8：父 agent id（委派/子 agent 时由父级注入），用于活动树缩进 */
  private parentAgentId?: string;

  constructor(role: Role, employee: Employee, llmConfig: LLMConfig, conversationId?: string) {
    this.role = role;
    this.employee = employee;
    this.conversationId = conversationId || 'default';
    this.llmConfig = llmConfig;
    setLogEmployee(employee.id);
    logger.info('runtime', `init: ${employee.name} (${role.name})`, { model: llmConfig.model, provider: llmConfig.provider });
  }

  // ===== UI store API =====

  /** 订阅 UI 状态变化。返回 unsubscribe 函数。给 useSyncExternalStore 用 */
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  /** 给 useSyncExternalStore 用的 snapshot。引用稳定（同 state 同对象） */
  getUIState = (): RuntimeUIState => this.uiState;

  /** 内部统一状态更新 + emit。每次都创建新对象保证引用变化 */
  private updateUI(patch: Partial<RuntimeUIState>): void {
    this.uiState = { ...this.uiState, ...patch };
    for (const l of this.listeners) {
      try {
        l();
      } catch {
        /* ignore listener errors */
      }
    }
  }

  // ===== v0.8 工作台：活动流 =====

  /** 父级注入：把本 runtime 的活动冒泡到父级（子 agent / 委派用） */
  setActivitySink(fn: ((e: ActivityEntry) => void) | null): void {
    this.activitySink = fn;
  }

  /** 父级注入：本 runtime 的父 agent id（活动树缩进用） */
  setParentAgentId(id: string | undefined): void {
    this.parentAgentId = id;
  }

  /**
   * 发一条活动：用本 runtime 的 employee 身份盖章，然后 ingest（ingest 决定写本地还是继续冒泡）。
   * partial.id 稳定可复用（同 id = upsert，用于 running→done 状态翻转）。
   */
  private emitActivity(partial: {
    id: string;
    kind: ActivityEntry['kind'];
    summary: string;
    toolName?: string;
    status?: ActivityEntry['status'];
    durationMs?: number;
    path?: string;
    personaProposal?: { name: string; prompt: string };
    writtenPaths?: string[];
  }): void {
    const entry: ActivityEntry = {
      id: partial.id,
      ts: Date.now(),
      agentId: this.employee.id,
      agentName: this.employee.name,
      agentAvatar: this.employee.avatar,
      parentAgentId: this.parentAgentId,
      kind: partial.kind,
      toolName: partial.toolName,
      summary: partial.summary,
      status: partial.status,
      durationMs: partial.durationMs,
      path: partial.path,
      personaProposal: partial.personaProposal,
      writtenPaths: partial.writtenPaths && partial.writtenPaths.length ? partial.writtenPaths : undefined,
    };
    this.ingestActivity(entry);
  }

  /**
   * 接收一条活动（自己 emit 的 或 子 runtime 冒泡上来的）。
   * 有 activitySink → 继续向上冒泡；否则写本地 uiState（upsert by id + 派生 touchedFiles）。
   */
  private ingestActivity(entry: ActivityEntry): void {
    if (this.activitySink) {
      this.activitySink(entry);
      return;
    }
    const prev = this.uiState.activity;
    const idx = prev.findIndex((x) => x.id === entry.id);
    let nextActivity: ActivityEntry[];
    if (idx === -1) {
      nextActivity = [...prev, entry];
      if (nextActivity.length > ACTIVITY_CAP) {
        nextActivity = nextActivity.slice(nextActivity.length - ACTIVITY_CAP);
      }
    } else {
      nextActivity = prev.map((x, i) => (i === idx ? entry : x));
    }
    const patch: Partial<RuntimeUIState> = { activity: nextActivity };
    // 文件类工具完成 → 派生/更新 touchedFiles（按 path 去重，保留最新 op + ts）
    const newFiles: TouchedFile[] = [];
    const tf = touchedFileFromActivity(entry);
    if (tf) newFiles.push(tf);
    // run_command 产出的可交付文件（脚本写 docx 等）也收录，标为 write
    if (entry.writtenPaths) {
      for (const p of entry.writtenPaths) {
        newFiles.push({ path: p, op: 'write', ts: entry.ts, agentId: entry.agentId, agentName: entry.agentName });
      }
    }
    if (newFiles.length) {
      const newPaths = new Set(newFiles.map((f) => f.path));
      const kept = this.uiState.touchedFiles.filter((f) => !newPaths.has(f.path));
      patch.touchedFiles = [...kept, ...newFiles];
    }
    this.updateUI(patch);
    // Bug B 降噪：对本次新登记的「写类」文件做存在性校验，磁盘上已不存在的（脚本
    // 的一次性中间产物 / 临时 .md 等）从文件面板剔除，避免用户点进去「读取失败」。
    // fire-and-forget，异步 stat 不阻塞主流程；非 Tauri（statPath 抛错）→ 不 prune。
    if (newFiles.length) {
      const writeCandidates = newFiles.filter((f) => f.op === 'write').map((f) => f.path);
      if (writeCandidates.length) void this.pruneMissingTouchedFiles(writeCandidates);
    }
  }

  /**
   * Bug B 降噪：异步校验一批（写类）文件是否真的存在于磁盘，不存在的从 touchedFiles 剔除。
   * - 非 Tauri / stat 不可用 → 直接返回不 prune（dev/浏览器/测试环境零影响）。
   * - 只剔除仍登记的同名条目；若同路径已被后续更新覆盖也安全（按 path 过滤）。
   * 正式交付物（真存在的 docx 等）不受影响，保持清晰可见。
   */
  private async pruneMissingTouchedFiles(paths: string[]): Promise<void> {
    let existsPath: (p: string) => Promise<boolean>;
    try {
      ({ existsPath } = await import('./fs-local'));
    } catch {
      return; // 非 Tauri：拿不到 fs 层，跳过
    }
    const missing: string[] = [];
    for (const p of paths) {
      try {
        if (!(await existsPath(p))) missing.push(p);
      } catch {
        return; // stat 抛错（多为非 Tauri）→ 保守起见整体不 prune
      }
    }
    if (!missing.length) return;
    const missingSet = new Set(missing);
    const next = this.uiState.touchedFiles.filter((f) => !missingSet.has(f.path));
    if (next.length !== this.uiState.touchedFiles.length) {
      this.updateUI({ touchedFiles: next });
    }
  }

  /**
   * v0.8 预览版本：agent 每次 write/edit 一个文本类可预览文件时，捕获一份内容快照进 uiState.fileVersions。
   * 与 touchedFiles 派生同处一条 hook（storeOnToolEvent），只对 done 的 write_file/edit_file 生效。
   * - write：直接用工具参数里的写入内容（args.content）。
   * - edit：edit 只带 old/new_string，拿不到整文件，回读磁盘取「写入后内容」。
   * 每文件封顶 FILE_VERSIONS_CAP 条（超出丢最老）；与上一版内容相同则跳过（no-op 写不产生噪声版本）。
   * 非 Tauri / 回读失败 → 静默跳过，不影响主流程。
   */
  private async captureFileVersion(rec: ToolCallRecord): Promise<void> {
    if (rec.status !== 'done') return;
    if (rec.name !== 'write_file' && rec.name !== 'edit_file') return;
    const path = toolFilePath(rec);
    if (!path || !isVersionableTextFile(path)) return;
    const op: FileVersionSnapshot['op'] = rec.name === 'write_file' ? 'write' : 'edit';

    let content: string | undefined;
    if (op === 'write' && typeof rec.arguments?.content === 'string') {
      content = rec.arguments.content;
    } else {
      // edit（或 write 但拿不到 content）→ 回读写入后的磁盘内容
      try {
        const { readTextFileAbs } = await import('./fs-local');
        content = await readTextFileAbs(path);
      } catch {
        return; // 非 Tauri / 读失败：不捕获
      }
    }
    if (content == null) return;
    if (content.length > FILE_VERSION_MAX_BYTES) content = content.slice(0, FILE_VERSION_MAX_BYTES);

    const prev = this.uiState.fileVersions[path] || [];
    // 与最新一版内容相同 → 不重复记（agent 常见 read-then-write 同内容）
    if (prev.length && prev[prev.length - 1].content === content) return;

    let next = [...prev, { ts: Date.now(), content, op }];
    if (next.length > FILE_VERSIONS_CAP) next = next.slice(next.length - FILE_VERSIONS_CAP);
    this.updateUI({ fileVersions: { ...this.uiState.fileVersions, [path]: next } });
  }

  /** 重新计算 feedbackPrompt 并 emit */
  private refreshFeedbackPrompt(): void {
    const next = this.shouldAskFeedback()
      ? { taskCount: this.learningState.taskCount }
      : null;
    this.updateUI({ feedbackPrompt: next });
  }

  // ===== 元数据访问 =====

  getEmployeeId(): string {
    return this.employee.id;
  }

  getRoleId(): string {
    return this.role.id;
  }

  /** 角色变了（用户编辑了角色）→ 更新内部引用 */
  setRole(role: Role): void {
    this.role = role;
  }

  /** llm 配置变了（用户改了 settings.llm）→ 更新内部引用 */
  setLLMConfig(cfg: LLMConfig): void {
    this.llmConfig = cfg;
  }

  /** 销毁 runtime：unsubscribe + abort */
  destroy(): void {
    this.listeners.clear();
    this.stop();
  }

  /** 注入权限请求器；没注入时工具默认拒绝（安全默认）*/
  setPermissionRequester(requester: PermissionRequester | null): void {
    this.permissionRequester = requester;
  }

  /**
   * 注入权限模式 —— 决定 getEnabledToolNames 是否扩展 cu 写控工具。
   * dialog 弹窗策略（yolo short-circuit）在 App 端 requestPermission 处理，不在 runtime。
   */
  setPermissionMode(mode: 'suggest' | 'auto-edit' | 'yolo' | 'plan'): void {
    this.permissionMode = mode;
  }

  /** 工位：注入/解绑会话的工作区文件夹。null = 解绑。影响下一轮 system prompt 与工具执行。 */
  setWorkspaceDir(dir: string | null): void {
    this.workspaceDir = dir && dir.trim() ? dir.trim().replace(/\/+$/, '') || '/' : null;
  }

  getWorkspaceDir(): string | null {
    return this.workspaceDir;
  }

  /**
   * v0.4-M：手动 /compact — 用户主动触发上下文压缩。
   * 复用 autoCompactIfNeeded 的 force 通路。压缩后 messages[] 替换为压缩结果（去掉
   * system message），saveHistory + updateUI。返回 token 数对比给 user 看效果。
   */
  async manualCompact(): Promise<{ tokensBefore: number; tokensAfter: number; compacted: boolean }> {
    const llmMessages = [
      { role: 'system' as const, content: this.buildSystemPrompt() },
      ...this.messages.map((m) => ({ role: m.role, content: m.content })),
    ];
    const result = await autoCompactIfNeeded(llmMessages, this.llmConfig, {
      force: true,
      chainId: this.currentChainId || crypto.randomUUID(),
      chainDepth: this.currentChainDepth,
    });
    if (!result.compacted) {
      return { tokensBefore: result.tokensBefore, tokensAfter: result.tokensAfter, compacted: false };
    }
    // 把压缩后的 llmMessages 映射回 Message[]（跳 system）
    const now = Date.now();
    const newMessages: Message[] = [];
    for (const m of result.messages) {
      if (m.role === 'system') continue;
      const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
      newMessages.push({
        id: crypto.randomUUID(),
        role: m.role as 'user' | 'assistant' | 'tool',
        content,
        timestamp: now,
      });
    }
    this.messages = newMessages;
    await saveHistory(this.employee.id, this.messages, this.conversationId);
    this.updateUI({ messages: this.messages.slice() });
    return { tokensBefore: result.tokensBefore, tokensAfter: result.tokensAfter, compacted: true };
  }

  /**
   * v0.4-M：清空当前 employee 对话历史。memdir 不动（user 长期偏好/身份留着）。
   */
  async clearMessages(): Promise<void> {
    this.messages = [];
    await saveHistory(this.employee.id, this.messages, this.conversationId);
    this.updateUI({ messages: [] });
  }

  /** /goal：读当前会话的持续目标（init 用）。空文件 / 解析失败 / IO 错 = null。 */
  private async loadGoal(): Promise<{ text: string; createdAt: number } | null> {
    try {
      const raw = await loadGoalFile(this.employee.id, this.conversationId);
      if (!raw || !raw.trim()) return null;
      const g = JSON.parse(raw);
      return g && typeof g.text === 'string' && g.text.trim()
        ? { text: g.text, createdAt: typeof g.createdAt === 'number' ? g.createdAt : Date.now() }
        : null;
    } catch {
      return null;
    }
  }

  /** /goal <text>：设定当前会话的持续目标，落盘 + 广播到 UI。 */
  async setGoal(text: string): Promise<void> {
    const t = text.trim();
    if (!t) return;
    this.currentGoal = { text: t, createdAt: Date.now() };
    await saveGoalFile(this.employee.id, JSON.stringify(this.currentGoal), this.conversationId);
    this.updateUI({ goal: t });
  }

  /** /goal clear：清除目标（达成后 auto-clear 或用户手动清）。 */
  async clearGoal(): Promise<void> {
    this.currentGoal = null;
    await deleteGoalFile(this.employee.id, this.conversationId);
    this.updateUI({ goal: null });
  }

  /** 当前 active 目标文本（null = 未设）。 */
  getGoal(): string | null {
    return this.currentGoal?.text || null;
  }

  /**
   * v0.5.1-A：用户从 SlashMenu / `/wf-<name>` 直接触发 saved workflow，不经 LLM。
   * 流程：load saved → 重 save (runCount+1) → push 合成 user msg → executeWorkflow →
   * push assistant msg 含结果摘要 → saveHistory + updateUI。
   * 返回 success + result/error 给调用方 alert 友好提示。
   */
  async runSavedWorkflowDirect(name: string, input?: string): Promise<{ success: boolean; result?: string; error?: string }> {
    const { loadWorkflow, saveWorkflow, executeWorkflow } = await import('./workflow');
    const saved = await loadWorkflow(name);
    if (!saved) {
      return { success: false, error: `saved workflow "${name}" 不存在` };
    }
    // v0.5.1-E: bundled workflow 不写回 user space（保留出厂版本）；user-saved 时累加 runCount
    if (!saved.bundled) {
      await saveWorkflow(name, saved.script, saved.description);
    }
    const now = Date.now();
    const userMsg: Message = {
      id: crypto.randomUUID(),
      role: 'user',
      content: input ? `/wf-${name} ${input}` : `/wf-${name}`,
      timestamp: now,
    };
    this.messages.push(userMsg);
    // v0.5.1-F：初始化 live progress 状态，UI 立即看到 "running" 卡
    this.updateUI({
      messages: this.messages.slice(),
      workflowProgress: {
        name,
        startedAt: now,
        agentCount: 0,
        lastEntry: '启动中...',
        transcript: [],
      },
    });
    // v0.5.1-L: 桌宠开始动画 + 显示气泡
    try { emitPetWorkflowStart(name, input); } catch { /* ignore */ }
    // v0.5.1-G: 单独 controller，独立于 abortController（聊天 LLM 流的）
    const wfController = new AbortController();
    this.workflowAbortController = wfController;
    const startedAt = Date.now();
    const wfResult = await executeWorkflow({
      script: saved.script,
      employee: this.employee,
      role: this.role,
      llmConfig: this.llmConfig,
      deps: this.deps,
      input,
      signal: wfController.signal,
      // v0.5.1-K / v0.5.2-α：sandbox 决策优先级
      //   1. bundled → 强制 inline（信任出厂代码）
      //   2. saved.sandboxOverride（达巴扎安装时按 trust tier 自动设）→ 直接用
      //   3. settings.workflowSandbox 默认（'inline' / 'worker'）→ 兜底
      sandbox: saved.bundled
        ? 'inline'
        : (saved.sandboxOverride || this.deps.getSettings?.()?.workflowSandbox || 'inline'),
      onProgress: (entry) => {
        // v0.5.1-F：每条 transcript entry 进来更新 UI 状态
        const prev = this.uiState.workflowProgress;
        if (!prev || prev.name !== name) return; // race: 上轮 wf 残留 callback
        const newTranscript = [...prev.transcript, { ts: entry.ts, level: entry.level, message: entry.message }];
        // 防爆：transcript 保持末 50 条（运行时只关心最近的）
        const trimmed = newTranscript.length > 50 ? newTranscript.slice(-50) : newTranscript;
        // spawnAgent 计数：以 "info" 或 "checkpoint" 包含 "spawn" 关键字粗算
        const agentCountInc = entry.message.toLowerCase().includes('spawn') ? 1 : 0;
        const newAgentCount = prev.agentCount + agentCountInc;
        this.updateUI({
          workflowProgress: {
            ...prev,
            agentCount: newAgentCount,
            lastEntry: entry.message.slice(0, 200),
            transcript: trimmed,
          },
        });
        // v0.5.1-L：桌宠头顶冒泡进度（spawn / checkpoint / error 三类触发）
        if (agentCountInc > 0 || entry.level === 'checkpoint' || entry.level === 'error') {
          try {
            emitPetWorkflowProgress({
              agentCount: newAgentCount,
              level: entry.level,
              message: entry.message.slice(0, 100),
            });
          } catch { /* ignore */ }
        }
      },
    });
    const dur = Date.now() - startedAt;
    const resultStr = typeof wfResult.result === 'string'
      ? wfResult.result
      : JSON.stringify(wfResult.result, null, 2);
    const assistantContent = wfResult.error
      ? `**saved workflow \`${name}\` 失败** (${dur}ms)\n\n${wfResult.error}`
      : `**saved workflow \`${name}\` 完成** (${dur}ms, ${wfResult.totalAgents} agent)\n\n${resultStr.slice(0, 4000)}${resultStr.length > 4000 ? '\n\n... (截断)' : ''}`;
    const assistantMsg: Message = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: assistantContent,
      timestamp: Date.now(),
    };
    // v0.5.1-G: 把完整 transcript 挂到 assistant msg（UI 可展开看）
    if (wfResult.transcript && wfResult.transcript.length > 0) {
      assistantMsg.workflowTranscript = wfResult.transcript.map((e) => ({
        ts: e.ts,
        level: e.level,
        message: e.message,
      }));
    }
    this.messages.push(assistantMsg);
    await saveHistory(this.employee.id, this.messages, this.conversationId);
    // v0.5.1-F/G：workflow 结束 → 清进度卡 + 释放 controller
    this.workflowAbortController = null;
    this.updateUI({ messages: this.messages.slice(), workflowProgress: null });
    // v0.5.1-L：桌宠结束动画（成功 / 失败 二选一）
    try {
      if (wfResult.error) {
        emitPetWorkflowError(name, wfResult.error);
      } else {
        emitPetWorkflowDone(name, dur, wfResult.totalAgents);
      }
    } catch { /* ignore */ }
    return wfResult.error
      ? { success: false, error: wfResult.error }
      : { success: true, result: assistantContent };
  }

  /** v0.5.1-G: UI 触发取消正在跑的 workflow。abort 信号传到 executeWorkflow → spawnAgent 立即返 aborted */
  abortRunningWorkflow(): boolean {
    if (this.workflowAbortController) {
      this.workflowAbortController.abort();
      return true;
    }
    return false;
  }

  /**
   * v0.4-K/V：注入 user 配置的 hooks（settings.hooks 同步过来）。
   * App.tsx useEffect on settings?.hooks 调本方法 propagate 到所有 runtime。
   */
  setHooksConfig(
    hooks: {
      UserPromptSubmit?: import('./hooks').HookConfig[];
      PreToolUse?: import('./hooks').HookConfig[];
      PostToolUse?: import('./hooks').HookConfig[];
      Stop?: import('./hooks').HookConfig[];
      SessionStart?: import('./hooks').HookConfig[];
      SubagentStop?: import('./hooks').HookConfig[];
    } | undefined,
  ): void {
    this.hooksConfig = hooks as typeof this.hooksConfig;
  }

  /** 注入 runtime 级外部依赖（delegate 用） */
  setDeps(deps: RuntimeDeps): void {
    this.deps = deps;
  }

  /** 注入 TodoPanel 订阅 */
  setTodosListener(cb: ((todos: Todo[]) => void) | null): void {
    this.onTodosChanged = cb;
  }

  /**
   * 子 runtime 继承父的调用链。
   *
   * 典型调用场景：delegate_to_employee 工具里，parent.send() 在执行
   * sub.send() 之前先调这个方法把自己的 chainId 传给 sub，并把 depth+1。
   * 这样子 agent 里跑的所有 LLM / 工具 / memdir 事件都带同一个 chainId，
   * 可以在 telemetry 里拼成完整的协作调用链。
   */
  setInheritedChain(chainId: string, depth: number): void {
    this.currentChainId = chainId;
    this.currentChainDepth = depth;
  }

  /**
   * 所有 telemetry 事件都应该走这个 helper，自动把当前 chain 信息
   * 合并进 props。**不要**直接调 track()，会丢掉 chainId。
   */
  private trackWithChain(
    event: import('./telemetry').EventName,
    props: Record<string, unknown> = {},
  ): void {
    track(event, {
      ...props,
      chainId: this.currentChainId,
      chainDepth: this.currentChainDepth,
    });
  }

  private async notifyTodosChanged(): Promise<void> {
    if (!this.onTodosChanged) return;
    try {
      const todos = await loadTodos(this.employee.id, this.conversationId);
      this.onTodosChanged(todos);
    } catch {
      /* ignore */
    }
  }

  /**
   * 任务一轮真正结束时的 todo 收尾：把「进行中」的 todo 自动标完成。
   *
   * 为什么：agent 做完最后一步常忘调 todo_write 标 completed（LLM 通病），
   * 导致待办面板永久挂着「进行中」残留；且 todo 是员工级存储，旧任务没勾完的
   * 会漏到新任务。任何一次真干过活的任务结束时收尾一次，顺手清掉这些残留。
   *
   * 语义安全边界：只收 in_progress（= 正在做，任务都结束了 = 做完忘标），
   * 保留 pending（= 还没开始，可能是有意的后续计划，如「等收盘再更新」）。
   */
  private async autoFinalizeTodos(): Promise<void> {
    try {
      const todos = await loadTodos(this.employee.id, this.conversationId);
      const inProgress = todos.filter((t) => t.status === 'in_progress');
      if (inProgress.length === 0) return;
      for (const t of inProgress) {
        await updateTodo(this.employee.id, t.id, { status: 'completed' }, this.conversationId);
      }
      await this.notifyTodosChanged();
    } catch {
      /* 收尾失败不影响主流程 */
    }
  }

  /**
   * 当前角色启用的工具名单 —— 委托给 tools.ts 的纯函数 resolveEnabledTools。
   *
   * 关键：无论 role.tools 写不写、suggest 模式还是 yolo，**cu read-only 三件套永远在**。
   * 凉子陪聊 role.tools 列了 6 件套不含 cu，过去切到她就用不了 screen_capture；
   * 现在所有员工默认都能看屏幕 / 列窗口，鼠标键盘按权限模式解锁。
   */
  private getEnabledToolNames(): string[] {
    return resolveEnabledTools(this.role.tools, this.permissionMode);
  }

  /** 执行一个工具（含权限检查 + save_note 的存储绑定 + v0.4-K Pre/PostToolUse hooks）*/
  private async executeTool(
    call: StreamedToolCall,
  ): Promise<{ status: ToolCallRecord['status']; result: string }> {
    const startedAt = Date.now();

    // v0.4-K/Y PreToolUse hook：可 block tool 执行 + 可修改 args
    let callForExec = call;
    if (this.hooksConfig?.PreToolUse?.length) {
      try {
        const parsedArgs = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
        const preResult = await runHooks(this.hooksConfig, {
          type: 'PreToolUse',
          toolName: call.name,
          toolArgs: parsedArgs,
          employeeId: this.employee.id,
          roleId: this.role.id,
          permissionMode: this.permissionMode,
          timestamp: new Date().toISOString(),
        });
        // 注入 hook stdout 到下轮上下文（非 block 时）
        for (const inj of preResult.injections) {
          this.pendingVerificationHints.push(`[PreToolUse hook] ${inj}`);
        }
        if (preResult.blocked) {
          const blockedBy = preResult.results.find((r) => r.blocked);
          const reason = preResult.denyReason || blockedBy?.stderr || blockedBy?.stdout || 'hook 返回非零退出码';
          this.trackWithChain('tool_call', {
            name: call.name,
            status: 'denied',
            latencyMs: Date.now() - startedAt,
            ok: false,
            blockedByHook: true,
          });
          // v0.5.1-Q: 桌宠 ambient — hook 拒绝时通知
          try { emitPetHookDenied(call.name, reason); } catch { /* ignore */ }
          return {
            status: 'denied',
            result: `🛑 PreToolUse hook 阻止了 \`${call.name}\` 调用。原因：${reason.slice(0, 300)}`,
          };
        }
        // v0.4-Y: hook 返回 modifiedInput → 用修改后的 args 代替原 call.arguments
        if (preResult.modifiedArgs) {
          const modifiedArgsJson = JSON.stringify(preResult.modifiedArgs);
          callForExec = { ...call, arguments: modifiedArgsJson };
          this.pendingVerificationHints.push(
            `[PreToolUse hook] 工具 \`${call.name}\` 的 args 被 hook 修改：${modifiedArgsJson.slice(0, 200)}`,
          );
        }
      } catch (err) {
        console.warn('[hooks] PreToolUse failed (continuing):', err);
      }
    }

    const result = await this._executeToolInner(callForExec);
    // telemetry: 每个工具调用记一条，看哪些工具慢、哪些失败率高
    this.trackWithChain('tool_call', {
      name: call.name,
      status: result.status,
      latencyMs: Date.now() - startedAt,
      ok: result.status === 'done',
    });
    // v0.4 Agent 心法 A2：根据 tool 类型 + 执行结果生成 verification hint，
    // 下一轮 LLM iteration 的 system prompt 会注入这些 hint 引导模型 trust-but-verify
    try {
      const args = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
      this.recordToolHint(call.name, args, result.result, result.status);
    } catch {
      /* arguments 解析失败，hint 跳过——_executeToolInner 已经把这种情况返回 error */
    }

    // v0.4-K PostToolUse hook：注入 stdout 到下轮上下文（PostToolUse 不能 block，
    // 工具已经执行了；仅用于 telemetry / 额外 context）
    if (this.hooksConfig?.PostToolUse?.length) {
      try {
        const parsedArgs = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
        const postResult = await runHooks(this.hooksConfig, {
          type: 'PostToolUse',
          toolName: call.name,
          toolArgs: parsedArgs,
          toolStatus: result.status,
          toolResultSnippet: result.result.slice(0, 500),
          toolDurationMs: Date.now() - startedAt,
          employeeId: this.employee.id,
          roleId: this.role.id,
          permissionMode: this.permissionMode,
          timestamp: new Date().toISOString(),
        });
        for (const inj of postResult.injections) {
          this.pendingVerificationHints.push(`[PostToolUse hook] ${inj}`);
        }
      } catch (err) {
        console.warn('[hooks] PostToolUse failed (continuing):', err);
      }
    }
    return result;
  }

  /**
   * v0.4-V：fire SessionStart hook（init() 末尾调）。
   * 一个 employee runtime 首次创建 + init 完成时触发一次。
   */
  private async fireSessionStartHook(): Promise<void> {
    if (!this.hooksConfig?.SessionStart?.length) return;
    try {
      await runHooks(this.hooksConfig, {
        type: 'SessionStart',
        employeeId: this.employee.id,
        employeeName: this.employee.name,
        roleId: this.role.id,
        roleName: this.role.name,
        historyMessageCount: this.messages.length,
        permissionMode: this.permissionMode,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('[hooks] SessionStart failed (non-blocking):', err);
    }
  }

  /**
   * v0.4-V：fire Stop hook（agent turn 结束，streaming → false 后调）。
   */
  private async fireStopHook(iterations: number, toolCallCount: number, durationMs: number): Promise<void> {
    if (!this.hooksConfig?.Stop?.length) return;
    try {
      await runHooks(this.hooksConfig, {
        type: 'Stop',
        iterations,
        toolCallCount,
        durationMs,
        employeeId: this.employee.id,
        roleId: this.role.id,
        permissionMode: this.permissionMode,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('[hooks] Stop failed (non-blocking):', err);
    }
  }

  /**
   * v0.4-V：fire SubagentStop hook（spawn_subagent 完成时调，含同步 + bg 两种）。
   */
  private async fireSubagentStopHook(
    subagentId: string,
    subagentType: string,
    task: string,
    status: 'done' | 'error' | 'killed',
    resultSnippet: string,
    durationMs: number,
  ): Promise<void> {
    if (!this.hooksConfig?.SubagentStop?.length) return;
    try {
      await runHooks(this.hooksConfig, {
        type: 'SubagentStop',
        subagentId,
        subagentType,
        task,
        status,
        resultSnippet: resultSnippet.slice(0, 500),
        durationMs,
        parentEmployeeId: this.employee.id,
        parentRoleId: this.role.id,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('[hooks] SubagentStop failed (non-blocking):', err);
    }
  }

  /**
   * v0.4 Agent 心法 A2：根据 tool 类型推 verification hint 进 pendingVerificationHints。
   * 选择性触发 — 只对副作用工具 / 拿到结果待验证的工具加，避免噪声。
   */
  private recordToolHint(
    toolName: string,
    args: Record<string, unknown>,
    resultText: string,
    status: ToolCallRecord['status'],
  ): void {
    // 失败的工具不加 verify hint（L2 第 2 条失败处理协议已经引导换策略）
    if (status === 'error' || status === 'denied') return;

    if (toolName === 'edit_file' && resultText.includes('编辑成功')) {
      const p = typeof args.path === 'string' ? args.path : '?';
      this.pendingVerificationHints.push(
        `刚 edit_file 改了 \`${p}\` 1 处。考虑：read_file 一眼确认目标段确实被改成你想要的样子（trust but verify 铁律）。`,
      );
    } else if (toolName === 'write_file' && resultText.includes('写入成功')) {
      const p = typeof args.path === 'string' ? args.path : '?';
      this.pendingVerificationHints.push(
        `刚 write_file 写到 \`${p}\`。考虑：read_file 确认内容正确（不是空 / 不是上一版没保存）。`,
      );
    } else if (toolName === 'run_command') {
      // handleRunCommand 输出格式包含 "退出码：X"
      const exitMatch = resultText.match(/退出码：(\S+)/);
      if (exitMatch && exitMatch[1] !== '0' && exitMatch[1] !== '未知') {
        this.pendingVerificationHints.push(
          `刚 run_command 失败（退出码 ${exitMatch[1]}）。读 stderr 分析根因决定下一步——**不要**直接换 flag 重跑，多半是路径/配置/依赖问题。同样失败 2 次必须换策略。`,
        );
      }
    } else if (toolName === 'web_search' && !resultText.startsWith('错误')) {
      this.pendingVerificationHints.push(
        `刚 web_search 拿到结果列表。**至少 web_fetch 1 个结果读正文再答**，不要只看 title/snippet 凭印象（grounding 铁律）。`,
      );
    } else if (toolName === 'screen_capture' && resultText.startsWith(SCREENSHOT_INLINE_MARKER)) {
      this.pendingVerificationHints.push(
        `刚 screen_capture 拿到屏幕图。**真看图描述当前屏幕状态**（窗口、UI 元素位置）再决定下一步动作，不要凭"我截了所以我知道"假装看到。`,
      );
    }
    // 防爆 cap：最多保留最近 5 条 hint，超出 drop 旧的（避免一个 turn 跑 20+ 工具
    // 时 prompt 被淹）
    if (this.pendingVerificationHints.length > 5) {
      this.pendingVerificationHints = this.pendingVerificationHints.slice(-5);
    }
  }

  private async _executeToolInner(
    call: StreamedToolCall,
  ): Promise<{ status: ToolCallRecord['status']; result: string }> {
    // v0.4 E：MCP 工具优先识别（mcp:server:tool 前缀）
    const mcpParsed = parseMcpToolName(call.name);
    if (mcpParsed) {
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(call.arguments || '{}');
      } catch {
        return { status: 'error', result: `MCP 工具 ${call.name} 参数 JSON 解析失败：${call.arguments}` };
      }
      try {
        const result = await callMcpTool(mcpParsed.server, mcpParsed.tool, args);
        const text = mcpCallResultToText(result);
        return {
          status: result.isError ? 'error' : 'done',
          result: text,
        };
      } catch (err) {
        return { status: 'error', result: `MCP 调用失败：${(err as Error).message}` };
      }
    }
    const def = getToolDef(call.name);
    if (!def) {
      return { status: 'error', result: `未知工具：${call.name}` };
    }

    let args: Record<string, unknown>;
    try {
      args = JSON.parse(call.arguments || '{}');
    } catch {
      return { status: 'error', result: `参数 JSON 格式错误：${call.arguments}` };
    }

    if (def.sensitive) {
      const requester = this.permissionRequester;
      if (!requester) {
        return { status: 'denied', result: '当前会话没有权限请求器，敏感工具被拒' };
      }
      const allowed = await requester(def, args, this.employee.id);
      if (!allowed) {
        return { status: 'denied', result: '用户拒绝了这次工具调用' };
      }
    }

    try {
      const ctx: ToolContext = {
        employeeId: this.employee.id,
        llmConfig: this.llmConfig,
        requestPermission: async () => true, // 工具内部不需要再请求
        workspaceDir: this.workspaceDir ?? undefined,
      };

      // ========== 需要 runtime 状态的特判工具 ==========

      if (call.name === 'save_note') {
        const key = typeof args.key === 'string' ? args.key : '';
        const value = typeof args.value === 'string' ? args.value : '';
        if (!key || !value) {
          return { status: 'error', result: '参数不全，key 和 value 都要有' };
        }
        this.memory = { ...this.memory, [key]: value };
        await saveMemory(this.employee.id, this.memory);
        return { status: 'done', result: `已记住：${key}` };
      }

      // ===== v0.3.0：invoke_skill 模型自调 skill =====
      if (call.name === 'invoke_skill') {
        const slug = typeof args.slug === 'string' ? args.slug : '';
        const params: Record<string, string> = (typeof args.params === 'object' && args.params !== null)
          ? args.params as Record<string, string>
          : {};
        if (!slug) return { status: 'error', result: 'slug 不能为空（应该传 "tour" 而非 "/tour"）' };

        const skills = this.role.skills || [];
        const skill = skills.find((s) => s.slug === slug);
        if (!skill) {
          const available = skills
            .filter((s) => !!s.whenToUse && !s.disableModelInvocation)
            .map((s) => '/' + s.slug)
            .join(', ');
          return {
            status: 'error',
            result: `找不到 skill "${slug}"。当前可调的：${available || '(无可调 skill)'}`,
          };
        }
        if (skill.disableModelInvocation) {
          return {
            status: 'denied',
            result: `skill /${slug} 设为禁止模型自调（disableModelInvocation=true）。请用自然语言提示用户主动 /${slug} 召唤。`,
          };
        }

        // 强副作用 → 不立即执行，登记到 pendingSkillConfirms 让 UI 弹 B 模式确认卡片
        if (skill.sideEffects === 'high') {
          this.pendingSkillConfirms = [
            ...this.pendingSkillConfirms,
            {
              tcId: call.id,
              slug,
              name: skill.name,
              description: skill.description,
              params,
            },
          ];
          this.updateUI({ pendingSkillConfirms: this.pendingSkillConfirms });
          return {
            status: 'done',
            result:
              `已请求用户确认是否执行 skill /${slug}（强副作用，需要点同意）。`
              + ` 等待用户在 UI 上点同意或跳过。你可以简短告诉用户"我请求了 /${slug}，等你点同意"`
              + ` 或继续别的工作。**不要**在本轮重复调 invoke_skill 同一个 slug。`,
          };
        }

        // v0.3.0 渐进解锁：sideEffects=low 时按 user preference 决定走 silent 或 confirm
        // sideEffects=none 永远 silent（无副作用）
        if (skill.sideEffects === 'low') {
          const { getSkillMode } = await import('./skill-preferences');
          const mode = await getSkillMode(this.employee.id, slug);
          if (mode === 'confirm') {
            // 跟 high 同等待遇登记 pendingSkillConfirms（B 模式卡片）
            this.pendingSkillConfirms = [
              ...this.pendingSkillConfirms,
              {
                tcId: call.id,
                slug,
                name: skill.name,
                description: skill.description,
                params,
              },
            ];
            this.updateUI({ pendingSkillConfirms: this.pendingSkillConfirms });
            return {
              status: 'done',
              result:
                `已请求用户确认 /${slug}（低副作用，但你还没用熟，按 B 模式让用户决定）。`
                + ` 用户连续用过 3 次没取消后此 skill 会自动升 silent 模式。`,
            };
          }
          // mode='silent' → 落到下面正常渲染路径
        }

        // 正常路径（sideEffects=none 或 low+silent）：渲染 promptTemplate 作为 tool result
        let rendered = skill.promptTemplate;
        for (const p of skill.parameters) {
          const v = params[p.name] ?? p.defaultValue ?? '';
          rendered = rendered.split(`{{${p.name}}}`).join(v);
        }
        rendered = rendered.replace(/\{\{[^}]+\}\}/g, '');
        if (skill.outputFormat) {
          rendered += `\n\n输出格式要求：\n${skill.outputFormat}`;
        }
        const fullResult =
          `[skill /${slug} 已触发，下面是渲染后的指令模板]\n\n${rendered}\n\n`
          + `（基于以上指令完成任务后正常给用户答复）`;
        logger.info('skill', `model-invoked /${slug}`, { params, sideEffects: skill.sideEffects });

        // v0.3.0：silent 执行成功记 runCount++ 触发解锁
        void (async () => {
          const { recordSkillRun } = await import('./skill-preferences');
          await recordSkillRun(this.employee.id, slug);
        })().catch(() => { /* 偏好记录失败不影响主流程 */ });

        return { status: 'done', result: fullResult };
      }

      if (call.name === 'todo_add') {
        const subject = typeof args.subject === 'string' ? args.subject : '';
        const description = typeof args.description === 'string' ? args.description : undefined;
        if (!subject.trim()) {
          return { status: 'error', result: 'subject 不能为空' };
        }
        const todo = await addTodo(this.employee.id, { subject, description }, this.conversationId);
        this.notifyTodosChanged();
        return { status: 'done', result: `已添加 todo: [${todo.id}] ${todo.subject}` };
      }

      if (call.name === 'todo_update') {
        const id = typeof args.id === 'string' ? args.id : '';
        if (!id) return { status: 'error', result: 'id 不能为空' };
        const status =
          typeof args.status === 'string' && ['pending', 'in_progress', 'completed'].includes(args.status)
            ? (args.status as TodoStatus)
            : undefined;
        const updated = await updateTodo(this.employee.id, id, {
          status,
          subject: typeof args.subject === 'string' ? args.subject : undefined,
          description: typeof args.description === 'string' ? args.description : undefined,
        }, this.conversationId);
        if (!updated) return { status: 'error', result: `找不到 todo: ${id}` };
        this.notifyTodosChanged();
        return { status: 'done', result: `已更新 todo: ${updated.subject} → ${updated.status}` };
      }

      if (call.name === 'todo_list') {
        const todos = await loadTodos(this.employee.id, this.conversationId);
        if (todos.length === 0) {
          return { status: 'done', result: '当前没有任务' };
        }
        const lines = todos.map((t) => {
          const mark = t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[>]' : '[ ]';
          return `${mark} [${t.id.slice(0, 8)}] ${t.subject}${t.description ? ` — ${t.description}` : ''}`;
        });
        return { status: 'done', result: lines.join('\n') };
      }

      // v0.4 G：todo_write — 原子替换全 todo 列表（核心转换走 applyTodoWrite 纯函数便于单测）
      if (call.name === 'todo_write') {
        const raw = args.todos;
        if (!Array.isArray(raw)) {
          return { status: 'error', result: 'todos 必须是数组' };
        }
        const existing = await loadTodos(this.employee.id, this.conversationId);
        const { next, created, updated, removed } = applyTodoWrite(
          existing,
          raw as Array<{ id?: string; subject: string; description?: string; status?: TodoStatus }>,
        );
        await saveTodos(this.employee.id, next, this.conversationId);
        this.notifyTodosChanged();
        const summary = `已重写 todo 列表：${next.length} 条（新增 ${created}，更新 ${updated}，删除 ${removed}）`;
        const lines = next.map((t) => {
          const mark = t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[>]' : '[ ]';
          return `${mark} [${t.id.slice(0, 8)}] ${t.subject}`;
        });
        return { status: 'done', result: `${summary}\n${lines.join('\n')}` };
      }

      // v0.4-L: MCP resources / read
      if (call.name === 'mcp_list_resources') {
        const all = getAllCachedMcpResources();
        if (all.length === 0) {
          return { status: 'done', result: '当前无 MCP server 暴露 resources（servers 未配置 / 不支持 resources / 列表为空）' };
        }
        const lines = all.map((r) => {
          const tags: string[] = [`[${r.server}]`];
          if (r.mimeType) tags.push(r.mimeType);
          return `- ${tags.join(' ')} ${r.uri}${r.name ? ` (${r.name})` : ''}${r.description ? ` — ${r.description}` : ''}`;
        });
        return { status: 'done', result: `${all.length} 个 resources：\n${lines.join('\n')}` };
      }
      if (call.name === 'mcp_read_resource') {
        const server = typeof args.server === 'string' ? args.server : '';
        const uri = typeof args.uri === 'string' ? args.uri : '';
        if (!server || !uri) return { status: 'error', result: 'server 和 uri 都必填' };
        try {
          const result = await readMcpResource(server, uri);
          const parts: string[] = [];
          for (const c of (result.contents || [])) {
            if (c.text) parts.push(c.text);
            else if (c.blob) parts.push(`[binary content, length ${c.blob.length} bytes (base64)]`);
          }
          if (parts.length === 0) return { status: 'done', result: '(resource 内容为空)' };
          return { status: 'done', result: parts.join('\n\n---\n\n') };
        } catch (err) {
          return { status: 'error', result: `读 resource 失败：${(err as Error).message}` };
        }
      }
      // v0.4-N: MCP prompts agent 集成
      if (call.name === 'mcp_list_prompts') {
        const all = getAllCachedMcpPrompts();
        if (all.length === 0) {
          return { status: 'done', result: '当前无 MCP server 暴露 prompts（servers 未配置 / 不支持 prompts / 列表为空）' };
        }
        const lines = all.map((p) => {
          const argList = (p.arguments || []).map((a) => `${a.name}${a.required ? '!' : '?'}`).join(',');
          const argStr = argList ? ` (${argList})` : '';
          return `- [${p.server}] ${p.name}${argStr}${p.description ? ` — ${p.description}` : ''}`;
        });
        return { status: 'done', result: `${all.length} 个 prompts：\n${lines.join('\n')}` };
      }
      // v0.5.1-I: ToolSearch lazy MCP
      if (call.name === 'mcp_search_tools') {
        const query = typeof args.query === 'string' ? args.query : undefined;
        const { searchMcpToolsCatalog } = await import('./mcp');
        const matches = searchMcpToolsCatalog(query);
        if (matches.length === 0) {
          return { status: 'done', result: query ? `无匹配 "${query}" 的 MCP tool` : '当前无 MCP server tools 缓存' };
        }
        const lines = matches.map((m) => `- [${m.server}] ${m.name}${m.description ? ` — ${m.description}` : ''}`);
        const head = query ? `${matches.length} 个 MCP tool 匹配 "${query}":` : `${matches.length} 个 MCP tool 可用:`;
        return { status: 'done', result: `${head}\n${lines.join('\n')}` };
      }
      if (call.name === 'mcp_invoke_tool') {
        const server = typeof args.server === 'string' ? args.server : '';
        const toolName = typeof args.name === 'string' ? args.name : '';
        const toolArgs = (args.args && typeof args.args === 'object') ? args.args as Record<string, unknown> : {};
        if (!server || !toolName) return { status: 'error', result: 'server + name 必填' };
        try {
          const { callMcpTool, getCachedMcpTool, mcpCallResultToText } = await import('./mcp');
          const cached = getCachedMcpTool(server, toolName);
          if (!cached) return { status: 'error', result: `MCP tool ${server}:${toolName} 不存在或 server 未启动` };
          const result = await callMcpTool(server, toolName, toolArgs);
          const text = mcpCallResultToText(result);
          if (result.isError) return { status: 'error', result: text };
          return { status: 'done', result: text.slice(0, 8000) + (text.length > 8000 ? '\n... (截断)' : '') };
        } catch (err) {
          return { status: 'error', result: `调用 MCP tool 失败: ${(err as Error).message}` };
        }
      }

      // v0.5-δ: saved workflows
      if (call.name === 'save_workflow_script') {
        const name = typeof args.name === 'string' ? args.name : '';
        const script = typeof args.script === 'string' ? args.script : '';
        const description = typeof args.description === 'string' ? args.description : undefined;
        try {
          const { saveWorkflow } = await import('./workflow');
          const saved = await saveWorkflow(name, script, description);
          return { status: 'done', result: `已保存 workflow "${saved.name}" (runCount=${saved.runCount})` };
        } catch (err) {
          return { status: 'error', result: `save 失败: ${(err as Error).message}` };
        }
      }
      if (call.name === 'list_saved_workflows') {
        try {
          const { listSavedWorkflows } = await import('./workflow');
          const list = await listSavedWorkflows();
          if (list.length === 0) return { status: 'done', result: '暂无已保存 workflow' };
          const lines = list.map((w) => {
            const desc = w.description ? ` — ${w.description}` : '';
            return `- /${w.name}${desc} (runCount=${w.runCount}, updated=${w.updatedAt.slice(0, 10)})`;
          });
          return { status: 'done', result: `${list.length} 个已保存 workflow:\n${lines.join('\n')}` };
        } catch (err) {
          return { status: 'error', result: `list 失败: ${(err as Error).message}` };
        }
      }
      if (call.name === 'run_saved_workflow') {
        const name = typeof args.name === 'string' ? args.name : '';
        try {
          const { loadWorkflow, saveWorkflow, executeWorkflow } = await import('./workflow');
          const saved = await loadWorkflow(name);
          if (!saved) return { status: 'error', result: `saved workflow "${name}" 不存在` };
          // 重 save 更新 runCount + updatedAt
          await saveWorkflow(name, saved.script, saved.description);
          const wfStartedAt = Date.now();
          const result = await executeWorkflow({
            script: saved.script,
            employee: this.employee,
            role: this.role,
            llmConfig: this.llmConfig,
            deps: this.deps,
          });
          const wfDur = Date.now() - wfStartedAt;
          const resultStr = typeof result.result === 'string' ? result.result : JSON.stringify(result.result, null, 2);
          if (result.error) {
            return { status: 'error', result: `saved workflow "${name}" 失败 ${wfDur}ms:\n${result.error}` };
          }
          return {
            status: 'done',
            result: `saved workflow "${name}" 完成 ${wfDur}ms ${result.totalAgents} agent\n${resultStr.slice(0, 3000)}${resultStr.length > 3000 ? '\n... (截断)' : ''}`,
          };
        } catch (err) {
          return { status: 'error', result: `run 失败: ${(err as Error).message}` };
        }
      }

      // v0.5-γ: Dynamic Workflows
      if (call.name === 'run_workflow_script') {
        const script = typeof args.script === 'string' ? args.script : '';
        if (!script.trim()) return { status: 'error', result: 'script 必填' };
        const description = typeof args.description === 'string' ? args.description : '';
        try {
          const { executeWorkflow } = await import('./workflow');
          const wfStartedAt = Date.now();
          // 进度回调：累计前 10 条 + 末尾 5 条 transcript（防淹）
          const result = await executeWorkflow({
            script,
            employee: this.employee,
            role: this.role,
            llmConfig: this.llmConfig,
            deps: this.deps,
            // 不传 onProgress（reserve for UI；MVP 取 transcript 一次性返回）
          });
          const wfDur = Date.now() - wfStartedAt;
          const transcriptSummary = result.transcript.length <= 15
            ? result.transcript.map((e) => `[${e.level}] ${e.message}`).join('\n')
            : [
                ...result.transcript.slice(0, 10).map((e) => `[${e.level}] ${e.message}`),
                `... (${result.transcript.length - 15} 条中间日志省略) ...`,
                ...result.transcript.slice(-5).map((e) => `[${e.level}] ${e.message}`),
              ].join('\n');
          const resultStr = typeof result.result === 'string'
            ? result.result
            : JSON.stringify(result.result, null, 2);
          if (result.error) {
            return {
              status: 'error',
              result: `workflow 执行失败 ${wfDur}ms (${result.totalAgents} agent):\n${result.error}\n\n--- transcript ---\n${transcriptSummary}`,
            };
          }
          return {
            status: 'done',
            result: `workflow 完成 ${wfDur}ms ${result.totalAgents} agent${description ? ` (${description})` : ''}\n\n--- result ---\n${resultStr.slice(0, 4000)}${resultStr.length > 4000 ? '\n... (截断)' : ''}\n\n--- transcript ---\n${transcriptSummary}`,
          };
        } catch (err) {
          return { status: 'error', result: `workflow 调用失败: ${(err as Error).message}` };
        }
      }

      // v0.5-α: MCP SSE notifications drain
      if (call.name === 'mcp_drain_notifications') {
        const server = typeof args.server === 'string' ? args.server : '';
        if (!server) return { status: 'error', result: 'server 必填' };
        try {
          const { drainMcpNotifications } = await import('./mcp');
          const list = await drainMcpNotifications(server);
          if (list.length === 0) {
            return { status: 'done', result: `(${server} 当前无累积 notification)` };
          }
          const lines = list.map((n, i) => {
            const obj = n as { method?: string; params?: unknown };
            const method = obj?.method || '?';
            const paramStr = obj?.params ? JSON.stringify(obj.params).slice(0, 200) : '';
            return `${i + 1}. method=${method}${paramStr ? ` params=${paramStr}` : ''}`;
          });
          return { status: 'done', result: `${list.length} 条 notification（已 drain）：\n${lines.join('\n')}` };
        } catch (err) {
          return { status: 'error', result: `drain 失败：${(err as Error).message}` };
        }
      }
      if (call.name === 'mcp_use_prompt') {
        const server = typeof args.server === 'string' ? args.server : '';
        const name = typeof args.name === 'string' ? args.name : '';
        const promptArgs = (args.args && typeof args.args === 'object' && args.args !== null)
          ? args.args as Record<string, unknown>
          : {};
        if (!server || !name) return { status: 'error', result: 'server 和 name 都必填' };
        try {
          const result = await getMcpPrompt(server, name, promptArgs);
          const parts: string[] = [];
          if (result.description) parts.push(`// ${result.description}\n`);
          for (const m of (result.messages || [])) {
            const text = m.content?.text || '';
            parts.push(`【${m.role}】 ${text}`);
          }
          if (parts.length === 0) return { status: 'done', result: '(prompt 渲染为空)' };
          return { status: 'done', result: parts.join('\n\n') };
        } catch (err) {
          return { status: 'error', result: `渲染 prompt 失败：${(err as Error).message}` };
        }
      }

      // v0.4 I/J：schedule_wakeup — 定时唤醒 employee（everyMs 或 cron）
      if (call.name === 'schedule_wakeup') {
        const fireAtMs = typeof args.fireAtMs === 'number' ? args.fireAtMs : 0;
        if (fireAtMs <= Date.now()) {
          return { status: 'error', result: 'fireAtMs 必须大于当前时间（毫秒 timestamp）' };
        }
        const prompt = typeof args.prompt === 'string' ? args.prompt : '';
        if (!prompt.trim()) return { status: 'error', result: 'prompt 不能为空' };
        const recurrenceMs = typeof args.recurrenceMs === 'number' && args.recurrenceMs > 0
          ? args.recurrenceMs
          : undefined;
        const cronExpr = typeof args.cronExpr === 'string' && args.cronExpr.trim()
          ? args.cronExpr.trim()
          : undefined;
        const description = typeof args.description === 'string' ? args.description : undefined;
        // cron 优先于 everyMs（v0.4-J）
        const recurrence = cronExpr
          ? { cron: cronExpr }
          : recurrenceMs
            ? { everyMs: recurrenceMs }
            : null;
        try {
          const { addSchedule } = await import('./scheduler');
          const sched = await addSchedule({
            employeeId: this.employee.id,
            prompt,
            fireAt: fireAtMs,
            recurrence,
            description,
          });
          const when = new Date(fireAtMs).toLocaleString('zh-CN');
          const tail = cronExpr
            ? `（cron "${cronExpr}"）`
            : recurrenceMs
              ? `（每 ${Math.round(recurrenceMs / 1000)}s 重复，最小 clamp 60s）`
              : '（一次性）';
          return {
            status: 'done',
            result: `已 schedule [${sched.id.slice(0, 8)}] 在 ${when} 触发 ${tail}\nPrompt: ${prompt.slice(0, 100)}${prompt.length > 100 ? '…' : ''}`,
          };
        } catch (err) {
          return { status: 'error', result: `schedule 写入失败：${(err as Error).message}` };
        }
      }

      // v0.4-T2: bg sub-agent 查询工具
      if (call.name === 'read_subagent_status') {
        const subagentId = typeof args.subagent_id === 'string' ? args.subagent_id : '';
        if (!subagentId) return { status: 'error', result: 'subagent_id 必填' };
        const { getBgSubagent } = await import('./bg-subagent');
        const rec = getBgSubagent(subagentId);
        if (!rec) return { status: 'error', result: `bg subagent ${subagentId} 不存在` };
        const parts: string[] = [
          `subagent_id: ${rec.id}`,
          `type: ${rec.subagentType}`,
          `status: ${rec.status}`,
        ];
        if (rec.durationMs !== undefined) parts.push(`耗时：${rec.durationMs}ms`);
        if (rec.task) parts.push(`task: ${rec.task.slice(0, 100)}${rec.task.length > 100 ? '…' : ''}`);
        if (rec.status === 'done' && rec.result) {
          parts.push('', '--- 结果 ---', rec.result);
        } else if (rec.status === 'error' && rec.error) {
          parts.push('', '--- 错误 ---', rec.error);
        } else if (rec.status === 'running') {
          parts.push('（还在跑，稍后再查）');
        }
        return { status: 'done', result: parts.join('\n') };
      }
      if (call.name === 'kill_subagent') {
        const subagentId = typeof args.subagent_id === 'string' ? args.subagent_id : '';
        if (!subagentId) return { status: 'error', result: 'subagent_id 必填' };
        const { killBgSubagent } = await import('./bg-subagent');
        const ok = killBgSubagent(subagentId);
        return ok
          ? { status: 'done', result: `已 kill bg subagent ${subagentId}` }
          : { status: 'error', result: `bg subagent ${subagentId} 不存在` };
      }
      if (call.name === 'list_subagents') {
        const { listBgSubagents } = await import('./bg-subagent');
        const list = listBgSubagents();
        if (list.length === 0) return { status: 'done', result: '当前没有 bg sub-agent' };
        const lines = list.map((r) => {
          const tag = r.status === 'running' ? '[运行]' : r.status === 'done' ? '[完成]' : r.status === 'killed' ? '[killed]' : '[error]';
          const dur = r.durationMs !== undefined ? ` ${r.durationMs}ms` : '';
          const taskShort = r.task.length > 60 ? r.task.slice(0, 60) + '…' : r.task;
          return `${tag} ${r.id}${dur} (type=${r.subagentType})\n  ${taskShort}`;
        });
        return { status: 'done', result: `${list.length} 个 bg sub-agent：\n\n${lines.join('\n\n')}` };
      }

      // v0.4 H/O/T2：spawn_subagent — ephemeral sub-runtime（fork 当前角色 + 临时 employee）
      if (call.name === 'spawn_subagent') {
        if (this.currentChainDepth >= MAX_DELEGATE_DEPTH) {
          return {
            status: 'error',
            result: `spawn 深度已到上限 ${MAX_DELEGATE_DEPTH}，不能再继续嵌套（避免死循环）`,
          };
        }
        const task = typeof args.task === 'string' ? args.task : '';
        if (!task.trim()) return { status: 'error', result: 'task 不能为空' };
        const subagentType = typeof args.subagent_type === 'string' ? args.subagent_type : 'general';
        // v0.8 角色飞轮：可选给临时 worker 起名 + 人设，便于活动流显示真名 + 用户「另存为角色」
        const personaName = typeof args.persona_name === 'string' ? args.persona_name.trim() : '';
        const personaPrompt = typeof args.persona_prompt === 'string' ? args.persona_prompt.trim() : '';
        // v0.4-O: 扩展 catalog 到 5 类
        const SUBAGENT_PRESETS: Record<string, { addendum: string; mode: 'plan' | 'inherit' }> = {
          general: { addendum: '', mode: 'inherit' },
          explore: {
            addendum: '# 你是 explore 子 agent\n\n你的任务是做 **read-only 调研** —— 探索文件 / 搜索 / 读代码，但**不能动任何状态**（plan 模式已禁掉 write/exec 工具）。完成后输出一段简洁的调研结论给父 agent。',
            mode: 'plan',
          },
          researcher: {
            addendum: '# 你是 researcher 子 agent\n\n你的任务是**多源调研**。重点用 `web_search` 拿多个 source，每个用 `web_fetch` 读正文（grounding 铁律），然后**比对、综合、给出有引用的结论**。绝不凭印象编。完成后输出：核心结论 + 关键 evidence 引用 + 不确定/需进一步调研的项。',
            mode: 'plan',
          },
          'code-reviewer': {
            addendum: '# 你是 code-reviewer 子 agent\n\n你的任务是 **review 代码**。重点用 `glob_files` 找相关文件、`read_file` 读关键文件、`grep_content` 查找模式。完成后输出：1) 整体评估（设计/可读/正确性）；2) 关键问题清单（按严重度排序：🔴 必修 / 🟡 建议 / 🟢 nit）；3) 推荐改动思路。**不要直接改文件**（你在 plan 模式无 edit_file 权限），把建议交给父 agent 决定。',
            mode: 'plan',
          },
          planner: {
            addendum: '# 你是 planner 子 agent\n\n你的任务是**为父 agent 出可执行 plan**。先用 `read_file` / `web_search` / `grep_content` 等只读工具搞清现状和约束，然后用 `todo_write` 一次原子写入 3-7 步详细 plan（每步动词开头，明确做什么 + 用哪个工具 + expected outcome）。完成后输出：plan 总览 + 每步 rationale + 关键风险/未知。父 agent 看到后会决定执行还是调整。',
            mode: 'plan',
          },
        };
        const preset = SUBAGENT_PRESETS[subagentType];
        if (!preset) {
          return {
            status: 'error',
            result: `subagent_type 不支持："${subagentType}"。可选：${Object.keys(SUBAGENT_PRESETS).join(' / ')}`,
          };
        }

        // 临时 employee：随机 id 隔离 messages/history（落盘到 ephemeral-* 目录，
        // 是 leak 但不影响主 employee 状态；v0.4.1+ 加 cleanup job）
        const ephemeralEmp: Employee = {
          ...this.employee,
          id: `ephemeral-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
          name: personaName || `${this.employee.name} [sub:${subagentType}]`,
          // 起了名就给个独立首字头像，活动流里一眼区分；否则沿用父头像
          avatar: personaName ? personaName[0] : this.employee.avatar,
        };

        const sub = new DuckRuntime(this.role, ephemeralEmp, this.llmConfig);
        if (this.permissionRequester) {
          sub.setPermissionRequester(this.permissionRequester);
        }
        sub.setDeps(this.deps);
        sub.setInheritedChain(this.currentChainId, this.currentChainDepth + 1);
        sub.setWorkspaceDir(this.workspaceDir); // 工位继承：子 agent 在同一张桌上干活
        // v0.8 工作台：子 agent 动作冒泡到本 runtime 的 activity 流（以 ephemeral 身份显示为子 worker）
        sub.setActivitySink((e) => this.ingestActivity(e));
        sub.setParentAgentId(this.employee.id);
        // v0.4-O: preset.mode = 'plan' 强制 plan 模式；'inherit' 继承父权限模式
        const subMode = preset.mode === 'plan' ? 'plan' : this.permissionMode;
        sub.setPermissionMode(subMode);

        // v0.5.1-N: isolation:worktree —— 给 sub 一份独立 git worktree
        const isolation = typeof args.isolation === 'string' ? args.isolation : 'inherit';
        let worktreePath: string | null = null;
        let isolationAddendum = '';
        if (isolation === 'worktree') {
          try {
            const { invoke } = await import('@tauri-apps/api/core');
            const ts = Date.now();
            const slug = `wf-iso-${ts}-${Math.random().toString(36).slice(2, 8)}`;
            // 跨平台 tmp 目录：mac/Linux /tmp，Windows %TEMP%
            const pathCmd = await invoke<{ stdout: string; exit_code: number | null }>('run_command', {
              command: 'git rev-parse --is-inside-work-tree 2>/dev/null && git rev-parse --show-toplevel',
            }).catch(() => ({ stdout: '', exit_code: 1 }));
            if (pathCmd.exit_code !== 0 || !pathCmd.stdout.trim()) {
              return { status: 'error', result: 'isolation=worktree 失败：当前 cwd 不在 git 仓库内' };
            }
            const repoRoot = pathCmd.stdout.trim().split('\n').pop()!.trim();
            // 决定 worktree 落点 — POSIX shell 用 TMPDIR 或 /tmp（mac/Linux 优先支持，Windows 待 v0.5.2 加 %TEMP% 路径）
            const tmpBase = await invoke<{ stdout: string }>('run_command', {
              command: 'printf "%s" "${TMPDIR:-/tmp}"',
            }).catch(() => ({ stdout: '/tmp' }));
            const tmpDir = (tmpBase.stdout || '/tmp').trim().replace(/\/$/, '');
            worktreePath = `${tmpDir}/duck-worktrees/${slug}`;
            // 确保父目录存在
            await invoke('run_command', { command: `mkdir -p "${tmpDir}/duck-worktrees"` }).catch(() => {});
            const wtRes = await invoke<{ stdout: string; stderr: string; exit_code: number | null }>('run_command', {
              command: `git worktree add "${worktreePath}" HEAD 2>&1`,
              workDir: repoRoot,
            });
            if (wtRes.exit_code !== 0) {
              return { status: 'error', result: `git worktree add 失败:\n${wtRes.stderr || wtRes.stdout}` };
            }
            isolationAddendum = `\n\n# 🔒 隔离 worktree\n\n你的 **独立 cwd**：\`${worktreePath}\`\n\n所有 \`run_command\` 必须显式传 \`work_dir="${worktreePath}"\`；\n所有 \`read_file\`/\`edit_file\`/\`write_file\`/\`glob_files\`/\`grep_content\` 路径请用 **${worktreePath}/...** 全路径。\n\n父 agent 的源仓库在 \`${repoRoot}\` —— 你在这个 worktree 改动**不影响**父分支。完成后父会自动 \`git status\` 检查：干净则删 worktree，有改动则保留路径给 user 决定 merge。`;
          } catch (err) {
            return { status: 'error', result: `isolation=worktree 准备失败：${(err as Error).message}` };
          }
        }

        // v0.4-O: addendum 拼在 task 前作为 user message 一部分给 sub 看
        const personaAddendum = personaPrompt
          ? `# 你是「${personaName || '临时成员'}」\n\n${personaPrompt}\n\n`
          : '';
        const finalTask = `${personaAddendum}${preset.addendum}${isolationAddendum}\n\n## 用户给你的任务\n\n${task}`.trim().replace(/^\n+/, '');

        // v0.4-T2/T3: run_in_background 模式
        const runInBackground = args.run_in_background === true;
        if (runInBackground) {
          const { checkBgCapacity, createBgSubagentRecord, completeBgSubagent, failBgSubagent } = await import('./bg-subagent');
          const cap = checkBgCapacity();
          if (!cap.ok) return { status: 'error', result: cap.reason || 'bg capacity check failed' };
          // v0.4-T3: 把 parent runtime 的 pushVerificationHint 当 notify callback，
          // sub 完成/失败时 parent 下轮 iteration 看到 system-reminder
          const notifyParent = (msg: string) => {
            this.pendingVerificationHints.push(msg);
            // cap 5 条防淹（同 recordToolHint 的约束）
            if (this.pendingVerificationHints.length > 5) {
              this.pendingVerificationHints = this.pendingVerificationHints.slice(-5);
            }
          };
          const record = createBgSubagentRecord(subagentType, task, sub, notifyParent);
          const bgStartAt = Date.now();
          // fire-and-forget; 完成时更新 record + 通知 parent + fire SubagentStop hook
          (async () => {
            try {
              await sub.init();
              const subMsg = await sub.send(finalTask, () => {}, []);
              const resultText = subMsg.content || '(sub 无文本输出)';
              completeBgSubagent(record.id, resultText);
              // v0.4-V: SubagentStop hook (bg 路径)
              void this.fireSubagentStopHook(
                record.id,
                subagentType,
                task,
                'done',
                resultText,
                Date.now() - bgStartAt,
              );
              // v0.5.1-Q: 桌宠 ambient — bg subagent 完成
              try { emitPetBgTaskDone('subagent', record.id, resultText); } catch { /* ignore */ }
            } catch (err) {
              const errMsg = (err as Error).message;
              failBgSubagent(record.id, errMsg);
              void this.fireSubagentStopHook(
                record.id,
                subagentType,
                task,
                'error',
                errMsg,
                Date.now() - bgStartAt,
              );
            } finally {
              // 临时 runtime 落盘跑完即清（结果已在 record/父消息里，不需要留盘）
              cleanupEphemeralEmployeeData(ephemeralEmp.id).catch(() => {});
            }
          })();
          return {
            status: 'done',
            result: `已后台启动 sub-agent\nsubagent_id: ${record.id}\ntype: ${subagentType}\nmode: ${subMode}\n\n注意：后台模式是"发了就散"——只有你**本轮之后还继续干别的活**时，sub 完成的结果才会自动带进后续轮次；如果你这轮就收尾了，结果得等用户下次回来（或你主动 read_subagent_status）才看得到。**想等这批子 agent 全部跑完再一起汇总给用户，别用后台模式——改成在一条回复里一次性发出多个同步 spawn_subagent（不加 run_in_background），系统会并发跑完把结果一起给你。** 查进度：read_subagent_status("${record.id}")；杀掉：kill_subagent。`,
          };
        }

        const syncStartAt = Date.now();
        try {
          await sub.init();
          const subMsg = await sub.send(finalTask, () => {}, []);
          // v0.4-V: SubagentStop hook (同步路径)
          void this.fireSubagentStopHook(
            ephemeralEmp.id,
            subagentType,
            task,
            'done',
            subMsg.content || '',
            Date.now() - syncStartAt,
          );
          // v0.5.1-N: 跑完检测 worktree git status；干净删除 / 脏保留
          let isolationReport = '';
          if (worktreePath) {
            try {
              const { invoke } = await import('@tauri-apps/api/core');
              const statusRes = await invoke<{ stdout: string; exit_code: number | null }>('run_command', {
                command: 'git status --porcelain',
                workDir: worktreePath,
              });
              const dirty = (statusRes.stdout || '').trim().length > 0;
              if (dirty) {
                isolationReport = `\n\n---\n🔒 isolation worktree **保留**（有改动）: \`${worktreePath}\`\nuser 可手动检查 / cherry-pick / 之后 \`git worktree remove\` 清理。`;
              } else {
                await invoke<unknown>('run_command', {
                  command: `git worktree remove "${worktreePath}" --force 2>&1`,
                });
                isolationReport = `\n\n---\n🔒 isolation worktree 已自动清理（无改动）`;
              }
            } catch (err) {
              isolationReport = `\n\n---\n🔒 isolation worktree 清理检查失败: ${(err as Error).message}（路径 ${worktreePath}）`;
            }
          }
          return {
            status: 'done',
            result: `[sub-agent type=${subagentType} mode=${subMode} depth=${this.currentChainDepth + 1}${worktreePath ? ' isolated=worktree' : ''}]\n\n${subMsg.content || '(sub 无文本输出)'}${isolationReport}`,
          };
        } catch (err) {
          const errMsg = (err as Error).message;
          void this.fireSubagentStopHook(
            ephemeralEmp.id,
            subagentType,
            task,
            'error',
            errMsg,
            Date.now() - syncStartAt,
          );
          return { status: 'error', result: `sub-agent 执行失败：${errMsg}` };
        } finally {
          // 临时 runtime 落盘跑完即清（结果已并入父消息，不需要留盘）
          cleanupEphemeralEmployeeData(ephemeralEmp.id).catch(() => {});
        }
      }

      if (call.name === 'delegate_to_employee') {
        if (this.currentChainDepth >= MAX_DELEGATE_DEPTH) {
          return {
            status: 'error',
            result: `委派深度已到上限 ${MAX_DELEGATE_DEPTH}，不能再继续嵌套`,
          };
        }
        const task = typeof args.task === 'string' ? args.task : '';
        if (!task.trim()) return { status: 'error', result: 'task 不能为空' };

        const targetId = typeof args.employee_id === 'string' ? args.employee_id : undefined;
        const targetName = typeof args.employee_name === 'string' ? args.employee_name : undefined;

        const allEmps = this.deps.getAllEmployees?.() || [];
        const allRoles = this.deps.getAllRoles?.() || [];
        if (allEmps.length === 0) {
          return { status: 'error', result: '当前 runtime 没注入员工列表，不能委派' };
        }

        let target: Employee | undefined;
        if (targetId) {
          target = allEmps.find((e) => e.id === targetId);
        }
        if (!target && targetName) {
          target = allEmps.find((e) => e.name.includes(targetName));
        }
        if (!target) {
          const list = allEmps.map((e) => `${e.id}(${e.name})`).join(', ');
          return {
            status: 'error',
            result: `找不到目标员工。当前可用员工：${list}`,
          };
        }
        if (target.id === this.employee.id) {
          return { status: 'error', result: '不能委派给自己，会死循环' };
        }
        const targetRole = allRoles.find((r) => r.id === target!.roleId);
        if (!targetRole) {
          return { status: 'error', result: `员工 ${target.name} 的角色 ${target.roleId} 找不到` };
        }

        this.deps.onDelegateStart?.(this.employee, target, task);

        const sub = new DuckRuntime(targetRole, target, this.llmConfig);
        sub.setPermissionRequester(this.permissionRequester);
        sub.setPermissionMode(this.permissionMode);
        sub.setDeps(this.deps);
        // 继承当前 chain —— sub 的所有 telemetry 事件会带同一个 chainId
        // 但 depth+1，这样在 dashboard 上能拼成完整的委派调用链
        sub.setInheritedChain(this.currentChainId, this.currentChainDepth + 1);
        sub.setWorkspaceDir(this.workspaceDir); // 工位继承：子 agent 在同一张桌上干活
        // v0.8 工作台：被委派员工的动作以「它本人的名字+头像」冒泡进 activity 流 —— 这是「有脸的子 agent」
        sub.setActivitySink((e) => this.ingestActivity(e));
        sub.setParentAgentId(this.employee.id);
        await sub.init();

        try {
          const subMsg = await sub.send(task, () => {}, []);
          this.deps.onDelegateDone?.(this.employee, target, task, subMsg.content);
          return {
            status: 'done',
            result: `员工「${target.name}」执行结果：\n\n${subMsg.content}`,
          };
        } catch (err) {
          return { status: 'error', result: `委派失败：${(err as Error).message}` };
        }
      }

      // ========== 纯函数工具 ==========

      const handler = BUILTIN_TOOLS[call.name]?.handler;
      if (!handler) {
        return { status: 'error', result: `工具 ${call.name} 没有实现` };
      }
      const result = await handler(args, ctx);
      return { status: 'done', result };
    } catch (err) {
      return { status: 'error', result: `工具执行失败：${(err as Error).message}` };
    }
  }

  async init(): Promise<Message[]> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      this.memory = await loadMemory(this.employee.id);
      this.messages = await loadHistory(this.employee.id, this.conversationId);
      this.learningState = await loadLearningState(this.employee.id);
      this.currentGoal = await this.loadGoal();
      // 一次性迁移：把老版 KV 里的 learned_good_practice_* / learned_pitfall_*
      // 转到 memdir feedback 类 .md 文件，然后从 this.memory 里删掉。
      // 跑一次就行，失败静默不阻塞启动。
      void this.migrateLegacyLearnedKeys().catch((err) => {
        console.warn('[runtime] legacy memory migration failed:', err);
      });
      this.updateUI({
        messages: this.messages.slice(),
        ready: true,
        feedbackPrompt: this.shouldAskFeedback()
          ? { taskCount: this.learningState.taskCount }
          : null,
      });
      // v0.4-V: SessionStart hook fire-and-forget（init 完成 + hooks 可能 fire 进 fire-and-forget）
      void this.fireSessionStartHook();
      return this.messages;
    })();
    return this.initPromise;
  }

  /**
   * 老 KV 记忆里的 learned_* 条目一次性迁移到 memdir。
   *
   * 触发条件：this.memory 有任何 learned_good_practice_* 或 learned_pitfall_* 键
   * 动作：
   *   1. 每个 key 写成 memdir/feedback_<slug>.md，body 里包一个简化版
   *      "Rule + Why + How to apply"（Why/HowToApply 只能合成，因为老数据
   *      没有这两个字段）
   *   2. 从 this.memory 删除这些 key
   *   3. saveMemory 写回磁盘
   *
   * 一次跑完之后 loadMemory 再也看不到这些 key，migration 就不会重跑。
   */
  private async migrateLegacyLearnedKeys(): Promise<void> {
    const legacyKeys = Object.keys(this.memory).filter(
      (k) =>
        k.startsWith('learned_good_practice') || k.startsWith('learned_pitfall'),
    );
    if (legacyKeys.length === 0) return;
    console.log(`[runtime] migrating ${legacyKeys.length} legacy learned_* entries to memdir`);
    for (const key of legacyKeys) {
      const value = this.memory[key];
      if (!value || typeof value !== 'string') continue;
      const isPositive = key.startsWith('learned_good_practice');
      const tag = isPositive ? 'good-practice' : 'pitfall';
      const dateMatch = key.match(/(\d{4}-\d{2}-\d{2})/);
      const dateSlug = dateMatch ? dateMatch[1] : 'legacy';
      const name = `${tag}-${dateSlug}-migrated`;
      const description = isPositive
        ? `用户确认有效的做法（从老版迁移）：${value.slice(0, 50)}`
        : `用户不满的坑（从老版迁移）：${value.slice(0, 50)}`;
      const body =
        `${value}\n\n`
        + `**Why:** 从达客老版扁平 KV 记忆系统迁移过来，原始反馈的 Why / How to apply 细节已丢失。\n`
        + `**How to apply:** 这条是历史经验，应用前先跟当前场景对照。`;
      const { writeSingleMemory } = await import('./memory');
      await writeSingleMemory(this.employee.id, 'feedback', name, description, body);
      delete this.memory[key];
    }
    await saveMemory(this.employee.id, this.memory);
    console.log('[runtime] legacy memory migration done');
  }

  getLearningState(): LearningState {
    return { ...this.learningState };
  }

  shouldAskFeedback(): boolean {
    return shouldAskFeedback(this.learningState);
  }

  /**
   * 用户提交反馈后调用。会：
   * 1. 记录本次反馈到 log
   * 2. 重置 lastFeedbackAt（避免下次立刻又问）
   * 3. 非 skip 情况下异步蒸馏到 memory
   */
  async submitFeedback(rating: FeedbackRating, comment?: string): Promise<void> {
    this.learningState = {
      ...this.learningState,
      lastFeedbackAt: this.learningState.taskCount,
      feedbackLog: [
        ...this.learningState.feedbackLog,
        { at: Date.now(), rating, comment },
      ].slice(-50),
    };
    await saveLearningState(this.employee.id, this.learningState);
    this.updateUI({ feedbackPrompt: null });
    if (rating === 'positive') emitPetState('feedback-good');

    // 异步蒸馏，不阻塞 UI
    distillFeedback(
      this.employee.id,
      this.llmConfig,
      rating,
      this.messages.slice(-10),
      comment,
    )
      .then(async () => {
        // 蒸馏完重新加载 memory（可能新增了 learned_* 条目）
        this.memory = await loadMemory(this.employee.id);
      })
      .catch(() => {});
  }

  /** 组装 system prompt */
  private buildSystemPrompt(): string {
    const parts: string[] = [];

    // ===== Layer 0：全局纪律 preamble =====
    // 不论角色人设是什么，这段都强制优先注入。核心目的：消除幻觉，
    // 让所有员工反射性用工具、承认不知道、不编造具体事实。
    // 这是达客对齐 Claude Code 级别纪律的关键一层。
    parts.push(groundingPreamble);

    // ===== 当前日期 =====
    // 模型训练数据截止到 2025 年，不注入日期就会以为自己在 2024。
    // Claude Code 也是直接写 "Today's date is ..."，不靠模型调工具。
    const now = new Date();
    const weekday = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
    parts.push(
      `\n\n当前日期：${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日，星期${weekday}。`
      + `\n当前时间：${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}。`
      + `\n在做任何涉及日期的推理时（"还有多久"、"距今几天"），以这个日期为准，不要用训练数据里的时间。`,
    );

    // ===== 工位（会话绑定的工作区文件夹）=====
    if (this.workspaceDir) {
      parts.push(
        `\n\n## 你的工位\n\n本对话绑定了工作区文件夹：\`${this.workspaceDir}\`\n`
        + `- \`run_command\` 不传 work_dir 时默认在工位里执行；文件工具的相对路径也会解析到工位下\n`
        + `- 读写文件优先用工位内的路径；产物（文档/代码/导出）默认放工位里，别散落到别处\n`
        + `- 用户说「这个文件夹 / 这个项目 / 工作区」时，指的就是工位；先 list_directory 工位了解现状再动手\n`
        + `- 用户明确给了工位外的绝对路径时，照常访问，不受限制`,
      );
    }
    parts.push('\n---\n');

    // ===== Layer 0.5：memdir 召回的相关记忆 =====
    // 从员工独立记忆目录里召回跟本次 query 相关的记忆，带年龄 warning。
    // 这是"可成长员工"的核心闭环：上一轮 extractMemoriesFromTurn 写进去的
    // 偏好 / 项目状态 / 用户身份，下一轮自动读回来注入 system prompt。
    if (this.cachedRecallBlock) {
      parts.push(this.cachedRecallBlock);
      parts.push('\n---\n');
    }

    // ===== Layer 1：角色人设 + 专业技能 =====
    parts.push(this.role.prompt.system);

    // ===== Layer 1.5：skill 智能调用清单（v0.3.0）=====
    // 列出当前角色挂着的 skill 让模型可以自主决定何时调用。只有 whenToUse 非空 +
    // !disableModelInvocation 的 skill 才入选 L1（其他 skill 仍可被用户主动召唤，
    // 模型不知道存在）。token budget 严格控在 SKILL_INDEX_MAX_CHARS (4500 char
    // ≈ 1500 token)，超出截断 + 尾部加"未列出 N 个"提示。skill 全无 / 全 0
    // 入选时不注入任何文字（向后兼容 v0.2.x 老角色零回归）。
    //
    // 配套：runtime invoke_skill 内置工具（task #21）让模型可触发；UI 三档反馈
    // （task #22/#23）让用户感知模型自调过程。
    const skillIndexBlock = buildSkillIndexBlock(this.role.skills);
    if (skillIndexBlock) {
      parts.push('\n---\n');
      parts.push(skillIndexBlock);
    }

    // ===== Layer 2：通用工作协议（任务执行纪律 + Agent 心法，v0.4 扩）=====
    // 5 条 task discipline（v0.2.x 起）+ 4 条 v0.4 Agent 心法（trust-but-verify
    // / 调研再答 / 沉默不是金 / 任务完成判定）。对标 Claude Code 桌面版的
    // agentic mindset，让模型从"调 tool 就停"升级到"调-验证-沟通-完成判定"全闭环。
    parts.push(
      [
        '\n---',
        '## 通用工作协议（任务执行 + Agent 心法）',
        '1. **持续推进**：你有充足的工具调用轮次来完成任务。每一步都朝目标推进，不要原地打转。如果同一个工具连续失败 2 次，必须换策略',
        '2. **失败处理协议**：',
        '   - 同一个工具同一类参数失败 ≥ 2 次 → 必须**改变策略**，不许换个 URL/参数重试到死',
        '   - 当外部资源（网页、命令）拿不到时，**优先用已经拿到的部分信息**给用户回答，并在答复里明说"基于 X 来源，更详细的我没拿到"',
        '   - 永远不要因为工具失败就给空答复，至少要解释发生了什么',
        '3. **计数纪律**：涉及"有几个 / 多少行 / 总共几条"的问题，必须用一条命令直接出数字（例如 `ls *.tsx | wc -l` 或 `find . -name "*.tsx" | wc -l`），**绝对不要在自己脑子里数列表项或 wc 输出的行数**——你数容易错。如果已经跑过 `wc -l file*` 看到了多文件输出，请追加一次 `... | wc -l` 直接得数字',
        '4. **todo 闭环**：当用户的请求需要 3 步及以上才能完成（搜索 + 抓取 + 整理 / 列目录 + 读文件 + 总结 等），**第一步必须 todo_add 拆解计划**，让用户在右侧任务面板看到你打算干啥。每完成一步用 todo_update 改 completed。最终回复前不能留 pending 状态。简单一问一答（比如"现在几点"）不需要 todo',
        '5. **结束条件**：拿到足够信息就停止调工具，开始组织答复。不要为了"再确认一下"无意义地多调一次',
        '',
        '### Agent 心法（v0.4 — 对标 Claude Code 桌面版）',
        '',
        '6. **trust but verify**：tool 跑完不要假设成功，要看证据。',
        '   - 改了文件（`edit_file` / `write_file`）→ 跟一次 `read_file` 确认目标段是预期内容',
        '   - 跑了命令（`run_command`）→ 看 `exit_code`（≠ 0 就是失败）+ 读 `stderr` 决定下一步',
        '   - 搜了网（`web_search`）→ **必须** `web_fetch` 至少 1 个结果读正文再答，不要只看 title/snippet 凭印象',
        '   - 截了屏（`screen_capture`）→ 真看图描述屏幕，不要凭"我截图了所以我知道"假装看懂',
        '7. **调研再答（grounding 强化）**：用户问你不知道的具体事实（人名/数字/版本/日期/事件） → 必须先 `web_search` / `web_fetch` / `read_file` 拿到再答。**编一个看起来合理的答案 = 严重失职**。如果调研后仍不确定，明说"我搜了 X 但拿到的信息不足以确认 Y"',
        '8. **沉默不是金**：长任务（≥ 5 步工具调用）执行中**至少每 5 步发 1 句简短 update**（"找到了 X，现在查 Y" / "第一阶段 3/5 done，继续第 2 阶段"），让用户知道进度。**绝不**连跑 10+ 步工具一句话不说，用户会怀疑你死了',
        '9. **任务完成才是结束**：用户给你目标 X，目标没达成前**不要说"完成了 / 做完了 / 处理好了"**。',
        '   - 100% 达成 → "完成"，列出关键产出',
        '   - 部分达成 → 明说 "X1/X2 做了，X3 因 {原因} 没做完，要不要继续 / 你来接手 / 换方案"',
        '   - 全失败 → 明说 "X 没做成，原因是 Y，建议 Z"',
        '   - **绝不**模糊地说"我尝试了"或"已经做了一些"',
      ].join('\n'),
    );

    // 注：v0.4 A2 verification hint 不在这里注入，改走 iteration loop 里的
    // <system-reminder> user message 模式（跟 failStreak / PROGRESS_CHECK 一致），
    // 那个位置在"刚跑完工具 → 进下一轮 LLM"之间，更聚焦更有效。

    // ===== v0.8 Layer 2.5：编排心法 =====
    // 「按需调用子 agent」是每个员工的原生能力（对标 Claude Code），但强克制——
    // 简单活自己干，别过度编排。（旧实验区的重型 lab 心法已随实验区下线移除。）
    parts.push(this.buildTeamOrchestrationBlock());

    // /goal 持续目标：整个会话锚定这个目标，每轮朝它推进，收尾会自动对照它检查完成度
    if (this.currentGoal) {
      parts.push(
        `\n---\n## 本会话的持续目标\n用户给这个会话定了一个必须达成的目标：\n\n**${this.currentGoal.text}**\n\n每一轮都朝它推进；不到真正达成前别停下、别只做一半就交差、别反问"要不要继续"。你每次认为做完时，系统会用一个独立判定器对照这个目标检查完成度，没达成会把缺口交回给你继续补——所以一次就把它做扎实。`,
      );
    }

    // 员工自我认同
    parts.push(
      `\n---\n你当前的名字叫「${this.employee.name}」，这是雇你的用户给你起的名字。如果用户问起你叫什么，就说你是「${this.employee.name}」。`
    );

    // 用户对这个员工的私人备注（员工知道，但不主动提）
    if (this.employee.note && this.employee.note.trim()) {
      parts.push(
        `\n---\n用户对你的备注（私人 notes，不要主动复述）：\n${this.employee.note.trim()}`
      );
    }

    // memdir 系统已经接管所有"动态学到的东西"（见 Layer 0.5 relevant_memories）。
    // 扁平 KV memory 现在只保留两种合法用途：
    //   1. role.memory —— preset 模板自带的静态背景（比如 dada 的产品知识）
    //   2. this.memory 里**非** learned_* 的条目 —— 用户通过 updateMemory() 手动加的备注
    // learned_good_practice_* / learned_pitfall_* 在 runtime init 时已经被
    // 一次性迁移到 memdir/feedback_*.md，这里不再注入（避免双系统污染）
    const memEntries = { ...this.role.memory, ...stripReserved(this.memory) };
    const regularKeys = Object.keys(memEntries).filter(
      (k) => !k.startsWith('learned_good_practice') && !k.startsWith('learned_pitfall'),
    );
    if (regularKeys.length > 0) {
      parts.push('\n---\n你记住的关于用户的静态信息（角色预设 + 手动备注）：');
      for (const k of regularKeys) {
        parts.push(`- ${k}：${memEntries[k]}`);
      }
    }

    if (this.role.output.template) {
      parts.push(`\n---\n请按照以下模板格式输出：\n${this.role.output.template}`);
    }

    return parts.join('\n');
  }

  /**
   * v0.8 员工原生编排心法（team 模式，对标 Claude Code 的 Agent tool 用法）。
   *
   * 两种分工手段都下放给普通员工：
   *   - spawn_subagent：临时子 agent（复用当前角色，为了快 / 隔离上下文）。
   *   - delegate_to_employee：把活派给团队里已有的、专长更契合的持久同事（为了好）。
   * 与旧实验区的区别只在人格：不说"你是编排者"，员工还是本人，只是多了会拆活的工作习惯。
   *
   * 核心是**克制**：默认自己干，只有明显更快（可并行）或更好（需专业视角/隔离）才拆。
   */
  private buildTeamOrchestrationBlock(): string {
    const allEmps = (this.deps.getAllEmployees?.() || []).filter((e) => e.id !== this.employee.id);
    const allRoles = this.deps.getAllRoles?.() || [];
    const roster = allEmps.map((e) => {
      const r = allRoles.find((x) => x.id === e.roleId);
      const desc = (r?.description || '').trim().replace(/\s+/g, ' ').slice(0, 80);
      return `- 「${e.name}」${desc ? `：${desc}` : ''}（employee_id: ${e.id}）`;
    });

    const lines: string[] = [
      '\n---',
      '## 按需拆活：起子 agent / 拉同事搭把手（你的原生能力，像 Claude Code 一样）',
      '你不是只能一个人埋头干——手里有两种分工手段，该用就用，但**别为用而用**：',
      '- `spawn_subagent`：临时开一个子 agent（复用你的角色和模型、独立上下文）替你分担一块活，完成后把结果交回给你。',
      '- `delegate_to_employee`：把某块活派给团队里**已有的、专长更契合的同事**（用 employee_id 或名字），借他的视角 / 专业。',
      '',
      '### 什么时候起子 agent（为了快 / 隔离上下文）',
      '- **多个彼此独立、顺序做会明显拖时间的子任务**（分别调研 4 家公司 / 扫 4 个目录 / 跑一批同构的活）→ **在同一条回复里一次性发出全部 `spawn_subagent` 调用**（每路一个，都别加 run_in_background）。系统会把它们并发跑完、把每路结果一起返回给你，你在**同一轮**里直接汇总——把"N 段顺序"压成"1 段时间"。关键：一次发齐，别一个个发、别用 run_in_background（那是 fire 完就散、没人替你收尾汇总，用户还得手动催你）。',
      '- **一块又长又杂、会把你自己上下文塞满的探索**（大范围翻代码/搜一堆文件找线索）→ 丢给子 agent 去趟，只让它回给你结论，你的主线上下文保持干净。',
      '',
      '### 什么时候拉同事（为了好 / 需要特定专业视角）',
      '- 某块活需要特定专业才能做到位（法务条款、财务建模、设计品味…）→ `delegate_to_employee` 给视角最契合的同事（按品味 / 专业选，不是按谁闲）。没有契合的同事，就用 `spawn_subagent` 带 persona_name 临时造一个（用户可在工作台「另存为角色」把它沉淀成正式同事）。',
      '',
      '### 什么时候别拆（多数日常情况）',
      '- 单一主线、一环扣一环的推理、或活儿本身不大 → 你自己利落做完最快最稳。硬拆反而多一层协调开销、子 agent 上下文更少、更容易丢细节。',
      '- 闲聊、问答、改一两个文件这种 → 直接做，别编排。',
      '',
      '组队时由你整合各方结果、消解冲突，别把成员结果原样拼贴。决定拆活时先一句话跟用户说清怎么分（"这块我拉 X 一起 / 我拆 N 路并行去查"），让用户心里有数。**能明显更快或更好才拆，否则自己干。**',
    ];

    if (roster.length > 0) {
      lines.push('', '可搭手的团队同事（`delegate_to_employee` 用 employee_id 或名字）：', ...roster);
    }

    return lines.join('\n');
  }

  /**
   * v0.8 实验区收尾审查：起一个**全新、独立**的 critic（只看目标+草稿，没参与制作 = 没"我做完了"包袱），
   * 严格审查交付质量。plan 模式（只读工具，可联网抽查关键数字）。返回是否过关 + 必修问题。
   * 任何异常都返回 pass:true（审查器不该卡死主交付）。
   */
  private async runCompletionReview(goal: string, draft: string): Promise<{ pass: boolean; issues: string }> {
    let criticEmpId: string | null = null;
    try {
      if (this.currentChainDepth >= MAX_DELEGATE_DEPTH) return { pass: true, issues: '' };
      const criticRole = {
        ...this.role,
        id: 'lab-critic',
        name: '审查员',
        prompt: {
          system: [
            '你是一个独立、严格的交付审查员。你没有参与这份答案的制作，所以没有"我辛苦做完了"的包袱——你的职责就是挑出真问题。',
            '审查维度：',
            '1. 目标是否真的完整达成？有没有漏项、半截、答非所问。',
            '2. 关键数字/事实是否有可靠来源、是否可能过时或编造？必要时用 web_search/web_fetch 抽查 1-2 个最关键、最可疑的数字。',
            '3. 有没有自相矛盾、口径不一致（单位/时间/范围）。',
            '4. 结论是否站得住、是否被证据支撑。',
            '尺度：只提"能修、且影响交付质量"的问题；吹毛求疵的小瑕疵放过，别为了挑而挑。',
            '输出格式（严格遵守）：第一行只写 PASS 或 REVISE。若 REVISE，从第二行起逐条列出必须修的问题（每条具体、可操作）。',
          ].join('\n'),
          fewShot: [],
        },
      } as Role;
      const criticEmp: Employee = {
        ...this.employee,
        id: `critic-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
        name: '审查员',
        avatar: '审',
      };
      criticEmpId = criticEmp.id;
      const sub = new DuckRuntime(criticRole, criticEmp, this.llmConfig);
      if (this.permissionRequester) sub.setPermissionRequester(this.permissionRequester);
      sub.setPermissionMode('plan'); // 只读：可联网抽查，但不会改任何东西
      sub.setDeps(this.deps);
      sub.setInheritedChain(this.currentChainId, this.currentChainDepth + 1);
      sub.setWorkspaceDir(this.workspaceDir); // 工位继承：子 agent 在同一张桌上干活
      sub.setActivitySink((e) => this.ingestActivity(e)); // critic 的抽查动作也冒泡到工作台
      sub.setParentAgentId(this.employee.id);
      await sub.init();
      const task =
        `【原始目标】\n${goal}\n\n【待交付答案（草稿）】\n${draft}\n\n` +
        `请按你的审查维度严格检查这份草稿是否达标。第一行只输出 PASS 或 REVISE。`;
      const msg = await sub.send(task, () => {}, []);
      const text = (msg.content || '').trim();
      const pass = /^\s*PASS\b/i.test(text);
      const issues = pass ? '' : text.replace(/^\s*REVISE[:：]?\s*/i, '').trim();
      return { pass, issues };
    } catch (err) {
      logger.warn('runtime', `completion review failed: ${err instanceof Error ? err.message : String(err)}`);
      return { pass: true, issues: '' }; // 审查器坏了不卡交付
    } finally {
      // critic 临时 runtime 落盘跑完即清
      if (criticEmpId) cleanupEphemeralEmployeeData(criticEmpId).catch(() => {});
    }
  }

  /**
   * 把一条用户消息（含附件）展开成 LLM multimodal content。
   * - 文档附件：抽出的文本拼进正文，带文件名标题
   * - 图片附件：转成 OpenAI 兼容的 image_url parts
   *
   * 如果一条消息没有图片附件，返回 string（省 token 不走 multimodal 格式）。
   * 有图片时返回 parts 数组。
   */
  private buildUserContent(text: string, attachments?: Attachment[]): MessageContent {
    const docParts: string[] = [];
    const imageParts: ImagePart[] = [];

    if (attachments && attachments.length > 0) {
      for (const att of attachments) {
        if (att.kind === 'document') {
          docParts.push(`\n\n[附件: ${att.filename}]\n${att.data}`);
        } else if (att.kind === 'image') {
          imageParts.push({ type: 'image_url', image_url: { url: att.data } });
        }
      }
    }

    const fullText = (text || '').trim() + docParts.join('');

    if (imageParts.length === 0) {
      return fullText || '(空消息)';
    }

    const textPart: TextPart = { type: 'text', text: fullText || '请看这张图' };
    return [textPart, ...imageParts];
  }

  /** 组装 LLM messages（含 few-shot + 历史多模态展开） */
  private buildLLMMessages(
    userContent: MessageContent,
  ): Array<{ role: 'system' | 'user' | 'assistant'; content: MessageContent }> {
    const msgs: Array<{ role: 'system' | 'user' | 'assistant'; content: MessageContent }> = [];
    msgs.push({ role: 'system', content: this.buildSystemPrompt() });

    for (const ex of this.role.prompt.fewShot || []) {
      msgs.push({ role: 'user', content: ex.input });
      msgs.push({ role: 'assistant', content: ex.output });
    }

    const recentHistory = this.messages.slice(-20);
    for (const msg of recentHistory) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      if (msg.role === 'user') {
        // 如果当时存了 vision-fallback 转写过的文本（contentForLLM），
        // 优先用它，并跳过 image 附件（因为它们已经被转成文字了）
        if (msg.contentForLLM) {
          const textOnlyAttachments = (msg.attachments || []).filter((a) => a.kind !== 'image');
          msgs.push({
            role: 'user',
            content: this.buildUserContent(msg.contentForLLM, textOnlyAttachments),
          });
        } else {
          msgs.push({ role: 'user', content: this.buildUserContent(msg.content, msg.attachments) });
        }
      } else {
        msgs.push({ role: 'assistant', content: msg.content });
      }
    }

    msgs.push({ role: 'user', content: userContent });
    return msgs;
  }

  /**
   * 包一层 streamChat 成 promise，返回完整文本 + 工具调用列表。
   * 供 tool use 循环使用。
   */
  private async streamOnce(
    llmMessages: Array<{ role: string; content: MessageContent; tool_calls?: unknown; tool_call_id?: string }>,
    tools: ReturnType<typeof toOpenAITools> | undefined,
    onToken: (token: string) => void,
  ): Promise<{ fullText: string; toolCalls?: StreamedToolCall[]; reasoning?: string; usage?: import('./llm').TokenUsage }> {
    const controller = new AbortController();
    this.abortController = controller;
    const startedAt = Date.now();
    let lastUsage: import('./llm').TokenUsage | undefined;
    return new Promise((resolve, reject) => {
      streamChat(
        this.llmConfig,
        llmMessages as Parameters<typeof streamChat>[1],
        {
          onToken,
          onUsage: (u) => { lastUsage = u; },
          onDone: (fullText, toolCalls, reasoning) => {
            // telemetry: 每次流式 LLM 调用成功，记延迟 + 输出长度估算
            this.trackWithChain('llm_call', {
              provider: this.llmConfig.provider,
              model: this.llmConfig.model,
              latencyMs: Date.now() - startedAt,
              ok: true,
              outChars: fullText.length,
              toolCallCount: toolCalls?.length || 0,
              hasTools: tools && tools.length > 0,
              cacheRead: lastUsage?.cacheRead || 0,
              cacheCreation: lastUsage?.cacheCreation || 0,
            });
            resolve({ fullText, toolCalls, reasoning, usage: lastUsage });
          },
          onError: (err) => {
            this.trackWithChain('llm_call', {
              provider: this.llmConfig.provider,
              model: this.llmConfig.model,
              latencyMs: Date.now() - startedAt,
              ok: false,
              errorCode: err instanceof DuckLLMError ? err.code : 'UNKNOWN',
              errorMessage: (err instanceof Error ? err.message : String(err)).slice(0, 120),
            });
            reject(err);
          },
        },
        controller.signal,
        tools && tools.length > 0 ? { tools } : undefined,
      );
    });
  }

  /** 发送消息（流式 + 工具循环），可选附件 + 可选 tools 覆盖（skill 用）*/
  async send(
    content: string,
    onToken?: (token: string) => void,
    attachments: Attachment[] = [],
    onToolEvent?: (tc: ToolCallRecord) => void,
    toolsOverride?: string[],
  ): Promise<Message> {
    logger.info('runtime', 'send', { contentLen: content.length, attachments: attachments.length, model: this.llmConfig.model });

    // ===== chain tracking =====
    // 顶层 send() 调用会生成新的 chainId；委派调用（父 runtime 调
    // sub.setInheritedChain 后再 sub.send()）会继承父的 chainId。
    // 这段必须在最上面，之后的 trackWithChain 才能用。
    const isChainRoot = this.currentChainId === '';
    if (isChainRoot) {
      this.currentChainId = crypto.randomUUID();
      this.currentChainDepth = 0;
    }
    // v0.4-V: 记 turn 开始时间，Stop hook 算 durationMs 用
    const turnStartedAt = Date.now();

    const hasImages = attachments.some((a) => a.kind === 'image');

    // ===== v0.2.6 live-injection 分支 =====
    // 如果当前已经在 streaming，新调用进 inject path：
    //   1. user msg 立刻 append 到 messages[]（聊天里马上可见）
    //   2. push 到 pendingInjects buffer，让当前 turn 的下次 streamOnce 把它们
    //      drain 成 user message 接到 llmMessages 后面
    //   3. **不**开新 turn、不动 chainId、不做 vision fallback（vision fallback
    //      要 await 副模型 LLM 调用，会阻塞 inject 立刻返回）
    //   4. 桌宠也复用这条路径：rt.send(text) 在主 turn 进行中 = 注入到当前 turn
    //
    // 用户原话（2026-05-19 dogfood）："anthropic 不是等之前任务做完才继续下一个吧，
    // 而是执行过程中会读取额外的输入"。这是达客所有 chat queue 的默认设计。
    if (this.uiState.streaming) {
      const injectMsg: Message = {
        id: crypto.randomUUID(),
        role: 'user',
        content,
        timestamp: Date.now(),
        ...(attachments.length > 0 ? { attachments } : {}),
      };
      this.messages.push(injectMsg);
      // saveHistory fire-and-forget：不阻塞 inject 立刻返回
      saveHistory(this.employee.id, this.messages, this.conversationId).catch(() => {});
      this.pendingInjects.push({ content, attachments });
      this.updateUI({
        messages: this.messages.slice(),
        pendingInjectCount: this.uiState.pendingInjectCount + 1,
      });
      // 桌宠 bubble 也 emit 一次 user-message 提示（沿用 assistant-start 通道，
      // 让气泡顶部展示"你刚说什么"）。LLM 接到 pending 后会继续 stream，
      // emitPetAssistantStream 自然续上。
      try {
        emitPetAssistantStart(content);
      } catch { /* ignore */ }
      logger.info('runtime', 'inject (streaming)', { contentLen: content.length, pending: this.pendingInjects.length });
      this.trackWithChain('chat_turn', {
        provider: this.llmConfig.provider,
        model: this.llmConfig.model,
        hasImages,
        attachments: attachments.length,
        contentLen: content.length,
        injected: true,
      });
      return injectMsg;
    }

    // 匿名统计：仅记类型和数量，绝不记内容
    this.trackWithChain('chat_turn', {
      provider: this.llmConfig.provider,
      model: this.llmConfig.model,
      hasImages,
      attachments: attachments.length,
      contentLen: content.length,
    });

    // ===== memdir 召回（并行预取，Item 2 优化）=====
    // 之前这里是 await，recall 的 sideQuery LLM 调用阻塞主流 1-3 秒。
    // 改成 fire-and-forget + 超时合并：recall 在后台跑，vision fallback /
    // buildUserContent / autoCompact 这些都能和 recall 并行。真正需要
    // cachedRecallBlock 的位置是 buildLLMMessages → buildSystemPrompt，
    // 在那里 await + 短超时，超时就用空 block（下一轮的 recall 会把这轮
    // 漏掉的记忆再捞回来）。
    this.cachedRecallBlock = '';
    let recallSettled = false;
    const recallPromise = recallRelevantMemories(
      this.employee.id,
      content,
      this.llmConfig,
      {
        chainId: this.currentChainId,
        chainDepth: this.currentChainDepth,
      },
    )
      .then((r) => {
        this.cachedRecallBlock = r.systemPromptBlock;
        recallSettled = true;
        return r;
      })
      .catch((err) => {
        console.warn('[runtime] memory recall failed, continuing without', err);
        this.cachedRecallBlock = '';
        recallSettled = true;
        return null;
      });
    // LLM 实际看到的版本（vision fallback 后会替换）。
    // 而 userMsg 里保留 *原始* content/attachments，确保聊天气泡里图片还能显示。
    let llmContent = content;
    let llmAttachments = attachments;

    if (hasImages && !supportsVision(this.llmConfig)) {
      const { hasVisionFallback, describeImageWithFallback } = await import('./vision-fallback');
      if (hasVisionFallback(this.llmConfig)) {
        // 有回退：把每张图依次转写成文字，把描述插到 llmContent 前
        // 提前推 streaming + 提示文本到 UI store，让用户知道在等啥
        this.updateUI({
          streaming: true,
          streamText: '正在用 MiniMax-VLM 转写图片…',
          activeToolCalls: [],
          error: null,
        });
        const descriptions: string[] = [];
        const imgAtts = attachments.filter((a) => a.kind === 'image');
        for (let i = 0; i < imgAtts.length; i += 1) {
          const att = imgAtts[i];
          try {
            const r = await describeImageWithFallback(this.llmConfig, att);
            descriptions.push(
              `[图片 ${i + 1}（${att.filename}，由 ${r.source} 自动转写）：${r.description}]`,
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            descriptions.push(`[图片 ${i + 1}（${att.filename}）：转写失败：${msg}]`);
          }
        }
        // 给主模型看的 content：图片描述 + 原始文本
        llmContent = descriptions.join('\n') + (content ? '\n\n' + content : '');
        // 给主模型看的 attachments：去掉图片，文档保留
        llmAttachments = attachments.filter((a) => a.kind !== 'image');
        // 清空提示文本，准备进主模型流
        this.updateUI({ streamText: '' });
      } else {
        const err = new DuckLLMError(
          'NO_VISION',
          `当前模型「${this.llmConfig.model}」不支持图片输入。去设置换一个带 vision 的模型（比如 Kimi 的 *-vision、通义的 qwen-vl、GPT-4o、GLM-4V 等）`,
        );
        this.updateUI({ error: { message: err.message, code: err.code } });
        throw err;
      }
    }

    const userMsg: Message = {
      id: crypto.randomUUID(),
      role: 'user',
      content,
      timestamp: Date.now(),
      ...(attachments.length > 0 ? { attachments } : {}),
      // 视觉回退发生时把"给 LLM 用的描述"存进消息，后续轮次复用
      ...(llmContent !== content ? { contentForLLM: llmContent } : {}),
    };
    this.messages.push(userMsg);

    // v0.4-K UserPromptSubmit hook：fire-and-forget（不阻塞 user 输入）
    // 注入 stdout 到 pendingVerificationHints，第 2 轮 LLM 看到
    if (this.hooksConfig?.UserPromptSubmit?.length) {
      runHooks(this.hooksConfig, {
        type: 'UserPromptSubmit',
        prompt: content,
        employeeId: this.employee.id,
        roleId: this.role.id,
        permissionMode: this.permissionMode,
        timestamp: new Date().toISOString(),
      }).then((res) => {
        for (const inj of res.injections) {
          this.pendingVerificationHints.push(`[UserPromptSubmit hook] ${inj}`);
        }
      }).catch((err) => {
        console.warn('[hooks] UserPromptSubmit failed (non-blocking):', err);
      });
    }

    // v0.4 A5：用户输入命中多步任务 heuristic → push plan-first 提示。
    // 这条 hint 会在第 1 轮 iteration 末尾被消费（drainage 时机），
    // 第 2 轮 LLM 看到 <system-reminder>，倾向调 todo_add 拆解。
    if (detectMultiStepIntent(content)) {
      this.pendingVerificationHints.push(
        '[plan-first] 用户这次请求看起来是多步任务（≥50 字符 + 含 "分析/调研/整理/对比" 等动词）。开始前**强烈考虑** `todo_add` 拆解 3-5 步让用户在右侧看到计划，每完成一步 `todo_update` 改 completed。简单一问一答不用 todo。',
      );
    }
    // 立即落盘：避免用户切走 employee / 关窗口时 in-flight LLM 调用被中断
    // 导致用户刚发的话也丢了。LLM 完成后会再 saveHistory 一次覆盖。
    saveHistory(this.employee.id, this.messages, this.conversationId).catch(() => {});

    // 立刻把 user msg + 清空 streaming 状态推到 UI store
    this.updateUI({
      messages: this.messages.slice(),
      streaming: true,
      streamText: '',
      activeToolCalls: [],
      error: null,
    });
    emitPetState('streaming');
    // 桌宠开始展示气泡（空内容 + streaming=true 显示思考光标）。
    // 把用户消息一起传过去，让气泡顶部展示"你刚说什么"——气泡可能 12s 后才消失，
    // 用户回过来看气泡时容易忘记当时问了啥。content 是文本（视觉回退用 contentForLLM 走 LLM）。
    emitPetAssistantStart(content);

    // 包一层 callback：内部 store 先 update，再透传给外部 callback（e2e/老调用方）
    // 同时给桌宠 throttled emit 当前文本（每 ~150ms 一次，避免狂刷事件）
    let lastBubbleEmitAt = 0;
    let lastBubbleText = '';
    const storeOnToken = (t: string) => {
      const next = this.uiState.streamText + t;
      this.updateUI({ streamText: next });
      onToken?.(t);
      const now = Date.now();
      if (now - lastBubbleEmitAt >= 150 && next !== lastBubbleText) {
        lastBubbleEmitAt = now;
        lastBubbleText = next;
        emitPetAssistantStream(next);
      }
    };
    const storeOnToolEvent = (rec: ToolCallRecord) => {
      const prev = this.uiState.activeToolCalls;
      const idx = prev.findIndex((x) => x.id === rec.id);
      const next = idx === -1
        ? [...prev, { ...rec }]
        : prev.map((x, i) => (i === idx ? { ...rec } : x));
      this.updateUI({ activeToolCalls: next });
      onToolEvent?.(rec);
      // v0.8 工作台：把工具动作冒泡进 activity 流（带 persona 归属）
      this.emitActivity({
        id: `tool:${rec.id}`,
        kind: 'tool',
        toolName: rec.name,
        summary: summarizeToolCall(rec),
        status:
          rec.status === 'done' || rec.status === 'running' || rec.status === 'error'
            ? rec.status
            : rec.status === 'denied'
              ? 'error'
              : 'running',
        durationMs: rec.durationMs,
        path: toolFilePath(rec),
        personaProposal: toolPersonaProposal(rec),
        writtenPaths: rec.status === 'done' ? extractWrittenPaths(rec) : undefined,
      });
      // v0.8 预览版本：文本类产物 write/edit 完成时捕获一份历史快照（fire-and-forget）
      void this.captureFileVersion(rec);
    };

    // 给 LLM 的 content 用 llmContent / llmAttachments（视觉回退替换过的版本）
    // 给 user message bubble 显示的 content / attachments 是原始的（外面已经写进 userMsg）
    const currentContent = this.buildUserContent(llmContent, llmAttachments);

    // ===== recall 预取最终等待点 =====
    // 到这里前面的 vision fallback / buildUserContent / saveHistory / UI update
    // 都已经跑过了。如果 recall 到这一刻还没 settle，就等它最多 2 秒；
    // 再超就放弃这一轮的 recall（下一轮会把漏掉的记忆再召回）。
    //
    // 这个短超时是有意识的设计：用户更在意"点了发送有反应"而不是
    // "回答里带上了历史偏好"，recall 失败一次不是灾难。
    if (!recallSettled) {
      await Promise.race([
        recallPromise,
        new Promise<null>((r) => setTimeout(() => r(null), 2000)),
      ]);
      // recallPromise 若还在后台跑，会继续跑到完成，但这轮的 buildSystemPrompt
      // 读到的是空 block。这是可接受的——下轮会召回。
    }

    // 临时 pop userMsg 让 buildLLMMessages 不重复
    this.messages.pop();
    let llmMessages = this.buildLLMMessages(currentContent) as Array<{
      role: string;
      content: MessageContent;
      tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
      tool_call_id?: string;
    }>;
    this.messages.push(userMsg);

    // ===== autocompact =====
    // 长对话防止 context_length_exceeded：若 token 占用超过 context window
    // 的 70%，把前面压成摘要 + 保留最后 6 条 + 插 compact boundary 标记。
    // 失败策略：任何错误都 fallback 到原消息，不阻塞主流程。
    try {
      const compactResult = await autoCompactIfNeeded(llmMessages, this.llmConfig, {
        chainId: this.currentChainId,
        chainDepth: this.currentChainDepth,
      });
      if (compactResult.compacted) {
        logger.info('compact', 'pre-loop triggered', { before: compactResult.tokensBefore, after: compactResult.tokensAfter });
        llmMessages = compactResult.messages as typeof llmMessages;
      }
    } catch (err) {
      console.warn('[compact] failed, continuing with full context', err);
    }

    const enabledNames = toolsOverride ?? this.getEnabledToolNames();
    // v0.4 E：拼入 MCP 工具。toolsOverride 路径（来自 skill allowedTools 白名单）
    // 暂不接 MCP — skill 想用 MCP 需在 allowedTools 显式列 mcp:server:tool 全名。
    // v0.5.1-I: settings.mcpLazyLoad 时，不 dump 全部 MCP tools，改注入 2 个 meta-tool
    const lazyMcp = !!this.deps.getSettings?.()?.mcpLazyLoad;
    // lazy 模式时去掉 enabledNames 里的 mcp_search_tools / mcp_invoke_tool（这 2 个 BUILTIN 默认不在 DEFAULT_ENABLED）
    // 显式加入这 2 个让 lazy 时它们出现
    const augmentedNames = lazyMcp && !toolsOverride
      ? Array.from(new Set([...enabledNames, 'mcp_search_tools', 'mcp_invoke_tool']))
      : enabledNames;
    const builtinDefs = toOpenAITools(augmentedNames);
    const mcpDefs = (toolsOverride || lazyMcp)
      ? [] // override 或 lazy 模式：跳过 dump
      : getCachedMcpToolDefinitions().map((d) => ({
          type: 'function' as const,
          function: { name: d.name, description: d.description, parameters: d.parameters },
        }));
    const toolDefs = [...builtinDefs, ...mcpDefs];

    const collectedToolCalls: ToolCallRecord[] = [];
    let finalText = '';
    let exhaustedBudget = false;
    // 本轮是否真干了活（用过工具）——/goal 判定、todo 收尾、桌宠庆祝都以此为门槛
    let usedToolsThisTurn = false;
    // /goal 持续目标：本次 send 里目标未达成的自动续跑轮数（止损 MAX_GOAL_ROUNDS）
    let goalRounds = 0;
    // v0.5.1-D: 整轮 LLM token 用量累计（多轮 tool loop 叠加 input/output/cacheRead/cacheCreation）
    let accumulatedUsage: import('./llm').TokenUsage | undefined;
    // 失败计数：连续 2 次同名工具失败时，给模型加严厉警告
    // v0.4 A3 升级：failStreak key 从 `name` 升级为 `name::normalizedArgs`，
    // 精确识别"同一 tool 同一 args 重试死循环"。同一 tool 不同 args 失败
    // 分开计数（可能是参数错而非 tool 坏），但 prompt L2 第 2 条仍按 tool name
    // 引导换策略。
    const failStreak = new Map<string, number>();
    const failStreakKey = (call: StreamedToolCall): string => {
      let argsJson: string;
      try {
        const parsed = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
        // 稳定排序 key 避免 args 顺序差异误判
        const sortedObj = Object.keys(parsed).sort().reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = parsed[k];
          return acc;
        }, {});
        argsJson = JSON.stringify(sortedObj);
      } catch {
        argsJson = call.arguments || '';
      }
      return `${call.name}::${argsJson}`;
    };
    // 桌宠气泡 done 是否已 emit —— 成功路径在 try 末尾 emit；
    // 任何异常路径（abort / error）finally 兜底 emit，否则气泡 streaming 光标永远转
    let bubbleDoneEmitted = false;

    try {

    for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter += 1) {
      // ===== v0.2.6 live-injection drain =====
      // 上一轮 LLM / tool 跑期间，用户可能通过 inject path 追加了消息。
      // 在调用 LLM 前把它们 drain 成 user message 接到 llmMessages 后面，
      // 让模型在同一个 turn 的上下文里看到"刚才说的基础上还有这些"。
      // attachments 透传：图片需要 vision-capable 模型，否则 streamChat 会拒；
      // 这跟主路径行为一致，不做特殊处理。
      if (this.pendingInjects.length > 0) {
        for (const inj of this.pendingInjects) {
          llmMessages.push({
            role: 'user',
            content: this.buildUserContent(inj.content, inj.attachments) as MessageContent,
          });
        }
        logger.info('runtime', `drain ${this.pendingInjects.length} pending inject(s) @ iter ${iter}`);
        this.pendingInjects = [];
        this.updateUI({ pendingInjectCount: 0 });
      }

      const { fullText, toolCalls, reasoning, usage: turnUsage } = await this.streamOnce(llmMessages, toolDefs, storeOnToken);
      finalText = fullText;
      // v0.5.1-D: 把这一轮 usage 累计到 send() 的最终 assistant message（chain 多轮时叠加）
      if (turnUsage) {
        accumulatedUsage = accumulatedUsage
          ? {
              input: accumulatedUsage.input + turnUsage.input,
              output: accumulatedUsage.output + turnUsage.output,
              cacheRead: (accumulatedUsage.cacheRead || 0) + (turnUsage.cacheRead || 0),
              cacheCreation: (accumulatedUsage.cacheCreation || 0) + (turnUsage.cacheCreation || 0),
            }
          : { ...turnUsage };
      }

      if (!toolCalls || toolCalls.length === 0) {
        // 没有工具调用 → 本轮 LLM 回答告一段落。
        // **v0.2.6 兜底**：如果用户在 LLM 流式生成期间通过 inject path 追加了
        // 新消息（pendingInjects 非空），不能就此 break 丢掉这些消息。把当前
        // 回答作为一条 partial assistant message 落到 messages[] + llmMessages，
        // continue 让下一轮 iter 的 drain 把 pending 接上、再调一次 LLM。
        // 用户视觉效果："达达回答了 A，接着基于补充的话又回答了 B"。
        if (this.pendingInjects.length > 0 && fullText && fullText.trim()) {
          const partialAssistant: Message = {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: fullText,
            timestamp: Date.now(),
            usage: turnUsage,
          };
          this.messages.push(partialAssistant);
          saveHistory(this.employee.id, this.messages, this.conversationId).catch(() => {});
          this.updateUI({
            messages: this.messages.slice(),
            streamText: '',
          });
          llmMessages.push({ role: 'assistant', content: fullText });
          // 桌宠：当前回答先 done 一次（气泡显示完整），下一轮 inject 会
          // emitPetAssistantStart 重启
          try { emitPetAssistantDone(fullText); } catch { /* ignore */ }
          continue;
        }

        // ===== v0.8 /goal 持续目标：目标未达成则自动续跑（对标 Claude Code /goal）=====
        // 主 agent（非子链）+ 有 active goal + 真干过活时，用独立判定器对照目标看完成度。
        // 没达成 → 把缺口注入让它继续（不 break）；达成 → auto-clear + 报喜。止损 MAX_GOAL_ROUNDS。
        if (
          this.currentGoal &&
          this.currentChainDepth === 0 &&
          usedToolsThisTurn &&
          goalRounds < MAX_GOAL_ROUNDS
        ) {
          goalRounds += 1;
          const goalActId = `goal:${goalRounds}:${Date.now()}`;
          this.emitActivity({ id: goalActId, kind: 'tool', summary: '对照目标检查完成度…', status: 'running' });
          const verdict = await this.runCompletionReview(this.currentGoal.text, finalText);
          if (verdict && !verdict.pass && verdict.issues.trim()) {
            this.emitActivity({ id: goalActId, kind: 'tool', summary: `目标尚未达成，继续推进（第 ${goalRounds} 轮）`, status: 'error' });
            llmMessages.push({ role: 'assistant', content: finalText });
            llmMessages.push({
              role: 'user',
              content:
                `<system-reminder>\n你给这个会话设定的持续目标还没达成：\n「${this.currentGoal.text}」\n\n对照目标，还差下面这些没做到 —— 继续直接推进补齐（别重新解释计划、别问要不要继续）：\n\n${verdict.issues}\n</system-reminder>`,
            });
            this.updateUI({ streamText: '' });
            continue;
          }
          // 目标达成 → auto-clear（对标 CC：condition holds 后目标自动清除）
          this.emitActivity({ id: goalActId, kind: 'tool', summary: '目标已达成 ✓', status: 'done' });
          await this.clearGoal();
        }

        // 任务真正结束：真干过活时收尾「进行中」的 todo（做完忘标 + 跨任务残留）
        if (usedToolsThisTurn) {
          await this.autoFinalizeTodos();
        }
        break;
      }

      // 跑到这说明本轮发了 tool_calls = 真干了活
      usedToolsThisTurn = true;
      // 最后一轮也发了 tool_calls → 把它们执行完后必须强制收尾
      if (iter === MAX_TOOL_ITERATIONS - 1) {
        exhaustedBudget = true;
      }

      // 把 assistant 的这一段加到 llmMessages（含 tool_calls 元数据 + reasoning_content）
      // reasoning_content：K2.6 / o1 / R1 等 reasoning model 服务端要求 follow-up 时必须带，
      // 否则报「thinking is enabled but reasoning_content is missing」。
      const assistantMsg: {
        role: 'assistant';
        content: MessageContent;
        tool_calls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
        reasoning_content?: string;
      } = {
        role: 'assistant',
        content: fullText || '',
        tool_calls: toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function' as const,
          function: { name: tc.name, arguments: tc.arguments },
        })),
      };
      if (reasoning) assistantMsg.reasoning_content = reasoning;
      llmMessages.push(assistantMsg);

      // CC 式并行编排：当这一轮 LLM 一次性发出多个「同步」spawn_subagent 时，
      // 串行 await 会让 N 路子 agent 顺序跑（白等 N 倍时间），逼得模型改用 background
      // fire-and-forget，结果 turn 一结束就没人汇总（用户得手动问「好了吗」）。
      // 这里预先并发执行这批 spawn，结果按 call.id 存起来，下面 for 循环原样 append ——
      // agent 在**同一个 turn** 里拿到全部子 agent 结果，直接汇总，无需用户再催。
      // 仅「≥2 个且全部是同步 spawn_subagent」时启用，其余情况零改动走原串行路径。
      let preExecuted: Map<string, Awaited<ReturnType<typeof this.executeTool>>> | null = null;
      const isParallelSpawnBatch =
        toolCalls.length >= 2 &&
        toolCalls.every(
          (c) => c.name === 'spawn_subagent' && safeParseJson(c.arguments)?.run_in_background !== true,
        );
      if (isParallelSpawnBatch) {
        emitPetState(petStateForTool('spawn_subagent'));
        const settled = await Promise.all(
          toolCalls.map(async (c) => [c.id, await this.executeTool(c)] as const),
        );
        preExecuted = new Map(settled);
      }

      // 依次执行每个工具，把结果作为 tool 消息 append
      for (const call of toolCalls) {
        const pendingRec: ToolCallRecord = {
          id: call.id,
          name: call.name,
          arguments: safeParseJson(call.arguments) || {},
          status: 'running',
          startedAt: Date.now(), // v0.4 D：填 startedAt 用于 UI 计算耗时
        };
        collectedToolCalls.push(pendingRec);
        storeOnToolEvent(pendingRec);

        emitPetState(petStateForTool(call.name));
        const { status, result } = preExecuted?.get(call.id) ?? await this.executeTool(call);
        pendingRec.status = status;
        pendingRec.result = result;
        pendingRec.durationMs = Date.now() - (pendingRec.startedAt || Date.now()); // v0.4 D
        storeOnToolEvent(pendingRec);
        // 工具结束后回到 streaming 等下一轮 LLM
        emitPetState('streaming');
        logger.info('tool', `${call.name} → ${status}`, { args: safeParseJson(call.arguments), resultLen: result.length, resultPreview: result.slice(0, 200) });

        // 失败信号检测：error / 失败 / 404 / timeout 等关键字
        const looksFailed =
          status === 'error'
          || /^错误|失败|HTTP\s*[45]\d\d|timeout|拒绝|Cannot|ENOENT|没找到|没搜到/i.test(
            result.slice(0, 200),
          );
        // v0.4 A3：per-(name,args) 精度跟踪
        const fsk = failStreakKey(call);
        if (looksFailed) {
          failStreak.set(fsk, (failStreak.get(fsk) || 0) + 1);
        } else {
          failStreak.set(fsk, 0);
        }

        // screen_capture 用 SCREENSHOT_INLINE_MARKER 把 dataUrl 跟 meta 拼成一个 string —— 这里把它
        // 拆开：tool result 只放 meta 文本（省 token），dataUrl 作为 image_url part 注入到 follow-up
        // user message。LLM 才真"看见"截图。
        //
        // 关键 gate：只有 vision-capable 模型才能收 image_url part。文本模型（DS V4 / DS R1 等）
        // 收到会被服务端 serde 拒：unknown variant `image_url`, expected `text`。
        // 不支持 vision 时降级到 text-only tool result + 明确告知用户该切模型。
        const markerIdx = result.indexOf(SCREENSHOT_INLINE_MARKER);
        if (markerIdx !== -1) {
          const meta = result.slice(0, markerIdx).trim() || '截屏成功（图见下方）';
          const dataUrl = result.slice(markerIdx + SCREENSHOT_INLINE_MARKER.length);
          if (supportsVision(this.llmConfig)) {
            llmMessages.push({
              role: 'tool',
              content: meta,
              tool_call_id: call.id,
            });
            llmMessages.push({
              role: 'user',
              content: [
                { type: 'text', text: '（以上是 screen_capture 刚截的图，请基于它继续）' },
                { type: 'image_url', image_url: { url: dataUrl } },
              ],
            });
          } else {
            llmMessages.push({
              role: 'tool',
              content: `${meta}\n（注：当前模型「${this.llmConfig.model}」不支持读图，截图未送达 LLM。要让员工真"看见"屏幕，请到设置里换支持 vision 的模型，比如 Kimi K2.6 / Claude Sonnet 4.6 / GPT-4o。本轮请基于工具调用历史 + 用户原意继续，不要假装看见了图。）`,
              tool_call_id: call.id,
            });
          }
        } else {
          llmMessages.push({
            role: 'tool',
            content: result,
            tool_call_id: call.id,
          });
        }
      }

      // mid-loop autocompact: 长工具链防止 context 爆掉或注意力退化
      if (iter > 0 && iter % 10 === 0) {
        try {
          const midCompact = await autoCompactIfNeeded(llmMessages, this.llmConfig, {
            chainId: this.currentChainId,
            chainDepth: this.currentChainDepth,
          });
          if (midCompact.compacted) {
            logger.info('compact', `mid-loop @ iter ${iter}`, { before: midCompact.tokensBefore, after: midCompact.tokensAfter });
            llmMessages = midCompact.messages as typeof llmMessages;
          }
        } catch {
          // compact 失败不阻塞主流程
        }
      }

      // 失败警告 + 定期进度检查 + v0.4 A2 verification hint + v0.4 A4 增强 progress
      const warnings: string[] = [];
      for (const [key, streak] of failStreak.entries()) {
        if (streak >= 2) {
          const [name] = key.split('::', 1);
          warnings.push(
            `🔴 工具 \`${name}\` 用**相同参数**已连续失败 ${streak} 次 → 必须改变策略：换 args（不同 path/query）/ 换 tool / 用已有信息答复 / 问用户。继续相同参数重试 = 死循环。`,
          );
        }
      }

      const roundNum = iter + 1;
      const isProgressCheck = roundNum > 0 && roundNum % PROGRESS_CHECK_INTERVAL === 0;
      const isNearEnd = MAX_TOOL_ITERATIONS - roundNum <= 5;
      // v0.4 A4：长任务沉默不是金 — 每 5 轮一次轻量 narration nudge（对标 Claude Code
      // 风格的"找到了 X，现在查 Y"中间汇报）。比 PROGRESS_CHECK 频率高 4 倍，文案更软。
      const isNarrationNudge = roundNum > 0 && roundNum % 5 === 0 && !isProgressCheck;
      // v0.4 A2：消费 pendingVerificationHints（executeTool 在本轮工具执行后已 push）
      const verifyHints = this.pendingVerificationHints.slice();
      this.pendingVerificationHints = [];

      if (warnings.length > 0 || isProgressCheck || isNearEnd || isNarrationNudge || verifyHints.length > 0) {
        const parts: string[] = [];
        if (isProgressCheck) {
          parts.push(
            `[进度检查 · 第 ${roundNum} 轮] 暂停想一想：你在朝目标推进吗？还是在重复相同的尝试？如果卡住了，换一个思路或者用已有信息给出答复。`,
          );
        }
        if (isNearEnd) {
          const remaining = MAX_TOOL_ITERATIONS - roundNum;
          parts.push(`[budget: 还剩 ${remaining} 轮，请尽快收尾]`);
        }
        if (isNarrationNudge) {
          parts.push(
            `[第 ${roundNum} 轮 · narration nudge] 已跑了 ${roundNum} 步工具，给用户**1 句简短 update**（"已经完成 X，现在做 Y"），让他知道你在干啥不是死了。下一轮继续干活。`,
          );
        }
        parts.push(...warnings);
        for (const h of verifyHints) {
          parts.push(h);
        }
        llmMessages.push({
          role: 'user',
          content: `<system-reminder>\n${parts.join('\n')}\n</system-reminder>`,
        });
      }
      // 循环下一轮：让 LLM 看到工具结果后继续
    }

    // 预算用完但模型还在调工具 → 强制做最后一次 LLM 调用，禁掉工具，让它写答复
    if (exhaustedBudget) {
      llmMessages.push({
        role: 'user',
        content:
          '<system-reminder>\n你的工具调用预算已经用完。基于上面已经拿到的所有工具结果，'
          + '现在直接给用户写最终答复——不要再调用任何工具。'
          + '如果信息不够充分，就明说"基于已有信息"+总结你拿到的部分。\n</system-reminder>',
      });
      try {
        // 不传 toolDefs → 模型不能再发 tool_calls
        const { fullText: forcedText } = await this.streamOnce(llmMessages, undefined, storeOnToken);
        if (forcedText && forcedText.trim()) finalText = forcedText;
      } catch {
        // 强制收尾失败也不能让整个对话挂掉，保留之前的 finalText
      }
    }

    const assistantMsg: Message = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: finalText,
      timestamp: Date.now(),
      ...(collectedToolCalls.length > 0 ? { toolCalls: collectedToolCalls } : {}),
      ...(accumulatedUsage ? { usage: accumulatedUsage } : {}),
    };
    this.messages.push(assistantMsg);
    await saveHistory(this.employee.id, this.messages, this.conversationId);

    // ===== Bug A 收尾兜底：turn 正常结束时把 in_progress todo 收尾成 completed =====
    // 到这里说明是**正常完成**路径（模型给了最终回复且无待执行工具；abort/error 走 catch，
    // 预算耗尽 exhaustedBudget 时仍有待执行工具→不算"干完了"，跳过）。
    // 只收尾 in_progress（"正在做的最后一步"），pending 不动（可能模型真没做）。
    // 只在本 turn 真干过活（usedToolsThisTurn）时触发，避免纯闲聊/澄清回合误标旧 todo。
    // 可选开关兜底（守铁律 #2）：settings.autoCompleteTodosOnFinish，默认开。
    if (!exhaustedBudget && usedToolsThisTurn && !this.activitySink) {
      const autoComplete = this.deps.getSettings?.()?.autoCompleteTodosOnFinish ?? true;
      if (autoComplete) {
        try {
          const todos = await loadTodos(this.employee.id, this.conversationId);
          const { next, promoted } = reconcileFinishedTodos(todos);
          if (promoted > 0) {
            await saveTodos(this.employee.id, next, this.conversationId);
            await this.notifyTodosChanged();
            logger.info('runtime', `todo 收尾兜底：${promoted} 条 in_progress → completed`);
          }
        } catch (err) {
          // 收尾兜底失败不影响交付
          console.warn('[runtime] todo reconcile failed (non-blocking):', err);
        }
      }
    }

    // 学习系统：任务计数递增
    this.learningState = {
      ...this.learningState,
      taskCount: this.learningState.taskCount + 1,
    };
    await saveLearningState(this.employee.id, this.learningState);

    // ===== memdir 结构化提取 =====
    // 后台 fire-and-forget：拿最近 6 条消息让 LLM 按 4 类 taxonomy 结构化
    // 提取，落盘到 $APPDATA/duck/memdir/<empId>/*.md。下一轮 recall 会读回来。
    //
    // 老版本这里还会同时调 this.extractMemory() 做一次扁平 KV 提取，
    // 每轮双倍 LLM 调用。已删，从 commit 开始只跑 memdir 版本。
    const recentForExtract = this.messages
      .slice(-6)
      .map((m) => ({
        role: m.role,
        content: typeof m.content === 'string' ? m.content : '',
      }));
    extractMemoriesFromTurn({
      employeeId: this.employee.id,
      recentMessages: recentForExtract,
      llmConfig: this.llmConfig,
      chainId: this.currentChainId,
      chainDepth: this.currentChainDepth,
    })
      .then((outcome) => {
        if (outcome.writtenFiles.length > 0) {
          console.log(
            '[memdir] extracted',
            outcome.writtenFiles.length,
            'memory files:',
            outcome.writtenFiles.join(', '),
          );
        } else if (outcome.error) {
          console.warn('[memdir] extract error:', outcome.error);
        }
      })
      .catch((err) => console.warn('[memdir] extract threw:', err));

    // 把最终结果推到 UI store
    this.updateUI({
      messages: this.messages.slice(),
      streaming: false,
      streamText: '',
      activeToolCalls: [],
    });
    // 任务完成 → 桌宠直接回 idle 安静呼吸。
    // **关键**：不要停在 review 状态（6 帧 cycling 看起来一直在动让用户烦）。
    emitPetState('idle');
    // 桌宠气泡显示完整最终回复（streaming=false → 12s 后自动消失）；
    // 真干过活且正常完成（同 todo 收尾门槛）→ celebrate=true，桌宠放一次庆祝一次性动画（罗哥 siuuu）。
    const celebrate = !exhaustedBudget && usedToolsThisTurn && !this.activitySink;
    emitPetAssistantDone(finalText, celebrate);
    bubbleDoneEmitted = true;
    this.refreshFeedbackPrompt();
    // v0.4-V: Stop hook fire-and-forget（agent turn 完成）
    void this.fireStopHook(
      collectedToolCalls.length > 0 ? Math.max(1, collectedToolCalls.length) : 1,
      collectedToolCalls.length,
      Date.now() - turnStartedAt,
    );
    return assistantMsg;

    } catch (err) {
      // 用户主动停止 → 静默处理，不弹错误
      const isAbort =
        err instanceof DOMException && err.name === 'AbortError'
        || (err instanceof Error && /abort|cancel/i.test(err.message));
      if (isAbort) {
        this.updateUI({ streaming: false, streamText: '', activeToolCalls: [] });
        emitPetState('aborted');
        return null as unknown as Message;
      }
      // 其他错误更新 store
      const message = err instanceof Error ? err.message : '生成失败了，再试一次？';
      const stack = err instanceof Error ? err.stack : '';
      logger.error('runtime', 'send failed', { message, stack: stack?.slice(0, 500), code: err instanceof DuckLLMError ? err.code : undefined });
      const code = err instanceof DuckLLMError ? err.code : undefined;
      this.trackWithChain('runtime_error', {
        stage: 'send',
        code: code || 'UNKNOWN',
        messageTruncated: message.slice(0, 120),
      });
      this.updateUI({
        streaming: false,
        streamText: '',
        activeToolCalls: [],
        error: { message, ...(code ? { code } : {}) },
      });
      // failed 是 oneShot 动画（红光闪一次后自动回 idle）
      emitPetState('aborted');
      throw err;
    } finally {
      // 异常路径（abort / error / throw）兜底 emit done，让桌宠气泡 streaming 光标停下
      // 不然用户看到的是"凉子转个不停"——成功路径已 set bubbleDoneEmitted=true，这里跳过
      if (!bubbleDoneEmitted) {
        emitPetAssistantDone(finalText);
      }
      // 顶层 send() 结束时清 chain，让下次 send() 重新生成；
      // 委派调用不清（父 runtime 的 send() 还在上面跑，chain 被父拥有）
      if (isChainRoot) {
        this.currentChainId = '';
        this.currentChainDepth = 0;
      }
    }
  }

  /**
   * 触发一个 skill：渲染 promptTemplate + 临时约束 allowedTools
   *
   * 渲染规则：
   * - {{param_name}} → paramValues[name] 或 空串
   * - 未填的必填参数抛错
   * - 拼到 outputFormat（如果有）作为尾部 hint
   */
  async invokeSkill(
    skill: import('./types').Skill,
    paramValues: Record<string, string>,
    onToken?: (token: string) => void,
    attachments: Attachment[] = [],
    onToolEvent?: (tc: ToolCallRecord) => void,
  ): Promise<Message> {
    // 校验必填参数
    for (const p of skill.parameters) {
      if (p.required && !paramValues[p.name]?.trim()) {
        throw new Error(`技能「${skill.name}」的必填参数 "${p.label}" 没有填`);
      }
    }
    // 渲染模板
    let rendered = skill.promptTemplate;
    for (const p of skill.parameters) {
      const v = paramValues[p.name] ?? p.defaultValue ?? '';
      rendered = rendered.split(`{{${p.name}}}`).join(v);
    }
    // 清理剩余未填的占位符（全部替换成空串，防泄漏）
    rendered = rendered.replace(/\{\{[^}]+\}\}/g, '');

    if (skill.outputFormat) {
      rendered += `\n\n输出格式要求：\n${skill.outputFormat}`;
    }

    // 触发用的前缀，让历史里能看出这是一次 skill 调用
    const fullContent = `[调用技能: ${skill.name}]\n\n${rendered}`;

    return this.send(
      fullContent,
      onToken,
      attachments,
      onToolEvent,
      skill.allowedTools,
    );
  }

  /**
   * 首次打开员工时触发自我介绍。
   * 如果已有历史消息，直接返回 null 不触发。
   * 如果无 API key 或调用失败，落地到静态 intro fallback。
   */
  async sendSelfIntro(onToken?: (token: string) => void): Promise<Message | null> {
    if (this.messages.length > 0) return null;

    const introPrompt = `请你用 2-3 句话向用户做个自我介绍：说说你叫什么名字（${this.employee.name}），你是谁、能帮用户做什么。语气符合你的人格设定，不要太正式，像同事第一次见面。最后可以问一句开放式的问题，比如「今天想让我帮你做点啥？」`;

    const assistantMsg: Message = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
    };

    // 包一层 callback：先 update store streamText 再透传
    const storeOnToken = (t: string) => {
      this.updateUI({ streamText: this.uiState.streamText + t });
      onToken?.(t);
    };

    this.updateUI({ streaming: true, streamText: '', error: null });

    // 无 key：走静态 intro
    if (!this.llmConfig.apiKey && this.llmConfig.provider !== 'ollama') {
      const fallback = this.buildStaticIntro();
      assistantMsg.content = fallback;
      for (const ch of fallback) storeOnToken(ch);
      this.messages.push(assistantMsg);
      await saveHistory(this.employee.id, this.messages, this.conversationId);
      this.updateUI({
        messages: this.messages.slice(),
        streaming: false,
        streamText: '',
      });
      return assistantMsg;
    }

    const llmMessages = this.buildLLMMessages(introPrompt);
    // 自介 prompt 本身不保留，只保留 assistant 的回复
    llmMessages.pop();
    llmMessages.push({ role: 'user', content: introPrompt });

    const controller = new AbortController();
    this.abortController = controller;

    return new Promise((resolve) => {
      streamChat(
        this.llmConfig,
        llmMessages,
        {
          onToken: (token) => {
            assistantMsg.content += token;
            storeOnToken(token);
          },
          onDone: async (fullText) => {
            assistantMsg.content = fullText || this.buildStaticIntro();
            this.messages.push(assistantMsg);
            await saveHistory(this.employee.id, this.messages, this.conversationId);
            this.updateUI({
              messages: this.messages.slice(),
              streaming: false,
              streamText: '',
            });
            resolve(assistantMsg);
          },
          onError: async () => {
            // 调用失败回退静态 intro
            const fallback = this.buildStaticIntro();
            assistantMsg.content = fallback;
            // 不要再追加：直接覆盖 streamText 为空 + 把 fallback 落进 messages
            this.messages.push(assistantMsg);
            await saveHistory(this.employee.id, this.messages, this.conversationId);
            this.updateUI({
              messages: this.messages.slice(),
              streaming: false,
              streamText: '',
            });
            // 通知外部 callback
            for (const ch of fallback) onToken?.(ch);
            resolve(assistantMsg);
          },
        },
        controller.signal
      );
    });
  }

  /** 用户关掉错误条 */
  clearError(): void {
    this.updateUI({ error: null });
  }

  /** 用户跳过 / 提交反馈后清空 prompt */
  dismissFeedbackPrompt(): void {
    this.updateUI({ feedbackPrompt: null });
  }

  /** 基于 role.intro 或 role.description 生成静态自介 */
  private buildStaticIntro(): string {
    if (this.role.intro) {
      return this.role.intro.replace(/\{name\}/g, this.employee.name);
    }
    return `嗨，我是${this.employee.name}。${this.role.description}。今天想让我帮你做点啥？`;
  }

  /**
   * v0.3.0：用户在 UI 取消某个正在执行的 model-invoked skill (C 模式 silent 角标)。
   *
   * 简单实现：等同 stop() 终止整个 turn + 写一条 memdir feedback 让模型下次别再
   * 自调同一 slug 同一场景。task #25 会再加 cancelCount++ 触发渐进降级。
   *
   * UI 调用入口：SkillInvocationCard 的"取消"按钮。
   *
   * @param tcId 被取消的 invoke_skill tool call ID
   * @param slug 被取消的 skill slug（UI 已知，直接传）
   */
  cancelSkillInvocation(_tcId: string, slug: string): void {
    this.stop();
    // 异步写 memdir feedback + 偏好 cancelCount++（不阻塞 UI 响应）
    this.writeSkillRejectionFeedback(slug, 'silent-cancel').catch((err) => {
      console.warn('[skill] write rejection feedback failed', err);
    });
    void (async () => {
      const { recordSkillRejection } = await import('./skill-preferences');
      await recordSkillRejection(this.employee.id, slug);
    })().catch(() => { /* 偏好记录失败不影响主流程 */ });
  }

  /**
   * v0.3.0：用户在 UI 同意执行 sideEffects=high 的 skill（task #23 接入 B 模式卡片）。
   *
   * 从 pendingSkillConfirms 移除条目 → 直接 invokeSkill 走 user-driven 路径
   * （A 模式：渲染 promptTemplate + 调 send 开新 turn，复用现有 invokeSkill 入口）。
   *
   * @param tcId 待确认条目的 tool call ID
   * @returns 是否找到并执行
   */
  async confirmSkillInvocation(tcId: string): Promise<boolean> {
    const item = this.pendingSkillConfirms.find((p) => p.tcId === tcId);
    if (!item) return false;
    // 移除
    this.pendingSkillConfirms = this.pendingSkillConfirms.filter((p) => p.tcId !== tcId);
    this.updateUI({ pendingSkillConfirms: this.pendingSkillConfirms });
    // find skill
    const skill = (this.role.skills || []).find((s) => s.slug === item.slug);
    if (!skill) return false;
    // v0.3.0：用户同意执行 → 算一次成功 → runCount++ 触发渐进解锁
    void (async () => {
      const { recordSkillRun } = await import('./skill-preferences');
      await recordSkillRun(this.employee.id, item.slug);
    })().catch(() => { /* 偏好记录失败不影响主流程 */ });
    // 走标准 user-driven invokeSkill 路径（开新 turn，allowedTools 收紧）
    await this.invokeSkill(skill, item.params);
    return true;
  }

  /**
   * v0.3.0：用户在 UI 拒绝执行 sideEffects=high 的 skill (B 模式卡片"跳过")。
   *
   * 从 pendingSkillConfirms 移除 + 写 memdir feedback。
   *
   * @param tcId 待确认条目的 tool call ID
   */
  rejectSkillInvocation(tcId: string): void {
    const item = this.pendingSkillConfirms.find((p) => p.tcId === tcId);
    this.pendingSkillConfirms = this.pendingSkillConfirms.filter((p) => p.tcId !== tcId);
    this.updateUI({ pendingSkillConfirms: this.pendingSkillConfirms });
    if (item) {
      const slug = item.slug;
      this.writeSkillRejectionFeedback(slug, 'b-mode-skip').catch((err) => {
        console.warn('[skill] write rejection feedback failed', err);
      });
      void (async () => {
        const { recordSkillRejection } = await import('./skill-preferences');
        await recordSkillRejection(this.employee.id, slug);
      })().catch(() => { /* 偏好记录失败不影响主流程 */ });
    }
  }

  /**
   * v0.3.0 task #24：写一条 memdir feedback 记录用户拒绝模型自调某 skill。
   *
   * recall 系统下次召回时会把这条带到 system prompt，模型自然 backoff（不再自调
   * 或改用文本建议）。
   *
   * @param slug 被拒绝的 skill slug
   * @param mode 拒绝方式（silent-cancel = C 模式角标取消；b-mode-skip = B 模式跳过）
   */
  private async writeSkillRejectionFeedback(
    slug: string,
    mode: 'silent-cancel' | 'b-mode-skip',
  ): Promise<void> {
    // 取触发当前 turn 的最近 user msg 作为上下文摘要
    let userCtx = '(无最近 user 消息)';
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      const m = this.messages[i];
      if (m.role === 'user') {
        const text = typeof m.content === 'string' ? m.content : '';
        userCtx = text.slice(0, 120) + (text.length > 120 ? '…' : '');
        break;
      }
    }
    const modeText = mode === 'silent-cancel'
      ? 'C 模式 silent 角标点取消'
      : 'B 模式 inline 卡片点跳过';
    const now = Date.now();
    const name = `skill-rejection-${slug}-${now}`;
    const description = `用户拒绝自动跑 /${slug}（${modeText}）`;
    const body
      = `## 规则\n\n`
      + `用户在 "${userCtx}" 这个场景下，通过 ${modeText} 拒绝了你自动调用 /${slug} skill。\n\n`
      + `## Why\n\n`
      + `用户行为信号 — 拒绝表示当前场景下用户**不希望** AI 接手或不信任该 skill 自动执行。\n\n`
      + `## How to apply\n\n`
      + `下次遇到类似上下文（"${userCtx.slice(0, 40)}…" 风格），**不要**直接 invoke_skill ${slug}；`
      + `改用自然语言建议（"我可以用 /${slug} 帮你…要走吗"）让用户决定，或者完全不提让用户自己 /${slug} 召唤。\n`;
    const { writeSingleMemory } = await import('./memory');
    await writeSingleMemory(this.employee.id, 'feedback', name, description, body);
  }

  /**
   * 停止生成。v0.2.6：除了 abort 当前 stream，还要清空 pending injects
   * （用户按 stop = 整个对话方向放弃，pending 消息也跟着废）。
   * 不是"abort 但保留 queue"也不是"保留 stream 只清 queue"。
   */
  stop(): void {
    this.abortController?.abort();
    this.abortController = null;
    const hadPending = this.pendingInjects.length > 0;
    this.pendingInjects = [];
    if (this.uiState.streaming || hadPending) {
      this.updateUI({
        streaming: false,
        streamText: '',
        activeToolCalls: [],
        pendingInjectCount: 0,
      });
      emitPetState('aborted');
    }
  }

  getMemory(): Record<string, string> {
    return { ...this.role.memory, ...this.memory };
  }

  async updateMemory(key: string, value: string): Promise<void> {
    if (value) this.memory[key] = value;
    else delete this.memory[key];
    await saveMemory(this.employee.id, this.memory);
  }

  async clearHistory(): Promise<void> {
    this.messages = [];
    // v0.2.6：清历史时同步清 pending injects，避免下次 turn 看到僵尸消息
    this.pendingInjects = [];
    this.updateUI({ messages: [], pendingInjectCount: 0 });
    await saveHistory(this.employee.id, [], this.conversationId);
  }

  getMessages(): Message[] {
    return this.messages;
  }
}

function safeParseJson(s: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(s);
    return typeof v === 'object' && v !== null ? v : null;
  } catch {
    return null;
  }
}
