/**
 * 本地存储层 — 双后端 dispatcher
 *
 * 浏览器 (vite dev / web) → localStorage，前缀 `duck:`
 * Tauri webview      → $APPDATA/.duck/*.json via plugin-fs
 *
 * 首次进 Tauri 时检测到 fs 空但 localStorage 有数据，自动整批迁过去。
 * 老 localStorage 数据保留不删，当保险。
 *
 * 逻辑目录结构：
 *   .duck/scenes/       角色模板（Scene/Role）
 *   .duck/employees/    员工实例
 *   .duck/memory/       员工记忆（按 employeeId）
 *   .duck/history/      员工聊天历史（按 employeeId）
 *   .duck/settings.json 全局设置
 */

import type { Scene, Employee, Message, DuckSettings, Team } from './types';

const DUCK_PREFIX = 'duck:';
const MIGRATION_FLAG = 'duck:__migrated_to_fs__';

const isTauri =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

type Backend = {
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, content: string): Promise<void>;
  /** 写二进制（如 pet atlas PNG/WebP）。localStorage 后端走 base64 包装。 */
  writeBinaryFile(path: string, data: Uint8Array): Promise<void>;
  listFiles(dir: string): Promise<string[]>;
  /** 列出 dir 的子目录名。用于扫描 .duck/pets/<id>/ 这种按 id 分子目录的资源。 */
  listSubdirs(dir: string): Promise<string[]>;
  removeFile(path: string): Promise<void>;
};

// ========== localStorage backend ==========

const localBackend: Backend = {
  async readFile(path) {
    return localStorage.getItem(`${DUCK_PREFIX}${path}`);
  },
  async writeFile(path, content) {
    localStorage.setItem(`${DUCK_PREFIX}${path}`, content);
  },
  async writeBinaryFile(path, data) {
    // dev / 浏览器模式下，pet atlas 加载链路本来就走不通（没 asset://），
    // 这里只做兜底保存，不指望读回来。
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < data.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, data.subarray(i, i + CHUNK) as unknown as number[]);
    }
    localStorage.setItem(`${DUCK_PREFIX}${path}`, btoa(bin));
  },
  async listFiles(dir) {
    const prefix = `${DUCK_PREFIX}${dir}/`;
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix))
      .map((k) => k.slice(prefix.length));
  },
  async listSubdirs(dir) {
    const prefix = `${DUCK_PREFIX}${dir}/`;
    const seen = new Set<string>();
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith(prefix)) continue;
      const rel = k.slice(prefix.length);
      const slash = rel.indexOf('/');
      if (slash > 0) seen.add(rel.slice(0, slash));
    }
    return Array.from(seen);
  },
  async removeFile(path) {
    localStorage.removeItem(`${DUCK_PREFIX}${path}`);
  },
};

// ========== Tauri backend (lazy) ==========

let tauriBackendCache: Backend | null = null;
async function getTauriBackend(): Promise<Backend> {
  if (!tauriBackendCache) {
    tauriBackendCache = (await import('./storage-tauri')) as unknown as Backend;
  }
  return tauriBackendCache;
}

// ========== Dispatcher + migration ==========

let migrationPromise: Promise<void> | null = null;

async function migrateLocalStorageToFs(tauri: Backend): Promise<void> {
  if (typeof localStorage === 'undefined') return;
  if (localStorage.getItem(MIGRATION_FLAG)) return;

  const duckKeys = Object.keys(localStorage).filter(
    (k) => k.startsWith(DUCK_PREFIX) && k !== MIGRATION_FLAG,
  );
  if (duckKeys.length === 0) {
    localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
    return;
  }

  // Only migrate if fs side is genuinely empty — use settings.json as the canary
  const existingSettings = await tauri.readFile('.duck/settings.json');
  if (existingSettings) {
    localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
    return;
  }

  let migrated = 0;
  for (const key of duckKeys) {
    const path = key.slice(DUCK_PREFIX.length);
    const content = localStorage.getItem(key);
    if (content == null) continue;
    try {
      await tauri.writeFile(path, content);
      migrated += 1;
    } catch (err) {
      console.warn('[duck] migration failed for', path, err);
    }
  }
  localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
  console.log(`[duck] migrated ${migrated} localStorage entries to Tauri fs`);
}

async function getBackend(): Promise<Backend> {
  if (!isTauri) return localBackend;
  const tauri = await getTauriBackend();
  if (!migrationPromise) {
    migrationPromise = migrateLocalStorageToFs(tauri).catch((err) => {
      console.warn('[duck] migration error', err);
    });
  }
  await migrationPromise;
  return tauri;
}

async function readFile(path: string): Promise<string | null> {
  return (await getBackend()).readFile(path);
}

async function writeFile(path: string, content: string): Promise<void> {
  return (await getBackend()).writeFile(path, content);
}

async function listFiles(dir: string): Promise<string[]> {
  return (await getBackend()).listFiles(dir);
}

async function listSubdirs(dir: string): Promise<string[]> {
  return (await getBackend()).listSubdirs(dir);
}

async function writeBinaryFile(path: string, data: Uint8Array): Promise<void> {
  return (await getBackend()).writeBinaryFile(path, data);
}

async function removeFile(path: string): Promise<void> {
  return (await getBackend()).removeFile(path);
}

/**
 * 低层 fs primitives 的公共导出，供 memory 模块等子系统绕开 CRUD helpers
 * 直接读写文件。路径约定跟内部一样（以 `.duck/` 或 `duck/` 开头，
 * leading dot 会被 Tauri 后端 resolve() 自动剥掉）。
 */
export const storageBackend = {
  readFile: (path: string) => readFile(path),
  writeFile: (path: string, content: string) => writeFile(path, content),
  writeBinaryFile: (path: string, data: Uint8Array) => writeBinaryFile(path, data),
  listFiles: (dir: string) => listFiles(dir),
  listSubdirs: (dir: string) => listSubdirs(dir),
  removeFile: (path: string) => removeFile(path),
};

// ========== 角色（Role/Scene）CRUD ==========

/**
 * 默认 Scene 兜底值。用于 loadScenes 的 `{ ...DEFAULT_SCENE, ...parsed }` 模式，
 * 遵守达客发版铁律 #8（所有 loadXxx 函数读 JSON 时用 defaults 兜底）。
 *
 * 任何老版本客户端读到带新字段（如 Hub 的扩展字段）的 Scene，
 * 未知字段通过 spread 原样保留；反过来新客户端读到缺字段的老 Scene，
 * 用 DEFAULT_SCENE 的值兜底，不会 crash。
 */
export const DEFAULT_SCENE: Scene = {
  id: '',
  name: '',
  icon: '💼',
  description: '',
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
  prompt: { system: '', fewShot: [] },
  output: { format: 'markdown', exportFormats: ['clipboard'] },
  memory: {},
  model: 'auto',
};

/**
 * v0.3.0：Skill 兜底默认值。新加的 4 个字段（whenToUse / disableModelInvocation /
 * userInvocable / sideEffects）老 JSON 没有，hydrate 时用此默认值兜。
 *
 * 默认策略（保守）：
 *   - whenToUse 留空（模型不会自调；用户仍可 /<slug> 显式调）
 *   - disableModelInvocation = false（允许模型调，前提是 whenToUse 非空）
 *   - userInvocable = true（SlashMenu 仍显示）
 *   - sideEffects = 'low'（默认走 confirm 卡片，安全优先）
 *
 * 老 v0.2.x 角色升级 v0.3.0 → skill 没 whenToUse → 模型不自调 → 行为 100% 等同 v0.2.x。
 * 这是铁律 #8 "{...DEFAULTS, ...parsed}" 的关键防线，确保零回归。
 */
import type { Skill } from './types';
export const DEFAULT_SKILL: Omit<Skill, 'id' | 'name' | 'slug' | 'description' | 'promptTemplate' | 'createdAt' | 'updatedAt'> = {
  parameters: [],
  whenToUse: undefined,
  disableModelInvocation: false,
  userInvocable: true,
  sideEffects: 'low',
};

/**
 * 合并 parsed Skill 与 DEFAULT_SKILL，补齐 v0.3.0 新增字段。
 * parameters 数组深合并不影响其内容（每个 SkillParameter 自身没 v0.3 新字段）。
 */
export function mergeSkill(parsed: Partial<Skill>): Skill {
  return {
    // 必填字段保留（不应缺，缺了说明 JSON 损坏）
    id: parsed.id || '',
    name: parsed.name || '',
    slug: parsed.slug || '',
    description: parsed.description || '',
    promptTemplate: parsed.promptTemplate || '',
    createdAt: parsed.createdAt || '1970-01-01T00:00:00.000Z',
    updatedAt: parsed.updatedAt || '1970-01-01T00:00:00.000Z',
    // 可选字段 + v0.3 新字段全部走默认兜底
    parameters: parsed.parameters ?? DEFAULT_SKILL.parameters,
    allowedTools: parsed.allowedTools,
    outputFormat: parsed.outputFormat,
    whenToUse: parsed.whenToUse ?? DEFAULT_SKILL.whenToUse,
    disableModelInvocation: parsed.disableModelInvocation ?? DEFAULT_SKILL.disableModelInvocation,
    userInvocable: parsed.userInvocable ?? DEFAULT_SKILL.userInvocable,
    sideEffects: parsed.sideEffects ?? DEFAULT_SKILL.sideEffects,
  };
}

/**
 * 合并 parsed Scene 与 DEFAULT_SCENE，保证所有必填字段都有值，
 * 且嵌套字段（prompt/output/memory/skills）深合并而非浅覆盖。
 * 未知字段（如未来 Hub 扩展字段）通过 spread 原样保留（passthrough）。
 *
 * v0.3.0：skills 数组里每个 Skill 通过 mergeSkill 兜底，确保老角色升级零回归。
 */
export function mergeScene(parsed: Partial<Scene>): Scene {
  return {
    ...DEFAULT_SCENE,
    ...parsed,
    prompt: { ...DEFAULT_SCENE.prompt, ...(parsed.prompt ?? {}) },
    output: { ...DEFAULT_SCENE.output, ...(parsed.output ?? {}) },
    memory: { ...DEFAULT_SCENE.memory, ...(parsed.memory ?? {}) },
    skills: parsed.skills ? parsed.skills.map((s) => mergeSkill(s)) : undefined,
  };
}

export async function loadScenes(): Promise<Scene[]> {
  const dir = '.duck/scenes';
  const files = await listFiles(dir);
  const scenes: Scene[] = [];
  for (const file of files) {
    const content = await readFile(`${dir}/${file}`);
    if (!content) continue;
    try {
      const parsed = JSON.parse(content) as Partial<Scene>;
      scenes.push(mergeScene(parsed));
    } catch { /* skip malformed json */ }
  }
  return scenes.sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : 1));
}

export async function saveScene(scene: Scene): Promise<void> {
  scene.updatedAt = new Date().toISOString();
  await writeFile(`.duck/scenes/${scene.id}.json`, JSON.stringify(scene, null, 2));
}

export async function deleteScene(id: string): Promise<void> {
  await removeFile(`.duck/scenes/${id}.json`);
}

// ========== 员工（Employee）CRUD ==========

export async function loadEmployees(): Promise<Employee[]> {
  const dir = '.duck/employees';
  const files = await listFiles(dir);
  const list: Employee[] = [];
  for (const file of files) {
    const content = await readFile(`${dir}/${file}`);
    if (content) {
      try { list.push(JSON.parse(content)); } catch { /* skip */ }
    }
  }
  return list.sort((a, b) => (a.createdAt > b.createdAt ? 1 : -1));
}

export async function saveEmployee(emp: Employee): Promise<void> {
  emp.updatedAt = new Date().toISOString();
  await writeFile(`.duck/employees/${emp.id}.json`, JSON.stringify(emp, null, 2));
}

export async function deleteEmployee(id: string): Promise<void> {
  await removeFile(`.duck/employees/${id}.json`);
  await removeFile(`.duck/memory/${id}.json`);
  await removeFile(`.duck/history/${id}.json`);
  await removeFile(`.duck/todos/${id}.json`);
  await removeFile(`.duck/conversations/${id}.json`);
  await removeFile(`.duck/skill-preferences/${id}.json`);
  // 删该员工所有非默认会话的 history/todo（文件名前缀 {id}__）
  for (const dir of ['.duck/history', '.duck/todos']) {
    try {
      const files = await listFiles(dir);
      for (const f of files) {
        if (f.startsWith(`${id}__`)) await removeFile(`${dir}/${f}`);
      }
    } catch { /* 目录不存在等，忽略 */ }
  }
}

// ========== 临时 runtime 落盘清理 ==========
// spawn_subagent / 收尾审查 critic / workflow spawnAgent 都会造临时 Employee 跑
// DuckRuntime，持久化路径与真实员工同一套 → history/todos/memory/memdir 会堆
// 孤儿文件（v0.4 起已知 leak）。临时 id 统一走前缀约定，跑完即清 + 启动兜底扫。

export const EPHEMERAL_ID_PREFIXES = ['ephemeral-', 'critic-', 'wf-ephemeral-'] as const;

export function isEphemeralEmployeeId(id: string): boolean {
  return EPHEMERAL_ID_PREFIXES.some((p) => id.startsWith(p));
}

/** ephemeral id 可能落文件的目录（employees 不在内：临时员工从不 saveEmployee） */
const EPHEMERAL_FILE_DIRS = [
  '.duck/history',
  '.duck/todos',
  '.duck/memory',
  '.duck/conversations',
  '.duck/goals',
  '.duck/skill-preferences',
];

async function removeMemdirTree(employeeId: string): Promise<void> {
  const dir = `.duck/memdir/${employeeId}`;
  const files = await listFiles(dir);
  for (const f of files) await removeFile(`${dir}/${f}`);
  await removeFile(dir); // 空目录后 remove 直接删掉
}

/** 跑完即清：删掉一个临时 runtime 的全部落盘。非 ephemeral 前缀直接拒绝，防误删真实员工。 */
export async function cleanupEphemeralEmployeeData(id: string): Promise<void> {
  if (!isEphemeralEmployeeId(id)) return;
  for (const dir of EPHEMERAL_FILE_DIRS) {
    try {
      const files = await listFiles(dir);
      // 前缀匹配同时覆盖 {id}.json 与 {id}__{convId}.json
      for (const f of files) {
        if (f.startsWith(id)) await removeFile(`${dir}/${f}`);
      }
    } catch { /* 目录不存在等，忽略 */ }
  }
  try { await removeMemdirTree(id); } catch { /* ignore */ }
}

/** 启动兜底扫：清 crash 残留 + 老版本堆积的全部临时数据。返回删掉的文件/目录数。 */
export async function sweepEphemeralData(): Promise<number> {
  let removed = 0;
  for (const dir of EPHEMERAL_FILE_DIRS) {
    try {
      const files = await listFiles(dir);
      for (const f of files) {
        if (EPHEMERAL_ID_PREFIXES.some((p) => f.startsWith(p))) {
          await removeFile(`${dir}/${f}`);
          removed++;
        }
      }
    } catch { /* ignore */ }
  }
  try {
    const subs = await listSubdirs('.duck/memdir');
    for (const s of subs) {
      if (EPHEMERAL_ID_PREFIXES.some((p) => s.startsWith(p))) {
        await removeMemdirTree(s);
        removed++;
      }
    }
  } catch { /* ignore */ }
  return removed;
}

// ========== 会话级存储 key ==========
// default 会话映射到旧的 {employeeId}（零迁移：老用户现有 history/todo 天然是默认会话），
// 其余会话用 {employeeId}__{convId}（同目录、文件名前缀，无需 mkdir）。
export const DEFAULT_CONVERSATION_ID = 'default';
export function convStorageKey(employeeId: string, conversationId?: string): string {
  return !conversationId || conversationId === DEFAULT_CONVERSATION_ID
    ? employeeId
    : `${employeeId}__${conversationId}`;
}

// ========== Todos（按 employeeId + conversationId） ==========

export async function loadTodoFile(employeeId: string, conversationId?: string): Promise<string | null> {
  return readFile(`.duck/todos/${convStorageKey(employeeId, conversationId)}.json`);
}

export async function saveTodoFile(employeeId: string, content: string, conversationId?: string): Promise<void> {
  await writeFile(`.duck/todos/${convStorageKey(employeeId, conversationId)}.json`, content);
}

// ========== Goal（/goal 持续目标，按 employeeId + conversationId） ==========

export async function loadGoalFile(employeeId: string, conversationId?: string): Promise<string | null> {
  return readFile(`.duck/goals/${convStorageKey(employeeId, conversationId)}.json`);
}

export async function saveGoalFile(employeeId: string, content: string, conversationId?: string): Promise<void> {
  await writeFile(`.duck/goals/${convStorageKey(employeeId, conversationId)}.json`, content);
}

export async function deleteGoalFile(employeeId: string, conversationId?: string): Promise<void> {
  await writeFile(`.duck/goals/${convStorageKey(employeeId, conversationId)}.json`, '');
}

// ========== Conversations（员工下的会话列表，按 employeeId） ==========

export async function loadConversations(employeeId: string): Promise<import('./types').Conversation[]> {
  const content = await readFile(`.duck/conversations/${employeeId}.json`);
  if (content) {
    try { return JSON.parse(content); } catch { /* */ }
  }
  return [];
}

export async function saveConversations(
  employeeId: string,
  conversations: import('./types').Conversation[],
): Promise<void> {
  await writeFile(`.duck/conversations/${employeeId}.json`, JSON.stringify(conversations, null, 2));
}

// ========== Teams ==========

export async function loadTeams(): Promise<Team[]> {
  const dir = '.duck/teams';
  const files = await listFiles(dir);
  const list: Team[] = [];
  for (const file of files) {
    const content = await readFile(`${dir}/${file}`);
    if (content) {
      try { list.push(JSON.parse(content)); } catch { /* skip */ }
    }
  }
  return list.sort((a, b) => {
    const ai = a.sortIndex ?? Number.MAX_SAFE_INTEGER;
    const bi = b.sortIndex ?? Number.MAX_SAFE_INTEGER;
    if (ai !== bi) return ai - bi;
    return a.createdAt > b.createdAt ? 1 : -1;
  });
}

export async function saveTeam(team: Team): Promise<void> {
  team.updatedAt = new Date().toISOString();
  await writeFile(`.duck/teams/${team.id}.json`, JSON.stringify(team, null, 2));
}

export async function deleteTeam(id: string): Promise<void> {
  await removeFile(`.duck/teams/${id}.json`);
}

// ========== Memory（按 employeeId） ==========

export async function loadMemory(employeeId: string): Promise<Record<string, string>> {
  const content = await readFile(`.duck/memory/${employeeId}.json`);
  if (content) {
    try { return JSON.parse(content); } catch { /* */ }
  }
  return {};
}

export async function saveMemory(employeeId: string, memory: Record<string, string>): Promise<void> {
  await writeFile(`.duck/memory/${employeeId}.json`, JSON.stringify(memory, null, 2));
}

// ========== History（按 employeeId） ==========

// v0.3.0：skill 偏好持久化（渐进解锁 confirm ↔ silent）
// 业务逻辑在 src/engine/skill-preferences.ts，这里只做 IO。
export async function loadSkillPreferencesRaw(employeeId: string): Promise<string | null> {
  return await readFile(`.duck/skill-preferences/${employeeId}.json`);
}

export async function saveSkillPreferencesRaw(employeeId: string, content: string): Promise<void> {
  await writeFile(`.duck/skill-preferences/${employeeId}.json`, content);
}

export async function loadHistory(employeeId: string, conversationId?: string): Promise<Message[]> {
  const content = await readFile(`.duck/history/${convStorageKey(employeeId, conversationId)}.json`);
  if (content) {
    try { return JSON.parse(content); } catch { /* */ }
  }
  return [];
}

export async function saveHistory(employeeId: string, messages: Message[], conversationId?: string): Promise<void> {
  const trimmed = messages.slice(-100);
  await writeFile(`.duck/history/${convStorageKey(employeeId, conversationId)}.json`, JSON.stringify(trimmed, null, 2));
}

/** 删除单个会话的 history + todo（default 会话不单独删，随员工删）。 */
export async function deleteConversationData(employeeId: string, conversationId: string): Promise<void> {
  if (conversationId === DEFAULT_CONVERSATION_ID) return;
  const key = convStorageKey(employeeId, conversationId);
  await removeFile(`.duck/history/${key}.json`);
  await removeFile(`.duck/todos/${key}.json`);
}

// ========== Settings ==========

const DEFAULT_SETTINGS: DuckSettings = {
  llm: {
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
  },
  globalMemory: {},
  theme: 'light',
  locale: 'zh-CN',
  onboardingDone: false,
  // v0.3.1：默认权限模式从 suggest 升 auto-edit，对齐 [[feedback_duck_persona_philosophy]]。
  // 老用户若曾显式设过 suggest，spread merge 保留其显式值不被覆盖。
  permissionMode: 'auto-edit',
  // v0.8：默认 team 编排模式（用户主导），实验区需手动开启
  orchestrationMode: 'team',
  // Bug A：turn 正常结束时把 in_progress todo 收尾成 completed（默认开）
  autoCompleteTodosOnFinish: true,
  // v0.4 E：MCP server 列表默认空，user 在 Settings 手动加（v0.4 minimal 暂无 UI）
  mcpServers: [],
};

export async function loadSettings(): Promise<DuckSettings> {
  const content = await readFile('.duck/settings.json');
  if (content) {
    try { return { ...DEFAULT_SETTINGS, ...JSON.parse(content) }; } catch { /* */ }
  }
  return { ...DEFAULT_SETTINGS };
}

export async function saveSettings(settings: DuckSettings): Promise<void> {
  await writeFile('.duck/settings.json', JSON.stringify(settings, null, 2));
}
