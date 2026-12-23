/** Duck 核心类型定义 */

/**
 * 角色（Role）— 有人格的 AI 模板
 * 用户不直接跟角色聊天，而是从角色克隆出「员工」（Employee）来用
 * 类型名保留 `Scene` 以兼容旧代码，新代码请用 `Role` 别名
 */
export interface Scene {
  id: string;
  name: string;
  icon: string;          // emoji 或 lucide 图标名
  description: string;
  createdAt: string;
  updatedAt: string;

  /** 角色的静态自我介绍（无网络/无 key 时 fallback 用） */
  intro?: string;

  /** system prompt — 用户不可见 */
  prompt: {
    system: string;
    fewShot: Array<{ input: string; output: string }>;
  };

  /** 结构化问题列表（chat 模式下可选作为快捷提问，不再作为强制表单） */
  form?: {
    fields: FormField[];
  };

  /** 输出偏好 */
  output: {
    format: 'markdown' | 'text';
    template?: string;
    exportFormats: Array<'clipboard' | 'word' | 'pdf'>;
  };

  /** 角色自带的默认记忆（员工会继承并在此之上叠加） */
  memory: Record<string, string>;

  /** 模型偏好 */
  model: string; // 'auto' | 具体模型 ID

  /** 启用的工具列表（undefined 时用 DEFAULT_ENABLED_TOOLS）*/
  tools?: string[];

  /** 角色可以调用的技能清单（对齐 Claude Code 的 skill 系统）*/
  skills?: Skill[];

  /**
   * 用户是否手动改过这个角色。
   * - 内置角色的力 force-upsert 会跳过 userEdited 为 true 的，避免覆盖用户的修改
   * - 重置功能会清掉这个标记
   */
  userEdited?: boolean;

  /**
   * 达巴扎（DaBazaar）元数据。
   * 仅当角色通过 Hub 安装或准备发布到 Hub 时出现。本地自创的角色此字段为空。
   * 严格遵循达客发版铁律 #2（只加可选字段）：
   *   - 运行时加载时此字段可选，缺失不报错
   *   - 仅在发布到 Hub 的路径上校验为必填（独立 Ajv schema）
   * 详见 ~/dabazaar/docs/14-duck-integration.md 的 B 节。
   */
  hub?: HubMeta;

  /**
   * 该角色绑定的默认桌宠 pet id（v0.2.0 桌宠功能）。
   * 切换到此角色对应员工时，若用户没显式 override 桌宠形象，自动用此 id。
   * 未设则 fallback 到全局默认 pet（yellow-duckling）。
   * 严格遵循达客发版铁律 #2（只加可选字段）。
   */
  defaultPetId?: string;
}

/**
 * HubMeta —— 达巴扎角色市场的元数据
 * Schema source of truth: ~/dabazaar/schema/hub-meta.schema.json
 */
export interface HubMeta {
  /** 服务端分配的 UUID（不等同于 Scene.id） */
  id: string;
  /** URL 友好 slug，如 "yellow-duck-coder" */
  slug: string;
  /** semver，作者自己递增 */
  version: string;
  /** 定位句（20-50 字，具体场景 + 具体问题，禁纯形容词堆砌） */
  tagline: string;
  /** 分类 */
  category: HubCategory;
  /** 标签，1-5 个 */
  tags: string[];
  /** 3 条能力气泡（动词开头，15-40 字/条） */
  capabilities: [string, string, string];
  /** 作者信息 */
  author: HubAuthor;
  /** 本客户端装上这个角色的时间，ISO 8601 */
  installedAt: string;

  // ---- 以下字段 optional，发布路径按需校验 ----

  /** 详细描述（50-500 字，可选） */
  description?: string;
  /** 作者对这个角色的小记（建立情感连接用） */
  authorNote?: string;
  /** 首次发布时间 */
  publishedAt?: string;
  /** 最近一次 Hub 更新时间 */
  updatedAt?: string;
  /** 作者私钥对 contentHash 的 base64 签名（发布时生成） */
  signature?: string;
  /** Scene 整体（不含 hub.signature 自身）的 SHA-256 hex */
  contentHash?: string;
  /** 对话样片（v1.5 启用，最多 3 段） */
  samples?: HubSample[];
  /** 角色自带知识库附件 meta（实际文件走 assets） */
  knowledgeAttachments?: HubAttachment[];
  /** lucide icon 名，覆盖 Scene.icon（如角色作者希望统一风格） */
  iconName?: string;
}

/** Hub 分类枚举（v1 固定 8 个，对应 ~/dabazaar/docs/02-card-design.md） */
export type HubCategory =
  | 'coding'
  | 'writing'
  | 'legal'
  | 'life'
  | 'emotion'
  | 'study'
  | 'workflow'
  | 'other';

export interface HubAuthor {
  /** 公开昵称，2-20 字 */
  name: string;
  /** 作者邮箱（不公开展示，审核/通知用） */
  email?: string;
  /** 作者个人链接（小红书/推特/个人主页） */
  link?: string;
  /** 作者一句话介绍 */
  bio?: string;
}

export interface HubSample {
  title: string;
  turns: HubSampleTurn[];
}

export interface HubSampleTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface HubAttachment {
  filename: string;
  /** 字节数，≤ 500KB */
  size: number;
  /** 文件 SHA-256 */
  hash: string;
}

/**
 * 技能（Skill）— 一个命名的、可参数化的任务模板
 *
 * 灵感来自 Claude Code 的 skill 系统：
 * - 用户或 agent 通过 /skill-name 触发
 * - 套用 promptTemplate 填充参数（{{param}}）
 * - 临时约束 allowedTools（安全白名单模式）
 * - 提供 outputFormat hint 让 LLM 知道要怎么回
 */
export interface Skill {
  id: string;
  /** 给用户看的名字，例如 "PRD Review"、"周报整理" */
  name: string;
  /** 命令式触发 slug，例如 "prd-review"，用户输入 /prd-review 触发 */
  slug: string;
  /** 一句话描述（**给用户看**，SlashMenu / SkillRunDialog 渲染） */
  description: string;
  /**
   * v0.3.0：**给模型看**的触发场景说明 — 告诉模型"什么场景下该用这个 skill"。
   * 注入 system prompt 的 L1 skill 索引段，让模型自主判断何时调用 invoke_skill。
   *
   * 写法示范：
   *   "用户问'怎么用'/'有什么功能'/'教我用'等导览类问题时使用"
   *   "用户报 bug、说'不工作了'、'为什么…'等故障类时使用"
   *
   * 缺失时模型不知道何时该用此 skill（但仍可被用户 /<slug> 显式触发）。
   */
  whenToUse?: string;
  /**
   * prompt 模板，支持 {{param_name}} 占位符
   * 运行时用参数值替换，拼到用户消息前
   */
  promptTemplate: string;
  /** 参数列表（用户填的槽位） */
  parameters: SkillParameter[];
  /**
   * 这个 skill 允许调用的工具名单（白名单）
   * undefined = 沿用角色的 tools
   * [] = 不允许任何工具（纯聊天）
   */
  allowedTools?: string[];
  /** 输出格式 hint，会追加到 prompt 尾部 */
  outputFormat?: string;
  /**
   * v0.3.0：是否禁止模型自主调用此 skill。
   * - false / undefined（默认）：模型可在 L1 索引里看到 + 通过 invoke_skill 工具自调
   * - true：模型上下文里**不暴露**此 skill，仅允许用户 /<slug> 显式触发
   * 适用：高风险 / 用户必须 sign-off 的 skill（发邮件、扣费、写敏感文件等）
   */
  disableModelInvocation?: boolean;
  /**
   * v0.3.0：是否允许用户主动召唤（SlashMenu 显示）。
   * - true / undefined（默认）：SlashMenu 候选里出现 + 可 /<slug> 显式触发
   * - false：SlashMenu 不显示，仅模型可主动调（典型：内部辅助 skill 不需要用户感知）
   */
  userInvocable?: boolean;
  /**
   * v0.3.0：副作用等级，决定模型自调时的执行路径。
   * - 'none'：完全无副作用（纯文本生成 / 内部计算），可走 silent 直接执行
   * - 'low'（默认）：弱副作用（读文件 / 搜索），看用户偏好决定 silent / confirm
   * - 'high'：强副作用（写文件 / 发消息 / 调外部 API），**强制**走 confirm 卡片让用户确认
   */
  sideEffects?: 'none' | 'low' | 'high';
  createdAt: string;
  updatedAt: string;
}

export interface SkillParameter {
  /** 参数标识符，在 promptTemplate 里用 {{name}} 引用 */
  name: string;
  /** 给用户看的 label */
  label: string;
  /** 输入控件类型 */
  type: 'text' | 'textarea' | 'number' | 'select';
  required?: boolean;
  placeholder?: string;
  /** select 类型专用：选项列表 */
  options?: string[];
  /** 默认值 */
  defaultValue?: string;
}

/** Role 是 Scene 的语义别名 */
export type Role = Scene;

/**
 * 员工（Employee）— 角色的一个具体实例，相当于 Claude Code 的 session
 * 每个员工有独立的聊天历史和记忆
 */
export interface Employee {
  id: string;
  roleId: string;
  name: string;          // 用户起的名字，默认用 role.name
  avatar: string;        // emoji，默认用 role.icon
  /** 职级 1-5，新招的默认 1，用户根据"好不好用"调整 */
  level?: EmployeeLevel;
  /** 用户给员工的私人备注（也会注入到 system prompt 里让员工知道） */
  note?: string;
  /** 团队 ID，undefined 或 null 表示未分组 */
  teamId?: string | null;
  /** 排序索引，数值越小越靠前；默认按 createdAt 倒序 */
  sortIndex?: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * 会话（Conversation）— 员工下的二级独立对话
 *
 * 一个员工可以有多个对话，每个对话独立的聊天历史 + 待办（互不串味）。
 * memory / skill-preferences 仍是员工级（跨会话共享，员工的长期记忆不按对话重置）。
 *
 * 兼容：id === 'default' 的会话映射到旧的 `.duck/history/{employeeId}.json`，
 * 老用户现有对话零迁移地成为该员工的默认会话；新会话存 `{employeeId}__{convId}.json`。
 */
export interface Conversation {
  id: string;            // 'default' = 兼容旧数据的默认会话；其余为 uuid
  employeeId: string;
  title: string;         // 自动取首条用户消息前若干字，或"新对话"
  createdAt: number;
  updatedAt: number;
  /** 该会话产出的可预览产物数（docx/html/图片等），> 0 时列表显示产物角标 —— 回想锚点 */
  artifactCount?: number;
  /** 工位：本会话绑定的本地工作区文件夹（绝对路径）。undefined = 未绑定。
   *  员工的 run_command / 文件读写默认锚定它，工作台据此显示真实文件树。 */
  workspaceDir?: string;
}

/**
 * 团队（Team）— 员工的分组容器
 * 一个员工同时只能属于 0 或 1 个团队
 */
export interface Team {
  id: string;
  name: string;
  note?: string;
  /** 排序索引，数值越小越靠前 */
  sortIndex?: number;
  createdAt: string;
  updatedAt: string;
}

export type EmployeeLevel = 1 | 2 | 3 | 4 | 5;

export const LEVEL_LABELS: Record<EmployeeLevel, string> = {
  1: '实习鸭',
  2: '初级鸭',
  3: '老练鸭',
  4: '精英鸭',
  5: '鸭神',
};

/**
 * 用户账号 — 当前是本地 mock，未来对接角色市场后端时这个结构是真账号
 * 注意：localOnly 字段标记本地账号，未联网注册过；联网后会带 token
 */
export interface Account {
  id: string;
  name: string;
  email: string;
  /** SHA-256(salt + password)，本地 mock 用 */
  passwordHash: string;
  /** 头像 data URL 或单字 fallback */
  avatar: string;
  registeredAt: string;
  /** 是否本地 mock 账号；联网后改 false 并带 token */
  localOnly: boolean;
  /** JWT token for online accounts */
  token?: string;
}

export interface FormField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'radio';
  required?: boolean;
  placeholder?: string;
  options?: string[];
  defaultValue?: string;
}

/**
 * 附件 — 用户可以在消息里带图片或文档给模型看
 * - image: 原图压缩后的 base64 data URL，发给 vision model 的 image_url part
 * - document: 客户端已抽好的文本（PDF/Word/Excel/txt），塞进消息正文
 */
export interface Attachment {
  id: string;
  kind: 'image' | 'document';
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /**
   * image → `data:image/...;base64,...`
   * document → 抽出来的纯文本内容（UTF-8）
   */
  data: string;
  /** 仅 document 用：抽出的文本字数，用于 UI 显示 */
  charCount?: number;
}

/** 工具调用记录 —— 存进 Message.toolCalls 供 UI 展示 */
export interface ToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** 执行结果。pending 表示未开始；denied 表示用户拒绝授权 */
  status: 'pending' | 'running' | 'done' | 'denied' | 'error';
  result?: string;
  error?: string;
  /** v0.4 D：工具开始执行的时间戳（ms since epoch）。可选——老历史 record 没这个字段 */
  startedAt?: number;
  /** v0.4 D：工具执行耗时（ms），status 终态时填充。可选——老历史 record 没这个字段 */
  durationMs?: number;
}

/**
 * v0.8 工作台：单条 agent 活动（动作流可视化 + persona 归属）。
 * 主 agent 与所有子 agent / 委派的工具动作统一冒泡到可见 runtime 的 activity 流，
 * 让用户实时看到「谁、以什么身份、在做什么」——区别于 Kimi 匿名 swarm。
 * 纯新增结构，旧 UI 不读取也不报错（守发版铁律 #2）。
 */
export interface ActivityEntry {
  id: string;
  ts: number;
  /** 执行者：主 agent = 当前 employee.id；子 agent / 委派 = 对应 employee.id（含 ephemeral） */
  agentId: string;
  agentName: string;
  /** emoji 或 data URL，UI 画头像 */
  agentAvatar?: string;
  /** 父 agent id（委派 / 子 agent 时填），主 agent 为 undefined —— UI 据此缩进出活动树 */
  parentAgentId?: string;
  kind: 'tool' | 'spawn' | 'delegate' | 'message' | 'done' | 'error';
  toolName?: string;
  /** 人话一行摘要：如「读取 ~/a.pdf」「委派给 银行客户经理」 */
  summary: string;
  status?: 'running' | 'done' | 'error';
  durationMs?: number;
  /** 文件类工具带上路径，供预览面板派生 TouchedFile */
  path?: string;
  /**
   * v0.8 角色飞轮：spawn_subagent 带了 persona_name + persona_prompt 时附上，
   * 工作台据此显示「另存为角色」—— 把实验区临时生成的好用 worker 沉淀回角色库/达巴扎。
   */
  personaProposal?: { name: string; prompt: string };
  /**
   * v0.8：run_command 产出的可交付文件路径（脚本写 docx/xlsx/pdf 等）。
   * 文件类工具只覆盖 read/write/edit_file，agent 常用 run_command 跑脚本生成文档，
   * 这里best-effort 从命令+结果里扫出路径，让「文件」面板也能收录这类产物。
   */
  writtenPaths?: string[];
}

/**
 * v0.8 工作台：本会话被 agent 触碰的文件（文件 / 产物预览面板用）。
 * 由 ActivityEntry 中 read_file / write_file / edit_file 动作派生。
 */
export interface TouchedFile {
  path: string;
  op: 'read' | 'write' | 'edit';
  ts: number;
  agentId?: string;
  agentName?: string;
}

/**
 * v0.8 工作台：文本类可预览文件的一次历史版本快照（预览画布的「历史版本 + 对比」用）。
 * agent 每次 write/edit 一个文本类可渲染产物（html/md/svg/text）时在 runtime 内部态捕获一条，
 * 每文件封顶 20 条。图片/pdf/docx 不做快照。纯内部态、不持久化，UI 订阅 RuntimeUIState 消费。
 */
export interface FileVersionSnapshot {
  /** 捕获时刻（ms since epoch） */
  ts: number;
  /** 该版本的完整文本内容 */
  content: string;
  /** 产生这一版的动作 */
  op: 'write' | 'edit';
}

/** 对话消息 */
export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: number;
  /** 如果是表单提交，记录原始字段值 */
  formData?: Record<string, string>;
  /** 用户发送的附件（assistant/system 消息不会有） */
  attachments?: Attachment[];
  /** 这轮 assistant 回复期间产生的工具调用（含执行结果，供 UI 回放）*/
  toolCalls?: ToolCallRecord[];
  /** tool 角色的消息专用：对应的 tool_call_id */
  toolCallId?: string;
  /**
   * 给 LLM 看的 content 替代（视觉回退场景用）：
   * 当用户发图片但主模型不支持 vision 时，会先把图片转写成文字描述，
   * 把描述存在这里。后续 buildLLMMessages 优先用这个字段，避免每轮都
   * 把原图重新塞给主模型。
   * UI 渲染聊天气泡时仍然用 content + attachments。
   */
  contentForLLM?: string;
  /**
   * v0.5.1-D: 这条 assistant 消息背后这一轮 LLM 的 token 用量。
   * Anthropic 原生路径 (v0.5-β) 会含 cacheRead / cacheCreation；
   * OpenAI compat 路径仅 input/output（多数 provider 不报 cache stats）。
   * UI 用来显示 cache 命中数 / 节省 token 数。
   * 老消息无此字段（向后兼容）。
   */
  usage?: import('./llm').TokenUsage;
  /**
   * v0.5.1-G: 如果这条 assistant message 是某个 /wf-name workflow 的结果，
   * 保留完整 transcript 供 user 事后展开查看（不污染主 content）。
   * 仅 runSavedWorkflowDirect 产物有；普通对话 assistant message 无此字段。
   */
  workflowTranscript?: Array<{ ts: number; level: string; message: string }>;
}

/** LLM 配置 */
export interface LLMConfig {
  provider: string;      // 'kimi' | 'openai' | 'claude' | 'qwen' | 'ollama' | 'custom'
  baseUrl: string;
  apiKey: string;
  model: string;
  /**
   * v0.5-β: Claude provider 是否走 Anthropic 原生 Messages API（拿 prompt caching 5min TTL）。
   * 默认 false → 走 OpenAI compat /chat/completions endpoint（兼容好但无 cache）。
   * true → 走 /v1/messages 原生端点 + cache_control 标记（system + tools + 倒数第4 msg 加 breakpoint）。
   * 仅 provider='claude' 或 baseUrl 含 anthropic.com 时生效；其他 provider 此 flag 被忽略。
   */
  useClaudeNativeAPI?: boolean;
}

/** 权限授权状态 —— 按员工+工具维度 cache */
export type PermissionState = 'allow-once' | 'allow-always' | 'deny-once' | 'deny-always';

export interface PermissionGrant {
  /** 键：`${employeeId}:${toolName}` */
  key: string;
  state: PermissionState;
  grantedAt: string;
}

/**
 * 桌宠状态（v0.2.0 新增）—— 与 DuckSettings 平行的独立持久化文件，
 * 存 `<appdata>/duck/pet-state.json`。
 * 桌宠开关默认 OFF，用户在 Settings 或 Onboarding 主动启用。
 */
export interface PetState {
  /** 桌宠是否启用（默认 false）*/
  enabled: boolean;
  /** 显示尺寸系数：0.75 / 1.0 / 1.25 */
  sizeScale: 0.75 | 1.0 | 1.25;
  /** 屏幕坐标（绝对值，多屏环境下需重新校准）*/
  position: { x: number; y: number };
  /** 当前桌宠绑定的员工 id；null = 跟随主窗激活员工 */
  currentEmployeeId: string | null;
  /** 当前桌宠形象 pet id（对应 .duck/pets/<id>/ 或 public/pets/<id>/）*/
  currentPetId: string;
  /** 是否静音 hover tip / 切换提示 */
  muted: boolean;
  /**
   * 用户是否在 Settings/MiniPicker 里手动指定了桌宠形象。
   * - undefined / false：跟员工角色 — 当激活员工的 role.defaultPetId 有值时自动套用
   * - true：用户已 pin 形象 — 切员工不再自动改桌宠
   * 用户随便换一次形象就置 true；要"恢复跟员工"目前唯一办法是把它清掉（暂不暴露 UI）。
   */
  petPinnedByUser?: boolean;
}

/**
 * Pet 资产 manifest —— 与 OpenAI Codex pet 格式 100% 兼容。
 * Codex spec: https://github.com/openai/skills/blob/main/skills/.curated/hatch-pet/references/codex-pet-contract.md
 *
 * 核心 4 字段必填；`duck:` 前缀字段是达客私有扩展，Codex 加载时忽略。
 */
export interface PetManifest {
  id: string;
  displayName: string;
  description: string;
  /** 相对 manifest 文件的 spritesheet 路径 */
  spritesheetPath: string;

  // ---- 达客私有扩展（Codex 忽略未知字段，双向兼容）----
  'duck:author'?: string;
  'duck:hatchedFrom'?: 'auto-generated' | 'user-image' | 'user-description' | 'codex-import';
  'duck:roleId'?: string;
  'duck:license'?: string;
}

/**
 * v0.4 E：MCP server 配置 schema。
 * 一个 MCP server 对应：stdio transport (spawn 外部子进程 stdio JSON-RPC) 或
 * HTTP transport (POST JSON-RPC 到 URL，v0.4-P 加)。
 * server 的 tools / resources / prompts 自动加入 agent 工具/知识集。
 */
export interface McpServerConfig {
  /** 用户友好的服务器名（也是工具命名空间，如 'github' / 'fs-local'） */
  name: string;
  /**
   * stdio transport：启动命令（如 'npx' / 'python3' / 绝对路径）。
   * HTTP transport 时留空，url 字段非空。
   */
  command?: string;
  /** 命令参数（仅 stdio），如 ['-y', '@modelcontextprotocol/server-github'] */
  args?: string[];
  /** 注入子进程的环境变量（仅 stdio，敏感 token 走这里） */
  env?: Record<string, string>;
  /**
   * v0.4-P: HTTP transport URL（http:// 或 https:// 开头）。
   * 非空 → 走 HTTP transport；空 → 走 stdio。
   * stdio 和 url 不能同时填；都空报错。
   */
  url?: string;
  /**
   * v0.4-P: HTTP transport 自定义 headers（Authorization / X-API-Key 等）。
   * 仅 HTTP 模式生效。
   */
  headers?: Record<string, string>;
  /**
   * v0.5-α: SSE notifications endpoint URL（可选，仅 HTTP transport 有意义）。
   * 非空 → spawn 时额外起 long-lived SSE GET task 收 server→client notifications
   * (e.g. tool/resource list changed, sampling 请求, 长任务进度推送)。
   * 通常 sseUrl = url + "/sse" 或 server 独立配置的 endpoint。
   * 收到的 notification 进 server-side buffer (cap 200)，agent 调
   * `mcp_drain_notifications` 工具取走。
   */
  sseUrl?: string;
  /**
   * v0.5.1-M: MCP 2025-03 Streamable HTTP 单端点协议（对标 spec 2025-03 streamable-http transport）。
   * 仅 HTTP 模式生效。true 时 POST 携 Accept: application/json+text/event-stream；
   * 服务端按需返 JSON（一次响应）或 text/event-stream（流式：response + 中间 notifications）。
   * 与 sseUrl 兼容：streamable 解析 inline notifications；sseUrl 仍是独立长 GET subscription channel。
   * 新建 MCP server 时建议优先选 streamable（2025-03 spec 推荐），sseUrl 是 2024-11 legacy 兼容。
   */
  streamable?: boolean;
  /** 用户在 UI 暂时禁用此 server 不删配置；默认 enabled */
  enabled?: boolean;
}

/** 全局设置 */
export interface DuckSettings {
  llm: LLMConfig;
  /** 全局记忆（跨场景共享） */
  globalMemory: Record<string, string>;
  /** 外观 */
  theme: 'light' | 'dark';
  /** 语言 */
  locale: 'zh-CN' | 'en';
  /** 新手引导是否已完成 */
  onboardingDone?: boolean;
  /** 按员工+工具记住的"总是允许"/"总是拒绝" */
  permissions?: Record<string, PermissionState>;
  /**
   * v0.4-U: pattern-based permission rules（对标 CC permissions.allow/deny）。
   * 在 settings.permissions cache 之前 evaluate；first match wins。
   * - allow → 立即放行
   * - deny → 立即拒绝
   * - ask → fall through 现有 cache + dialog 流程
   * 守发版铁律 #2 — 可选字段。
   */
  permissionRules?: import('./permission-rules').PermissionRule[];
  /**
   * v0.2.0 权限模式（对齐 Codex CLI）—— 决定可用工具集 + dialog 是否弹。
   * v0.4 加 'plan' 第 4 档（对标 Claude Code EnterPlanMode）。
   * - suggest：DEFAULT_ENABLED_TOOLS + 每次 sensitive 调用弹 dialog
   * - auto-edit（v0.3.1 起为默认）：上面 + 写控 7 个；dialog 仍弹（每次确认 + "总是允许"）
   * - yolo：上面 + dialog 全部 short-circuit allow（agent 啥都能做）
   * - plan（v0.4 新）：只 read-only 工具集（去掉 write_file/edit_file/run_command/save_note/
   *   delegate/cu_write）；sensitive dialog 自动放行（user 已表态只读探索）。让 agent 调研/规划
   *   任务时不能误改东西
   */
  permissionMode?: 'suggest' | 'auto-edit' | 'yolo' | 'plan';
  /**
   * v0.8 编排模式（可选，默认 'team'，守发版铁律 #2）。
   * - team：用户主导点将（旧行为）。
   * - lab：实验区，编排器主导组队 + 动态生成 worker + 并行 + 综合。
   */
  orchestrationMode?: 'team' | 'lab';
  /** 启动时是否自动后台检查更新（默认 true） */
  autoCheckUpdates?: boolean;
  /**
   * Bug A 收尾兜底（默认 true，守发版铁律 #2 可选字段）。
   * 一个 turn 正常结束（agent 给出最终回复、无待执行工具、非报错/中断）时，
   * 把该员工 in_progress 的 todo 视为已完成收尾（pending 不动）。
   * 设 false 则完全依赖模型自己调 todo_update 收尾（旧行为）。
   */
  autoCompleteTodosOnFinish?: boolean;
  /** 本地安全密码 PBKDF2 hash（可选；设置后敏感操作需验证） */
  securityPasswordHash?: string;
  /** 本地安全密码 salt（和 hash 成对） */
  securityPasswordSalt?: string;
  /** 匿名使用统计（默认 true；用户可在 Settings 关闭） */
  telemetryEnabled?: boolean;
  /** 导出文件保存目录（绝对路径），空/未设 = 系统下载目录 */
  exportDir?: string;
  /** 用户同意的合规条款版本 —— 未来条款变更时强制重新同意 */
  legalAcceptedVersion?: string;
  /**
   * v0.2.0 升级 banner 是否被用户主动 dismiss。
   * 只用一次：dismiss 后永不再现。可选字段（守铁律 #2）。
   */
  petUpgradeBannerDismissed?: boolean;
  /**
   * v0.2.0 image gen 配置 —— 用于 Hatch skill 生成 pet 形象。
   * 默认空（用户未启用 Hatch 时不填）。OpenAI Images API 兼容协议。
   */
  imageGen?: {
    /** 'openai' / 'custom' */
    provider: string;
    /** 例：https://api.openai.com/v1 或代理地址 */
    baseUrl: string;
    /** 模型名，如 dall-e-3 / gpt-image-1 / qwen-image */
    model: string;
    /** API key（可与 LLM key 不同）*/
    apiKey: string;
  };
  /**
   * v0.4 E：MCP (Model Context Protocol) 客户端配置。
   * 启动达客时按这个列表 spawn 每个 MCP server，其 tools 自动加入 agent 工具集。
   * 工具命名 `mcp:<serverName>:<toolName>` 避免与内置工具冲突。
   * 守发版铁律 #2 — 可选字段，老用户 settings.json 无此字段不报错。
   */
  mcpServers?: McpServerConfig[];
  /**
   * v0.5.2-θ：达巴扎客户端走 mock 数据（默认 false 走 production https://dairadar.cn/dabazaar/api/v1/）。
   * true → bazaar.ts setBazaarMockMode(true)，UI 只看到 2 demo workflow + 2 demo pet + 1 demo bundle。
   * 用途：本地 dev / 离线测试 / 服务端 down 时手动切。
   * 守发版铁律 #2 — 可选字段。
   */
  bazaarMockMode?: boolean;
  /**
   * v0.5.1-K：workflow 沙箱模式。
   * - 'inline'（默认）：new Function 在主 webview scope，能访问 window/Tauri APIs（功能强但不安全）
   * - 'worker'：Web Worker 隔离，仅 wf API + ES 内建，spawnAgent 通过 postMessage 桥
   *   适用：跑共享自第三方 / 达巴扎 marketplace 的不可信 workflow
   * 守发版铁律 #2 — 可选字段。
   */
  workflowSandbox?: 'inline' | 'worker';
  /**
   * v0.5.1-I：MCP 工具懒加载模式（对标 CC ToolSearch）。
   * 默认 false → 老行为：所有 MCP server tools 全 dump 到 system prompt 当 agent 工具用（多 server 多 tool 时 token 爆）。
   * true → 只给 agent 2 个 meta-tool：mcp_search_tools(query) 列轻量 catalog + mcp_invoke_tool(server,name,args) 调实际工具。
   * 适用场景：连了 3+ MCP server，每 server 10+ tools，system prompt token 节省 80%+。
   * 守发版铁律 #2 — 可选字段。
   */
  mcpLazyLoad?: boolean;
  /**
   * v0.4-K：用户自定义 shell 钩子（对标 Claude Code settings.hooks）。
   * 3 个事件：UserPromptSubmit / PreToolUse / PostToolUse。
   * 每个事件可挂多个 HookConfig，按定义顺序串行执行；PreToolUse 任一 exit≠0 block tool。
   * 守发版铁律 #2 — 可选字段。详见 src/engine/hooks.ts。
   */
  hooks?: {
    UserPromptSubmit?: import('./hooks').HookConfig[];
    PreToolUse?: import('./hooks').HookConfig[];
    PostToolUse?: import('./hooks').HookConfig[];
    // v0.4-V: 3 新事件
    Stop?: import('./hooks').HookConfig[];
    SessionStart?: import('./hooks').HookConfig[];
    SubagentStop?: import('./hooks').HookConfig[];
  };
  /**
   * v0.7：duck-remote 手机遥控。手机 PWA 经零知识中继（E2E 加密）
   * 指挥本机 agent：补话（live-injection）、批准权限、查看进度。
   * 守发版铁律 #2 — 可选字段，老版本读到直接忽略。
   */
  remoteAccess?: {
    enabled?: boolean;
    /** 自托管 relay 时覆盖；默认 wss://dairadar.cn/duck-relay/ws */
    relayUrl?: string;
    /** 配对时显示给手机的本机名称 */
    hostName?: string;
  };
}
