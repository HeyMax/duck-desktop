import { useState, useRef, useEffect, useMemo, useCallback, useSyncExternalStore } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Square,
  Send,
  ArrowDown,
  KeyRound,
  AlertCircle,
  Sparkles,
  UserCog,
  Star,
  Copy,
  Download,
  FileText,
  FileType,
  Printer,
  Check,
  Paperclip,
  File as FileIcon,
  X,
  Upload,
  ThumbsUp,
  ThumbsDown,
  Bold,
  Italic,
  Code,
  Link as LinkIcon,
  RotateCcw,
  Zap,
  Target,
} from 'lucide-react';
import type {
  Role,
  Employee,
  DuckSettings,
  Message,
  Attachment,
  ToolCallRecord,
} from '../engine/types';
import { LEVEL_LABELS } from '../engine/types';
import { DuckRuntime, type RuntimeUIState } from '../engine/runtime';
import { extractToolHint, formatDuration } from '../engine/tool-hint';
import { listSavedWorkflows, type SavedWorkflow } from '../engine/workflow';
import { supportsVision, LLM_PRESETS } from '../engine/llm';
import { BUILTIN_COMMANDS, matchBuiltinCommands, type BuiltinCommand } from '../engine/builtin-commands';
import { hasVisionFallback } from '../engine/vision-fallback';
import {
  parseFiles,
  ACCEPT_ATTRIBUTE,
  formatSize,
  AttachmentError,
} from '../engine/attachments';
import { Avatar } from './Avatar';
import { ChatEditor, type ChatEditorHandle } from './ChatEditor';
import { MarkdownContent } from './MarkdownContent';
import { PermissionModeSwitcher } from './PermissionModeSwitcher';
import { useT } from '../i18n';
import {
  downloadMessageAsMarkdown,
  downloadMessageAsDocx,
  downloadConversationAsMarkdown,
  downloadConversationAsDocx,
  printContent,
} from '../engine/export';
import { useEscapeKey } from '../hooks/useEscapeKey';

/** 输入框草稿持久化 key prefix。每个员工一份。submit 后清。 */
const DRAFT_KEY_PREFIX = 'duck:chat-draft:';
function getChatDraft(empId: string): string {
  try { return localStorage.getItem(DRAFT_KEY_PREFIX + empId) || ''; } catch { return ''; }
}
function setChatDraft(empId: string, md: string): void {
  try {
    if (md) localStorage.setItem(DRAFT_KEY_PREFIX + empId, md);
    else localStorage.removeItem(DRAFT_KEY_PREFIX + empId);
  } catch { /* localStorage 满 / 隐身模式 — 草稿丢失可接受 */ }
}

interface WorkspaceProps {
  employee: Employee;
  role: Role;
  settings: DuckSettings;
  onOpenSettings: () => void;
  onOpenEmployeeEditor: () => void;
  /** 一键切到指定 model id（用于 vision fallback 推荐） */
  onSwitchModel?: (modelId: string) => void;
  /** v0.2.0 切换权限模式（输入框底部工具栏的切换器用）*/
  onSwitchPermissionMode?: (mode: 'suggest' | 'auto-edit' | 'yolo' | 'plan') => void;
  /** v0.8：实验区页面复用本组件，隐藏员工专属 chrome（职级 / 员工资料）。 */
  /** 把当前对话的导出函数注册给 App，供全局快捷键 ⌘Shift+E 使用 */
  registerExport?: (fn: (() => void) | null) => void;
  /** 全量员工列表（仅用于附件预览展示等，不再用于 runtime 注入） */
  employees?: Employee[];
  /** 全量角色列表 */
  roles?: Role[];
  /** App 顶层创建的 runtime 实例，整个组件就是它的视图 */
  runtime: DuckRuntime;
}

export function Workspace({
  employee,
  role,
  settings,
  onOpenSettings,
  onOpenEmployeeEditor,
  onSwitchModel,
  onSwitchPermissionMode,
  registerExport,
  runtime,
}: WorkspaceProps) {
  const t = useT();
  const [chatInput, setChatInput] = useState(() => getChatDraft(employee.id));
  // 切换员工时把当前员工的草稿读出来同步到 state，保证按钮 disabled 等逻辑用对值
  useEffect(() => {
    setChatInput(getChatDraft(employee.id));
  }, [employee.id]);
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [parsingFiles, setParsingFiles] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  /** 输入框高度（px），用户可以拖拽顶部细条调整。默认 120，持续到切 employee 或刷新 */
  const [inputHeight, setInputHeight] = useState(120);
  // v0.2.6: 删除了 v0.2.5 的本地 queuedMessages sequential batch state。
  // 现在 streaming 时 submit 直接调 runtime.send()，runtime 内部走 live-inject
  // path（user msg 立即 append messages[] + pending 缓冲 + 下次 LLM 调用前 drain
  // 接到当前 turn 上下文）。pendingInjectCount 从 uiState 读，UI 显示为小角标。
  // 设计依据见 feedback_duck_queue_design.md。
  const editorRef = useRef<ChatEditorHandle>(null);
  const isResizingRef = useRef(false);
  /** 粘贴图片时短暂高亮反馈 */
  const [pasteFlash, setPasteFlash] = useState(false);

  /** 清空输入框 + 清掉当前员工的草稿。submit / 触发 skill 后调。 */
  const resetChatInput = useCallback(() => {
    setChatInput('');
    editorRef.current?.clear();
    setChatDraft(employee.id, '');
  }, [employee.id]);

  // ===== 订阅 runtime UI store =====
  // 切换 employee 时 props.runtime 变成另一个实例，useSyncExternalStore 自动重新订阅
  const uiState = useSyncExternalStore(
    runtime.subscribe,
    runtime.getUIState,
    runtime.getUIState,
  );
  const { messages, streaming, streamText, activeToolCalls, error, feedbackPrompt, pendingInjectCount, pendingSkillConfirms, workflowProgress, goal } = uiState;
  const [pendingSkill, setPendingSkill] = useState<import('../engine/types').Skill | null>(null);
  const [skillParamValues, setSkillParamValues] = useState<Record<string, string>>({});
  /** SlashMenu 当前高亮项索引；input 变化时归 0 */
  const [slashMenuActive, setSlashMenuActive] = useState(0);
  /** 用户主动按 Esc / 点击外部跳过菜单的标记；input 变化时重置 */
  const [slashMenuDismissed, setSlashMenuDismissed] = useState(false);
  /** v0.5.1-A：saved workflows 加入 SlashMenu 候选，与 skills 并列 */
  const [savedWorkflows, setSavedWorkflows] = useState<SavedWorkflow[]>([]);
  useEffect(() => {
    let mounted = true;
    listSavedWorkflows().then((list) => {
      if (mounted) setSavedWorkflows(list);
    }).catch(() => {});
    return () => { mounted = false; };
  }, []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /** SlashMenu 候选：input 以 / 开头、长度 ≤ 80、无换行，且 slug/name 部分匹配。
   *  长文本 / 多行粘贴自然不显示 → Enter 走普通发送。 */
  // 内置命令候选（排在补全菜单最前）。含空格 = 已在补参数，不再列命令。
  const filteredBuiltins = useMemo<BuiltinCommand[]>(() => {
    if (!chatInput.startsWith('/')) return [];
    if (chatInput.length > 80 || chatInput.includes('\n')) return [];
    if (chatInput.includes(' ')) return [];
    return matchBuiltinCommands(chatInput.trim());
  }, [chatInput]);

  const filteredSkills = useMemo<import('../engine/types').Skill[]>(() => {
    if (!chatInput.startsWith('/')) return [];
    if (chatInput.length > 80) return [];
    if (chatInput.includes('\n')) return [];
    const q = chatInput.slice(1).toLowerCase();
    return (role.skills || []).filter(
      (s) => s.slug.toLowerCase().includes(q) || s.name.toLowerCase().includes(q),
    );
  }, [chatInput, role.skills]);

  /** v0.5.1-A/F：saved workflows 候选 —— `/` 单字符或 `/wf...` 时列。
   *  - `/` 单字符 → 全部 workflows（与 skills 一起列，user 一眼看到 bundled 示例）
   *  - `/wf` 起 → 按 name prefix 过滤
   *  - 其它 prefix（即 user 在打 skill slug）→ 也按 name include 匹配（自然过滤）
   *  与 skills 同一菜单显示（workflow 排在后），Enter 直接 runtime.runSavedWorkflowDirect。 */
  const filteredWorkflows = useMemo<SavedWorkflow[]>(() => {
    if (!chatInput.startsWith('/')) return [];
    if (chatInput.length > 80) return [];
    if (chatInput.includes('\n')) return [];
    const q = chatInput.slice(1).toLowerCase();
    if (q === '') return savedWorkflows; // 单 `/` 列全
    if (q.startsWith('wf-')) {
      const namePrefix = q.slice(3);
      return savedWorkflows.filter((w) => w.name.toLowerCase().includes(namePrefix));
    }
    if (q === 'wf') return savedWorkflows;
    // 通用 prefix 匹配（user 输 /deep-research 也能命中）
    return savedWorkflows.filter((w) => w.name.toLowerCase().includes(q));
  }, [chatInput, savedWorkflows]);

  const slashMenuVisible = (filteredBuiltins.length + filteredSkills.length + filteredWorkflows.length) > 0 && !slashMenuDismissed;
  const totalCandidates = filteredBuiltins.length + filteredSkills.length + filteredWorkflows.length;

  // input 变化时复位高亮和 dismissed 标记
  useEffect(() => {
    setSlashMenuActive(0);
    setSlashMenuDismissed(false);
  }, [chatInput]);

  // 候选数量变化时把 active 拉回有效范围
  useEffect(() => {
    if (slashMenuActive >= totalCandidates) {
      setSlashMenuActive(Math.max(0, totalCandidates - 1));
    }
  }, [totalCandidates, slashMenuActive]);

  /** v0.5.1-A/E：直接跑 saved workflow（不经 LLM）。inject 合成 user msg + assistant msg。
   *  从 SlashMenu 触发时不带 input；user 在输入框打全 `/wf-name <input>` 走 handleChatSubmit. */
  const triggerSavedWorkflow = useCallback((wf: SavedWorkflow) => {
    if (!runtime) return;
    resetChatInput();
    runtime.runSavedWorkflowDirect(wf.name).catch((err) => {
      alert(`/wf-${wf.name} 失败: ${(err as Error).message}`);
    });
  }, [runtime, resetChatInput]);

  /** 选中内置命令 → 填入命令名 + 空格（带参命令待用户补参数，无参命令直接回车执行）。 */
  const triggerBuiltin = useCallback((cmd: BuiltinCommand) => {
    const text = cmd.name + ' ';
    setChatInput(text);
    editorRef.current?.setText(text);
    setSlashMenuDismissed(true);
  }, []);

  /** 把当前 input 解析成 /<slug> rest，rest 填到 skill 第一个参数槽。 */
  const triggerSkillFromInput = useCallback((skill: import('../engine/types').Skill, input: string) => {
    const match = input.trim().match(/^\/(\S+)\s*(.*)$/s);
    const rest = match?.[2] || '';
    const initialValues: Record<string, string> = {};
    if (rest && skill.parameters.length > 0) {
      initialValues[skill.parameters[0].name] = rest;
    }
    for (const p of skill.parameters) {
      if (!(p.name in initialValues)) initialValues[p.name] = p.defaultValue || '';
    }
    setPendingSkill(skill);
    setSkillParamValues(initialValues);
    resetChatInput();
  }, [resetChatInput]);

  /** 菜单可见时拦截 ↑↓/Enter/Esc，否则放行让 ChatEditor 默认处理。 */
  const onEditorKeyDown = useCallback((e: KeyboardEvent): boolean => {
    if (!slashMenuVisible) return false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSlashMenuActive((i) => Math.min(i + 1, totalCandidates - 1));
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSlashMenuActive((i) => Math.max(i - 1, 0));
      return true;
    }
    if (
      e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing
    ) {
      e.preventDefault();
      // 候选顺序：内置命令 → skills → workflows
      if (slashMenuActive < filteredBuiltins.length) {
        const cmd = filteredBuiltins[slashMenuActive];
        if (cmd) triggerBuiltin(cmd);
      } else if (slashMenuActive < filteredBuiltins.length + filteredSkills.length) {
        const skill = filteredSkills[slashMenuActive - filteredBuiltins.length];
        if (skill) triggerSkillFromInput(skill, chatInput);
      } else {
        const wf = filteredWorkflows[slashMenuActive - filteredBuiltins.length - filteredSkills.length];
        if (wf) triggerSavedWorkflow(wf);
      }
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setSlashMenuDismissed(true);
      return true;
    }
    return false;
  }, [slashMenuVisible, filteredBuiltins, filteredSkills, filteredWorkflows, slashMenuActive, totalCandidates, chatInput, triggerBuiltin, triggerSkillFromInput, triggerSavedWorkflow]);

  // 主模型支持 vision 直接发图；不支持但有 fallback（如 MiniMax Coding Plan）也能发，
  // 只是要先 VLM 转写一次，多个 1-2 秒延迟
  const directVision = supportsVision(settings.llm);
  const runtimeFallback = !directVision && hasVisionFallback(settings.llm);
  const canSendImages = directVision || runtimeFallback;
  // 同 provider 内的 vision 兄弟模型（用于一键切的提示）
  const sameProviderVisionModelId = (() => {
    if (directVision || runtimeFallback) return null;
    const presetKey = Object.keys(LLM_PRESETS).find(
      (k) => LLM_PRESETS[k].provider === settings.llm.provider,
    );
    if (!presetKey) return null;
    return LLM_PRESETS[presetKey].visionFallbackModel || null;
  })();

  // 切换 employee 时重置 *本地* UI state（待发附件 / 拖拽态 / 技能浮窗）。
  // 输入框草稿由上面的 useEffect 单独按 employee.id 加载，不在这里清空。
  // runtime 自己的 messages/streaming 等由 useSyncExternalStore 自动跟过来，不用动。
  useEffect(() => {
    setPendingAttachments([]);
    setAttachmentError(null);
    setPendingSkill(null);
    setSkillParamValues({});
  }, [employee.id]);

  // 滚动到底部：用 sentinel + scrollIntoView，避开 smooth scroll 被新 token 打断的 bug
  // 依赖包含 activeToolCalls.length，这样工具徽章加进来时也会触发滚动
  useEffect(() => {
    // requestAnimationFrame 保证 DOM 已 paint 后再滚
    const id = requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'auto' });
    });
    return () => cancelAnimationFrame(id);
  }, [messages.length, streamText, activeToolCalls.length]);

  // 把导出函数注册给 App，响应 ⌘Shift+E 快捷键
  useEffect(() => {
    if (!registerExport) return;
    const visible = messages.filter((m) => m.role !== 'system');
    registerExport(() => {
      if (visible.length === 0) return;
      downloadConversationAsMarkdown(employee, role, visible);
    });
    return () => registerExport(null);
  }, [registerExport, messages, employee, role]);

  const handleSend = useCallback(
    async (content: string, attachments: Attachment[]) => {
      if (!content.trim() && attachments.length === 0) return;
      try {
        await runtime.send(content, undefined, attachments);
      } catch {
        // 错误已写进 runtime.uiState.error，UI 自动响应
      }
    },
    [runtime],
  );

  const handleFeedback = useCallback(
    async (rating: 'positive' | 'negative' | 'skip', comment?: string) => {
      await runtime.submitFeedback(rating, comment);
      if (rating !== 'skip') {
        import('../engine/telemetry').then(({ track }) =>
          track('feedback_sent', { rating }),
        );
        import('../engine/toast').then(({ showToast }) =>
          showToast({
            kind: 'success',
            title: rating === 'positive' ? t('feedback.toastPositiveTitle') : t('feedback.toastNegativeTitle'),
            description: t('feedback.toastDescription'),
            duration: 3000,
          }),
        );
      }
    },
    [runtime],
  );

  const handleChatSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed && pendingAttachments.length === 0) return;

    // v0.4-M：内置 slash 命令（/compact / /clear）— 对标 Claude Code。
    // 在 SlashMenu skill 解析之前 short-circuit；不走 LLM。
    if (trimmed === '/compact' && runtime) {
      resetChatInput();
      setPendingAttachments([]);
      setAttachmentError(null);
      runtime.manualCompact().then((r) => {
        if (!r.compacted) {
          alert(`/compact: 当前上下文未达压缩阈值或无可压缩内容（tokens ${r.tokensBefore}）`);
        } else {
          alert(`/compact: 完成 ${r.tokensBefore} → ${r.tokensAfter} tokens（节省 ${Math.round(100 - r.tokensAfter * 100 / r.tokensBefore)}%）`);
        }
      }).catch((err) => alert(`/compact 失败: ${err.message}`));
      return;
    }
    if (trimmed === '/clear' && runtime) {
      if (!confirm('清空当前 employee 的对话历史？memdir 长期记忆不动。')) return;
      resetChatInput();
      setPendingAttachments([]);
      setAttachmentError(null);
      runtime.clearMessages().catch((err) => alert(`/clear 失败: ${err.message}`));
      return;
    }
    // /goal —— 设定 / 清除 / 查看当前会话的持续目标（对标 Claude Code /goal）
    if ((trimmed === '/goal' || trimmed.startsWith('/goal ')) && runtime) {
      const arg = trimmed.slice('/goal'.length).trim();
      resetChatInput();
      setPendingAttachments([]);
      setAttachmentError(null);
      if (!arg) {
        const g = runtime.getGoal();
        alert(g
          ? `当前目标：${g}\n\n达成后会自动清除；/goal clear 可手动清除。`
          : '当前没有设定目标。用 /goal <目标> 设一个，员工会持续推进直到达成。');
      } else if (arg === 'clear' || arg === '清除') {
        runtime.clearGoal().then(() => alert('已清除目标。'));
      } else {
        runtime.setGoal(arg).then(() =>
          alert(`已设定目标：${arg}\n\n我会每轮朝它推进，收尾时自动对照检查完成度，不达成不收工（有续跑上限防跑飞）。`));
      }
      return;
    }
    // /model —— 切换当前 provider 下的模型；无参列出可选
    if ((trimmed === '/model' || trimmed.startsWith('/model ')) && runtime) {
      const arg = trimmed.slice('/model'.length).trim();
      const presetKey = Object.keys(LLM_PRESETS).find((k) => LLM_PRESETS[k].provider === settings.llm.provider);
      const models = presetKey ? LLM_PRESETS[presetKey].models : [];
      resetChatInput();
      setPendingAttachments([]);
      setAttachmentError(null);
      if (!arg) {
        if (!onSwitchModel || models.length === 0) {
          onOpenSettings();
          return;
        }
        const list = models
          .map((m) => `  ${m.id === settings.llm.model ? '●' : '○'} ${m.id}${m.label && m.label !== m.id ? ` — ${m.label}` : ''}`)
          .join('\n');
        alert(`当前模型：${settings.llm.model}\n\n可切换（/model <id>）：\n${list}\n\n跨厂商切换请去设置面板。`);
        return;
      }
      const hit = models.find(
        (m) => m.id === arg || m.id.toLowerCase() === arg.toLowerCase() || (m.label && m.label.toLowerCase() === arg.toLowerCase()),
      );
      if (hit && onSwitchModel) {
        onSwitchModel(hit.id);
        alert(`已切到模型：${hit.id}`);
      } else {
        alert(`没找到模型「${arg}」。可选：${models.map((m) => m.id).join(' / ') || '（去设置面板配置）'}`);
      }
      return;
    }
    // /plan —— 进入 Plan 模式（只读调研规划，不动文件）
    if (trimmed === '/plan') {
      resetChatInput();
      setPendingAttachments([]);
      setAttachmentError(null);
      if (onSwitchPermissionMode) {
        onSwitchPermissionMode('plan');
        alert('已进入 Plan 模式：员工只会调研 + 规划，不动文件、不跑改动命令。想让它动手，把权限模式切回 auto-edit。');
      } else {
        onOpenSettings();
      }
      return;
    }
    // /review —— 让独立子 agent 审一遍本会话最近的产出
    if (trimmed === '/review' && runtime) {
      resetChatInput();
      setPendingAttachments([]);
      setAttachmentError(null);
      handleSend(
        '用 spawn_subagent 起一个 code-reviewer 子 agent，审查你在本会话中最近的产出（代码 / 文档 / 交付物），输出：1) 整体评估；2) 问题清单按严重度排序（🔴 必修 / 🟡 建议 / 🟢 nit）；3) 具体改进建议。审完把结论汇总给我。',
        [],
      );
      return;
    }
    // /help —— 列出所有内置命令
    if (trimmed === '/help') {
      resetChatInput();
      setPendingAttachments([]);
      setAttachmentError(null);
      const list = BUILTIN_COMMANDS
        .map((c) => `  ${c.name}${c.arg ? ' ' + c.arg : ''}\n      ${c.hint}`)
        .join('\n');
      alert(`达客内置命令：\n\n${list}\n\n（技能用 /<名字> 触发，输入 / 时会弹补全菜单）`);
      return;
    }
    // v0.5.1-A/E：`/wf-<name> [input]` 直接触发 saved workflow（不经 LLM）。
    // name 必须 kebab-case；name 后面空白起的剩余字串是 wf.input（bundled workflow 用）
    const wfMatch = trimmed.match(/^\/wf-([a-z][a-z0-9-]{0,60})(?:\s+([\s\S]+))?$/);
    if (wfMatch && runtime) {
      const name = wfMatch[1];
      const wfInput = wfMatch[2]?.trim() || undefined;
      resetChatInput();
      setPendingAttachments([]);
      setAttachmentError(null);
      runtime.runSavedWorkflowDirect(name, wfInput).then((r) => {
        if (!r.success && r.error) alert(`/wf-${name} 失败: ${r.error}`);
      }).catch((err) => alert(`/wf-${name} 失败: ${(err as Error).message}`));
      return;
    }

    // 不再做 /<slug> 自动判定 —— skill 触发统一走 SlashMenu 选中（点击或 Enter）。
    // 这里 Enter 永远是「发送普通消息」，对粘贴大段 /tour 这类场景友好。

    const content = chatInput;
    const atts = pendingAttachments;
    resetChatInput();
    setPendingAttachments([]);
    setAttachmentError(null);

    // v0.2.6: 不再做 streaming 时进本地队列。runtime.send() 自己判断 streaming
    // 状态：streaming 时走 live-inject path（user msg 立即 append messages[]
    // + pending 缓冲 + 当前 turn 下次 LLM 调用前 drain）；非 streaming 时开新 turn。
    handleSend(content, atts);
  };

  const handleRunSkill = useCallback(async () => {
    if (!pendingSkill) return;
    // 校验必填
    for (const p of pendingSkill.parameters) {
      if (p.required && !skillParamValues[p.name]?.trim()) {
        // 技能必填校验作为前置错误，写到 runtime store
        // 这里偷懒直接 alert 也行；先复用 store 的 error 通道
        // （因为 Workspace 已经把所有错误统一从 store 读）
        // 但 store 的 setter 是 private，我们只能通过 send 触发，所以这里 alert
        alert(t('workspace.skillRequiredParam', pendingSkill.name, p.label));
        return;
      }
    }

    const skillToRun = pendingSkill;
    const values = skillParamValues;
    setPendingSkill(null);
    setSkillParamValues({});

    try {
      await runtime.invokeSkill(skillToRun, values);
    } catch {
      // 错误已经在 runtime.uiState.error 里
    }
  }, [pendingSkill, skillParamValues, runtime]);

  const handleStop = () => {
    runtime.stop();
  };

  const handleAddFiles = useCallback(async (files: File[] | FileList) => {
    if (!files || (files as FileList).length === 0) return;
    setAttachmentError(null);
    setParsingFiles(true);
    const errs: string[] = [];
    const parsed = await parseFiles(files, (e: AttachmentError) => {
      errs.push(`${e.filename}：${e.message}`);
    });
    setParsingFiles(false);
    if (parsed.length > 0) {
      setPendingAttachments((prev) => [...prev, ...parsed]);
    }
    if (errs.length > 0) {
      setAttachmentError(errs.join('；'));
    }
  }, []);

  const handleRemoveAttachment = (id: string) => {
    setPendingAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      handleAddFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragActive) setDragActive(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    // 只在真正离开容器时关闭
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return;
    setDragActive(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleAddFiles(e.dataTransfer.files);
    }
  };

  // handlePaste：旧的 textarea 版本已经被 TipTap editor 的 handlePaste
  // 取代（ChatEditor 内部挂的 editorProps.handlePaste）。ChatEditor 粘到
  // 图片时调用 onPasteFiles → handleAddFiles + setPasteFlash。

  // 格式化按钮走 editor ref 提供的命令（TipTap 自己维护选区 + 状态）
  const formatBold = () => editorRef.current?.formatBold();
  const formatItalic = () => editorRef.current?.formatItalic();
  const formatCode = () => editorRef.current?.formatCode();
  const formatLink = () => editorRef.current?.formatLink();

  /**
   * 输入框顶部拖拽条：按住往上 → 输入框变高，往下 → 变矮。
   * 跟踪 pointer move 直到 pointer up，更新 inputHeight 状态。
   * min 72px（大约 3 行），max 窗口高度的 70%（防止整个屏幕被输入框吃掉）
   */
  const handleResizePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    const startY = e.clientY;
    const startHeight = inputHeight;
    const maxHeight = Math.floor(window.innerHeight * 0.7);
    const MIN = 72;

    const onMove = (ev: PointerEvent) => {
      if (!isResizingRef.current) return;
      // 向上拖 = 变高（负 delta），向下拖 = 变矮（正 delta）
      const delta = startY - ev.clientY;
      const next = Math.max(MIN, Math.min(maxHeight, startHeight + delta));
      setInputHeight(next);
    };
    const onUp = () => {
      isResizingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const needsKey = error?.code === 'NO_API_KEY' || error?.code === 'AUTH';
  const visibleMessages = messages.filter((m) => m.role !== 'system');

  return (
    <div
      className="relative flex flex-col h-full bg-[color:var(--color-canvas)]"
      onDragOver={handleDragOver}
      onDragEnter={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 拖拽覆盖层 */}
      {dragActive && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-[color:var(--color-duck-50)]/80 backdrop-blur-sm pointer-events-none border-2 border-dashed border-[color:var(--color-duck-500)] m-4 rounded-[18px]">
          <div className="flex flex-col items-center gap-2 text-[color:var(--color-duck-600)]">
            <Upload size={32} />
            <div className="text-[14px] font-semibold">{t('workspace.dropUpload', employee.name)}</div>
            <div className="text-[11px] text-[color:var(--color-ink-500)]">{t('workspace.dropHint')}</div>
          </div>
        </div>
      )}
      {/* 员工信息条 */}
      <div className="relative z-30 flex items-center justify-between px-6 py-3 shrink-0 bg-[color:var(--color-surface)]/70 backdrop-blur-sm">
        <div className="flex items-center gap-3 min-w-0">
          <Avatar src={employee.avatar} size={40} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="text-[14px] font-semibold text-[color:var(--color-ink-900)] truncate">
                {employee.name}
              </div>
              <LevelBadge level={employee.level || 1} />
            </div>
            <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
              {role.name} · {role.description}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <ConversationExportButton
            employee={employee}
            role={role}
            messages={visibleMessages}
            disabled={visibleMessages.length === 0}
          />
          <button
            type="button"
            onClick={onOpenEmployeeEditor}
            title={t('workspace.profileBtn')}
            className={`p-2 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors`}
          >
            <UserCog size={15} />
          </button>
        </div>
      </div>

      {/* 聊天区 */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto overflow-x-hidden px-6 py-6">
        <div className="max-w-[700px] mx-auto flex flex-col gap-6">
          {visibleMessages.length === 0 && !streaming && (
            <div className="text-center py-16 text-[13px] text-[color:var(--color-ink-300)]">
              <Sparkles size={18} className="inline-block mr-1 text-[color:var(--color-duck-500)]" />
              {t('workspace.waitingGreet', employee.name)}
            </div>
          )}
          <AnimatePresence initial={false}>
            {visibleMessages.map((msg) => (
              <motion.div
                key={msg.id}
                layout
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 380, damping: 30, mass: 0.5 }}
                className={`group flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {msg.role === 'assistant' && (
                  <div className="mr-2 mt-1">
                    <Avatar src={employee.avatar} size={32} />
                  </div>
                )}
                <div className={`flex flex-col min-w-0 ${msg.role === 'user' ? 'items-end max-w-[80%]' : 'items-start flex-1'}`}>
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className={`mb-1.5 flex flex-wrap gap-1.5 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      {msg.attachments.map((att) => (
                        <MessageAttachmentChip key={att.id} att={att} />
                      ))}
                    </div>
                  )}
                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <ToolCallGroup toolCalls={msg.toolCalls} runtime={runtime} />
                  )}
                  {msg.content && (
                    <CollapsibleMessage
                      role={msg.role}
                      content={msg.content}
                    />
                  )}
                  {msg.role === 'user' && msg.content && (
                    <UserMessageActions content={msg.content} />
                  )}
                  {msg.role === 'assistant' && (
                    <>
                      <ElapsedTime messages={visibleMessages} currentMsg={msg} />
                      {/* v0.5.1-D: 显示 token usage（仅本轮 LLM 报回；多数走 Anthropic 原生路径才有 cache 字段）*/}
                      {msg.usage && <UsageBadge usage={msg.usage} />}
                      {/* v0.5.1-G: workflow 结果的 transcript 展开器 */}
                      {msg.workflowTranscript && msg.workflowTranscript.length > 0 && (
                        <WorkflowTranscript transcript={msg.workflowTranscript} />
                      )}
                      <MessageActions
                        content={msg.content}
                        employeeName={employee.name}
                        isLast={(() => { const asst = visibleMessages.filter((m) => m.role === 'assistant'); return msg === asst[asst.length - 1]; })()}
                        onRetry={() => {
                          const lastUserMsg = [...visibleMessages].reverse().find((m) => m.role === 'user');
                          if (lastUserMsg?.content && !streaming) {
                            handleSend(lastUserMsg.content, lastUserMsg.attachments || []);
                          }
                        }}
                      />
                    </>
                  )}
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
          {activeToolCalls.length > 0 && (
            <div className="flex justify-start">
              <div className="mr-2 mt-1">
                <Avatar src={employee.avatar} size={32} />
              </div>
              <div className="max-w-[78%] flex flex-col gap-1.5">
                <ToolCallGroup toolCalls={activeToolCalls} runtime={runtime} />
              </div>
            </div>
          )}
          {/* v0.3.0 B 模式：high sideEffects skill 待用户确认 */}
          {pendingSkillConfirms.length > 0 && (
            <div className="flex justify-start">
              <div className="mr-2 mt-1">
                <Avatar src={employee.avatar} size={32} />
              </div>
              <div className="max-w-[78%] flex flex-col gap-2">
                {pendingSkillConfirms.map((item) => (
                  <SkillSuggestionCard key={item.tcId} item={item} runtime={runtime} />
                ))}
              </div>
            </div>
          )}
          {streaming && streamText && (
            <div className="flex justify-start">
              <div className="mr-2 mt-1">
                <Avatar src={employee.avatar} size={32} />
              </div>
              <div className="max-w-[78%] px-0.5 py-0.5 text-[16px] leading-[1.6] text-[color:var(--color-ink-900)]">
                <MarkdownContent content={streamText} />
                <span className="animate-cursor">▊</span>
              </div>
            </div>
          )}
          {streaming && !streamText && activeToolCalls.length === 0 && (
            <div className="flex justify-start">
              <div className="mr-2 mt-1">
                <Avatar src={employee.avatar} size={32} />
              </div>
              <div className="px-0.5 py-1.5 text-[12px] text-[color:var(--color-ink-300)] flex items-center gap-2">
                <span className="flex gap-0.5">
                  <span className="w-1 h-1 rounded-full bg-[color:var(--color-ink-300)] animate-thinking-dot" style={{ animationDelay: '0ms' }} />
                  <span className="w-1 h-1 rounded-full bg-[color:var(--color-ink-300)] animate-thinking-dot" style={{ animationDelay: '160ms' }} />
                  <span className="w-1 h-1 rounded-full bg-[color:var(--color-ink-300)] animate-thinking-dot" style={{ animationDelay: '320ms' }} />
                </span>
                <span>{t('chat.thinking', employee.name)}</span>
              </div>
            </div>
          )}
          {/* v0.5.1-F/G：workflow 跑期间的 live 进度卡 + 取消按钮 */}
          {workflowProgress && (
            <WorkflowProgressCard
              progress={workflowProgress}
              employee={employee}
              onCancel={() => runtime?.abortRunningWorkflow()}
            />
          )}
          {error && <ErrorBanner error={error} needsKey={needsKey} onOpenSettings={onOpenSettings} />}
          {feedbackPrompt && !streaming && (
            <FeedbackBar
              taskCount={feedbackPrompt.taskCount}
              employeeName={employee.name}
              recentMessages={messages}
              onRate={handleFeedback}
            />
          )}
          {/* 滚动 sentinel — 让 scrollIntoView 总能落到最底 */}
          <div ref={bottomRef} className="h-0 w-0" aria-hidden="true" />
        </div>
      </div>

      {/* 消息区 ↔ 输入区之间的 resize 拖拽条 —— 无背景无分界线，与工作面连成一体，
          只在 hover 时露出把手（去掉之前那条割裂的白色横条 + border）*/}
      <div
        onPointerDown={handleResizePointerDown}
        title={t('chat.resizeHandle')}
        className="group relative h-2 shrink-0 cursor-ns-resize flex items-center justify-center"
      >
        <div className="h-[3px] w-12 rounded-full bg-[color:var(--color-ink-200)] opacity-0 group-hover:opacity-60 transition-opacity" />
      </div>

      {/* 输入框 —— 背景继承工作面（不再白色横条铺满），输入卡片浮在其上 */}
      <form
        onSubmit={handleChatSubmit}
        className="px-6 pb-4 pt-1 shrink-0"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          className="hidden"
          onChange={handleFileInputChange}
        />
        <div className="max-w-[720px] mx-auto">
          {/* v0.2.6: live-injection 角标 —— streaming 期间用户追加的消息
           * 已经 append 到聊天 messages[]（聊天里已经能看到），这里只是个
           * 轻量徽章告诉用户"模型还没读到，正等下一轮 LLM 调用 drain"。
           * 没有"取消队列"按钮——用户要中止整个对话方向应该按 Stop。 */}
          {pendingInjectCount > 0 && (
            <div className="mb-2 flex items-center gap-1.5 text-[11px] text-[color:var(--color-ink-500)]">
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-[color:var(--color-duck-50)] text-[color:var(--color-duck-600)] font-medium text-[11px]">
                {pendingInjectCount}
              </span>
              <span>{t('chat.injectedPending', String(pendingInjectCount))}</span>
            </div>
          )}
          {/* 待发附件 chips */}
          {pendingAttachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {pendingAttachments.map((att) => (
                <PendingAttachmentChip
                  key={att.id}
                  att={att}
                  canSendImages={canSendImages}
                  onRemove={() => handleRemoveAttachment(att.id)}
                />
              ))}
            </div>
          )}
          {attachmentError && (
            <div className="mb-2 flex items-start gap-1.5 text-[11px] text-[color:var(--color-danger)]">
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              <span>{attachmentError}</span>
            </div>
          )}
          {pendingAttachments.some((a) => a.kind === 'image') && !canSendImages && (
            <div className="mb-2 flex items-start gap-1.5 text-[11px] text-[color:var(--color-danger)] leading-[1.5]">
              <AlertCircle size={12} className="shrink-0 mt-0.5" />
              <span>
                {t('workspace.noVisionTitle', settings.llm.model)}
                {sameProviderVisionModelId && onSwitchModel ? (
                  <>
                    {' '}{t('workspace.hasVisionModel')} <span className="font-mono">{sameProviderVisionModelId}</span>
                    <button
                      type="button"
                      onClick={() => onSwitchModel(sameProviderVisionModelId)}
                      className="underline hover:text-[color:var(--color-ink-900)] ml-0.5 font-medium"
                    >
                      {t('workspace.switchVision')}
                    </button>
                  </>
                ) : (
                  <>
                    {' '}{t('workspace.noVisionHint')}
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="underline hover:text-[color:var(--color-ink-900)] ml-0.5"
                    >
                      {t('workspace.goSettings')}
                    </button>
                  </>
                )}
              </span>
            </div>
          )}
          {pendingAttachments.some((a) => a.kind === 'image') && !directVision && runtimeFallback && (
            <div className="mb-2 flex items-start gap-1.5 text-[11px] text-[color:var(--color-ink-500)] leading-[1.5]">
              <AlertCircle size={12} className="shrink-0 mt-0.5 text-[color:var(--color-duck-500)]" />
              <span>
                {t('workspace.visionFallback', settings.llm.model)}
              </span>
            </div>
          )}

          {/* /goal 持续目标条：设了目标就一直显示，提醒用户「员工正朝这个目标干」，× 可清除 */}
          {goal && (
            <div className="mb-2 flex items-center gap-2 px-3 py-1.5 rounded-[12px] bg-[color:var(--color-duck-50)] text-[12px] text-[color:var(--color-ink-700)]">
              <Target size={13} className="shrink-0 text-[color:var(--color-duck-600)]" />
              <span className="shrink-0 text-[color:var(--color-ink-400)]">目标</span>
              <span className="truncate flex-1">{goal}</span>
              <button
                type="button"
                onClick={() => runtime.clearGoal()}
                title="清除目标"
                className="shrink-0 text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-600)] transition-colors"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* 输入框整体容器（Slack/iMessage 风：所有控件放一个盒子里） */}
          <div
            className={`relative rounded-[18px] bg-[color:var(--color-surface-alt)] transition-all ${
              pasteFlash
                ? 'shadow-[var(--ring-brand-strong)]'
                : 'focus-within:shadow-[var(--ring-brand)]'
            }`}
          >
            {/* TipTap 富文本编辑器。高度由 inputHeight state 控制。
             * 提交走 onSubmit prop，粘贴文件走 onPasteFiles prop，
             * 格式化通过 editorRef 的命令式 API */}
            {/* Slash command menu */}
            {slashMenuVisible && (
              <SlashMenu
                builtins={filteredBuiltins}
                skills={filteredSkills}
                workflows={filteredWorkflows}
                activeIndex={slashMenuActive}
                onActivate={setSlashMenuActive}
                onSelectBuiltin={triggerBuiltin}
                onSelect={(skill) => triggerSkillFromInput(skill, chatInput)}
                onSelectWorkflow={triggerSavedWorkflow}
              />
            )}
            <ChatEditor
              key={`${employee.id}-${settings.locale || 'zh-CN'}`}
              ref={editorRef}
              height={inputHeight}
              /* v0.2.5+: 不 disable={streaming} —— Claude Code 风格允许 agent
               * 跑期间继续输入。v0.2.6 改成 submit 即注入到当前 turn 上下文
               * （runtime live-inject），不再做 sequential 队列 */
              disabled={false}
              initialMarkdown={getChatDraft(employee.id)}
              placeholder={
                parsingFiles
                  ? t('chat.placeholderParsing')
                  : streaming
                    ? t('chat.placeholderQueued', employee.name)
                    : t('chat.placeholder', employee.name)
              }
              onChange={(md) => {
                setChatInput(md);
                setChatDraft(employee.id, md);
              }}
              onKeyDownIntercept={onEditorKeyDown}
              onSubmit={() => handleChatSubmit()}
              onPasteFiles={(files) => {
                handleAddFiles(files);
                setPasteFlash(true);
                setTimeout(() => setPasteFlash(false), 600);
              }}
            />

            {/* 底部工具栏：左边附件 + 格式按钮，右边发送 */}
            <div className="flex items-center justify-between gap-1 px-2 pb-2 pt-1 border-t border-[color:var(--color-line-soft)]">
              <div className="flex items-center gap-0.5">
                <ToolbarButton
                  onClick={() => fileInputRef.current?.click()}
                  disabled={parsingFiles}
                  title={t('chat.attachTitle')}
                >
                  <Paperclip size={14} />
                </ToolbarButton>
                <div className="w-px h-4 bg-[color:var(--color-line-soft)] mx-1" />
                <ToolbarButton
                  onClick={formatBold}
                  title={t('chat.boldTitle')}
                >
                  <Bold size={13} />
                </ToolbarButton>
                <ToolbarButton
                  onClick={formatItalic}
                  title={t('chat.italicTitle')}
                >
                  <Italic size={13} />
                </ToolbarButton>
                <ToolbarButton
                  onClick={formatCode}
                  title={t('chat.codeTitle')}
                >
                  <Code size={13} />
                </ToolbarButton>
                <ToolbarButton
                  onClick={formatLink}
                  title={t('chat.linkTitle')}
                >
                  <LinkIcon size={13} />
                </ToolbarButton>
                {onSwitchPermissionMode && (
                  <>
                    <div className="w-px h-4 bg-[color:var(--color-line-soft)] mx-1" />
                    <PermissionModeSwitcher
                      mode={settings.permissionMode || 'auto-edit'}
                      onChange={onSwitchPermissionMode}
                    />
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-[color:var(--color-ink-300)] hidden sm:inline">
                  {streaming
                    ? chatInput.trim() || pendingAttachments.length > 0
                      ? t('chat.enqueueHint')
                      : t('chat.generating')
                    : t('chat.sendHint')}
                </span>
                {/* streaming 时若用户没输任何东西，主按钮 = Stop；
                 * streaming 时若有输入 → 主按钮 = Queue（进队列，不打断当前 turn）+ 旁边小 Stop；
                 * 非 streaming 时主按钮 = Send。
                 * 这是 Claude Code 风格：用户随时能继续打字 + 排下一句，但 Stop 始终可达。 */}
                {streaming && (chatInput.trim() || pendingAttachments.length > 0) && (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="shrink-0 h-8 w-8 rounded-[10px] flex items-center justify-center text-[color:var(--color-ink-500)] bg-[color:var(--color-bg-soft)] hover:bg-[color:var(--color-bg-strong)] transition-all active:scale-[0.95]"
                    title={t('chat.stopTitle')}
                  >
                    <Square size={13} />
                  </button>
                )}
                <button
                  type={streaming ? 'button' : 'submit'}
                  onClick={
                    streaming
                      ? (chatInput.trim() || pendingAttachments.length > 0
                          ? () => handleChatSubmit()
                          : handleStop)
                      : undefined
                  }
                  className="shrink-0 h-8 w-8 rounded-[10px] flex items-center justify-center text-[color:var(--color-on-brand)] bg-[color:var(--color-duck-500)] hover:bg-[color:var(--color-duck-600)] transition-all active:scale-[0.95] disabled:opacity-40 disabled:cursor-not-allowed"
                  disabled={
                    !streaming &&
                    !chatInput.trim() &&
                    pendingAttachments.length === 0
                  }
                  title={
                    streaming
                      ? chatInput.trim() || pendingAttachments.length > 0
                        ? t('chat.enqueueTitle')
                        : t('chat.stopTitle')
                      : t('chat.sendTitle')
                  }
                >
                  {streaming ? (
                    chatInput.trim() || pendingAttachments.length > 0 ? (
                      <ArrowDown size={13} />
                    ) : (
                      <Square size={13} />
                    )
                  ) : (
                    <Send size={13} />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      </form>

      {/* 技能运行对话框 */}
      {pendingSkill && (
        <SkillRunDialog
          skill={pendingSkill}
          values={skillParamValues}
          onChange={setSkillParamValues}
          onConfirm={handleRunSkill}
          onCancel={() => {
            setPendingSkill(null);
            setSkillParamValues({});
          }}
        />
      )}
    </div>
  );
}

/**
 * 底部工具栏的通用小按钮：8x8 无背景，hover 浅灰底 + 加深图标色。
 * 所有格式按钮 + 附件按钮共用一套样式，防止各 button 样式漂移。
 */
/**
 * 可折叠消息气泡。长消息（高度超过 COLLAPSE_THRESHOLD）只显示前半段 +
 * 底部渐变遮罩 + "{t('chat.expandFull')}" 按钮。点击后展开到完整高度。
 *
 * 参考：微信朋友圈"展开"、Twitter "Show more"、飞书消息折叠。
 * 用户一眼能看到底部有可点击的区域 → 直觉知道还有更多内容。
 */
const COLLAPSE_THRESHOLD = 320; // px，超过这个高度才折叠

function CollapsibleMessage({ role, content }: { role: string; content: string }) {
  const t = useT();
  const [collapsed, setCollapsed] = useState(true);
  const [needsCollapse, setNeedsCollapse] = useState(false);
  const innerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (innerRef.current) {
      setNeedsCollapse(innerRef.current.scrollHeight > COLLAPSE_THRESHOLD);
    }
  }, [content]);

  const isCollapsed = needsCollapse && collapsed;

  return (
    <div
      className={`relative overflow-hidden text-[color:var(--color-ink-900)] ${
        role === 'user'
          ? 'rounded-[18px] rounded-br-[5px] bg-[color:var(--color-user-bubble)] border border-[color:var(--color-user-bubble-border)]'
          : ''
      }`}
      style={isCollapsed ? { maxHeight: `${COLLAPSE_THRESHOLD}px` } : undefined}
    >
      <div ref={innerRef} className={`text-[16px] leading-[1.6] ${role === 'user' ? 'px-[18px] py-3' : 'px-0.5 py-0.5'}`}>
        <MarkdownContent
          content={content}
          className={role === 'user' ? 'msg-user' : ''}
        />
      </div>
      {isCollapsed && (
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className={`absolute bottom-0 left-0 right-0 h-16 flex items-end justify-center pb-2 cursor-pointer transition-colors ${
            role === 'user'
              ? 'bg-gradient-to-t from-[color:var(--color-user-bubble)] via-[color:var(--color-user-bubble)]/80 to-transparent'
              : 'bg-gradient-to-t from-[color:var(--color-surface)] via-[color:var(--color-surface)]/70 to-transparent'
          }`}
        >
          <span className="text-[12px] font-medium flex items-center gap-1 text-[color:var(--color-duck-700)] hover:text-[color:var(--color-duck-600)]">
            {t('chat.expandFull')}
          </span>
        </button>
      )}
      {needsCollapse && !collapsed && (
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          className="w-full flex justify-center py-1.5 text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)] transition-colors"
        >
          {t('chat.collapse')}
        </button>
      )}
    </div>
  );
}

function ToolbarButton({
  children,
  onClick,
  disabled,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="h-7 w-7 rounded-[8px] flex items-center justify-center text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-900)] transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
}

function SkillRunDialog({
  skill,
  values,
  onChange,
  onConfirm,
  onCancel,
}: {
  skill: import('../engine/types').Skill;
  values: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  useEscapeKey(onCancel);
  const updateValue = (name: string, v: string) =>
    onChange({ ...values, [name]: v });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 animate-fade-in">
      <div className="animate-scale-in w-full max-w-[520px] rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden flex flex-col">
        <div className="px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2 text-[11px] text-[color:var(--color-duck-600)] mb-1">
            <span className="px-1.5 py-0.5 rounded bg-[color:var(--color-duck-50)] font-mono">
              /{skill.slug}
            </span>
            {t('workspace.skill')}
          </div>
          <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">{skill.name}</h2>
          {skill.description && (
            <p className="mt-1 text-[12px] text-[color:var(--color-ink-500)]">{skill.description}</p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4 max-h-[50vh]">
          {skill.parameters.length === 0 && (
            <div className="text-[12px] text-[color:var(--color-ink-300)]">
              {t('workspace.skillNoParams')}
            </div>
          )}
          {skill.parameters.map((p) => (
            <div key={p.name}>
              <label className="block text-[12px] font-medium text-[color:var(--color-ink-500)] mb-1.5">
                {p.label || p.name}
                {p.required && <span className="text-[color:var(--color-danger)] ml-1">*</span>}
              </label>
              {p.type === 'textarea' ? (
                <textarea
                  className="duck-textarea text-[12px]"
                  rows={4}
                  placeholder={p.placeholder}
                  value={values[p.name] || ''}
                  onChange={(e) => updateValue(p.name, e.target.value)}
                  autoFocus={p === skill.parameters[0]}
                />
              ) : p.type === 'select' ? (
                <select
                  className="duck-input"
                  value={values[p.name] || ''}
                  onChange={(e) => updateValue(p.name, e.target.value)}
                >
                  <option value="">{t('workspace.selectPlaceholder')}</option>
                  {(p.options || []).map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={p.type === 'number' ? 'number' : 'text'}
                  className="duck-input"
                  placeholder={p.placeholder}
                  value={values[p.name] || ''}
                  onChange={(e) => updateValue(p.name, e.target.value)}
                  autoFocus={p === skill.parameters[0]}
                />
              )}
            </div>
          ))}
        </div>

        <div className="flex gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={onConfirm}
            className="duck-btn-primary flex-1 h-10 text-[13px]"
          >
            {t('workspace.runSkill')}
          </button>
          <button type="button" onClick={onCancel} className="duck-btn-ghost h-10 text-[13px]">
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

function PendingAttachmentChip({
  att,
  canSendImages,
  onRemove,
}: {
  att: Attachment;
  canSendImages: boolean;
  onRemove: () => void;
}) {
  const t = useT();
  const isImage = att.kind === 'image';
  const disabled = isImage && !canSendImages;
  return (
    <div
      className={`group relative flex items-center gap-2 rounded-[10px] border pl-1 pr-7 py-1 ${
        disabled
          ? 'border-[color:var(--color-danger)]/40 bg-[color:var(--color-danger)]/5'
          : 'border-[color:var(--color-line)] bg-[color:var(--color-surface)]'
      }`}
    >
      {isImage ? (
        <img
          src={att.data}
          alt={att.filename}
          className="w-9 h-9 rounded-[8px] object-cover"
        />
      ) : (
        <div className="w-9 h-9 rounded-[8px] bg-[color:var(--color-canvas)] flex items-center justify-center">
          <FileIcon size={16} className="text-[color:var(--color-ink-500)]" />
        </div>
      )}
      <div className="flex flex-col min-w-0 max-w-[160px]">
        <div className="text-[11px] font-medium text-[color:var(--color-ink-900)] truncate">
          {att.filename}
        </div>
        <div className="text-[11px] text-[color:var(--color-ink-300)]">
          {isImage
            ? formatSize(att.sizeBytes)
            : `${att.charCount ? t('workspace.chars', att.charCount.toLocaleString()) : formatSize(att.sizeBytes)}`}
        </div>
      </div>
      <button
        type="button"
        onClick={onRemove}
        className="absolute right-1 top-1 p-0.5 rounded hover:bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-900)]"
        title={t('workspace.remove')}
      >
        <X size={11} />
      </button>
    </div>
  );
}

function FeedbackBar({
  taskCount,
  employeeName,
  recentMessages,
  onRate,
}: {
  taskCount: number;
  employeeName: string;
  recentMessages: Message[];
  onRate: (rating: 'positive' | 'negative' | 'skip', comment?: string) => void;
}) {
  const t = useT();
  const [mode, setMode] = useState<'ask' | 'negative-input'>('ask');
  const [comment, setComment] = useState('');

  const previews = recentMessages
    .filter((m) => m.role === 'assistant' && m.content)
    .slice(-5)
    .map((m) => m.content.replace(/\n+/g, ' ').slice(0, 40) + (m.content.length > 40 ? '…' : ''));

  return (
    <div className="rounded-[14px] border border-[color:var(--color-duck-200)] bg-[color:var(--color-duck-50)] px-4 py-3 animate-fade-up">
      <div className="text-[12px] text-[color:var(--color-ink-700)] mb-2">
        {mode === 'ask'
          ? t('feedback.intro', employeeName, String(taskCount))
          : t('feedback.introNegative')}
      </div>

      {mode === 'ask' && previews.length > 0 && (
        <div className="mb-2.5 flex flex-col gap-1">
          {previews.map((p, i) => (
            <div
              key={i}
              className="text-[11px] text-[color:var(--color-ink-500)] pl-3 border-l-2 border-[color:var(--color-duck-300)] leading-[1.5] truncate"
            >
              {p}
            </div>
          ))}
        </div>
      )}

      {mode === 'negative-input' && (
        <div className="mb-2.5">
          <textarea
            autoFocus
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={t('feedback.negativePlaceholder')}
            className="w-full h-20 px-3 py-2 rounded-[10px] border border-[color:var(--color-line)] bg-[color:var(--color-surface)] text-[12px] leading-[1.6] text-[color:var(--color-ink-900)] placeholder:text-[color:var(--color-ink-300)] outline-none focus:border-[color:var(--color-duck-500)] focus:shadow-[var(--ring-brand)] resize-none"
          />
        </div>
      )}

      <div className="flex items-center gap-2">
        {mode === 'ask' ? (
          <>
            <button
              type="button"
              onClick={() => onRate('positive')}
              className="flex items-center gap-1 h-8 px-3 rounded-[8px] text-[12px] font-medium bg-[color:var(--color-surface)] border border-[color:var(--color-line)] hover:bg-[color:var(--color-duck-100)] hover:border-[color:var(--color-duck-500)] text-[color:var(--color-ink-900)] transition-all"
            >
              <ThumbsUp size={12} /> {t('feedback.positive')}
            </button>
            <button
              type="button"
              onClick={() => setMode('negative-input')}
              className="flex items-center gap-1 h-8 px-3 rounded-[8px] text-[12px] font-medium bg-[color:var(--color-surface)] border border-[color:var(--color-line)] hover:bg-[color:var(--color-danger)]/10 hover:border-[color:var(--color-danger)] text-[color:var(--color-ink-900)] transition-all"
            >
              <ThumbsDown size={12} /> {t('feedback.negative')}
            </button>
            <button
              type="button"
              onClick={() => onRate('skip')}
              className="ml-auto text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)]"
            >
              {t('common.skip')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onRate('negative', comment.trim() || undefined)}
              className="flex items-center gap-1 h-8 px-4 rounded-[8px] text-[12px] font-medium bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] hover:bg-[color:var(--color-duck-600)] transition-all"
            >
              {t('feedback.submit')}
            </button>
            <button
              type="button"
              onClick={() => { setMode('ask'); setComment(''); }}
              className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)]"
            >
              {t('common.back')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function ToolCallGroup({
  toolCalls,
  runtime,
}: {
  toolCalls: ToolCallRecord[];
  runtime?: DuckRuntime;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const label: Record<string, string> = {
    web_search: t('workspace.toolWebSearch'),
    web_fetch: t('workspace.toolWebFetch'),
    save_note: t('workspace.toolSaveNote'),
  };

  // v0.3.0: invoke_skill 调用走单独的 SkillInvocationCard（C 模式 silent 角标），
  // 不走通用 badge 路径。其他工具仍走原来的 group / collapse 逻辑。
  const skillInvocations = toolCalls.filter((tc) => tc.name === 'invoke_skill');
  const otherToolCalls = toolCalls.filter((tc) => tc.name !== 'invoke_skill');

  // Group consecutive calls by tool name (only non-skill tools)
  const groups: Array<{ name: string; count: number; lastStatus: ToolCallRecord['status']; calls: ToolCallRecord[] }> = [];
  for (const tc of otherToolCalls) {
    const last = groups[groups.length - 1];
    if (last && last.name === tc.name) {
      last.count++;
      last.lastStatus = tc.status;
      last.calls.push(tc);
    } else {
      groups.push({ name: tc.name, count: 1, lastStatus: tc.status, calls: [tc] });
    }
  }

  const totalDone = otherToolCalls.filter((tc) => tc.status === 'done').length;
  const hasRunning = otherToolCalls.some((tc) => tc.status === 'running');
  const shouldCollapse = otherToolCalls.length > 3 && !hasRunning;

  // 渲染顺序：先 skill 卡片（视觉显眼），再普通 tool badge
  const skillCards = skillInvocations.map((tc) => (
    <SkillInvocationCard key={tc.id} tc={tc} runtime={runtime} />
  ));

  if (otherToolCalls.length === 0) {
    // 只有 skill 调用 → 直接列卡片
    return <div className="mb-1.5 flex flex-col gap-1.5 items-start">{skillCards}</div>;
  }

  if (shouldCollapse && !expanded) {
    return (
      <div className="mb-1.5 flex flex-col gap-1.5 items-start">
        {skillCards}
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] text-[11px] hover:bg-[color:var(--color-line-soft)] transition-colors"
        >
          <span className="w-2 h-2 rounded-full bg-[color:var(--color-duck-500)] shrink-0" />
          <span className="text-[color:var(--color-ink-700)]">
            {groups.map((g) => `${label[g.name] || g.name}${g.count > 1 ? ` ×${g.count}` : ''}`).join(' → ')}
          </span>
          <span className="text-[color:var(--color-ink-300)]">({totalDone}/{otherToolCalls.length})</span>
        </button>
      </div>
    );
  }

  return (
    <div className="mb-1.5 flex flex-col gap-1.5 items-start">
      {skillCards}
      {shouldCollapse && (
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)]"
        >
          ▴ collapse
        </button>
      )}
      {otherToolCalls.map((tc) => (
        <ToolCallBadge key={tc.id} tc={tc} />
      ))}
    </div>
  );
}

/**
 * v0.3.0 task #22：SkillInvocationCard — C 模式 silent 角标。
 *
 * 渲染模型自调 skill (invoke_skill tool call) 的视觉反馈。设计原则
 * 对标 [[feedback_duck_design_aesthetic]]：无 emoji 全 lucide / 克制 hover /
 * 退场动画 / 视觉跟普通 tool badge 区分（duck-50 浅黄底突出 skill 是"高语义"操作）。
 *
 * 三种状态视觉：
 *   running → Zap pulse + "正在用 /<slug>" + [查看] [取消] ghost buttons
 *   done    → Zap solid + "/<slug> 完成"（半透明）
 *   error/denied → AlertCircle + "/<slug>" + 错误简述（红调）
 */
function SkillInvocationCard({
  tc,
  runtime,
}: {
  tc: ToolCallRecord;
  runtime?: DuckRuntime;
}) {
  const [showTemplate, setShowTemplate] = useState(false);
  const slug = typeof tc.arguments?.slug === 'string' ? tc.arguments.slug : '?';
  const params = (tc.arguments && typeof tc.arguments.params === 'object' && tc.arguments.params !== null)
    ? tc.arguments.params as Record<string, string>
    : {};

  if (tc.status === 'running') {
    return (
      <>
        <div className="inline-flex items-center gap-2 px-3 py-2 rounded-[10px] bg-[color:var(--color-duck-50)] border border-[color:var(--color-duck-200)] text-[12px]">
          <Zap size={13} className="text-[color:var(--color-duck-500)] animate-pulse" />
          <span className="text-[color:var(--color-duck-700)] font-medium">正在用</span>
          <code className="text-[color:var(--color-duck-700)] font-mono">/{slug}</code>
          <div className="ml-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowTemplate(true)}
              className="text-[11px] text-[color:var(--color-ink-500)] hover:text-[color:var(--color-ink-900)] transition-colors"
            >
              查看
            </button>
            <span className="text-[color:var(--color-duck-200)]">·</span>
            <button
              type="button"
              onClick={() => runtime?.cancelSkillInvocation(tc.id, slug)}
              className="text-[11px] text-[color:var(--color-ink-500)] hover:text-[color:var(--color-danger)] transition-colors"
            >
              取消
            </button>
          </div>
        </div>
        {showTemplate && (
          <SkillTemplateDialog
            slug={slug}
            params={params}
            result={tc.result}
            onClose={() => setShowTemplate(false)}
          />
        )}
      </>
    );
  }

  if (tc.status === 'done') {
    return (
      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-[10px] bg-[color:var(--color-duck-50)]/50 border border-[color:var(--color-duck-100)] text-[11px] text-[color:var(--color-duck-700)]/80">
        <Zap size={11} className="text-[color:var(--color-duck-500)]" />
        <code className="font-mono">/{slug}</code>
        <span>完成</span>
        <button
          type="button"
          onClick={() => setShowTemplate(true)}
          className="text-[11px] text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-700)] transition-colors"
        >
          查看
        </button>
        {showTemplate && (
          <SkillTemplateDialog
            slug={slug}
            params={params}
            result={tc.result}
            onClose={() => setShowTemplate(false)}
          />
        )}
      </div>
    );
  }

  // error / denied
  return (
    <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-[10px] bg-[color:var(--color-danger-soft)] border border-[color:var(--color-danger)]/30 text-[11px] text-[color:var(--color-danger)]">
      <AlertCircle size={11} />
      <code className="font-mono">/{slug}</code>
      <span>{tc.status === 'denied' ? '被拒' : '失败'}</span>
      {tc.result && (
        <span className="text-[color:var(--color-ink-500)] truncate max-w-[280px]" title={tc.result}>
          · {tc.result.slice(0, 60)}
        </span>
      )}
    </div>
  );
}

/**
 * v0.3.0 task #23：SkillSuggestionCard — B 模式 inline 确认卡片。
 *
 * 触发：模型自调 high sideEffects skill → runtime 登记 pendingSkillConfirms →
 * 此卡片渲染让用户点 [跑] 或 [跳过]。
 *
 * 跑 → runtime.confirmSkillInvocation(tcId) → 执行（走 A 模式 user-driven path
 * 复用现有 invokeSkill 入口，开新 turn）
 * 跳过 → runtime.rejectSkillInvocation(tcId) → 移除 + task #24 写 memdir
 *
 * 设计原则对标 Apple/Anthropic：克制提示文案、duck 色突出"AI 在征求你同意"、
 * 主按钮 primary 但不大、跳过 ghost、无 emoji。
 */
function SkillSuggestionCard({
  item,
  runtime,
}: {
  item: { tcId: string; slug: string; name: string; description: string; params: Record<string, string> };
  runtime: DuckRuntime;
}) {
  return (
    <div className="rounded-[14px] border border-[color:var(--color-duck-200)] bg-[color:var(--color-duck-50)]/60 p-3 max-w-[420px]">
      <div className="flex items-start gap-2 mb-3">
        <div className="mt-0.5 shrink-0 w-6 h-6 rounded-full bg-[color:var(--color-duck-100)] flex items-center justify-center">
          <Zap size={13} className="text-[color:var(--color-duck-600)]" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium text-[color:var(--color-ink-900)]">
            想用 <code className="font-mono text-[12px] px-1 py-0.5 rounded bg-[color:var(--color-duck-100)] text-[color:var(--color-duck-700)]">/{item.slug}</code> 帮你
          </div>
          <div className="text-[12px] text-[color:var(--color-ink-500)] mt-1 leading-[1.5]">
            <span className="font-medium">{item.name}</span> — {item.description}
          </div>
          <div className="text-[11px] text-[color:var(--color-ink-300)] mt-1.5">
            强副作用技能，确认后才执行
          </div>
        </div>
      </div>
      {Object.keys(item.params).length > 0 && (
        <div className="mb-3 text-[11px] bg-[color:var(--color-surface)]/60 rounded-[8px] p-2">
          <div className="text-[11px] text-[color:var(--color-ink-300)] mb-1">参数</div>
          <div className="font-mono text-[color:var(--color-ink-700)] space-y-0.5">
            {Object.entries(item.params).map(([k, v]) => (
              <div key={k}>
                <span className="text-[color:var(--color-ink-500)]">{k}:</span>{' '}
                <span>{v}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="flex items-center gap-2 justify-end">
        <button
          type="button"
          onClick={() => runtime.rejectSkillInvocation(item.tcId)}
          className="px-3 py-1.5 text-[12px] text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)] rounded-[8px] transition-colors"
        >
          跳过
        </button>
        <button
          type="button"
          onClick={() => runtime.confirmSkillInvocation(item.tcId)}
          className="px-3.5 py-1.5 text-[12px] font-medium bg-[color:var(--color-duck-500)] hover:bg-[color:var(--color-duck-600)] text-[color:var(--color-on-brand)] rounded-[8px] transition-all active:scale-[0.97]"
        >
          跑
        </button>
      </div>
    </div>
  );
}

/** v0.3.0：SkillInvocationCard 的"查看模板"弹窗，只读显示渲染后的 prompt 模板 */
function SkillTemplateDialog({
  slug,
  params,
  result,
  onClose,
}: {
  slug: string;
  params: Record<string, string>;
  result: string | undefined;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-[color:var(--color-surface)] rounded-[14px] border border-[color:var(--color-line)] shadow-xl max-w-[640px] w-[90%] max-h-[80vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-2 text-[13px] font-medium">
            <Zap size={14} className="text-[color:var(--color-duck-500)]" />
            <code className="font-mono">/{slug}</code>
            <span className="text-[color:var(--color-ink-300)]">渲染后的指令</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-900)]"
          >
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-3">
          {Object.keys(params).length > 0 && (
            <div className="text-[11px]">
              <div className="text-[color:var(--color-ink-300)] mb-1">参数</div>
              <div className="space-y-0.5 font-mono bg-[color:var(--color-canvas)] rounded-[8px] p-2">
                {Object.entries(params).map(([k, v]) => (
                  <div key={k}>
                    <span className="text-[color:var(--color-ink-500)]">{k}:</span>{' '}
                    <span className="text-[color:var(--color-ink-900)]">{v}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="text-[11px]">
            <div className="text-[color:var(--color-ink-300)] mb-1">渲染结果（喂给 AI）</div>
            <pre className="text-[11px] font-mono whitespace-pre-wrap bg-[color:var(--color-canvas)] rounded-[8px] p-2 text-[color:var(--color-ink-700)]">
              {result || '(skill 还在执行，未生成 result)'}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}

function ElapsedTime({ messages, currentMsg }: { messages: Message[]; currentMsg: Message }) {
  const idx = messages.indexOf(currentMsg);
  if (idx < 1) return null;

  // Find the preceding user message
  let userMsg: Message | null = null;
  for (let i = idx - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      userMsg = messages[i];
      break;
    }
  }
  if (!userMsg) return null;

  const elapsed = (currentMsg.timestamp - userMsg.timestamp) / 1000;
  if (elapsed < 1) return null;

  const fmt = elapsed < 60
    ? `${elapsed.toFixed(1)}s`
    : elapsed < 3600
      ? `${Math.floor(elapsed / 60)}m ${Math.round(elapsed % 60)}s`
      : `${Math.floor(elapsed / 3600)}h ${Math.floor((elapsed % 3600) / 60)}m`;

  return (
    <div className="mt-1 text-[11px] text-[color:var(--color-ink-300)]">
      {fmt}
    </div>
  );
}

function SlashMenu({ builtins, skills, workflows, activeIndex, onActivate, onSelectBuiltin, onSelect, onSelectWorkflow }: {
  builtins: BuiltinCommand[];
  skills: import('../engine/types').Skill[];
  workflows: SavedWorkflow[];
  activeIndex: number;
  onActivate: (idx: number) => void;
  onSelectBuiltin: (cmd: BuiltinCommand) => void;
  onSelect: (skill: import('../engine/types').Skill) => void;
  onSelectWorkflow: (wf: SavedWorkflow) => void;
}) {
  if (!builtins.length && !skills.length && !workflows.length) return null;

  return (
    <div className="absolute bottom-full left-0 right-0 mb-1 mx-2 rounded-[14px] bg-[color:var(--color-surface)] border border-[color:var(--color-line)] shadow-[0_-4px_20px_rgba(45,38,28,0.10)] overflow-hidden z-10 animate-fade-up">
      <div className="px-3 py-1.5 text-[11px] text-[color:var(--color-ink-300)] border-b border-[color:var(--color-line-soft)]">
        命令 · 技能 · 工作流 · ↑↓ 选择 · Enter 确认 · Esc 跳过
      </div>
      {builtins.map((cmd, i) => (
        <button
          key={cmd.name}
          type="button"
          onMouseEnter={() => onActivate(i)}
          onClick={() => onSelectBuiltin(cmd)}
          className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors ${
            i === activeIndex
              ? 'bg-[color:var(--color-duck-50)]'
              : 'hover:bg-[color:var(--color-duck-50)]'
          }`}
        >
          <span className="font-mono text-[11px] text-[color:var(--color-duck-600)] shrink-0">
            {cmd.name}
          </span>
          {cmd.arg && (
            <span className="font-mono text-[10px] text-[color:var(--color-ink-300)] shrink-0">
              {cmd.arg}
            </span>
          )}
          <span className="text-[11px] text-[color:var(--color-ink-300)] truncate ml-auto">
            {cmd.hint}
          </span>
        </button>
      ))}
      {skills.map((skill, si) => {
        const i = builtins.length + si;
        return (
        <button
          key={skill.id}
          type="button"
          onMouseEnter={() => onActivate(i)}
          onClick={() => onSelect(skill)}
          className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors ${
            i === activeIndex
              ? 'bg-[color:var(--color-duck-50)]'
              : 'hover:bg-[color:var(--color-duck-50)]'
          }`}
        >
          <span className="font-mono text-[11px] text-[color:var(--color-duck-600)] shrink-0">
            /{skill.slug}
          </span>
          <span className="text-[12px] text-[color:var(--color-ink-700)] truncate">
            {skill.name}
          </span>
          <span className="text-[11px] text-[color:var(--color-ink-300)] truncate ml-auto">
            {skill.description}
          </span>
        </button>
        );
      })}
      {workflows.map((wf, j) => {
        const idx = builtins.length + skills.length + j;
        return (
          <button
            key={`wf-${wf.name}`}
            type="button"
            onMouseEnter={() => onActivate(idx)}
            onClick={() => onSelectWorkflow(wf)}
            className={`w-full flex items-center gap-2 px-3 py-2 text-left transition-colors ${
              idx === activeIndex
                ? 'bg-[color:var(--color-duck-50)]'
                : 'hover:bg-[color:var(--color-duck-50)]'
            }`}
          >
            <span className="font-mono text-[11px] text-[color:var(--color-duck-600)] shrink-0">
              /wf-{wf.name}
            </span>
            <span className="text-[12px] text-[color:var(--color-ink-700)] truncate">
              Workflow · {wf.runCount}×
            </span>
            <span className="text-[11px] text-[color:var(--color-ink-300)] truncate ml-auto">
              {wf.description || '(no description)'}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** v0.5.1-F：workflow 跑期间显示的 live 进度卡。
 *  spawnAgent 累计 + 最近 checkpoint + 已用时；transcript 末 N 条小字滚动。 */
function WorkflowProgressCard({ progress, employee, onCancel }: {
  progress: NonNullable<RuntimeUIState['workflowProgress']>;
  employee: Employee;
  onCancel: () => void;
}) {
  const [elapsed, setElapsed] = useState(Date.now() - progress.startedAt);
  useEffect(() => {
    const id = setInterval(() => setElapsed(Date.now() - progress.startedAt), 500);
    return () => clearInterval(id);
  }, [progress.startedAt]);
  const secs = Math.floor(elapsed / 1000);
  const timeStr = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`;
  const recent = progress.transcript.slice(-5);
  return (
    <div className="flex justify-start">
      <div className="mr-2 mt-1">
        <Avatar src={employee.avatar} size={32} />
      </div>
      <div className="max-w-[78%] px-4 py-3 rounded-[18px] rounded-bl-[4px] bg-[color:var(--color-duck-50)] border border-[color:var(--color-duck-200)]">
        <div className="flex items-center gap-2 text-[12px] font-medium text-[color:var(--color-duck-700)] mb-2">
          <span className="inline-block w-2 h-2 rounded-full bg-[color:var(--color-duck-500)] animate-pulse" />
          <code className="font-mono text-[11px]">/wf-{progress.name}</code>
          <span className="text-[11px] text-[color:var(--color-ink-500)] font-normal flex-1">
            · {progress.agentCount} agent · {timeStr}
          </span>
          {/* v0.5.1-G: 取消按钮 */}
          <button
            type="button"
            onClick={() => {
              if (confirm(`确定取消 /wf-${progress.name}？已 spawn 的 ${progress.agentCount} agent 会立即中止。`)) {
                onCancel();
              }
            }}
            className="text-[11px] px-2 py-0.5 rounded-md text-[color:var(--color-ink-500)] hover:bg-red-50 hover:text-red-600 border border-[color:var(--color-line)] transition-colors"
            title="取消 workflow"
          >
            取消
          </button>
        </div>
        {recent.length > 0 && (
          <div className="flex flex-col gap-0.5 text-[11px] font-mono text-[color:var(--color-ink-500)] max-h-24 overflow-hidden">
            {recent.map((e, i) => (
              <div key={i} className={
                e.level === 'checkpoint' ? 'text-[color:var(--color-duck-600)] font-semibold' :
                e.level === 'error' ? 'text-red-600' :
                e.level === 'warn' ? 'text-yellow-700' : ''
              }>
                {e.message.slice(0, 120)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** v0.5.1-G: assistant message 是 workflow 结果时显示的 transcript 展开器。
 *  默认折叠（不污染对话）；点击 "▸ N 条" 展开看完整 transcript。 */
function WorkflowTranscript({ transcript }: {
  transcript: NonNullable<Message['workflowTranscript']>;
}) {
  const [open, setOpen] = useState(false);
  if (!transcript.length) return null;
  return (
    <div className="mt-2 text-[11px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="font-mono text-[color:var(--color-ink-300)] hover:text-[color:var(--color-ink-500)] flex items-center gap-1"
      >
        <span>{open ? '▾' : '▸'}</span>
        <span>workflow transcript · {transcript.length} 条</span>
      </button>
      {open && (
        <div className="mt-1 px-2 py-1.5 rounded-md bg-[color:var(--color-line-soft)] font-mono text-[11px] text-[color:var(--color-ink-500)] max-h-48 overflow-y-auto">
          {transcript.map((e, i) => (
            <div key={i} className={
              e.level === 'checkpoint' ? 'text-[color:var(--color-duck-600)] font-semibold' :
              e.level === 'error' ? 'text-red-600' :
              e.level === 'warn' ? 'text-yellow-700' : ''
            }>
              [{e.level}] {e.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** v0.5.1-D：assistant message 旁的 token usage 小标。
 *  Anthropic 原生 (v0.5-β) 时显示 cache 命中数；OpenAI compat 仅 in/out。 */
function UsageBadge({ usage }: { usage: import('../engine/llm').TokenUsage }) {
  const total = usage.input + usage.output;
  if (total === 0) return null;
  const cacheRead = usage.cacheRead || 0;
  const cacheCreation = usage.cacheCreation || 0;
  const hasCacheActivity = cacheRead > 0 || cacheCreation > 0;
  const cacheHitPct = usage.input > 0 ? Math.round((cacheRead / usage.input) * 100) : 0;
  const fmt = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
  const tooltip = [
    `input ${usage.input.toLocaleString()} tokens`,
    `output ${usage.output.toLocaleString()} tokens`,
    cacheRead > 0 ? `cache 命中 ${cacheRead.toLocaleString()} (${cacheHitPct}%)` : null,
    cacheCreation > 0 ? `cache 新写入 ${cacheCreation.toLocaleString()}` : null,
  ].filter(Boolean).join('\n');
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11px] font-mono px-1.5 py-0.5 rounded-md ${
        hasCacheActivity
          ? 'text-[color:var(--color-duck-600)] bg-[color:var(--color-duck-50)]'
          : 'text-[color:var(--color-ink-300)] bg-transparent'
      }`}
      title={tooltip}
    >
      {hasCacheActivity && cacheRead > 0 && <span>✓ cache {cacheHitPct}%</span>}
      <span className="opacity-70">↑{fmt(usage.input)} ↓{fmt(usage.output)}</span>
    </span>
  );
}

function ToolCallBadge({ tc }: { tc: ToolCallRecord }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const label: Record<string, string> = {
    web_search: t('workspace.toolWebSearch'),
    web_fetch: t('workspace.toolWebFetch'),
    save_note: t('workspace.toolSaveNote'),
  };
  const statusLabel: Record<ToolCallRecord['status'], string> = {
    pending: t('workspace.toolPending'),
    running: t('workspace.toolRunning'),
    done: t('workspace.toolDone'),
    denied: t('workspace.toolDenied'),
    error: t('workspace.toolError'),
  };
  const statusColor: Record<ToolCallRecord['status'], string> = {
    pending: 'text-[color:var(--color-ink-300)]',
    running: 'text-[color:var(--color-duck-600)]',
    done: 'text-[color:var(--color-ink-500)]',
    denied: 'text-[color:var(--color-danger)]',
    error: 'text-[color:var(--color-danger)]',
  };
  // v0.4 D：扩展覆盖全 18 工具
  const hint = extractToolHint(tc);
  const duration = formatDuration(tc.durationMs);
  const isFailed = tc.status === 'error' || tc.status === 'denied';
  // 失败的 tool call 允许点击展开看 result 详情
  const canExpand = isFailed && !!tc.result;

  return (
    <div className="flex flex-col items-start gap-1 max-w-[480px]">
      <div
        onClick={canExpand ? () => setExpanded((v) => !v) : undefined}
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-[color:var(--color-surface-alt)] text-[12px] max-w-full ${
          canExpand ? 'cursor-pointer hover:bg-[color:var(--color-line-soft)] transition-colors' : ''
        }`}
        title={canExpand ? '点击查看错误详情' : undefined}
      >
        {tc.status === 'running' ? (
          <span className="w-2 h-2 rounded-full bg-[color:var(--color-duck-500)] animate-pulse shrink-0" />
        ) : (
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              tc.status === 'done'
                ? 'bg-[color:var(--color-ink-200)]'
                : tc.status === 'denied' || tc.status === 'error'
                  ? 'bg-[color:var(--color-danger)]'
                  : 'bg-[color:var(--color-ink-300)]'
            }`}
          />
        )}
        <span className="font-medium text-[color:var(--color-ink-900)] shrink-0">
          {label[tc.name] || tc.name}
        </span>
        {hint && (
          <span className="text-[color:var(--color-ink-500)] truncate font-mono text-[11px]">· {hint}</span>
        )}
        <span className={`ml-auto shrink-0 flex items-center gap-1.5 ${statusColor[tc.status]}`}>
          {duration && <span className="text-[color:var(--color-ink-300)] font-mono text-[11px]">{duration}</span>}
          <span>{statusLabel[tc.status]}</span>
        </span>
      </div>
      {expanded && canExpand && tc.result && (
        <pre className="text-[11px] text-[color:var(--color-ink-500)] bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] rounded-[8px] px-3 py-2 max-w-full overflow-x-auto whitespace-pre-wrap font-mono">
          {tc.result.length > 500 ? tc.result.slice(0, 500) + '\n…（已截断）' : tc.result}
        </pre>
      )}
    </div>
  );
}

function MessageAttachmentChip({ att }: { att: Attachment }) {
  const t = useT();
  if (att.kind === 'image') {
    return (
      <a
        href={att.data}
        target="_blank"
        rel="noreferrer"
        title={att.filename}
        className="block rounded-[10px] overflow-hidden border border-[color:var(--color-line)] hover:ring-2 hover:ring-[color:var(--color-duck-500)] transition-all"
      >
        <img
          src={att.data}
          alt={att.filename}
          className="max-w-[220px] max-h-[220px] object-cover block"
        />
      </a>
    );
  }
  return (
    <div
      title={att.filename}
      className="flex items-center gap-1.5 px-2 py-1.5 rounded-[10px] bg-[color:var(--color-surface)] border border-[color:var(--color-line)]"
    >
      <FileText size={12} className="text-[color:var(--color-ink-500)]" />
      <div className="flex flex-col max-w-[180px]">
        <div className="text-[11px] font-medium text-[color:var(--color-ink-900)] truncate">
          {att.filename}
        </div>
        {att.charCount && (
          <div className="text-[11px] text-[color:var(--color-ink-300)]">
            {t('workspace.chars', att.charCount.toLocaleString())}
          </div>
        )}
      </div>
    </div>
  );
}

function ConversationExportButton({
  employee,
  role,
  messages,
  disabled,
}: {
  employee: Employee;
  role: Role;
  messages: Message[];
  disabled: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((p) => !p)}
        title={disabled ? t('workspace.noChat') : t('workspace.exportChat')}
        className="p-2 rounded-lg text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <Download size={15} />
      </button>
      {open && (
        <div
          onMouseLeave={() => setOpen(false)}
          className="absolute right-0 top-10 z-20 w-[200px] rounded-[14px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] border border-[color:var(--color-line)] py-1 animate-fade-up"
        >
          <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--color-ink-300)]">
            {t('workspace.exportChat')}
          </div>
          <ExportMenuItem
            icon={<FileText size={12} />}
            label={t('workspace.downloadMd')}
            onClick={() => {
              downloadConversationAsMarkdown(employee, role, messages);
              setOpen(false);
            }}
          />
          <ExportMenuItem
            icon={<FileType size={12} />}
            label={t('workspace.downloadDocx')}
            onClick={async () => {
              await downloadConversationAsDocx(employee, role, messages);
              setOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}

function UserMessageActions({ content }: { content: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-0.5 mt-1 mr-1">
      <button
        type="button"
        onClick={handleCopy}
        title={copied ? t('workspace.copied') : t('common.copy')}
        className="p-1.5 rounded text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
    </div>
  );
}

function MessageActions({
  content,
  employeeName,
  isLast,
  onRetry,
}: {
  content: string;
  employeeName: string;
  isLast?: boolean;
  onRetry?: () => void;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-0.5 mt-1 ml-1 relative">
      <button
        type="button"
        onClick={handleCopy}
        title={copied ? t('workspace.copied') : t('common.copy')}
        className="p-1.5 rounded text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
      <button
        type="button"
        onClick={() => setExportOpen((p) => !p)}
        title={t('common.export')}
        className="p-1.5 rounded text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
      >
        <Download size={12} />
      </button>
      {isLast && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          title={t('workspace.retry')}
          className="p-1.5 rounded text-[color:var(--color-ink-300)] hover:bg-[color:var(--color-line-soft)] hover:text-[color:var(--color-ink-700)] transition-colors"
        >
          <RotateCcw size={12} />
        </button>
      )}
      {exportOpen && (
        <div
          onMouseLeave={() => setExportOpen(false)}
          className="absolute top-7 left-0 z-10 w-[170px] rounded-[10px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] border border-[color:var(--color-line)] py-1 animate-fade-up"
        >
          <ExportMenuItem
            icon={<FileText size={12} />}
            label={t('workspace.downloadMd')}
            onClick={() => {
              downloadMessageAsMarkdown(content, employeeName);
              setExportOpen(false);
            }}
          />
          <ExportMenuItem
            icon={<FileType size={12} />}
            label={t('workspace.downloadDocx')}
            onClick={async () => {
              await downloadMessageAsDocx(content, employeeName);
              setExportOpen(false);
            }}
          />
          <ExportMenuItem
            icon={<Printer size={12} />}
            label={t('workspace.printPdf')}
            onClick={() => {
              printContent(t('workspace.outputOf', employeeName), content);
              setExportOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}

function ExportMenuItem({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full px-3 py-2 text-left text-[12px] text-[color:var(--color-ink-700)] hover:bg-[color:var(--color-line-soft)] flex items-center gap-2"
    >
      {icon}
      {label}
    </button>
  );
}

function LevelBadge({ level }: { level: number }) {
  return (
    <div
      className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-[color:var(--color-duck-50)]"
      title={LEVEL_LABELS[level as 1 | 2 | 3 | 4 | 5] || ''}
    >
      {Array.from({ length: level }).map((_, i) => (
        <Star
          key={i}
          size={9}
          className="text-[color:var(--color-duck-500)] fill-[color:var(--color-duck-500)]"
        />
      ))}
    </div>
  );
}

function ErrorBanner({
  error,
  needsKey,
  onOpenSettings,
}: {
  error: { message: string; code?: string };
  needsKey: boolean;
  onOpenSettings: () => void;
}) {
  const t = useT();
  return (
    <div className="rounded-[14px] border border-[color:var(--color-danger)]/30 bg-[color:var(--color-danger)]/5 p-4 animate-fade-up">
      <div className="flex items-start gap-2.5">
        <AlertCircle size={16} className="text-[color:var(--color-danger)] shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium text-[color:var(--color-ink-900)]">
            {needsKey ? t('workspace.noApiKey') : t('workspace.errorOccurred')}
          </div>
          <div className="text-[12px] text-[color:var(--color-ink-500)] mt-1 leading-[1.6]">
            {error.message}
          </div>
          {needsKey && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="mt-3 inline-flex items-center gap-1.5 h-8 px-3 rounded-[8px] text-[12px] font-medium text-[color:var(--color-ink-700)] border border-[color:var(--color-line)] bg-[color:var(--color-surface)] hover:border-[color:var(--color-duck-300)] hover:text-[color:var(--color-ink-900)] transition-colors"
            >
              <KeyRound size={12} />
              {t('workspace.goSettings')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
