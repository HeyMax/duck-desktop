import { useState, useEffect, useCallback, useRef } from 'react';
import { Settings as SettingsIcon, Loader2, Sparkles, Store, LogOut, MessageCircle, Sun, Moon, ChevronLeft, ChevronRight } from 'lucide-react';
import { Sidebar, type GroupMode } from './components/Sidebar';
import { TeamEditor } from './components/TeamEditor';
import { TeamMembersDialog } from './components/TeamMembersDialog';
import { Workspace } from './components/Workspace';
import { Settings } from './components/Settings';
import { UpgradeBanner } from './components/UpgradeBanner';
import { AnimatedModal } from './components/AnimatedModal';
import { PermissionDialog, type PermissionRequest } from './components/PermissionDialog';
import type { PermissionState } from './engine/types';
import type { ToolDefinition } from './engine/tools';
import { DuckRuntime } from './engine/runtime';
import { isPreviewableArtifact } from './engine/preview-kind';
import { chat } from './engine/llm';
import { remoteHost } from './engine/remote/host';
import { isSecurityEnabled, isUnlocked } from './engine/security';
import { PasswordPrompt } from './components/PasswordPrompt';
import { SceneCreator } from './components/SceneCreator';
import { Onboarding } from './components/Onboarding';
import { RoleGallery } from './components/RoleGallery';
import { EmployeeEditor } from './components/EmployeeEditor';
import { RoleEditor } from './components/RoleEditor';
import { AuthDialog } from './components/AuthDialog';
import { Avatar } from './components/Avatar';
import { QuickSwitcher } from './components/QuickSwitcher';
import { Workbench } from './components/Workbench';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import {
  loadScenes,
  saveScene,
  deleteScene,
  loadEmployees,
  saveEmployee,
  deleteEmployee,
  loadSettings,
  saveSettings,
  loadTeams,
  saveTeam,
  deleteTeam,
  loadConversations,
  saveConversations,
  deleteConversationData,
  loadHistory,
  sweepEphemeralData,
} from './engine/storage';
import { getCurrentAccount, logoutSession } from './engine/auth';
import { initTelemetry, track } from './engine/telemetry';
import { handleDeeplink } from './engine/hub/deeplink';
import { onInstallRequest } from './engine/hub/install-bus';
import { HubInstallDialog } from './components/HubInstallDialog';
import { HubPublishLauncher } from './components/HubPublishLauncher';
import { saveExportFile, revealExportedFile } from './engine/export-save';
import { showToast } from './engine/toast';
import { Toaster } from './components/Toaster';
import { FeedbackDialog } from './components/FeedbackDialog';
import { I18nProvider, useT } from './i18n';
import type { Role, Employee, Account, DuckSettings, Team, Conversation } from './engine/types';
import './styles/global.css';

// 当前内置角色 id —— dada 是产品向导永远第一位，后面是预置职业角色
const PRESET_IDS = ['dada', 'liangzi', 'helper', 'banker', 'fullstack', 'techwriter', 'legal', 'novelist'];

// 历史上存在过的内置角色 id — 启动时从已保存的角色里清掉，避免老用户还看到
const DEPRECATED_PRESET_IDS = [
  'berserker-dev',
  'dragon-knight-cs',
  'litang-shepherd',
  'duck-emperor',
  'weekly-report',
  'meeting-notes',
  'xiaohongshu',
  'email',
  'customer-visit',
  // v0.9 实验区下线：编排者角色 + 旧实验区会话（roleId=lab-orchestrator 的 employee）随之清理
  'lab-orchestrator',
];

async function loadPresets(): Promise<Role[]> {
  const presets: Role[] = [];
  for (const id of PRESET_IDS) {
    try {
      const mod = await import(`../presets/${id}.json`);
      presets.push(mod.default || mod);
    } catch {
      /* preset not found */
    }
  }
  return presets;
}

function createEmployeeFromRole(role: Role): Employee {
  return {
    id: crypto.randomUUID(),
    roleId: role.id,
    name: role.name,
    avatar: role.icon,
    level: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export default function App() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [activeEmployeeId, setActiveEmployeeId] = useState<string | null>(null);
  const [settings, setSettings] = useState<DuckSettings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showRoleGallery, setShowRoleGallery] = useState(false);
  const [galleryInitialRoleId, setGalleryInitialRoleId] = useState<string | null>(null);
  const [showRoleCreator, setShowRoleCreator] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showEmployeeEditor, setShowEmployeeEditor] = useState(false);
  const [editingRole, setEditingRole] = useState<Role | null>(null);
  const [showAuth, setShowAuth] = useState<null | 'login' | 'register'>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [pendingPermission, setPendingPermission] = useState<PermissionRequest | null>(null);
  const [pendingPassword, setPendingPassword] = useState<{
    reason: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  /** Workspace 自己把当前对话的导出函数塞进这个 ref，⌘Shift+E 时 App 调用 */
  const exportHandlerRef = useRef<(() => void) | null>(null);
  /** 工作台待办版本号：runtime 调 todo_* 工具后 +1 让面板刷新 */
  const [todoVersion, setTodoVersion] = useState(0);
  const [todoCollapsed, setTodoCollapsed] = useState(true);
  /**
   * v0.8 工作台自动展开：任务开始时自动展开活动页（主动可视化）。
   * 但用户一旦手动收/展过一次，就「钉住」不再自动弹——对齐 petPinnedByUser，
   * 保证「能展开就能收起」+ 不跟用户对着干（降噪）。整会话粘滞，重启才重置。
   */
  const workbenchPinnedRef = useRef(false);
  /** 自增信号：每次自动展开 +1，通知工作台切回「活动」页 */
  const [activityFocusSignal, setActivityFocusSignal] = useState(0);
  /** 左侧栏收起（宽度动画） */
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  /** 员工下二级对话：当前员工的会话列表 + 活跃会话 id（'default' 兼容旧数据） */
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string>('default');
  /** 每个员工最后停留的会话 id（切回员工时恢复） */
  const lastConvByEmployeeRef = useRef<Map<string, string>>(new Map());
  /** 已用 LLM 精炼过标题的会话（empId::convId），防重复调用 */
  const llmTitledRef = useRef<Set<string>>(new Set());
  /** 团队相关状态 */
  const [teams, setTeams] = useState<Team[]>([]);
  const [groupMode, setGroupMode] = useState<GroupMode>('none');
  const [editingTeam, setEditingTeam] = useState<Team | null>(null);
  const [showTeamCreator, setShowTeamCreator] = useState(false);
  const [managingTeam, setManagingTeam] = useState<Team | null>(null);

  /**
   * Runtime 实例池：每个员工一个 DuckRuntime，常驻 App 顶层不随 Workspace mount/unmount 生灭。
   * 这样切 employee tab 时旧 runtime 继续在后台跑 LLM/工具循环，切回来能看到完整状态。
   * 类比 iTerm 多 tab：每个 tab 是独立后台进程。
   */
  const runtimesRef = useRef<Map<string, DuckRuntime>>(new Map());
  /** 让 runtime 内部的 deps 总能拿到最新的员工 / 角色列表（避免闭包捕获旧值） */
  const employeesRef = useRef<Employee[]>([]);
  const rolesRef = useRef<Role[]>([]);
  /** v0.5.1-I: 让 runtime 内部拿到最新 settings（mcpLazyLoad 等开关动态生效） */
  const settingsRef = useRef<DuckSettings | null>(null);
  /** 工位：getRuntime 创建实例时读会话的 workspaceDir（避免闭包捕获旧 conversations） */
  const conversationsRef = useRef<Conversation[]>([]);
  // v0.7 duck-remote：host 版本号（异步取一次，给手机端显示）；兜底 = 构建时注入的 package.json version
  const appVersionRef = useRef(typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0');

  employeesRef.current = employees;
  rolesRef.current = roles;
  settingsRef.current = settings;
  conversationsRef.current = conversations;
  useEffect(() => {
    (async () => {
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        appVersionRef.current = await getVersion();
      } catch { /* 非 Tauri 环境保持 fallback */ }
    })();
  }, []);

  // v0.5.2-θ：达巴扎 mock mode 跟 settings 同步（默认 false 走真 server）
  useEffect(() => {
    (async () => {
      try {
        const { setBazaarMockMode } = await import('./engine/bazaar');
        setBazaarMockMode(!!settings?.bazaarMockMode);
      } catch { /* */ }
    })();
  }, [settings?.bazaarMockMode]);

  /**
   * 工具使用权限请求：先查 settings.permissions 缓存，
   * 未命中 / 命中 allow-once 时弹 dialog，缓存 allow-always / deny-always。
   */
  const requestPermission = useCallback(
    async (tool: ToolDefinition, args: Record<string, unknown>, employeeId: string): Promise<boolean> => {
      // v0.2.0 权限模式 yolo —— agent 啥都能做，不弹任何 dialog
      if (settings?.permissionMode === 'yolo') return true;
      // v0.4 F：Plan 模式 — user 明确表态只读探索，sensitive read-only 工具自动放行不打扰
      if (settings?.permissionMode === 'plan') return true;

      // v0.4-U: Pattern-based permission rules（在 cache + dialog 之前 evaluate）
      const { evaluatePermissionRules } = await import('./engine/permission-rules');
      const evalResult = evaluatePermissionRules(settings?.permissionRules, tool.name, args);
      if (evalResult.matched && evalResult.action === 'allow') {
        return true;
      }
      if (evalResult.matched && evalResult.action === 'deny') {
        console.info(`[permission] 规则拒绝 ${tool.name}: ${evalResult.reason}`);
        return false;
      }
      // action === 'ask' 或无 match → fall through

      // v0.8: auto-edit 模式 —— 安全只读类工具静默放行，只有不可逆/外发/控屏才弹 checkpoint。
      // 注意放在 deny 规则之后：显式 deny 规则仍能拦住静默工具。
      if (settings?.permissionMode === 'auto-edit') {
        const { isAutoEditSilent } = await import('./engine/tool-risk');
        if (isAutoEditSilent(tool.name)) return true;
      }

      const key = `${employeeId}:${tool.name}`;
      const cached = settings?.permissions?.[key];
      if (cached === 'allow-always') return true;
      if (cached === 'deny-always') return false;

      const emp = employees.find((e) => e.id === employeeId);
      const employeeName = emp?.name || '这个员工';

      return new Promise<boolean>((resolve) => {
        setPendingPermission({
          tool,
          args,
          employeeName,
          resolve: async (state: PermissionState) => {
            setPendingPermission(null);
            // 持久化 always 选项
            if (state === 'allow-always' || state === 'deny-always') {
              setSettings((prev) => {
                if (!prev) return prev;
                const next = {
                  ...prev,
                  permissions: { ...(prev.permissions || {}), [key]: state },
                };
                saveSettings(next).catch(() => {});
                return next;
              });
            }
            resolve(state === 'allow-once' || state === 'allow-always');
          },
        });
      });
    },
    [employees, settings],
  );

  // requestPermission 是 useCallback，settings 变了闭包会重建。但 runtime
  // 实例在创建时只 setPermissionRequester 过一次，如果不更新引用，
  // runtime 拿着的老闭包里 settings.permissions 是旧的 —— "总是允许"
  // 点了也不生效。用 ref 代理让 runtime 调的永远是最新闭包。
  const requestPermissionRef = useRef(requestPermission);
  requestPermissionRef.current = requestPermission;

  /**
   * 请求安全密码确认。返回 true = 通过 / false = 用户取消或失败。
   *
   * 行为：
   *   - 用户没设密码 → 直接 true（feature 是 opt-in）
   *   - 当前 session 已解锁（5 分钟内）→ 直接 true
   *   - 否则弹 PasswordPrompt 等用户输入
   *
   * 用法：
   *   const ok = await requestPassword('删除员工小张');
   *   if (!ok) return;
   */
  const requestPassword = useCallback(
    async (reason: string): Promise<boolean> => {
      if (!settings) return true;
      if (!isSecurityEnabled(settings)) return true; // 没设密码，直接放行
      if (isUnlocked()) return true; // 5 分钟会话内
      return new Promise<boolean>((resolve) => {
        setPendingPassword({ reason, resolve });
      });
    },
    [settings],
  );

  /**
   * 拿到 employee 对应的 runtime 实例。第一次访问时 lazy create + init。
   * 之后访问返回同一个实例。
   *
   * 注意：this 函数是 useCallback 但依赖故意只用 settings，因为 role/employee
   * 不可变（同一 id 的 role/employee 内容变化通过 setRole/setLLMConfig 推进）
   */
  const getRuntime = useCallback(
    (employee: Employee, role: Role, conversationId: string = 'default'): DuckRuntime => {
      // 池 key：default 会话 = employeeId（与旧行为完全一致，零影响）；
      // 非 default 会话 = employeeId::convId（独立 runtime 实例，独立 history/todo）。
      const poolKey = conversationId === 'default' ? employee.id : `${employee.id}::${conversationId}`;
      let rt = runtimesRef.current.get(poolKey);
      if (rt) {
        // 角色可能被编辑过，刷一下
        rt.setRole(role);
        return rt;
      }
      if (!settings) throw new Error('settings 未加载，无法创建 runtime');
      rt = new DuckRuntime(role, employee, settings.llm, conversationId);
      // 用 ref 代理：runtime 调 permissionRequester 时永远走最新闭包，
      // 即使 settings.permissions 更新了也能正确命中 allow-always 缓存
      rt.setPermissionRequester((...a) => requestPermissionRef.current(...a));
      rt.setPermissionMode(settings.permissionMode || 'auto-edit');
      rt.setHooksConfig(settings.hooks); // v0.4-K
      rt.setDeps({
        getAllEmployees: () => employeesRef.current,
        getAllRoles: () => rolesRef.current,
        // v0.5.1-I: 让 runtime 拿 settings（mcpLazyLoad 等开关）
        getSettings: () => settingsRef.current ?? undefined,
      });
      rt.setTodosListener(() => setTodoVersion((v) => v + 1));
      // 工位：会话绑定的工作区文件夹（仅当前员工的会话列表在 state 里，跨员工切换时
      // conversations 已随 activeEmployee 加载，这里按 convId 命中即取）
      const conv = conversationsRef.current.find((c) => c.id === conversationId);
      rt.setWorkspaceDir(conv?.workspaceDir || null);
      runtimesRef.current.set(poolKey, rt);

      // 异步 init + 首次自介绍（如果是空历史）
      (async () => {
        try {
          const loaded = await rt!.init();
          if (loaded.length === 0) {
            await rt!.sendSelfIntro();
          }
        } catch (err) {
          console.error('[runtime] init failed for', employee.id, err);
        }
      })();

      return rt;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings?.llm, requestPermission],
  );

  /** settings.llm 变了：通知所有已存在的 runtime 更新配置 */
  useEffect(() => {
    if (!settings) return;
    for (const rt of runtimesRef.current.values()) {
      rt.setLLMConfig(settings.llm);
    }
  }, [settings?.llm]);

  /** settings.permissionMode 变了：通知所有 runtime；下一轮工具调用会按新模式走 */
  useEffect(() => {
    const mode = settings?.permissionMode || 'auto-edit';
    for (const rt of runtimesRef.current.values()) {
      rt.setPermissionMode(mode);
    }
  }, [settings?.permissionMode]);

  /** v0.4-K：settings.hooks 变了 → propagate 到所有 runtime */
  useEffect(() => {
    for (const rt of runtimesRef.current.values()) {
      rt.setHooksConfig(settings?.hooks);
    }
  }, [settings?.hooks]);

  /** settings.theme 变了：把 data-theme 属性写到 <html> 上，CSS
   * 里的 [data-theme="dark"] 规则就会自动覆盖所有颜色变量 */
  useEffect(() => {
    const theme = settings?.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
  }, [settings?.theme]);

  /**
   * v0.4 E：settings.mcpServers 变了 → diff with currently spawned，
   * 新加的 spawn，删掉的 stop，禁用的 stop。失败不阻塞其他 server。
   */
  useEffect(() => {
    if (!settings) return;
    const desired = (settings.mcpServers || []).filter((s) => s.enabled !== false);
    let cancelled = false;
    (async () => {
      try {
        const { spawnMcpServer, stopMcpServer, listMcpServers, setCachedMcpTools, clearCachedMcpTools, clearAllCachedMcpTools } = await import('./engine/mcp');
        const running = new Set(await listMcpServers());
        const desiredNames = new Set(desired.map((s) => s.name));
        // Stop 不再 desired 的
        for (const name of running) {
          if (!desiredNames.has(name)) {
            try {
              await stopMcpServer(name);
              clearCachedMcpTools(name);
            } catch (err) {
              console.warn('[mcp] stop failed', name, err);
            }
          }
        }
        // Spawn 新加的
        for (const cfg of desired) {
          if (running.has(cfg.name)) continue;
          if (cancelled) return;
          try {
            const result = await spawnMcpServer(cfg);
            setCachedMcpTools(cfg.name, result.tools);
            // v0.4-L: 也缓存 resources + prompts（spawn 时一次性 prefetch 过）
            const { setCachedMcpResources, setCachedMcpPrompts } = await import('./engine/mcp');
            if (result.resources) setCachedMcpResources(cfg.name, result.resources);
            if (result.prompts) setCachedMcpPrompts(cfg.name, result.prompts);
            console.info(
              '[mcp] spawned', cfg.name,
              '+', result.tools.length, 'tools',
              '+', result.resources?.length ?? 0, 'resources',
              '+', result.prompts?.length ?? 0, 'prompts',
            );
          } catch (err) {
            console.warn('[mcp] spawn failed', cfg.name, err);
          }
        }
        // Effect cleanup 时不主动停所有 server（user 关 window 时由 kill_on_drop 处理）
        void clearAllCachedMcpTools; // 仅在完整 unmount 才调用，effect 内不调
      } catch (err) {
        console.warn('[mcp] settings sync failed', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [settings?.mcpServers]);

  /**
   * v0.4 I：schedule_wakeup 守护 — 每 30s 查 due schedules → 注入 user message 到对应 employee runtime。
   * Runtime 必须在 runtimesRef 缓存里（即用户最近至少切到过该 employee 一次）。
   * 否则跳过 + 记 lastError，v0.4.1+ 加 warm-spawn dormant runtime。
   */
  useEffect(() => {
    if (!settings) return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      try {
        const { loadSchedules, saveSchedules, processTick } = await import('./engine/scheduler');
        const list = await loadSchedules();
        if (list.length === 0) return;
        const { fireList, nextList } = processTick(list);
        if (fireList.length === 0) return;
        // 先持久化（advance/drop），再 fire（避免 fire 中失败导致重复 fire）
        await saveSchedules(nextList);
        for (const sched of fireList) {
          const rt = runtimesRef.current.get(sched.employeeId);
          if (!rt) {
            console.warn('[scheduler] runtime not cached, skip', sched.id, sched.employeeId);
            continue;
          }
          try {
            // fire-and-forget；schedule fire 不阻塞 tick
            rt.send(sched.prompt).catch((err) => {
              console.warn('[scheduler] fire send failed', sched.id, err);
            });
            // v0.5.1-Q: 桌宠 ambient 通知
            try {
              const emp = employeesRef.current.find((e) => e.id === sched.employeeId);
              const { emitPetScheduleFiring } = await import('./engine/pet-emit');
              emitPetScheduleFiring(sched.id, emp?.name || sched.employeeId, sched.prompt);
            } catch { /* ignore */ }
            console.info('[scheduler] fired', sched.id, '→', sched.employeeId);
          } catch (err) {
            console.warn('[scheduler] fire dispatch failed', sched.id, err);
          }
        }
      } catch (err) {
        console.warn('[scheduler] tick failed', err);
      }
    };
    // 启动后立刻跑一次（接 missed 调度），然后每 30s
    tick();
    const interval = setInterval(tick, 30_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [settings]);

  /** 角色编辑后：同步给所有用这个 role 的 runtime */
  const propagateRoleUpdate = useCallback((role: Role) => {
    for (const rt of runtimesRef.current.values()) {
      if (rt.getRoleId() === role.id) rt.setRole(role);
    }
  }, []);

  /** 删除员工时清掉对应 runtime */
  const cleanupRuntime = useCallback((employeeId: string) => {
    const rt = runtimesRef.current.get(employeeId);
    if (rt) {
      rt.destroy();
      runtimesRef.current.delete(employeeId);
    }
  }, []);

  useEffect(() => {
    // 兜底扫临时 runtime（sub agent/critic/workflow）的落盘残留：
    // 正常路径跑完即清，这里清 crash 残留 + 老版本堆积。fire-and-forget 不阻塞启动。
    sweepEphemeralData()
      .then((n) => { if (n > 0) console.info(`[duck] swept ${n} ephemeral runtime artifacts`); })
      .catch(() => {});
    (async () => {
      try {
        const [rawRoles, presets, savedEmployees, savedSettings, savedTeams] = await Promise.all([
          loadScenes(),
          loadPresets(),
          loadEmployees(),
          loadSettings(),
          loadTeams(),
        ]);

        // 清掉历史遗留的预置角色 + 拥有他们的员工
        const deprecated = new Set(DEPRECATED_PRESET_IDS);
        const deprecatedEmployeeIds = new Set(
          savedEmployees.filter((e) => deprecated.has(e.roleId)).map((e) => e.id),
        );
        for (const old of rawRoles) {
          if (deprecated.has(old.id)) await deleteScene(old.id);
        }
        for (const empId of deprecatedEmployeeIds) {
          await deleteEmployee(empId);
        }

        // 当前内置角色 force-upsert：跳过 userEdited 为 true 的，避免覆盖用户修改
        const savedById = new Map(rawRoles.map((r) => [r.id, r]));
        const builtinIds = new Set(PRESET_IDS);
        for (const preset of presets) {
          const saved = savedById.get(preset.id);
          if (!saved || !saved.userEdited) {
            await saveScene(preset);
            savedById.set(preset.id, preset);
          }
        }

        // 合并角色列表：内置角色固定在最前
        const builtinRoles: Role[] = [];
        for (const id of PRESET_IDS) {
          const r = savedById.get(id);
          if (r) builtinRoles.push(r);
        }
        const customRoles = rawRoles
          .filter((r) => !deprecated.has(r.id) && !builtinIds.has(r.id))
          .sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : 1));
        const roles = [...builtinRoles, ...customRoles];

        let employeesNow = savedEmployees.filter((e) => !deprecatedEmployeeIds.has(e.id));

        // 预置角色头像变更后，刷新已存在员工的 avatar
        // 只对"没用过图片的 fallback 头像（单字 / emoji）"做 upsert，
        // 避免覆盖用户手动上传的自定义头像。
        // 例外：旧版 dada 员工 avatar 是 base64 data URL（之前的失败方案），
        // 现在 role.icon 已经迁到 /avatars/dada.png 路径，要把这批历史员工
        // 一次性迁移过来，否则 employees JSON 文件会一直巨大。
        const builtinRoleMap = new Map(builtinRoles.map((r) => [r.id, r]));
        const refreshedEmployees: Employee[] = [];
        for (const emp of employeesNow) {
          const role = builtinRoleMap.get(emp.roleId);
          if (!role) continue;
          const avatar = typeof emp.avatar === 'string' ? emp.avatar : '';
          // 路径引用 / http 头像 = 用户主动设置的，跳过
          if (avatar.startsWith('/') || avatar.startsWith('http')) continue;
          // base64 头像：只有当 role 当前 icon 是 /avatars/ 路径时认为是历史
          // 包袱（之前的 base64 inline 方案的残留），自动迁移到新路径
          if (avatar.startsWith('data:')) {
            if (typeof role.icon === 'string' && role.icon.startsWith('/avatars/')) {
              const next: Employee = { ...emp, avatar: role.icon, updatedAt: new Date().toISOString() };
              await saveEmployee(next);
              refreshedEmployees.push(next);
            }
            continue;
          }
          // 单字 / emoji fallback：跟新 icon 不同就刷新
          if (avatar === role.icon) continue;
          const next: Employee = {
            ...emp,
            avatar: role.icon,
            updatedAt: new Date().toISOString(),
          };
          await saveEmployee(next);
          refreshedEmployees.push(next);
        }
        if (refreshedEmployees.length > 0) {
          const byId = new Map(refreshedEmployees.map((e) => [e.id, e]));
          employeesNow = employeesNow.map((e) => byId.get(e.id) || e);
        }

        // 第一次启动：自动从达达招一个员工
        if (employeesNow.length === 0 && builtinRoles.length > 0) {
          const dada = builtinRoles.find((r) => r.id === 'dada') || builtinRoles[0];
          const firstEmp = createEmployeeFromRole(dada);
          await saveEmployee(firstEmp);
          employeesNow = [firstEmp];
        }

        setRoles(roles);
        setEmployees(employeesNow);
        setTeams(savedTeams);
        // Load API key from system keychain into settings (not stored in JSON)
        let settingsWithKey = savedSettings;
        try {
          const { loadApiKey } = await import('./engine/keychain');
          const keychainKey = await loadApiKey();
          if (keychainKey) {
            settingsWithKey = { ...savedSettings, llm: { ...savedSettings.llm, apiKey: keychainKey } };
          }
        } catch { /* keychain unavailable (browser mode) */ }
        setSettings(settingsWithKey);
        setAccount(getCurrentAccount());
        // v0.8：默认激活第一个「普通员工」，跳过实验区会话（它们走独立实验区页面）
        const firstNormal = employeesNow[0];
        if (firstNormal) {
          setActiveEmployeeId(firstNormal.id);
        }
        if (!savedSettings.onboardingDone) {
          setShowOnboarding(true);
        }
        // 桌宠 (v0.2.0)：根据 PetState.enabled 同步窗口显隐
        // 默认 OFF；用户在 Settings 或 Onboarding 主动开启后这里才会 show
        try {
          const { loadPetState, applyPetWindow } = await import('./engine/pet-state');
          const petState = await loadPetState();
          await applyPetWindow(petState.enabled);
        } catch { /* 桌宠加载失败不阻塞主窗 */ }
        // 匿名统计：bootstrap 成功后再启，避免把崩溃的 app 当活跃
        void initTelemetry();
      } catch (err) {
        const msg = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack ?? ''}` : String(err);
        console.error('[duck] bootstrap failed', err);
        setBootError(msg);
      }
    })();
  }, []);

  // 自动诊断：用 VITE_DUCK_AUTO_DIAG=1 启动会自动Open Settings → 诊断 tab
  useEffect(() => {
    const flag = (import.meta as { env?: Record<string, string | undefined> }).env
      ?.VITE_DUCK_AUTO_DIAG;
    if (flag === '1') {
      const t = setTimeout(() => setShowSettings(true), 500);
      return () => clearTimeout(t);
    }
  }, []);

  // 达巴扎（DaBazaar）deeplink 监听 —— 捕获 duck://install-role?url=... 一键安装链接。
  // handleDeeplink 走白名单校验后通过 install-bus 派发，由下面 onInstallRequest 接。
  // 非 Tauri 环境（浏览器 dev server）跳过，因为 deep-link plugin 不存在。
  useEffect(() => {
    const isTauri = '__TAURI_INTERNALS__' in window;
    if (!isTauri) return;

    let unlisten: (() => void) | null = null;
    let cancelled = false;

    (async () => {
      try {
        const { onOpenUrl, getCurrent } = await import('@tauri-apps/plugin-deep-link');

        // 冷启动：如果 app 是被 duck:// 链接唤起的，处理一下首个 URL
        const initialUrls = await getCurrent();
        if (initialUrls && initialUrls.length > 0) {
          for (const url of initialUrls) handleDeeplink(url);
        }

        if (cancelled) return;

        // 热运行：监听后续用户点击的链接
        unlisten = await onOpenUrl((urls: string[]) => {
          for (const url of urls) handleDeeplink(url);
        });
      } catch (err) {
        console.warn('[duck] deep-link listener init failed:', err);
      }
    })();

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  // 达巴扎安装确认框状态：deeplink 白名单通过后通过 install-bus 填入 URL。
  // 冷启动场景：deeplink 在组件 mount 前就触发过，install-bus 内部 pending 机制会在 onInstallRequest 订阅时 drain。
  const [hubInstallUrl, setHubInstallUrl] = useState<string | null>(null);
  const [showHubPublish, setShowHubPublish] = useState(false);
  useEffect(() => {
    const off = onInstallRequest((req) => setHubInstallUrl(req.roleUrl));
    return off;
  }, []);

  // 自动检查更新（启动 5s 后后台静默查一次，有新版弹通知条）
  // 用户可以在 Settings → 更新 里关掉这行为
  const [availableUpdate, setAvailableUpdate] = useState<import('./engine/updater').UpdateInfo | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  useEffect(() => {
    if (!settings) return;
    if (settings.autoCheckUpdates === false) return;
    const t = setTimeout(async () => {
      try {
        const { checkForUpdate, isAutoUpdatablePlatform } = await import('./engine/updater');
        // Windows 没接通 auto-updater：不打扰，让用户主动「设置 → 检查更新」走手动指引
        if (!isAutoUpdatablePlatform()) return;
        const info = await checkForUpdate();
        if (info) setAvailableUpdate(info);
      } catch (err) {
        console.warn('[updater] auto check failed', err);
      }
    }, 5000);
    return () => clearTimeout(t);
  }, [settings?.autoCheckUpdates]);

  // 自动 E2E：用 VITE_DUCK_AUTO_E2E=1 启动会跑 in-app agent 任务测试，
  // 验证 onboarding/employee/runtime/工具 整条链路，结果落盘到 e2e.json
  useEffect(() => {
    const flag = (import.meta as { env?: Record<string, string | undefined> }).env
      ?.VITE_DUCK_AUTO_E2E;
    if (flag !== '1') return;
    // 等 bootstrap 完成（settings + employees 加载）
    if (employees.length === 0 || !settings) return;
    let cancelled = false;
    const settingsSnapshot = settings;
    (async () => {
      try {
        const { runE2E } = await import('./engine/e2e');
        if (cancelled) return;
        await runE2E(settingsSnapshot);
      } catch (err) {
        console.error('[E2E] failed', err);
      }
    })();
    return () => { cancelled = true; };
    // 仅在 employees 第一次有内容时触发一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employees.length > 0]);

  const activeEmployee = employees.find((e) => e.id === activeEmployeeId) || null;
  const activeRole = activeEmployee ? roles.find((r) => r.id === activeEmployee.roleId) || null : null;

  const employeeList = employees;

  // v0.8：切换员工/实验区会话/顶层视图 = 新上下文，重置工作台「钉住」，让新上下文重新获得一次主动可视化
  useEffect(() => {
    workbenchPinnedRef.current = false;
  }, [activeEmployeeId, activeConversationId]);

  // 二级对话：切到某员工时加载其会话列表；老员工无列表则把现有 history 落成 default 会话
  useEffect(() => {
    if (!activeEmployeeId) return;
    let cancelled = false;
    (async () => {
      let convs = await loadConversations(activeEmployeeId);
      if (convs.length === 0) {
        // 老员工：现有 {employeeId}.json 历史零迁移地成为「对话 1」（default 会话）
        const now = Date.now();
        let title = '对话 1';
        try {
          const hist = await loadHistory(activeEmployeeId); // default 路径 = 旧文件
          const firstUser = hist.find((m) => m.role === 'user' && typeof m.content === 'string');
          if (firstUser && typeof firstUser.content === 'string') {
            title = firstUser.content.trim().slice(0, 18) || title;
          }
        } catch { /* ignore */ }
        convs = [{ id: 'default', employeeId: activeEmployeeId, title, createdAt: now, updatedAt: now }];
        await saveConversations(activeEmployeeId, convs);
      }
      if (cancelled) return;
      setConversations(convs);
      // 恢复上次停留的会话；否则选最近更新的一个
      const remembered = lastConvByEmployeeRef.current.get(activeEmployeeId);
      const pick =
        remembered && convs.some((c) => c.id === remembered)
          ? remembered
          : [...convs].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id || 'default';
      setActiveConversationId(pick);
    })();
    return () => { cancelled = true; };
  }, [activeEmployeeId]);

  // 记住每个员工最后停留的会话
  useEffect(() => {
    if (activeEmployeeId) {
      lastConvByEmployeeRef.current.set(activeEmployeeId, activeConversationId);
    }
  }, [activeEmployeeId, activeConversationId]);

  // 自动标题：会话发出首条用户消息后，把默认标题（"新对话"）替换成消息摘要，
  // 让会话列表可识别（对标 ChatGPT/Claude 首条消息成标题）。只在标题仍是默认时更新一次。
  useEffect(() => {
    if (!activeEmployee || !activeRole) return;
    const runtime = getRuntime(activeEmployee, activeRole, activeConversationId);
    const convId = activeConversationId;
    const empId = activeEmployeeId;
    if (!empId) return;
    return runtime.subscribe(() => {
      const msgs = runtime.getUIState().messages;
      const firstUser = msgs.find((m) => m.role === 'user' && typeof m.content === 'string');
      if (!firstUser || typeof firstUser.content !== 'string') return;
      const summary = firstUser.content.trim().replace(/\s+/g, ' ').slice(0, 20);
      if (!summary) return;
      setConversations((prev) => {
        const conv = prev.find((c) => c.id === convId);
        if (!conv) return prev;
        const isDefaultTitle = conv.title === '新对话' || conv.title === '对话 1' || conv.title === '';
        if (!isDefaultTitle || conv.title === summary) return prev;
        const next = prev.map((c) => (c.id === convId ? { ...c, title: summary, updatedAt: Date.now() } : c));
        saveConversations(empId, next).catch(() => {});
        return next;
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEmployeeId, activeConversationId, getRuntime]);

  // LLM 精炼标题：首轮任务结束后，用轻量 LLM 把截取式标题升级成 4-10 字主题
  //（"什么叫1条已注入" → "live-injection 概念"）。每个会话只精炼一次，失败保留截取标题。
  useEffect(() => {
    if (!activeEmployee || !activeRole || !settings) return;
    const runtime = getRuntime(activeEmployee, activeRole, activeConversationId);
    const convId = activeConversationId;
    const empId = activeEmployeeId;
    const convKey = `${empId}::${convId}`;
    const llmConfig = settings.llm;
    if (!empId) return;
    return runtime.subscribe(() => {
      const ui = runtime.getUIState();
      if (ui.streaming) return; // 等本轮回复完
      if (llmTitledRef.current.has(convKey)) return;
      const msgs = ui.messages;
      const firstUser = msgs.find((m) => m.role === 'user' && typeof m.content === 'string');
      const firstAsst = msgs.find((m) => m.role === 'assistant' && typeof m.content === 'string' && (m.content as string).trim());
      if (!firstUser || !firstAsst) return; // 需要一问一答才生成
      llmTitledRef.current.add(convKey); // 先占位，避免并发重复
      (async () => {
        try {
          const userText = (firstUser.content as string).slice(0, 240);
          const asstText = (firstAsst.content as string).slice(0, 240);
          const raw = await chat(llmConfig, [
            { role: 'system', content: '你是会话标题生成器。根据一问一答生成 4 到 10 个字的中文短标题，概括这次对话的主题。只输出标题本身，禁止引号、标点、解释、前后缀。' },
            { role: 'user', content: `用户：${userText}\n助手：${asstText}` },
          ]);
          const clean = raw.trim().replace(/^["「『（(]+|["」』）)。.]+$/g, '').replace(/\s+/g, '').slice(0, 14);
          if (!clean) return;
          setConversations((prev) => {
            const conv = prev.find((c) => c.id === convId);
            if (!conv) return prev;
            // 只覆盖自动截取标题（未被 LLM 精炼过则覆盖；用户若手动改过会 !== 截取，跳过）
            const autoSummary = (firstUser.content as string).trim().replace(/\s+/g, ' ').slice(0, 20);
            const coverable = conv.title === autoSummary || conv.title === '新对话' || conv.title === '对话 1';
            if (!coverable || conv.title === clean) return prev;
            const next = prev.map((c) => (c.id === convId ? { ...c, title: clean, updatedAt: Date.now() } : c));
            saveConversations(empId, next).catch(() => {});
            return next;
          });
        } catch {
          // LLM 失败：保留截取标题，允许下次重试
          llmTitledRef.current.delete(convKey);
        }
      })();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEmployeeId, activeConversationId, getRuntime, settings?.llm]);

  // ===== 二级对话 handlers =====
  const handleNewConversation = useCallback(async () => {
    if (!activeEmployeeId) return;
    const now = Date.now();
    const conv: Conversation = {
      id: crypto.randomUUID(),
      employeeId: activeEmployeeId,
      title: '新对话',
      createdAt: now,
      updatedAt: now,
    };
    const next = [...conversations, conv];
    setConversations(next);
    await saveConversations(activeEmployeeId, next);
    setActiveConversationId(conv.id);
  }, [activeEmployeeId, conversations]);

  const handleSelectConversation = useCallback((convId: string) => {
    setActiveConversationId(convId);
  }, []);

  // ===== 工位（会话绑定的工作区文件夹）=====

  /** 绑定变更 / 会话切换 / conversations 异步加载完成后，把工位同步给活动 runtime。
   *  runtime 创建时也会读一次（getRuntime），这里兜掉"创建早于会话加载"的时序。 */
  useEffect(() => {
    if (!activeEmployeeId) return;
    const conv = conversations.find((c) => c.id === activeConversationId);
    const poolKey = activeConversationId === 'default'
      ? activeEmployeeId
      : `${activeEmployeeId}::${activeConversationId}`;
    runtimesRef.current.get(poolKey)?.setWorkspaceDir(conv?.workspaceDir || null);
  }, [conversations, activeConversationId, activeEmployeeId]);

  /** 更新当前会话的 workspaceDir（undefined = 解绑）并持久化。 */
  const applyWorkspaceDir = useCallback((dir: string | undefined) => {
    if (!activeEmployeeId) return;
    setConversations((prev) => {
      const next = prev.map((c) =>
        c.id === activeConversationId
          ? { ...c, workspaceDir: dir, updatedAt: Date.now() }
          : c,
      );
      saveConversations(activeEmployeeId, next).catch(() => {});
      return next;
    });
    track(dir ? 'workspace_bound' : 'workspace_unbound');
  }, [activeEmployeeId, activeConversationId]);

  /** 系统目录选择器选工位。浏览器 harness 下 plugin-dialog 不可用，静默降级提示。 */
  const handlePickWorkspace = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const dir = await open({ directory: true, multiple: false, title: '选择工位文件夹' });
      if (typeof dir === 'string' && dir) applyWorkspaceDir(dir);
    } catch {
      alert('当前环境无法打开系统目录选择器（需要桌面应用）');
    }
  }, [applyWorkspaceDir]);

  const handleClearWorkspace = useCallback(() => {
    applyWorkspaceDir(undefined);
  }, [applyWorkspaceDir]);

  const handleDeleteConversation = useCallback(async (convId: string) => {
    if (!activeEmployeeId) return;
    // default 会话不允许删（它是员工的根对话）；只删额外会话
    if (convId === 'default') return;
    await deleteConversationData(activeEmployeeId, convId);
    const next = conversations.filter((c) => c.id !== convId);
    setConversations(next);
    await saveConversations(activeEmployeeId, next);
    if (activeConversationId === convId) {
      const fallback = [...next].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id || 'default';
      setActiveConversationId(fallback);
    }
    // 清掉该会话的 runtime 实例
    const poolKey = `${activeEmployeeId}::${convId}`;
    runtimesRef.current.get(poolKey)?.destroy?.();
    runtimesRef.current.delete(poolKey);
  }, [activeEmployeeId, conversations, activeConversationId]);

  // 订阅当前活动 runtime：只在「产生可预览产物」时才自动展开工作台（未被钉住时）。
  // 纯对话 / 纯工具查询（如 search_product_kb）不产生可预览文件 → 工作台安静不弹，避免"不智能"。
  useEffect(() => {
    let rt: import('./engine/runtime').DuckRuntime | null = null;
    if (activeEmployee && activeRole) rt = getRuntime(activeEmployee, activeRole, activeConversationId);
    if (!rt) return;
    const runtime = rt;
    // 最新可预览产物的 key（path@ts）——只在出现「新」产物时展开，切上下文的旧产物不触发
    const latestArtifactKey = (): string | null => {
      const arts = runtime.getUIState().touchedFiles.filter(
        (f) => (f.op === 'write' || f.op === 'edit') && isPreviewableArtifact(f.path),
      );
      if (arts.length === 0) return null;
      const latest = arts.reduce((a, b) => (b.ts > a.ts ? b : a));
      return `${latest.path}@${latest.ts}`;
    };
    let seenKey = latestArtifactKey(); // 初始化为已有产物，避免切员工/会话时旧产物误触发
    const convId = activeConversationId;
    const empId = activeEmployeeId;
    const isEmployeeView = !!empId;
    return runtime.subscribe(() => {
      const key = latestArtifactKey();
      if (key && key !== seenKey) {
        seenKey = key;
        if (!workbenchPinnedRef.current) {
          setTodoCollapsed(false); // 有可预览产物才自动展开工作台
          setActivityFocusSignal((n) => n + 1);
        }
        // 更新会话产物角标（该会话累计可预览产物的 unique path 数）—— 回想锚点
        if (isEmployeeView) {
          const count = new Set(
            runtime.getUIState().touchedFiles
              .filter((f) => (f.op === 'write' || f.op === 'edit') && isPreviewableArtifact(f.path))
              .map((f) => f.path),
          ).size;
          setConversations((prev) => {
            const conv = prev.find((c) => c.id === convId);
            if (!conv || conv.artifactCount === count) return prev;
            const next = prev.map((c) => (c.id === convId ? { ...c, artifactCount: count } : c));
            saveConversations(empId as string, next).catch(() => {});
            return next;
          });
        }
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeEmployeeId, activeConversationId, getRuntime]);

  // 工作台折叠/展开：用户一旦手动操作就钉住，之后不再自动弹（降噪，能展开就能收起）
  const handleWorkbenchToggle = useCallback(() => {
    workbenchPinnedRef.current = true;
    setTodoCollapsed((c) => !c);
  }, []);

  // 切员工时桌宠自动跟 role.defaultPetId（用户没 pin 的话）
  // 用 ref 避免初始 mount 时多次触发；activeRole 变化时，凉子员工 → 凉子桌宠等
  useEffect(() => {
    if (!activeRole?.defaultPetId) return;
    let cancelled = false;
    (async () => {
      try {
        const { loadPetState, savePetState, pickPetForRole } = await import('./engine/pet-state');
        const cur = await loadPetState();
        const decision = pickPetForRole(cur, activeRole);
        if (!decision.changed || cancelled) return;
        await savePetState({ ...cur, currentPetId: decision.nextPetId });
        // 通知 pet webview reload atlas（如 Tauri 不可用静默跳过）
        const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
        if (!isTauri) return;
        try {
          const { emit } = await import('@tauri-apps/api/event');
          await emit('pet:reload-atlas', { petId: decision.nextPetId });
        } catch {
          /* emit 失败不阻塞 */
        }
      } catch (err) {
        console.warn('[pet] auto-follow role failed', err);
      }
    })();
    return () => { cancelled = true; };
  }, [activeRole]);

  // ========== 桌宠 → 主窗 IPC（v0.2.0）==========
  // 监听 pet 窗事件：
  //   pet:user-message              → 双击桌宠 mini-popover 输入的消息
  //   pet:request-disable           → 右键菜单"关闭桌宠"
  //   pet:request-open-settings     → 右键菜单"桌宠设置"
  //   pet:list-employees-request    → 回 reply 带 list（picker 用）
  //   pet:list-pets-request         → 回 reply 带 list（picker 用）
  //   pet:switch-employee           → 主窗激活员工
  //   pet:switch-pet                → 写 PetState.currentPetId（pet 窗自己 reload 拿新 atlas）
  //   pet:position-changed          → 持久化 PetState.position
  useEffect(() => {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (!isTauri) return;
    let unlisten: Array<() => void> = [];
    let cancelled = false;
    (async () => {
      try {
        const { listen, emit } = await import('@tauri-apps/api/event');

        const off1 = await listen<{ content: string }>('pet:user-message', async (e) => {
          if (cancelled) return;
          const text = e.payload?.content?.trim();
          if (!text) return;
          if (!activeEmployee || !activeRole) return;
          // **桌宠铁律**：mini-popover 发消息时主窗保持原状（hidden 仍 hidden）。
          // 桌宠会通过 streaming → running 动画 + 后续 review/jumping 让用户余光感知；
          // 用户需要看完整回复时再单击桌宠把主窗拉前。
          const rt = getRuntime(activeEmployee, activeRole, activeConversationId);
          try {
            await rt.send(text);
          } catch (err) {
            console.warn('[pet] forwarded message failed', err);
          }
        });

        const off2 = await listen('pet:request-disable', async () => {
          if (cancelled) return;
          try {
            const { loadPetState, savePetState, applyPetWindow } = await import('./engine/pet-state');
            const cur = await loadPetState();
            await savePetState({ ...cur, enabled: false });
            await applyPetWindow(false);
          } catch (err) {
            console.warn('[pet] disable failed', err);
          }
        });

        const off3 = await listen('pet:request-open-settings', () => {
          if (cancelled) return;
          setShowSettings(true);
          (async () => {
            try {
              const { getCurrentWindow } = await import('@tauri-apps/api/window');
              const main = getCurrentWindow();
              if (main.label === 'main') {
                await main.show();
                await main.setFocus();
              }
            } catch { /* */ }
          })();
        });

        // === 员工列表 picker ===
        const off4 = await listen<{ reqId: string }>('pet:list-employees-request', async (e) => {
          if (cancelled) return;
          const items = employeesRef.current.map((emp) => ({
            id: emp.id,
            label: emp.name || '未命名员工',
            emoji: typeof emp.avatar === 'string' && !emp.avatar.startsWith('/') && !emp.avatar.startsWith('data:') && !emp.avatar.startsWith('http')
              ? emp.avatar
              : '👤',
          }));
          await emit('pet:list-employees-reply', {
            reqId: e.payload.reqId,
            items,
            activeId: activeEmployee?.id,
          });
        });

        // === pet 形象列表 picker ===
        const off5 = await listen<{ reqId: string }>('pet:list-pets-request', async (e) => {
          if (cancelled) return;
          const { listInstalledPets } = await import('./engine/pet-import');
          const installed = await listInstalledPets();
          const items = installed.map((p) => ({
            id: p.manifest.id,
            label: p.manifest.displayName || p.manifest.id,
            thumbnailUrl: p.atlasUrl, // 缩略图：atlas 第一帧
          }));
          const { loadPetState } = await import('./engine/pet-state');
          const ps = await loadPetState();
          await emit('pet:list-pets-reply', {
            reqId: e.payload.reqId,
            items,
            activeId: ps.currentPetId,
          });
        });

        // === 切换员工 ===
        const off6 = await listen<{ employeeId: string }>('pet:switch-employee', async (e) => {
          if (cancelled) return;
          const empId = e.payload?.employeeId;
          if (!empId) return;
          if (employeesRef.current.find((emp) => emp.id === empId)) {
            setActiveEmployeeId(empId);
          }
        });

        // === 切换 pet 形象 ===
        // 用户主动从 MiniPicker 选形象 → pin 住，之后切员工不再自动改桌宠
        const off7 = await listen<{ petId: string }>('pet:switch-pet', async (e) => {
          if (cancelled) return;
          const petId = e.payload?.petId;
          if (!petId) return;
          try {
            const { loadPetState, savePetState } = await import('./engine/pet-state');
            const cur = await loadPetState();
            await savePetState({ ...cur, currentPetId: petId, petPinnedByUser: true });
          } catch (err) {
            console.warn('[pet] switch-pet failed', err);
          }
        });

        // === pet 拖拽后位置持久化 ===
        const off8 = await listen<{ x: number; y: number }>('pet:position-changed', async (e) => {
          if (cancelled) return;
          try {
            const { loadPetState, savePetState } = await import('./engine/pet-state');
            const cur = await loadPetState();
            await savePetState({ ...cur, position: { x: e.payload.x, y: e.payload.y } });
          } catch (err) {
            console.warn('[pet] save position failed', err);
          }
        });

        // === 桌宠右键"完全退出达客" → process.exit(0) ===
        // 主窗 X 关闭只 hide，React 还在跑 → 这条 listener 永远在；
        // 桌宠右键发 quit → 主窗收到后真退出整个进程。
        const off9 = await listen('app:request-quit', async () => {
          if (cancelled) return;
          try {
            const { exit } = await import('@tauri-apps/plugin-process');
            await exit(0);
          } catch (err) {
            console.warn('[app] quit failed', err);
          }
        });

        const all = [off1, off2, off3, off4, off5, off6, off7, off8, off9];
        if (cancelled) {
          for (const o of all) o();
        } else {
          unlisten = all;
        }
      } catch (err) {
        console.warn('[pet] IPC setup failed', err);
      }
    })();
    return () => {
      cancelled = true;
      for (const u of unlisten) u();
    };
  }, [activeEmployee, activeRole, getRuntime]);

  // ========== v0.7 duck-remote：手机遥控装配 ==========

  // active context 走 ref，避免 bridge 持有过期闭包
  const activeCtxRef = useRef<{ employeeId: string; employeeName: string; employeeAvatar?: string } | null>(null);
  activeCtxRef.current = activeEmployee
    ? { employeeId: activeEmployee.id, employeeName: activeEmployee.name, employeeAvatar: activeEmployee.avatar }
    : null;

  // 开关驱动 start/stop（relayUrl 变化重启）
  useEffect(() => {
    const ra = settings?.remoteAccess;
    if (!ra?.enabled) {
      remoteHost.stop();
      return;
    }
    remoteHost.init({
      getActiveContext: () => {
        const ctx = activeCtxRef.current;
        if (!ctx) return null;
        const rt = runtimesRef.current.get(ctx.employeeId);
        if (!rt) return null;
        return { runtime: rt, ...ctx };
      },
      hostVersion: appVersionRef.current,
      hostName: ra.hostName || '我的达客',
    });
    void remoteHost.start(ra.relayUrl).catch((err) => {
      console.error('[remote] start failed:', err);
    });
    return () => remoteHost.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.remoteAccess?.enabled, settings?.remoteAccess?.relayUrl, settings?.remoteAccess?.hostName]);

  // 切员工 → bridge 重新挂 runtime（懒创建与 Workspace 同源）
  useEffect(() => {
    if (!settings?.remoteAccess?.enabled) return;
    if (!activeEmployee || !activeRole) {
      remoteHost.attachRuntime(null);
      return;
    }
    remoteHost.attachRuntime(getRuntime(activeEmployee, activeRole, activeConversationId));
  }, [activeEmployee, activeRole, getRuntime, settings?.remoteAccess?.enabled]);

  // 权限 dialog 同步广播到手机；手机答复直接走原 resolve（与本机 dialog 单一事实源）
  useEffect(() => {
    if (!settings?.remoteAccess?.enabled) return;
    if (!pendingPermission) {
      remoteHost.notifyPermission(null);
      return;
    }
    remoteHost.notifyPermission({
      id: crypto.randomUUID(),
      toolName: pendingPermission.tool.name,
      args: pendingPermission.args,
      employeeName: pendingPermission.employeeName,
      requestedAt: Date.now(),
      resolve: pendingPermission.resolve,
    });
  }, [pendingPermission, settings?.remoteAccess?.enabled]);

  const handleCreateEmployee = useCallback(async (emp: Employee) => {
    const withDefaults: Employee = { level: 1, ...emp };
    await saveEmployee(withDefaults);
    setEmployees((prev) => [...prev, withDefaults]);
    setActiveEmployeeId(withDefaults.id);
    setShowRoleGallery(false);
    setGalleryInitialRoleId(null);
    track('employee_created', { roleId: withDefaults.roleId });
  }, []);

  const handleSaveEmployee = useCallback(async (emp: Employee) => {
    await saveEmployee(emp);
    setEmployees((prev) => prev.map((e) => (e.id === emp.id ? emp : e)));
    setShowEmployeeEditor(false);
  }, []);

  /** v0.5.2-κ：达巴扎「立即使用」。BazaarBrowser 已 saveEmployee 落盘，
   *  这里同步内存状态（新装的 Scene 也要进 roles，否则员工拿不到 system prompt）并切过去。 */
  const handleUseBazaarRole = useCallback(async (emp: Employee) => {
    const scene = (await loadScenes()).find((s) => s.id === emp.roleId);
    if (scene) {
      setRoles((prev) => {
        const idx = prev.findIndex((r) => r.id === scene.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = scene;
          return next;
        }
        return [scene, ...prev];
      });
    }
    setEmployees((prev) => (prev.some((e) => e.id === emp.id) ? prev : [...prev, emp]));
    setActiveEmployeeId(emp.id);
    setShowSettings(false);
    track('employee_created', { roleId: emp.roleId });
  }, []);

  const handleDeleteEmployee = useCallback(
    async (id: string) => {
      const emp = employees.find((e) => e.id === id);
      const ok = await requestPassword(`解雇员工「${emp?.name || ''}」`);
      if (!ok) return;
      await deleteEmployee(id);
      cleanupRuntime(id);
      setEmployees((prev) => prev.filter((e) => e.id !== id));
      if (activeEmployeeId === id) {
        setActiveEmployeeId(employees.find((e) => e.id !== id)?.id || null);
      }
    },
    [activeEmployeeId, employees, cleanupRuntime, requestPassword]
  );

  // ========== Team handlers ==========

  const handleSaveTeam = useCallback(
    async (draft: { id?: string; name: string; note?: string }) => {
      const now = new Date().toISOString();
      if (draft.id) {
        // 编辑
        const existing = teams.find((t) => t.id === draft.id);
        if (!existing) return;
        const next: Team = { ...existing, name: draft.name, note: draft.note, updatedAt: now };
        await saveTeam(next);
        setTeams((prev) => prev.map((t) => (t.id === draft.id ? next : t)));
        setEditingTeam(null);
      } else {
        // 新建
        const team: Team = {
          id: crypto.randomUUID(),
          name: draft.name,
          note: draft.note,
          sortIndex: teams.length,
          createdAt: now,
          updatedAt: now,
        };
        await saveTeam(team);
        setTeams((prev) => [...prev, team]);
        setShowTeamCreator(false);
      }
    },
    [teams]
  );

  const handleDeleteTeam = useCallback(
    async (id: string) => {
      // 解散 = 清掉所有成员的 teamId
      const affected = employees.filter((e) => e.teamId === id);
      for (const emp of affected) {
        const next: Employee = { ...emp, teamId: null };
        await saveEmployee(next);
      }
      await deleteTeam(id);
      setTeams((prev) => prev.filter((t) => t.id !== id));
      if (affected.length > 0) {
        setEmployees((prev) => prev.map((e) => (e.teamId === id ? { ...e, teamId: null } : e)));
      }
    },
    [employees]
  );

  /**
   * 员工拖拽移动：
   * - targetTeamId 传入 = 改 teamId（加入 / 离开团队）
   * - targetIndex 传入 = 调整 sortIndex（排序）
   * 两者可同时传（比如扔进某团队的某个位置）
   */
  const handleMoveEmployee = useCallback(
    async (payload: { employeeId: string; targetIndex?: number; targetTeamId?: string | null }) => {
      const { employeeId, targetIndex, targetTeamId } = payload;
      const emp = employees.find((e) => e.id === employeeId);
      if (!emp) return;

      // 在目标集合内重新计算 sortIndex（间距 10，便于后续插入）
      // 如果 targetTeamId 传入，切换到目标团队的成员列表重新排序
      const newTeamId =
        targetTeamId !== undefined ? targetTeamId : emp.teamId ?? null;

      // 构造目标组的候选列表（已排好序，除去自己）
      const otherMembers = employees
        .filter((e) => e.id !== employeeId && (e.teamId ?? null) === newTeamId)
        .sort((a, b) => {
          const ai = a.sortIndex ?? 1e9;
          const bi = b.sortIndex ?? 1e9;
          if (ai !== bi) return ai - bi;
          return a.createdAt > b.createdAt ? 1 : -1;
        });

      let insertAt: number;
      if (targetIndex === undefined) {
        // 没指定 index = 追加末尾
        insertAt = otherMembers.length;
      } else {
        insertAt = Math.max(0, Math.min(targetIndex, otherMembers.length));
      }
      const newList = [...otherMembers.slice(0, insertAt), emp, ...otherMembers.slice(insertAt)];

      // 重算 sortIndex：间距 10 让后续插入不需要立刻 rebalance
      const updates: Employee[] = [];
      for (let i = 0; i < newList.length; i += 1) {
        const curr = newList[i];
        const newSortIndex = (i + 1) * 10;
        const newTeam = curr.id === employeeId ? newTeamId : curr.teamId ?? null;
        if (curr.sortIndex !== newSortIndex || (curr.teamId ?? null) !== newTeam) {
          updates.push({
            ...curr,
            sortIndex: newSortIndex,
            teamId: newTeam,
          });
        }
      }

      // 持久化
      for (const u of updates) {
        await saveEmployee(u);
      }
      // 状态更新
      setEmployees((prev) => {
        const byId = new Map(updates.map((u) => [u.id, u]));
        return prev.map((e) => byId.get(e.id) || e);
      });
    },
    [employees]
  );

  /** 团队批量成员管理：一次性把 added 加入团队、removed 移出团队 */
  const handleSaveTeamMembers = useCallback(
    async (teamId: string, change: { added: string[]; removed: string[] }) => {
      const updates: Employee[] = [];
      for (const e of employees) {
        if (change.added.includes(e.id) && e.teamId !== teamId) {
          updates.push({ ...e, teamId });
        } else if (change.removed.includes(e.id) && e.teamId === teamId) {
          updates.push({ ...e, teamId: null });
        }
      }
      for (const u of updates) await saveEmployee(u);
      setEmployees((prev) => {
        const byId = new Map(updates.map((u) => [u.id, u]));
        return prev.map((e) => byId.get(e.id) || e);
      });
      setManagingTeam(null);
    },
    [employees]
  );

  const handleCreateRole = useCallback(async (role: Role) => {
    await saveScene(role);
    setRoles((prev) => [role, ...prev]);
    setShowRoleCreator(false);
    setShowRoleGallery(true);
    setGalleryInitialRoleId(role.id);
    track('role_created');
  }, []);

  /**
   * v0.8 角色飞轮：把实验区临时生成的 worker 沉淀成正式角色 + 员工（加入团队，可复用 / 后续发布达巴扎）。
   */
  const handleSaveAsRole = useCallback(async (proposal: { name: string; prompt: string }) => {
    const name = (proposal.name || '').trim() || '新成员';
    const now = new Date().toISOString();
    const role: Role = {
      id: crypto.randomUUID(),
      name,
      icon: name[0] || '员',
      description: '由实验区临时成员沉淀而来',
      createdAt: now,
      updatedAt: now,
      prompt: { system: proposal.prompt || '', fewShot: [] },
      output: { format: 'markdown', exportFormats: ['clipboard'] },
      memory: {},
      model: 'auto',
    };
    try {
      await saveScene(role);
      setRoles((prev) => [role, ...prev]);
      const emp = createEmployeeFromRole(role);
      await saveEmployee(emp);
      setEmployees((prev) => [emp, ...prev]);
      track('role_distilled_from_lab');
      showToast({
        kind: 'success',
        title: `已沉淀为角色「${name}」`,
        description: '已作为新员工加入团队，可在左侧选用。',
      });
    } catch (err) {
      showToast({
        kind: 'error',
        title: '沉淀角色失败',
        description: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  const handleSaveRole = useCallback(async (role: Role) => {
    const ok = await requestPassword(`保存角色「${role.name}」的修改`);
    if (!ok) return;
    const next: Role = { ...role, userEdited: true, updatedAt: new Date().toISOString() };
    await saveScene(next);
    setRoles((prev) => prev.map((r) => (r.id === next.id ? next : r)));
    propagateRoleUpdate(next);
    setEditingRole(null);
    track('role_edited', { builtin: PRESET_IDS.includes(next.id) });
  }, [propagateRoleUpdate, requestPassword]);

  /** 删除角色：内置角色不允许删；自定义角色删除时连带删该角色的所有员工 */
  const handleDeleteRole = useCallback(
    async (roleId: string) => {
      const builtinIds = new Set(PRESET_IDS);
      if (builtinIds.has(roleId)) {
        alert('内置角色不能删除（可以编辑或恢复出厂）');
        return;
      }
      const role = roles.find((r) => r.id === roleId);
      if (!role) return;
      const empsOfRole = employees.filter((e) => e.roleId === roleId);
      const ok = await requestPassword(
        `删除角色「${role.name}」${empsOfRole.length > 0 ? `（同时会解雇 ${empsOfRole.length} 个员工）` : ''}`,
      );
      if (!ok) return;
      // 级联删员工
      for (const e of empsOfRole) {
        await deleteEmployee(e.id);
        cleanupRuntime(e.id);
      }
      await deleteScene(roleId);
      setRoles((prev) => prev.filter((r) => r.id !== roleId));
      setEmployees((prev) => prev.filter((e) => e.roleId !== roleId));
      if (activeEmployeeId && empsOfRole.some((e) => e.id === activeEmployeeId)) {
        const remaining = employees.filter((e) => e.roleId !== roleId);
        setActiveEmployeeId(remaining[0]?.id || null);
      }
      track('role_deleted');
    },
    [employees, roles, activeEmployeeId, cleanupRuntime, requestPassword],
  );

  /** 导出角色为 JSON 文件 */
  const handleExportRole = useCallback(
    async (roleId: string) => {
      const role = roles.find((r) => r.id === roleId);
      if (!role) return;
      const ok = await requestPassword(`导出角色「${role.name}」`);
      if (!ok) return;
      // 导出时剥掉 icon 字段（头像不属于角色定义的一部分；接收方导入后用单字
      // fallback 显示，自己愿意可以再上传图片）+ 清掉 userEdited 标记
      const { icon: _strippedIcon, userEdited: _strippedEdited, ...rest } = role;
      void _strippedIcon;
      void _strippedEdited;
      const exportObj = {
        ...rest,
        icon: role.name?.[0] || '?',
      };
      const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' });
      try {
        const result = await saveExportFile(`${role.name}.json`, blob);
        if (result.path) {
          showToast({
            kind: 'success',
            title: `角色「${role.name}」已导出`,
            description: result.path,
            action: {
              label: '在文件管理器中显示',
              onClick: () => revealExportedFile(result.path!),
            },
          });
        } else {
          showToast({
            kind: 'success',
            title: `角色「${role.name}」已下载`,
            description: `文件名：${role.name}.json`,
          });
        }
      } catch (err) {
        showToast({
          kind: 'error',
          title: '导出角色失败',
          description: err instanceof Error ? err.message : String(err),
        });
      }
      track('export_role');
    },
    [roles, requestPassword],
  );

  const handleResetRole = useCallback(async (roleId: string) => {
    try {
      const mod = await import(`../presets/${roleId}.json`);
      const fresh: Role = mod.default || mod;
      await saveScene(fresh); // 不带 userEdited，相当于清掉标记
      setRoles((prev) => prev.map((r) => (r.id === fresh.id ? fresh : r)));
      setEditingRole(null);
    } catch {
      // 自定义角色没有 preset，不处理
    }
  }, []);

  // 持久化设置但不关弹窗 —— 供"即时生效"的开关（如远程访问）用
  const persistSettings = useCallback(async (newSettings: DuckSettings) => {
    if (newSettings.llm.apiKey) {
      const { saveApiKey } = await import('./engine/keychain');
      await saveApiKey(newSettings.llm.apiKey).catch(() => {});
    }
    const toStore = { ...newSettings, llm: { ...newSettings.llm, apiKey: '' } };
    await saveSettings(toStore);
    setSettings(newSettings); // keep key in memory for runtime
  }, []);

  const handleSaveSettings = useCallback(
    async (newSettings: DuckSettings) => {
      await persistSettings(newSettings);
      setShowSettings(false);
    },
    [persistSettings],
  );

  /** 顶栏 theme toggle：一键切换 + 持久化。不打开 Settings 弹窗 */
  const toggleTheme = useCallback(async () => {
    if (!settings) return;
    const next: 'light' | 'dark' = settings.theme === 'dark' ? 'light' : 'dark';
    // 先更新 DOM 让切换看起来零延迟，再写盘
    document.documentElement.dataset.theme = next;
    const updated = { ...settings, theme: next };
    setSettings(updated);
    await saveSettings(updated);
  }, [settings]);

  const handleFinishOnboarding = useCallback(async (newSettings: DuckSettings) => {
    await saveSettings(newSettings);
    setSettings(newSettings);
    setShowOnboarding(false);
  }, []);

  const handleSkipOnboarding = useCallback(async () => {
    if (!settings) return;
    const updated = { ...settings, onboardingDone: true };
    await saveSettings(updated);
    setSettings(updated);
    setShowOnboarding(false);
  }, [settings]);

  const openRoleGallery = (initialRoleId: string | null = null) => {
    setGalleryInitialRoleId(initialRoleId);
    setShowRoleGallery(true);
  };

  // 全局快捷键
  const handleDuplicateActive = useCallback(async () => {
    if (!activeEmployee) return;
    const role = roles.find((r) => r.id === activeEmployee.roleId);
    if (!role) return;
    const dup: Employee = {
      id: crypto.randomUUID(),
      roleId: role.id,
      name: `${activeEmployee.name} 副本`,
      avatar: activeEmployee.avatar,
      level: activeEmployee.level,
      note: activeEmployee.note,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await saveEmployee(dup);
    setEmployees((prev) => [...prev, dup]);
    setActiveEmployeeId(dup.id);
  }, [activeEmployee, roles]);

  useGlobalShortcuts({
    onQuickSwitch: () => setShowQuickSwitcher((p) => !p),
    onNewEmployee: () => openRoleGallery(null),
    onSettings: () => setShowSettings(true),
    onShowHelp: () => setShowHelp(true),
    onSwitchEmployee: (idx) => {
      if (idx >= 0 && idx < employeeList.length) {
        setActiveEmployeeId(employeeList[idx].id);
      }
    },
    onDuplicateEmployee: handleDuplicateActive,
    onExportConversation: () => {
      exportHandlerRef.current?.();
    },
  });

  if (bootError) {
    return (
      <div className="flex items-center justify-center h-screen bg-[color:var(--color-canvas)] p-8">
        <div className="max-w-lg w-full rounded-xl border border-[color:var(--color-line)] bg-[color:var(--color-surface)] p-6 shadow-sm">
          <div className="text-sm font-semibold text-[color:var(--color-ink-900)] mb-2">达客启动失败</div>
          <div className="text-xs text-[color:var(--color-ink-300)] mb-3">本地数据读写出错，可能是磁盘空间、权限或文件损坏。</div>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-[11px] text-red-600 font-mono bg-[color:var(--color-canvas)] rounded p-3">{bootError}</pre>
        </div>
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="flex items-center justify-center h-screen bg-[color:var(--color-canvas)]">
        <div className="flex items-center gap-2 text-sm text-[color:var(--color-ink-300)]">
          <Loader2 size={18} className="animate-spin-slow" />
          加载中...
        </div>
      </div>
    );
  }

  return (
    <I18nProvider locale={settings?.locale || 'zh-CN'}>
    <div className="flex flex-col h-screen bg-[color:var(--color-sidebar)]">
      {/* 顶栏 —— 融入侧栏材质（灰），无分隔线 */}
      <header className="flex items-center justify-between px-4 h-12 shrink-0 bg-[color:var(--color-sidebar)]">
        <div className="flex items-center gap-2">
          <img
            src="/duck-logo.png"
            alt="达客"
            className="w-7 h-7 rounded-full object-cover"
            draggable={false}
          />
          <BrandName />
        </div>
        <div className="flex items-center gap-1">
          <TopBarButtons
            theme={settings?.theme}
            onMarket={async () => {
              try {
                const { openUrl } = await import('@tauri-apps/plugin-opener');
                await openUrl('https://dairadar.cn/dabazaar/');
              } catch {
                window.open('https://dairadar.cn/dabazaar/', '_blank', 'noopener');
              }
            }}
            onTheme={toggleTheme}
            onFeedback={() => setShowFeedback(true)}
            onSettings={() => setShowSettings(true)}
          />
          {/* 用户区 */}
          {account ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowAccountMenu((p) => !p)}
                className="flex items-center gap-2 h-8 pl-2 pr-3 rounded-lg hover:bg-[color:var(--color-line-soft)] transition-colors"
              >
                <Avatar src={account.avatar} size={24} />
                <span className="text-[12px] text-[color:var(--color-ink-700)] max-w-[80px] truncate">
                  {account.name}
                </span>
              </button>
              {showAccountMenu && (
                <div className="absolute right-0 top-9 w-[200px] rounded-[14px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] border border-[color:var(--color-line)] py-1 z-50 animate-fade-up">
                  <div className="px-3 py-2 border-b border-[color:var(--color-line)]">
                    <div className="text-[12px] font-semibold text-[color:var(--color-ink-900)]">
                      {account.name}
                    </div>
                    <div className="text-[11px] text-[color:var(--color-ink-300)] truncate">
                      {account.email}
                    </div>
                    {account.localOnly && (
                      <div className="mt-1 text-[11px] text-[color:var(--color-duck-700)]">
                        本地账号
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      logoutSession();
                      setAccount(null);
                      setShowAccountMenu(false);
                    }}
                    className="w-full px-3 py-2 text-left text-[12px] text-[color:var(--color-ink-700)] hover:bg-[color:var(--color-line-soft)] flex items-center gap-2"
                  >
                    <LogOut size={11} />
                    退出登录
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowAuth('login')}
              className="duck-btn-ghost h-8 px-3 text-[13px]"
            >
              登录
            </button>
          )}
        </div>
      </header>

      {/* v0.2.0 升级 banner（一次性，dismiss 后永不再现）*/}
      {settings && !settings.petUpgradeBannerDismissed && (
        <UpgradeBanner
          onOpenPetSettings={() => setShowSettings(true)}
          onDismiss={() => {
            if (!settings) return;
            handleSaveSettings({ ...settings, petUpgradeBannerDismissed: true });
          }}
        />
      )}

      {/* 主体 */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* 侧栏折叠把手：小圆 < / >，骑在侧栏与主区分界线中点，跟随侧栏宽度平滑移动 */}
        <button
          type="button"
          onClick={() => setLeftCollapsed((v) => !v)}
          title={leftCollapsed ? '展开侧栏' : '收起侧栏'}
          aria-label={leftCollapsed ? '展开侧栏' : '收起侧栏'}
          style={{ left: leftCollapsed ? 0 : 240 }}
          className="group absolute top-1/2 z-30 -translate-y-1/2 -translate-x-1/2 flex items-center justify-center w-[22px] h-[22px] rounded-full bg-[color:var(--color-surface)] text-[color:var(--color-ink-300)] shadow-[var(--shadow-float)] hover:text-[color:var(--color-ink-900)] hover:scale-110 transition-[left,color,transform] duration-300 ease-[cubic-bezier(0.22,0.72,0.24,1)]"
        >
          {leftCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>
        {/* 左栏：顶部 员工/实验区 切换 + 对应列表 —— 侧栏灰底，与主聊天区（白）分层。
            收起时宽度动画到 0；折叠状态下主区左上角出现展开按钮。 */}
        <div
          className="flex flex-col shrink-0 overflow-hidden bg-[color:var(--color-sidebar)] transition-[width] duration-300 ease-[cubic-bezier(0.22,0.72,0.24,1)]"
          style={{ width: leftCollapsed ? 0 : 240 }}
        >
          <div className="w-[240px] shrink-0 flex flex-col h-full">
          <Sidebar
            employees={employeeList}
            roles={roles}
            teams={teams}
            activeEmployeeId={activeEmployeeId}
            groupMode={groupMode}
            onGroupModeChange={setGroupMode}
            onSelectEmployee={setActiveEmployeeId}
            onCreateEmployee={() => openRoleGallery(null)}
            onDeleteEmployee={handleDeleteEmployee}
            onCreateTeam={() => setShowTeamCreator(true)}
            onEditTeam={(t) => setEditingTeam(t)}
            onDeleteTeam={handleDeleteTeam}
            onManageTeamMembers={(t) => setManagingTeam(t)}
            conversations={conversations}
            activeConversationId={activeConversationId}
            onSelectConversation={handleSelectConversation}
            onNewConversation={handleNewConversation}
            onDeleteConversation={handleDeleteConversation}
            onMoveEmployee={handleMoveEmployee}
          />
          </div>
        </div>


        <main className="flex-1 flex overflow-hidden bg-[color:var(--color-surface)]">
          {activeEmployee && activeRole ? (
              <>
                <div className="flex-1 overflow-hidden">
                  <Workspace
                    runtime={getRuntime(activeEmployee, activeRole, activeConversationId)}
                    employee={activeEmployee}
                    role={activeRole}
                    settings={settings}
                    employees={employeeList}
                    roles={roles}
                    onOpenSettings={() => setShowSettings(true)}
                    onOpenEmployeeEditor={() => setShowEmployeeEditor(true)}
                    onSwitchModel={(modelId) => {
                      if (!settings) return;
                      const next = { ...settings, llm: { ...settings.llm, model: modelId } };
                      setSettings(next);
                      saveSettings(next).catch(() => {});
                    }}
                    onSwitchPermissionMode={(mode) => {
                      setSettings((prev) => {
                        if (!prev) return prev;
                        const next = { ...prev, permissionMode: mode };
                        saveSettings(next).catch(() => {});
                        return next;
                      });
                    }}
                    registerExport={(fn) => {
                      exportHandlerRef.current = fn;
                    }}
                  />
                </div>
                <Workbench
                  runtime={getRuntime(activeEmployee, activeRole, activeConversationId)}
                  employeeId={activeEmployee.id}
                  todoVersion={todoVersion}
                  collapsed={todoCollapsed}
                  activityFocusSignal={activityFocusSignal}
                  onSaveAsRole={handleSaveAsRole}
                  onToggleCollapsed={handleWorkbenchToggle}
                  workspaceDir={conversations.find((c) => c.id === activeConversationId)?.workspaceDir}
                  onPickWorkspace={handlePickWorkspace}
                  onClearWorkspace={handleClearWorkspace}
                />
              </>
          ) : (
            <div className="flex-1 overflow-hidden">
              <EmptyState onCreate={() => openRoleGallery(null)} />
            </div>
          )}
        </main>
      </div>

      {/* 底栏 */}
      <footer className="flex items-center justify-between px-4 h-8 shrink-0 bg-[color:var(--color-sidebar)] text-[11px] text-[color:var(--color-ink-300)]">
        <span>
          <StatusBarText employees={employeeList.length} roles={roles.length} />
        </span>
        <span className="flex items-center gap-1">
          <img src="/duck-logo.png" alt="" className="w-3 h-3 rounded-full" />
          <FooterVersion />
        </span>
      </footer>

      {/* 有新版提示条（启动后自动检查发现时弹出） */}
      {availableUpdate && !updateDismissed && (
        <UpdateBanner
          info={availableUpdate}
          onDismiss={() => setUpdateDismissed(true)}
          onUpgrade={() => {
            setShowSettings(true);
            setUpdateDismissed(true);
          }}
        />
      )}

      {showSettings && (
        <Settings settings={settings} onSave={handleSaveSettings} onPersist={persistSettings} onClose={() => setShowSettings(false)} activeRole={activeRole} onUseRole={handleUseBazaarRole} />
      )}
      {showRoleGallery && (
        <RoleGallery
          roles={roles}
          builtinIds={PRESET_IDS}
          initialRoleId={galleryInitialRoleId}
          onCreate={handleCreateEmployee}
          onCreateNewRole={() => {
            setShowRoleGallery(false);
            setShowRoleCreator(true);
          }}
          onEditRole={(r) => {
            // 不要关 gallery —— editor 是叠在 gallery 上的浮层，用户保存/关闭后
            // 自然回到 gallery，符合"上一页"心智
            setEditingRole(r);
          }}
          onDeleteRole={handleDeleteRole}
          onExportRole={handleExportRole}
          onImportRole={async (r) => {
            await saveScene(r);
            setRoles((prev) => [r, ...prev]);
            setGalleryInitialRoleId(r.id);
            track('role_imported');
          }}
          onPublishToHub={() => setShowHubPublish(true)}
          onClose={() => {
            setShowRoleGallery(false);
            setGalleryInitialRoleId(null);
          }}
        />
      )}
      {editingRole && (
        <RoleEditor
          role={editingRole}
          isBuiltin={PRESET_IDS.includes(editingRole.id)}
          onSave={handleSaveRole}
          onReset={handleResetRole}
          onClose={() => setEditingRole(null)}
        />
      )}
      {pendingPassword && settings && (
        <PasswordPrompt
          settings={settings}
          reason={pendingPassword.reason}
          onCancel={() => {
            pendingPassword.resolve(false);
            setPendingPassword(null);
          }}
          onSuccess={() => {
            pendingPassword.resolve(true);
            setPendingPassword(null);
          }}
        />
      )}
      {showRoleCreator && (
        <SceneCreator
          llmConfig={settings.llm}
          onCreate={handleCreateRole}
          onClose={() => setShowRoleCreator(false)}
        />
      )}
      {showOnboarding && (
        <Onboarding initial={settings} onFinish={handleFinishOnboarding} onSkip={handleSkipOnboarding} />
      )}
      {showAuth && (
        <AuthDialog
          defaultTab={showAuth}
          onSuccess={(acc) => {
            setAccount(acc);
            setShowAuth(null);
          }}
          onClose={() => setShowAuth(null)}
        />
      )}
      {showQuickSwitcher && (
        <QuickSwitcher
          employees={employeeList}
          roles={roles}
          onSelectEmployee={(id) => setActiveEmployeeId(id)}
          onHireFromRole={(roleId) => openRoleGallery(roleId)}
          onClose={() => setShowQuickSwitcher(false)}
        />
      )}
      {showEmployeeEditor && activeEmployee && activeRole && (
        <EmployeeEditor
          employee={activeEmployee}
          role={activeRole}
          onSave={handleSaveEmployee}
          onDelete={async (id) => {
            setShowEmployeeEditor(false);
            await handleDeleteEmployee(id);
          }}
          onClose={() => setShowEmployeeEditor(false)}
        />
      )}
      <HelpDialog
        open={showHelp}
        onClose={() => setShowHelp(false)}
        onFeedback={() => {
          setShowHelp(false);
          setShowFeedback(true);
        }}
      />
      <FeedbackDialog open={showFeedback} onClose={() => setShowFeedback(false)} />
      <PermissionDialog request={pendingPermission} />
      {showHubPublish && settings && (
        <HubPublishLauncher
          roles={roles}
          llmConfig={settings.llm}
          loggedIn={!!account}
          onClose={() => setShowHubPublish(false)}
        />
      )}
      <HubInstallDialog
        roleUrl={hubInstallUrl}
        onClose={() => setHubInstallUrl(null)}
        onInstalled={({ scene, isNew }) => {
          setRoles((prev) => {
            const existing = prev.findIndex((r) => r.id === scene.id);
            if (existing >= 0) {
              const next = prev.slice();
              next[existing] = scene;
              return next;
            }
            return isNew ? [scene, ...prev] : prev;
          });
          track('hub_role_installed', { slug: scene.hub?.slug, isNew });
        }}
      />
      {showTeamCreator && (
        <TeamEditor team={null} onSave={handleSaveTeam} onClose={() => setShowTeamCreator(false)} />
      )}
      {editingTeam && (
        <TeamEditor team={editingTeam} onSave={handleSaveTeam} onClose={() => setEditingTeam(null)} />
      )}
      {managingTeam && (
        <TeamMembersDialog
          team={managingTeam}
          employees={employeeList}
          roles={roles}
          onSave={(change) => handleSaveTeamMembers(managingTeam.id, change)}
          onClose={() => setManagingTeam(null)}
        />
      )}
      <Toaster />
    </div>
    </I18nProvider>
  );
}

function HelpDialog({ open, onClose, onFeedback }: { open: boolean; onClose: () => void; onFeedback: () => void }) {
  const t = useT();
  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const mod = isMac ? '⌘' : 'Ctrl';
  const rows: Array<{ keys: string; desc: string }> = [
    { keys: `${mod}K`, desc: 'Quick switch (search)' },
    { keys: `${mod}1 - ${mod}9`, desc: 'Switch to Nth employee' },
    { keys: `${mod}N`, desc: 'New employee (Role Gallery)' },
    { keys: `${mod}D`, desc: 'Duplicate current employee' },
    { keys: `${mod}Shift+E`, desc: 'Export chat as Markdown' },
    { keys: `${mod},`, desc: '打开设置' },
    { keys: `${mod}/`, desc: 'Show this help' },
    { keys: 'Esc', desc: 'Close topmost dialog' },
    { keys: '回车', desc: 'Send message' },
    { keys: 'Shift+回车', desc: 'New line in input' },
  ];
  return (
    <AnimatedModal open={open} onClose={onClose} maxWidth={440}>
      <div className="rounded-[20px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] overflow-hidden">
        <div className="px-6 pt-5 pb-4 border-b border-[color:var(--color-line)]">
          <h2 className="text-[16px] font-semibold text-[color:var(--color-ink-900)]">
            {t('help.title')}
          </h2>
          <p className="mt-0.5 text-[11px] text-[color:var(--color-ink-300)]">
            按 {mod}/ 随时打开这个面板
          </p>
        </div>
        <div className="max-h-[60vh] overflow-y-auto px-6 py-4">
          <div className="flex flex-col gap-2.5">
            {rows.map((r) => (
              <div key={r.keys} className="flex items-center justify-between gap-4">
                <span className="text-[12px] text-[color:var(--color-ink-700)]">{r.desc}</span>
                <kbd className="shrink-0 font-mono text-[11px] px-2 py-0.5 rounded bg-[color:var(--color-canvas)] border border-[color:var(--color-line)] text-[color:var(--color-ink-700)]">
                  {r.keys}
                </kbd>
              </div>
            ))}
          </div>
        </div>
        <div className="flex gap-3 px-6 py-4 border-t border-[color:var(--color-line)] bg-[color:var(--color-canvas)]">
          <button
            type="button"
            onClick={onFeedback}
            className="duck-btn-primary flex-1 h-10 text-[13px]"
          >
            {t('help.feedbackBtn')}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="duck-btn-ghost flex-1 h-10 text-[13px]"
          >
            关闭
          </button>
        </div>
      </div>
    </AnimatedModal>
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="flex items-center justify-center h-full">
      <div className="text-center max-w-[340px] animate-fade-up">
        <img
          src="/duck-logo.png"
          alt="达客"
          className="w-20 h-20 rounded-full mx-auto mb-4"
          draggable={false}
        />
        <div className="text-[16px] font-semibold text-[color:var(--color-ink-900)] mb-1">
          还没有员工
        </div>
        <div className="text-[13px] text-[color:var(--color-ink-300)] mb-5 leading-[1.7]">
          从角色库挑一个角色招进来，每个员工都是独立的 AI 同事
        </div>
        <button type="button" onClick={onCreate} className="duck-btn-primary h-10 text-[13px] mx-auto">
          <Sparkles size={13} />
          去角色库招聘
        </button>
      </div>
    </div>
  );
}

function UpdateBanner({
  info,
  onDismiss,
  onUpgrade,
}: {
  info: import('./engine/updater').UpdateInfo;
  onDismiss: () => void;
  onUpgrade: () => void;
}) {
  return (
    <div
      className="fixed bottom-12 right-6 z-40 w-[340px] rounded-[14px] bg-[color:var(--color-surface)] shadow-[var(--shadow-pop)] border border-[color:var(--color-line)] p-4 animate-fade-up"
    >
      <div className="flex items-start gap-3">
        <div className="shrink-0 w-8 h-8 rounded-full bg-[color:var(--color-duck-50)] flex items-center justify-center">
          <Sparkles size={14} className="text-[color:var(--color-duck-700)]" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-semibold text-[color:var(--color-ink-900)]">
            有新版本 {info.version}
          </div>
          <div className="text-[11px] text-[color:var(--color-ink-300)] mt-0.5">
            当前 {info.currentVersion}
          </div>
          {info.notes && (
            <div className="mt-2 text-[11px] text-[color:var(--color-ink-500)] leading-[1.55] line-clamp-3">
              {info.notes}
            </div>
          )}
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={onUpgrade}
              className="h-7 px-3 rounded-[8px] text-[11px] font-medium text-[color:var(--color-on-brand)] bg-[color:var(--color-duck-500)] hover:bg-[color:var(--color-duck-600)] transition-colors"
            >
              去查看
            </button>
            <button
              type="button"
              onClick={onDismiss}
              className="h-7 px-2 rounded-[8px] text-[11px] text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)] transition-colors"
            >
              稍后
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Topbar buttons — 独立组件让 useT() 在 I18nProvider 里生效 */
function TopBarButtons({ theme, onMarket, onTheme, onFeedback, onSettings }: {
  theme?: string;
  onMarket: () => void;
  onTheme: () => void;
  onFeedback: () => void;
  onSettings: () => void;
}) {
  const t = useT();
  return (
    // 顶栏分组：达巴扎是内容入口（带文字），主题/反馈/设置是工具（纯图标），
    // 中间一条细分隔线把两组分开 —— 之前四个同权重的图标+文字按钮平铺，是"脚手架感"的主要来源
    <div className="flex items-center gap-0.5">
      <button type="button" onClick={onMarket} className="duck-btn-ghost h-8 px-3 text-[13px]">
        <Store size={14} />
        {t('topbar.market')}
      </button>

      <span className="mx-1.5 w-px h-4 bg-[color:var(--color-line)]" aria-hidden="true" />

      <button
        type="button"
        onClick={onTheme}
        className="group flex items-center justify-center w-8 h-8 rounded-[8px] text-[color:var(--color-ink-500)] hover:text-[color:var(--color-ink-900)] hover:bg-[color:var(--color-line-soft)]"
        title={theme === 'dark' ? t('topbar.themeLightTitle') : t('topbar.themeDarkTitle')}
        aria-label="Toggle theme"
      >
        {theme === 'dark' ? (
          <Sun size={15} className="transition-transform duration-300 group-hover:rotate-45" />
        ) : (
          <Moon size={15} className="transition-transform duration-300 group-hover:-rotate-12" />
        )}
      </button>
      <button
        type="button"
        onClick={onFeedback}
        className="flex items-center justify-center w-8 h-8 rounded-[8px] text-[color:var(--color-ink-500)] hover:text-[color:var(--color-ink-900)] hover:bg-[color:var(--color-line-soft)]"
        title={t('topbar.feedback')}
        aria-label={t('topbar.feedback')}
      >
        <MessageCircle size={15} />
      </button>
      <button
        type="button"
        onClick={onSettings}
        className="flex items-center justify-center w-8 h-8 rounded-[8px] text-[color:var(--color-ink-500)] hover:text-[color:var(--color-ink-900)] hover:bg-[color:var(--color-line-soft)]"
        title={t('topbar.settings')}
        aria-label={t('topbar.settings')}
      >
        <SettingsIcon size={15} />
      </button>
    </div>
  );
}


function StatusBarText({ employees, roles }: { employees: number; roles: number }) {
  const t = useT();
  return <>{t('sidebar.employeeCount', employees, roles)}</>;
}

function FooterVersion() {
  const t = useT();
  const [v, setV] = useState(typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0');
  useEffect(() => {
    (async () => {
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        const ver = await getVersion();
        if (ver) setV(ver);
      } catch { /* non-tauri env, keep fallback */ }
    })();
  }, []);
  return <>{t('footer.version', v)}</>;
}

function BrandName() {
  const t = useT();
  // t('common.save') returns 'Save' in English, '保存' in Chinese — use as locale probe
  const isEn = t('common.save') === 'Save';
  return <span className="font-semibold text-[16px] tracking-wide text-[color:var(--color-ink-900)]">{isEn ? 'Duck' : '达客'}</span>;
}
