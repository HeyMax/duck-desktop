/**
 * 工具系统 — 让员工具备调用外部能力的手脚
 *
 * 设计灵感：Anthropic Tool Use + Claude Code 的 skill/permission 分离
 *
 * 原则：
 * 1. 工具能力是「角色」属性，而不是全局 —— 通过 Role.tools 配置启用哪些
 * 2. 首次运行敏感工具弹权限 dialog；用户"总是允许"后写到本地 permissions
 * 3. 工具返回字符串（JSON / Markdown / 纯文本），由 LLM 自行理解
 * 4. 失败返回错误描述，不抛异常，让 LLM 有机会自己恢复
 */
import type { LLMConfig } from './types';
// dada 专用：达客产品知识库 markdown，作为字符串导入（Vite ?raw）
// 后面 search_product_kb 工具会按 section 切片返回
import productKbMarkdown from '../../presets/duck-product-kb.md?raw';

/**
 * 工具参数 schema —— OpenAI function calling 兼容 JSON Schema 子集。
 *
 * v0.3.0：properties value type 扩展支持 'object'（nested object 参数，
 * 比如 invoke_skill 的 params: Record<string, string>）。原来限定 string/number/
 * boolean/array 太窄。toOpenAITools 直接 pass through 不解析 properties value
 * 内部字段，所以扩展不破消费者。
 */
export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, {
    type: 'string' | 'number' | 'boolean' | 'array' | 'object';
    description: string;
    items?: {
      type: 'string' | 'object';
      /** v0.4 G：items 为 object 时的 inline schema（todo_write 等批量工具用） */
      properties?: Record<string, {
        type: 'string' | 'number' | 'boolean';
        description: string;
        enum?: string[];
      }>;
      required?: string[];
      description?: string;
    };
    enum?: string[];
    /** type='object' 时使用：声明 object 任意 key 的 value 类型 */
    additionalProperties?: { type: 'string' | 'number' | 'boolean' };
  }>;
  required: string[];
}

export interface ToolDefinition {
  name: string;
  /** 给 LLM 看的能力介绍（决定它会不会主动调）*/
  description: string;
  /** JSON Schema，发给 LLM 作为 function parameters */
  parameters: ToolParameterSchema;
  /** 是否要求用户授权；true 的工具首次调用弹 permission dialog */
  sensitive: boolean;
}

export interface ToolContext {
  employeeId: string;
  llmConfig: LLMConfig;
  /** 请求用户授权这次工具调用。返回 true 表示允许。*/
  requestPermission: (
    tool: ToolDefinition,
    args: Record<string, unknown>,
  ) => Promise<boolean>;
  /** 工位（会话绑定的工作区文件夹，绝对路径）。设置后：
   *  run_command 未传 work_dir 默认在此执行；文件工具的相对路径按它解析。 */
  workspaceDir?: string;
}

export interface ToolHandler {
  (args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

// ========== 网络 helpers ==========

/**
 * 获取一个能绕过 webview CORS 的 fetch。
 *
 * - Tauri 环境 → 调 Rust 后端的 `http_get` command（内部 spawn 系统 curl）
 *   绕开 plugin-http 的 reqwest proxy 兼容 bug，curl 在所有代理环境都稳
 * - 浏览器 / vite dev → 原生 fetch（会有 CORS 限制，但至少 dev 不死）
 */
async function getHttpFetch(): Promise<typeof fetch> {
  const isTauri =
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (!isTauri) return fetch;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    // 包一层 fetch-like 接口，让上层调用代码不用改
    const customFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : (input as URL).toString();
      const headers: Array<[string, string]> = [];
      const initHeaders = init?.headers;
      if (initHeaders) {
        if (initHeaders instanceof Headers) {
          initHeaders.forEach((v, k) => headers.push([k, v]));
        } else if (Array.isArray(initHeaders)) {
          for (const [k, v] of initHeaders) headers.push([k, v]);
        } else {
          for (const [k, v] of Object.entries(initHeaders)) {
            if (typeof v === 'string') headers.push([k, v]);
          }
        }
      }
      const result = await invoke<{
        status: number;
        content_type: string;
        body: string;
        truncated: boolean;
      }>('http_get', { url, headers });
      // 返回一个最简 Response 对象，覆盖上层用到的所有方法
      return {
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        statusText: '',
        headers: new Headers({ 'content-type': result.content_type }),
        text: async () => result.body,
        json: async () => JSON.parse(result.body),
        body: null,
        bodyUsed: false,
        clone: () => { throw new Error('clone not supported'); },
        arrayBuffer: async () => new TextEncoder().encode(result.body).buffer as ArrayBuffer,
        blob: async () => new Blob([result.body]),
        formData: async () => { throw new Error('formData not supported'); },
        bytes: async () => new TextEncoder().encode(result.body),
        url,
        type: 'basic' as ResponseType,
        redirected: false,
      } as unknown as Response;
    }) as unknown as typeof fetch;
    return customFetch;
  } catch (err) {
    console.error('[tools] http_get invoke setup failed', err);
    return fetch;
  }
}

// ========== 内置工具 ==========

/** 1. web_search — 多后端联网搜索（CN 友好） */
const webSearch: ToolDefinition = {
  name: 'web_search',
  description:
    '在互联网上搜索某个话题或关键词，返回相关网页的标题 + 摘要 + 链接。'
    + '当用户问你不知道的信息、需要最新资料、或要验证事实时调用这个工具。',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '搜索关键词，尽量简洁但包含必要上下文，用中文或英文都行',
      },
    },
    required: ['query'],
  },
  sensitive: true,
};

interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

/** 后端 0：360 搜索（CN 网络可达，反爬较松，server-side render） */
async function search360(httpFetch: typeof fetch, query: string): Promise<SearchHit[]> {
  const url = `https://www.so.com/s?q=${encodeURIComponent(query)}`;
  const resp = await httpFetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const items: SearchHit[] = [];
  // 找带 data-mdurl 的 <a>，data-mdurl 是真实目标 URL（不是 360 的 redirect）
  const linkRe = /<a[^>]*href="[^"]+"[^>]*data-mdurl="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const seen = new Set<string>();
  let m;
  while ((m = linkRe.exec(html)) !== null && items.length < 8) {
    const realUrl = m[1];
    // 跳过 360 自家聚合域和重复
    // 过滤 360 内部聚合入口和明显的 SEO 垃圾域名
    if (
      /360kan\.com|so\.com\/s|hao\.360\.com|360buy|^https?:\/\/(?:www\.)?bing\.com\/?$|tv\.360kan/.test(
        realUrl,
      )
    ) continue;
    // 标题如果是"必应搜索""查看更多""更多结果"等聚合页面词就跳
    if (seen.has(realUrl)) continue;
    seen.add(realUrl);
    const title = stripHtml(m[2]).replace(/&nbsp;/g, ' ').trim();
    if (!title || title.length < 4) continue;
    // 跳过聚合入口词
    if (/^(必应搜索|查看更多|更多结果|相关搜索|百度搜索)$/.test(title)) continue;
    // snippet：往后 1500 字内的纯文本
    const after = html.slice(m.index + m[0].length, m.index + m[0].length + 1500);
    const snippet = stripHtml(after).replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
    items.push({ title, url: realUrl, snippet });
  }
  return items;
}

/** 后端 1：搜狗（CN 网络可达，server-side render） */
async function searchSogou(httpFetch: typeof fetch, query: string): Promise<SearchHit[]> {
  const url = `https://www.sogou.com/web?query=${encodeURIComponent(query)}`;
  const resp = await httpFetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  // 调试：把 html 长度落到 console，方便从 devtools 看
  if (typeof console !== 'undefined') console.log('[sogou] html length', html?.length, 'first 300:', html?.slice(0, 300));
  const items: SearchHit[] = [];
  const re = /<h3 class="vr-title[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h3>([\s\S]{0,1500})/g;
  let m;
  while ((m = re.exec(html)) !== null && items.length < 8) {
    let hitUrl = m[1];
    if (hitUrl.startsWith('/link')) hitUrl = 'https://www.sogou.com' + hitUrl;
    const title = stripHtml(m[2]).trim();
    const after = m[3] || '';
    const txt = stripHtml(after).replace(/\s+/g, ' ').trim();
    const snippet = txt.slice(0, 240);
    if (title && hitUrl) items.push({ title, url: hitUrl, snippet });
  }
  return items;
}

/** 后端 2：DuckDuckGo HTML（海外网络可达） */
async function searchDuckDuckGo(httpFetch: typeof fetch, query: string): Promise<SearchHit[]> {
  const url = `https://duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const resp = await httpFetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    },
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const items: SearchHit[] = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null && items.length < 8) {
    const rawUrl = decodeURIComponent(
      m[1].replace(/^\/\/duckduckgo\.com\/l\/\?uddg=/, '').replace(/&rut=.*$/, ''),
    );
    const title = stripHtml(m[2]).trim();
    const snippet = stripHtml(m[3]).trim();
    if (title && rawUrl) items.push({ title, url: rawUrl, snippet });
  }
  return items;
}

async function handleWebSearch(args: Record<string, unknown>): Promise<string> {
  const query = typeof args.query === 'string' ? args.query : '';
  if (!query.trim()) return '错误：query 参数为空';

  const httpFetch = await getHttpFetch();
  const backends: Array<{ name: string; fn: () => Promise<SearchHit[]> }> = [
    { name: '360', fn: () => search360(httpFetch, query) },
    { name: 'sogou', fn: () => searchSogou(httpFetch, query) },
    { name: 'duckduckgo', fn: () => searchDuckDuckGo(httpFetch, query) },
  ];

  const errors: string[] = [];
  for (const b of backends) {
    try {
      const items = await b.fn();
      if (items.length > 0) {
        return items
          .map((it, i) => `${i + 1}. ${it.title}\n   ${it.snippet}\n   ${it.url}`)
          .join('\n\n')
          + `\n\n（数据源：${b.name}）`;
      }
      errors.push(`${b.name}: 0 results`);
    } catch (err) {
      errors.push(`${b.name}: ${(err as Error).message}`);
    }
  }
  return `没搜到 "${query}" 相关结果。后端尝试：${errors.join('；')}`;
}

/** 2. web_fetch — 抓取一个 URL 提取正文 */
const webFetch: ToolDefinition = {
  name: 'web_fetch',
  description:
    '抓取一个指定 URL 的网页内容，返回正文文本。'
    + '当你需要读取某篇文章、文档、API 响应的具体内容时调用。'
    + '【硬规则】url 参数**必须**来自这两个来源之一：'
    + '(1) 用户消息里直接给出的 URL；'
    + '(2) web_search 返回结果里实际出现的 URL。'
    + '**严禁凭印象拼 URL**（比如猜 "https://v2.tauri.app/start/changes/" 这种），猜 URL 99% 会返回 404 浪费预算。'
    + '如果 search 返回的 URL 都不合适，应该重新用更具体的关键词 search，而不是猜 URL。',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: '要抓取的完整 URL，必须是 http:// 或 https:// 开头',
      },
    },
    required: ['url'],
  },
  sensitive: true,
};

async function handleWebFetch(args: Record<string, unknown>): Promise<string> {
  const url = typeof args.url === 'string' ? args.url : '';
  if (!/^https?:\/\//.test(url)) return '错误：URL 必须是 http/https 开头';
  try {
    const httpFetch = await getHttpFetch();
    const resp = await httpFetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    if (!resp.ok) return `抓取失败，HTTP ${resp.status}`;
    const ct = resp.headers.get('content-type') || '';
    const text = await resp.text();
    if (ct.includes('application/json')) {
      // JSON 原样返回
      return text.slice(0, 20000);
    }
    const content = extractReadableText(text);
    const trimmed = content.slice(0, 20000);
    return trimmed + (content.length > 20000 ? `\n\n[... 正文 ${content.length} 字，截断至前 20000 ...]` : '');
  } catch (err) {
    // 把完整错误结构都吐出来，plugin-http 抛的不一定是标准 Error
    const detail = err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === 'string'
      ? err
      : JSON.stringify(err) || String(err);
    return `抓取失败：${detail}`;
  }
}

/** 3. save_note — 把一条重要笔记记到员工自己的长期知识库里 */
const saveNote: ToolDefinition = {
  name: 'save_note',
  description:
    '把一条重要信息或工作总结保存到自己的长期记忆里。'
    + '适用于：'
    + '- 用户告诉了你偏好（"以后都按这个格式"）'
    + '- 你发现了本项目的关键事实，下次对话也需要知道'
    + '- 完成一次任务后，把做得好的步骤总结下来'
    + '不要用来记录临时聊天内容。',
  parameters: {
    type: 'object',
    properties: {
      key: {
        type: 'string',
        description: '笔记的主题，例如 "用户偏好的报告格式"、"云平台客户画像"',
      },
      value: {
        type: 'string',
        description: '具体内容，一句话到一段话都行',
      },
    },
    required: ['key', 'value'],
  },
  sensitive: false,
};

// save_note 的 handler 需要访问 storage，单独在 runtime 里绑定以拿到 employeeId
// 这里先占位，实际执行由 runtime 注入 employeeId 后调用 saveMemory

// ============================================================
// 以下是对齐 Claude Code 的核心能力扩展
// ============================================================

/** 4. current_datetime — 当前时间，LLM 拿不到要靠工具 */
const currentDatetime: ToolDefinition = {
  name: 'current_datetime',
  description:
    '获取当前的日期和时间（用户本地时区）。'
    + '当你需要知道"今天是几号"、"现在几点"、"这是哪年"，或者输出带时间戳的内容时调用。',
  parameters: {
    type: 'object',
    properties: {
      format: {
        type: 'string',
        description: 'iso = ISO 8601，readable = 人类可读中文格式。默认 readable',
        enum: ['iso', 'readable'],
      },
    },
    required: [],
  },
  sensitive: false,
};

async function handleCurrentDatetime(args: Record<string, unknown>): Promise<string> {
  const now = new Date();
  const format = args.format === 'iso' ? 'iso' : 'readable';
  if (format === 'iso') return now.toISOString();
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 周${weekday} ${pad(
    now.getHours(),
  )}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

/** 5. calculator — 算数学表达式 */
const calculator: ToolDefinition = {
  name: 'calculator',
  description:
    '计算数学表达式，支持 + - * / ( ) %，以及 Math.sqrt/Math.pow/Math.log 等标准数学函数。'
    + '当你需要精确数值结果（统计、汇率、百分比、工程计算）时调用，别自己心算。',
  parameters: {
    type: 'object',
    properties: {
      expression: {
        type: 'string',
        description: '数学表达式，例如 "(1234.5 * 1.08 - 200) / 3" 或 "Math.sqrt(2) * 10"',
      },
    },
    required: ['expression'],
  },
  sensitive: false,
};

async function handleCalculator(args: Record<string, unknown>): Promise<string> {
  const expr = typeof args.expression === 'string' ? args.expression : '';
  if (!expr.trim()) return '错误：表达式为空';
  // 白名单：允许数字、运算符、括号、点、逗号、空格、以及 Math.xxx
  const safe = /^[\d+\-*/()%., \sMath.a-zA-Z]+$/;
  if (!safe.test(expr)) {
    return '错误：表达式含有不允许的字符，只接受数字、+ - * / % ( ) . , Math.xxx';
  }
  try {
    // 用 Function 构造而不是 eval，作用域隔离
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const fn = new Function('Math', `"use strict"; return (${expr});`);
    const result = fn(Math);
    if (typeof result === 'number') {
      return Number.isFinite(result) ? String(result) : `错误：结果不是有限数（${result}）`;
    }
    return `结果：${String(result)}`;
  } catch (err) {
    return `计算失败：${(err as Error).message}`;
  }
}

// ============================================================
// 5b. search_product_kb — 达客产品知识库按需检索（dada 专用，但所有角色都能用）
// ============================================================

const searchProductKbDef: ToolDefinition = {
  name: 'search_product_kb',
  description:
    '查询达客产品知识库（duck-product-kb.md）拿到准确的 UI / 字段 / 工具 / 设置项 / '
    + '快捷键 / 角色 JSON schema 等具体信息。'
    + '【硬规则】你是达达（达客的产品向导）时，**任何**涉及"按钮在哪""字段叫什么""怎么操作 X" '
    + '"角色 JSON 长什么样" 的问题，**第一步必须**调用本工具，禁止凭印象回答。'
    + 'topic 用中文关键字，命中 markdown 里的 section 标题最准，例如：'
    + '"角色 JSON Schema" / "角色编辑器" / "Settings 设置面板" / "工具系统" / "导出" / '
    + '"快捷键" / "新手引导" / "侧栏" / "主区" / "技能 Skills"',
  parameters: {
    type: 'object',
    properties: {
      topic: {
        type: 'string',
        description: '想查的关键字，2-8 个中文字最佳。例如 "角色编辑器" 或 "导出 路径"',
      },
    },
    required: ['topic'],
  },
  sensitive: false,
};

async function handleSearchProductKb(args: Record<string, unknown>): Promise<string> {
  const topic = typeof args.topic === 'string' ? args.topic.trim() : '';
  if (!topic) return '错误：topic 参数为空';

  const md = productKbMarkdown || '';
  if (!md) return '错误：产品知识库未加载';

  // 按 ## 切 section（## 后面的标题 + 内容）
  // 第一段是文档头部介绍，跳掉
  const parts = md.split(/^## /m).slice(1);
  if (parts.length === 0) return '错误：知识库格式异常';

  const sections = parts.map((part) => {
    const newlineIdx = part.indexOf('\n');
    const header = newlineIdx === -1 ? part : part.slice(0, newlineIdx);
    return { header, body: '## ' + part.trim() };
  });

  // 简单评分：拆 topic 成关键字（按空格 / 中文标点），逐 section 算 hit
  const keywords = topic
    .split(/[\s，,、]+/)
    .map((k) => k.trim())
    .filter((k) => k.length > 0);

  const scored = sections.map((s) => {
    let score = 0;
    for (const kw of keywords) {
      // header 命中权重最高
      if (s.header.includes(kw)) score += 100;
      // body 命中按出现次数加分（克制，避免只是因为长就赢）
      const lowBody = s.body.toLowerCase();
      const lowKw = kw.toLowerCase();
      let idx = 0;
      let count = 0;
      while ((idx = lowBody.indexOf(lowKw, idx)) !== -1 && count < 10) {
        count += 1;
        idx += lowKw.length;
      }
      score += count * 3;
    }
    return { ...s, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter((s) => s.score > 0).slice(0, 2);

  if (top.length === 0) {
    // 返回完整 TOC 让 agent 重选
    const toc = sections.map((s) => `- ${s.header}`).join('\n');
    return (
      `没找到 "${topic}" 相关 section。\n\n`
      + `可用 section 列表：\n${toc}\n\n`
      + `请用更精确的关键字重试。如果产品知识库里真没写这部分，告诉用户"这块 dada 也不确定，等开发者更新知识库"。`
    );
  }

  return top.map((s) => s.body).join('\n\n---\n\n');
}

/** 6. read_file — 读本地文件（文本 / PDF / Word / Excel） */
const readFileDef: ToolDefinition = {
  name: 'read_file',
  description:
    '读取本地磁盘上的一个文件，自动处理 PDF / Word (.docx) / Excel (.xlsx/.csv) / 纯文本等格式。'
    + '当用户给了文件路径（"帮我看下 ~/Downloads/report.pdf"），或你之前通过 list_directory/glob_files 找到了路径时调用。'
    + '路径支持 ~ 和绝对路径。只在桌面应用里可用（浏览器开发模式会报错）。',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '文件路径，例如 "~/Downloads/weekly-report.pdf" 或 "/Users/me/notes/plan.md"',
      },
    },
    required: ['path'],
  },
  sensitive: true,
};

/** 7. list_directory */
const listDirectoryDef: ToolDefinition = {
  name: 'list_directory',
  description:
    '列出某个目录下的文件和子目录（不递归）。'
    + '用在需要了解目录结构、找某类文件、核实路径是否存在等场景。'
    + '返回每个条目的名字、类型（文件/文件夹）。',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '目录路径，例如 "~/Documents" 或 "/Users/me/projects"',
      },
    },
    required: ['path'],
  },
  sensitive: true,
};

/** 8. write_file */
const writeFileDef: ToolDefinition = {
  name: 'write_file',
  description:
    '把文本内容写到本地文件。支持覆盖（默认）、追加、仅创建三种模式。'
    + '父目录不存在会自动创建。'
    + '当用户说"帮我把这段保存到 XXX"、或你要输出一份报告/代码/笔记到磁盘时调用。',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '目标文件路径，支持 ~ 和绝对路径',
      },
      content: {
        type: 'string',
        description: '要写入的文本内容',
      },
      mode: {
        type: 'string',
        description: 'overwrite（默认，覆盖已有）/ append（追加）/ create（仅创建，已存在就报错）',
        enum: ['overwrite', 'append', 'create'],
      },
    },
    required: ['path', 'content'],
  },
  sensitive: true,
};

/** 9. edit_file — 精确字符串替换 */
const editFileDef: ToolDefinition = {
  name: 'edit_file',
  description:
    '对一个已有文件做精确的字符串替换，把 old_string 换成 new_string。'
    + 'old_string 必须在文件里恰好出现一次，不然拒绝执行（避免误伤）。'
    + '用在需要精确修改一段代码或一段文字但不想整文件覆盖的场景。',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: '目标文件路径',
      },
      old_string: {
        type: 'string',
        description: '要被替换的原文（必须唯一出现在文件里，带足够上下文保证唯一性）',
      },
      new_string: {
        type: 'string',
        description: '替换后的新文本',
      },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  sensitive: true,
};

/** 10. glob_files — 按 pattern 递归找文件 */
const globFilesDef: ToolDefinition = {
  name: 'glob_files',
  description:
    '按 glob 模式递归查找文件。支持 * ? ** 通配符。'
    + '用在需要找某一类文件但不知道具体路径的场景，比如 "找 ~/Downloads 下所有 PDF"。'
    + '会自动跳过 node_modules / .git / dist 等噪声目录。最多返回 200 个结果。',
  parameters: {
    type: 'object',
    properties: {
      root: {
        type: 'string',
        description: '搜索起点目录，例如 "~/Downloads"',
      },
      pattern: {
        type: 'string',
        description: 'glob 模式，例如 "*.pdf" 或 "**/*.ts" 或 "report-2024-*.md"',
      },
    },
    required: ['root', 'pattern'],
  },
  sensitive: true,
};

/** 11. grep_content — 文件内容正则搜索 */
const grepContentDef: ToolDefinition = {
  name: 'grep_content',
  description:
    '在某个目录下的文件里用正则搜索内容，返回匹配的文件路径和行号。'
    + '支持文件名 glob 过滤。跳过 node_modules / .git 等。最多返回 200 个匹配。'
    + '大文件（>2MB）会被跳过，避免卡死。',
  parameters: {
    type: 'object',
    properties: {
      root: {
        type: 'string',
        description: '搜索起点目录',
      },
      pattern: {
        type: 'string',
        description: 'JavaScript 正则表达式，例如 "TODO|FIXME" 或 "function\\s+foo"',
      },
      glob: {
        type: 'string',
        description: '可选文件名 glob 过滤，例如 "*.ts" 或 "**/*.md"',
      },
      ignore_case: {
        type: 'boolean',
        description: '是否大小写不敏感',
      },
    },
    required: ['root', 'pattern'],
  },
  sensitive: true,
};

/** 12. run_command — bash 执行 */
const runCommandDef: ToolDefinition = {
  name: 'run_command',
  description:
    '在用户的本机 shell 里运行一条命令。'
    + '支持任何 shell 语法（管道、重定向、变量展开），工作目录默认是用户的 home 目录。'
    + '明显危险的命令（rm -rf / / sudo / mkfs / dd 等）会被后端直接拒绝。'
    + '超时 30 秒，输出超过 50KB 会被截断。'
    + '当用户要"帮我跑一下 XXX 命令"、"查这个项目的 git 日志"、"安装依赖"、"生成截图"等场景使用。',
  parameters: {
    type: 'object',
    properties: {
      command: {
        type: 'string',
        description: '要执行的命令，例如 "ls -la ~/Downloads" 或 "cd ~/project && git status"',
      },
      work_dir: {
        type: 'string',
        description: '可选工作目录，支持 ~。默认 ~（用户 home）',
      },
    },
    required: ['command'],
  },
  sensitive: true,
};

/**
 * v0.4-T1: bash 后台执行套件（对标 Claude Code Bash run_in_background + BashOutput + KillBash）
 * 4 个 agent tools 配合用：
 *   run_command_bg → 返回 bg_id 立即不等
 *   read_bg_output(bg_id) → 读累计 stdout/stderr + status
 *   kill_bg_command(bg_id) → kill
 *   list_bg_commands() → 看所有 bg 进程
 */
const runCommandBgDef: ToolDefinition = {
  name: 'run_command_bg',
  description:
    '在后台跑一个 shell 命令，**立即返回 bg_id 不等结束**。用于长命令（CI / build / test / 长 deployment / tail logs）。'
    + '与 run_command 区别：run_command 同步等 120s timeout 撑不住长命令。本工具异步，stdout/stderr 在后台 drain 到 buffer，'
    + '后续用 read_bg_output(bg_id) 读累计输出 + 状态。'
    + '调用方式：返回 { bg_id, command, work_dir, started_at_ms }。注意：bg_id 必须保存好，否则没法 read/kill。'
    + '后台进程上限 16 个；超出新 spawn 报错。每个 buffer cap 256KB（per channel），超出尾部截断保留最新。'
    + '与 run_command 同样的安全黑名单：rm -rf / / sudo / mkfs 等危险命令仍拒绝。',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'shell 命令字符串' },
      work_dir: { type: 'string', description: '可选工作目录，支持 ~。默认 ~（用户 home）' },
    },
    required: ['command'],
  },
  sensitive: true,
};

const readBgOutputDef: ToolDefinition = {
  name: 'read_bg_output',
  description:
    '读取某后台命令的累计 stdout/stderr + 当前状态。'
    + '返回 { bg_id, command, status, exit_code, stdout, stderr, duration_ms, stdout_truncated, stderr_truncated }。'
    + 'status："running"（还在跑）/ "done"（自然结束）/ "killed"（被显式 kill）。'
    + '用法：先 run_command_bg 拿 bg_id，等几秒/几分钟后调本工具看进度。'
    + '可以反复调（每次返回最新累计 buffer）。**绝不**频繁 poll（每次 ≥ 5s 间隔），用 schedule_wakeup 或 narration 节奏控制。',
  parameters: {
    type: 'object',
    properties: {
      bg_id: { type: 'string', description: 'run_command_bg 返回的 bg_id' },
    },
    required: ['bg_id'],
  },
  sensitive: false,
};

const killBgCommandDef: ToolDefinition = {
  name: 'kill_bg_command',
  description:
    '显式 kill 某后台命令。已经自然结束的命令调本工具也安全。'
    + '用在：1) 命令跑得太久确认不需要了 2) 命令明显挂了 3) user 主动叫停。',
  parameters: {
    type: 'object',
    properties: {
      bg_id: { type: 'string', description: 'run_command_bg 返回的 bg_id' },
    },
    required: ['bg_id'],
  },
  sensitive: true,
};

const listBgCommandsDef: ToolDefinition = {
  name: 'list_bg_commands',
  description:
    '列出当前所有后台命令（含 running / done / killed）。返回数组 [{bg_id, command, status, started_at_ms, duration_ms, exit_code}]。'
    + '用在：忘了 bg_id / 想盘点所有跑过的命令 / debug。',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  sensitive: false,
};

/** 13. todo_add — 给自己加一条任务 */
const todoAddDef: ToolDefinition = {
  name: 'todo_add',
  description:
    '把一条待办任务加到自己的任务清单里。'
    + '用在你开始一个多步任务时，先把计划拆成若干条 todo，然后每完成一条就用 todo_update 打勾。'
    + '用户能在右侧面板实时看到你在干啥。'
    + '**收尾纪律**：每完成一步立刻把对应 todo 标 completed，不要攒到最后；交付前确保所有已完成的步骤都已标 completed，别在面板里留假的未完成项。',
  parameters: {
    type: 'object',
    properties: {
      subject: {
        type: 'string',
        description: '任务标题，动词开头的一句话，例如 "读取 weekly-report.pdf"',
      },
      description: {
        type: 'string',
        description: '可选的补充说明',
      },
    },
    required: ['subject'],
  },
  sensitive: false,
};

/** 14. todo_update */
const todoUpdateDef: ToolDefinition = {
  name: 'todo_update',
  description:
    '更新一条任务的状态或文字。通常用在：开工时把一条从 pending 改 in_progress，做完改 completed。'
    + '参数 id 是 todo_add 返回的那个 id。'
    + '**收尾纪律**：每完成一步立刻把对应 todo 标 completed，不要等到最后一起标；'
    + '交付（给用户最终回复）前务必确认所有已完成的 todo 都是 completed，不要留假的未完成项让用户以为你没干完。',
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'todo 的 id',
      },
      status: {
        type: 'string',
        description: '新的状态',
        enum: ['pending', 'in_progress', 'completed'],
      },
      subject: {
        type: 'string',
        description: '可选，修改标题',
      },
      description: {
        type: 'string',
        description: '可选，修改补充说明',
      },
    },
    required: ['id'],
  },
  sensitive: false,
};

/** 15. todo_list */
const todoListDef: ToolDefinition = {
  name: 'todo_list',
  description:
    '【legacy，优先用 todo_write】列出自己当前的所有任务清单及其状态。'
    + '用在需要知道"我现在还有啥没做完"、或者向用户汇报进度的时候。',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  sensitive: false,
};

/** 15.5. todo_write — v0.4 G：原子替换全 todo 列表（对标 Claude Code TodoWrite） */
const todoWriteDef: ToolDefinition = {
  name: 'todo_write',
  description:
    '【推荐用这个，原子操作】一次性写入完整 todo 列表，**替换**当前 employee 的所有 todo。'
    + '比 todo_add/todo_update 分散调用更高效：一次思考清整计划，一次写入。'
    + '语义：传 todos 数组，里面带 id 的更新（找不到 id 则视为新建），不带 id 的全部新建并自动生成 id；'
    + '**不在输入数组里的旧 todo 全部被删除**。如果只想 append 一条，先 todo_list 拿到现有再加入新条目重写。'
    + 'status 推荐每次最多 1 条 in_progress（避免 agent 同时做太多事）。'
    + '**收尾纪律**：每完成一步就在下一次 todo_write 里把该条改成 completed，不要一直挂 in_progress/pending；'
    + '交付前（给用户最终回复那一刻）确保所有已完成的步骤都是 completed，别在面板里留假的未完成项。'
    + '简单一问一答（"现在几点"）不用 todo。多步任务（≥ 3 步）开始时建议第一步就调这个把整个计划列清楚。',
  parameters: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        description: '完整 todo 列表（会原子替换当前所有 todo）',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '可选；带 id 时更新对应 todo，不带 id 时新建（系统分配 uuid）' },
            subject: { type: 'string', description: '任务标题，动词开头一句话；必填' },
            description: { type: 'string', description: '可选补充说明' },
            status: {
              type: 'string',
              description: '默认 pending；推荐同时只 1 条 in_progress',
              enum: ['pending', 'in_progress', 'completed'],
            },
          },
          required: ['subject'],
        },
      },
    },
    required: ['todos'],
  },
  sensitive: false,
};

// ============================================================
// computer_use Phase 1（v0.2.0）：截屏 + 窗口枚举（read-only）
// 默认 OFF —— 不进 DEFAULT_ENABLED_TOOLS，必须用户在角色编辑器
// 显式启用。鼠标键盘注入工具在 Phase 2 加。
// ============================================================

/** screen_capture — 截当前屏幕 / 指定窗口 / 区域 */
const screenCaptureDef: ToolDefinition = {
  name: 'screen_capture',
  description:
    '截取当前主屏 / 指定窗口 / 屏幕区域的图像。'
    + '返回 PNG data url（base64 编码），适合直接放入下一轮消息让 vision 模型看。'
    + '默认截主屏；target=window 需配 window_id（先调 list_windows 拿）；target=region 需配 region={x,y,width,height}。'
    + 'scale 0.5 会把图像缩到一半，省 token；建议长文本场景下用 0.5。'
    + '【硬规则】只读不动键鼠 —— 这是最安全的 computer_use 工具；调用前不需要任何鼠标键盘授权。',
  parameters: {
    type: 'object',
    properties: {
      target: {
        type: 'string',
        description: 'main（默认主屏）/ window / region',
        enum: ['main', 'window', 'region'],
      },
      window_id: {
        type: 'number',
        description: 'target=window 时使用，传 list_windows 返回的 id',
      },
      scale: {
        type: 'number',
        description: '缩放系数 0.1-1.0，默认 1.0；省 token 用 0.5',
      },
    },
    required: [],
  },
  sensitive: true,
};

/**
 * 截屏 tool 用这个 sentinel 把 dataUrl 跟 text 拼到一个 string return，
 * runtime 解析时把 dataUrl 抽出来用 OpenAI vision 协议（image_url part）
 * 注入到 follow-up user message —— LLM 才真"看见"图。不解析就跟 v0.2.0 ship
 * 前一样：LLM 只看到截短的元数据，说"我没法 OCR"。
 */
export const SCREENSHOT_INLINE_MARKER = '__DUCK_INLINE_IMAGE__:';

async function handleScreenCapture(args: Record<string, unknown>): Promise<string> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return '错误：当前不在桌面应用里，screen_capture 不可用';
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<{ width: number; height: number; scale: number; dataUrl: string }>(
      'cu_capture_screen',
      { args },
    );
    // tool result text 只给元数据；dataUrl 用 marker 分隔，runtime 把它转成 image_url part
    // v0.2.3: 把坐标语义钉死，避免 helper 算 click 坐标时把 retina 物理像素当 CSS 像素。
    // 钉钉/微信这种侧栏 + 顶搜栏混合 UI 1px 差就点错隔壁项。
    const meta =
      `截屏成功：${result.width}×${result.height} 物理像素 (scale=${result.scale}). `
      + `重要：mouse_click 的 x/y 用同样的物理像素坐标（不是 CSS px、不是图比例）—— `
      + `这张图上看到的某 UI 元素中心点像素坐标 (x_img, y_img) 就是 mouse_click({x: x_img, y: y_img})。`;
    return `${meta}\n${SCREENSHOT_INLINE_MARKER}${result.dataUrl}`;
  } catch (err) {
    return `截屏失败：${(err as { message?: string }).message || String(err)}`;
  }
}

/** list_windows — 枚举可见窗口 */
const listWindowsDef: ToolDefinition = {
  name: 'list_windows',
  description:
    '枚举当前可见的所有窗口，返回每个窗口的 id / 标题 / 应用名 / 位置 / 尺寸 / 是否聚焦。'
    + '用在需要找特定 app 的窗口（再用 screen_capture 截图 / focus_window 拉前台）的场景。'
    + '只读不影响系统状态。',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  sensitive: true,
};

async function handleListWindows(): Promise<string> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return '错误：当前不在桌面应用里，list_windows 不可用';
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const wins = await invoke<Array<{
      id: number; title: string; appName: string;
      x: number; y: number; width: number; height: number;
      isFocused: boolean;
    }>>('cu_list_windows');
    if (wins.length === 0) return '没有可见窗口';
    return `共 ${wins.length} 个窗口：\n` + wins.map((w) =>
      `  [${w.id}] ${w.appName} · ${w.title}${w.isFocused ? ' (聚焦)' : ''} - ${w.width}×${w.height} @ (${w.x}, ${w.y})`,
    ).join('\n');
  } catch (err) {
    return `枚举窗口失败：${(err as { message?: string }).message || String(err)}`;
  }
}

// ===== computer_use Phase 2：键鼠注入 =====

/** mouse_click — 在 (x,y) 单击/双击 */
const mouseClickDef: ToolDefinition = {
  name: 'mouse_click',
  description:
    '在屏幕指定坐标 (x, y) 单击 / 双击鼠标。'
    + '坐标是物理像素，参考 screen_capture 返回的 width/height（注意 scale != 1.0 时需自己换算回原图坐标）。'
    + 'button 默认 left；clicks=2 是双击。'
    + '【硬规则】调用前必须先 screen_capture 看清楚要点哪里——禁止凭印象点。',
  parameters: {
    type: 'object',
    properties: {
      x: { type: 'number', description: '横坐标（屏幕物理像素）' },
      y: { type: 'number', description: '纵坐标（屏幕物理像素）' },
      button: { type: 'string', description: 'left / right / middle，默认 left', enum: ['left', 'right', 'middle'] },
      clicks: { type: 'number', description: '1=单击，2=双击；默认 1' },
    },
    required: ['x', 'y'],
  },
  sensitive: true,
};

async function handleMouseClick(args: Record<string, unknown>): Promise<string> {
  return invokeCu('cu_mouse_click', args);
}

/** mouse_move — 移动鼠标到 (x,y) 不点击 */
const mouseMoveDef: ToolDefinition = {
  name: 'mouse_move',
  description: '移动鼠标到指定坐标，不点击。一般用在 hover 触发场景（如展开菜单）。',
  parameters: {
    type: 'object',
    properties: {
      x: { type: 'number', description: '横坐标' },
      y: { type: 'number', description: '纵坐标' },
    },
    required: ['x', 'y'],
  },
  sensitive: true,
};

async function handleMouseMove(args: Record<string, unknown>): Promise<string> {
  return invokeCu('cu_mouse_move', args);
}

/** mouse_drag — 拖拽 (from) → (to) */
const mouseDragDef: ToolDefinition = {
  name: 'mouse_drag',
  description:
    '从 (from_x, from_y) 拖拽到 (to_x, to_y)。'
    + '用在拖文件 / 拖滑块 / 框选等场景。steps 控制中间帧数（默认 12，越多越顺滑）。',
  parameters: {
    type: 'object',
    properties: {
      from_x: { type: 'number', description: '起点横坐标' },
      from_y: { type: 'number', description: '起点纵坐标' },
      to_x: { type: 'number', description: '终点横坐标' },
      to_y: { type: 'number', description: '终点纵坐标' },
      steps: { type: 'number', description: '中间步数（默认 12）' },
    },
    required: ['from_x', 'from_y', 'to_x', 'to_y'],
  },
  sensitive: true,
};

async function handleMouseDrag(args: Record<string, unknown>): Promise<string> {
  return invokeCu('cu_mouse_drag', args);
}

/** mouse_scroll — 在 (x,y) 滚动 ±N 步 */
const mouseScrollDef: ToolDefinition = {
  name: 'mouse_scroll',
  description:
    '把鼠标移到 (x, y) 然后滚轮滚动 dy 步（正数下滚，负数上滚）。'
    + '适用于滚动列表 / 滚动网页等。dx 可选横向滚动。',
  parameters: {
    type: 'object',
    properties: {
      x: { type: 'number', description: '横坐标' },
      y: { type: 'number', description: '纵坐标' },
      dy: { type: 'number', description: '纵向滚动步数（正下负上）' },
      dx: { type: 'number', description: '横向滚动步数（可选）' },
    },
    required: ['x', 'y', 'dy'],
  },
  sensitive: true,
};

async function handleMouseScroll(args: Record<string, unknown>): Promise<string> {
  return invokeCu('cu_mouse_scroll', args);
}

/** keyboard_type — 输入一段文字到当前焦点 */
const keyboardTypeDef: ToolDefinition = {
  name: 'keyboard_type',
  description:
    '把一段文字输入到当前键盘焦点（聚焦的输入框）。'
    + '调用前一般要先 mouse_click 把焦点定到目标输入框。'
    + '支持 UTF-8（中文 / 英文 / emoji），换行用 \\n。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要输入的文本' },
    },
    required: ['text'],
  },
  sensitive: true,
};

async function handleKeyboardType(args: Record<string, unknown>): Promise<string> {
  return invokeCu('cu_keyboard_type', args);
}

/** keyboard_press — 按一组键（修饰键 + 主键） */
const keyboardPressDef: ToolDefinition = {
  name: 'keyboard_press',
  description:
    '按一组键（典型场景：cmd+c / ctrl+shift+t / esc / enter / f5 等）。'
    + 'keys 是字符串数组，依次为修饰键 + 主键。'
    + '支持的键：cmd/ctrl/shift/alt/meta、enter/return、esc/escape、tab、space、backspace、delete、'
    + '上下左右(up/down/left/right)、home/end/pageup/pagedown、f1-f12、单字符（如 "c"、"a"）。',
  parameters: {
    type: 'object',
    properties: {
      keys: {
        type: 'array',
        items: { type: 'string' },
        description: '键序列，例如 ["cmd","c"]、["ctrl","shift","p"]、["esc"]',
      },
    },
    required: ['keys'],
  },
  sensitive: true,
};

async function handleKeyboardPress(args: Record<string, unknown>): Promise<string> {
  return invokeCu('cu_keyboard_press', args);
}

/** focus_window — 把指定应用 / 窗口拉到前台 */
const focusWindowDef: ToolDefinition = {
  name: 'focus_window',
  description:
    '把指定应用拉到前台（激活）。macOS 上首选传 app_name '
    + '（如 "DingTalk" / "WeChat" / "Calculator" / "Safari"），走 AppleScript activate 更靠谱；'
    + '也可以传 window_id（从 list_windows 拿）由 Rust 端反查 app_name。至少给一个。',
  parameters: {
    type: 'object',
    properties: {
      app_name: { type: 'string', description: '应用的英文 / 系统名，如 "DingTalk", "WeChat", "Calculator"' },
      window_id: { type: 'number', description: '可选：从 list_windows 拿到的 id' },
    },
    required: [],
  },
  sensitive: true,
};

async function handleFocusWindow(args: Record<string, unknown>): Promise<string> {
  return invokeCu('cu_focus_window', args);
}

/** computer_use 工具的统一 invoke 包装：把 args 透传到 Rust 端，返回成功/失败字符串 */
async function invokeCu(command: string, args: Record<string, unknown>): Promise<string> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return `错误：当前不在桌面应用里，${command} 不可用`;
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke(command, { args });
    return `${command} 执行成功`;
  } catch (err) {
    return `${command} 失败：${(err as { message?: string }).message || String(err)}`;
  }
}

/** get_active_window — 当前聚焦窗口 */
const getActiveWindowDef: ToolDefinition = {
  name: 'get_active_window',
  description:
    '获取当前聚焦窗口的信息（标题 / 应用名 / 位置 / 尺寸）。'
    + '比 list_windows 轻量；当你只关心"用户当前在哪个 app"时用这个。',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  sensitive: true,
};

async function handleGetActiveWindow(): Promise<string> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return '错误：当前不在桌面应用里，get_active_window 不可用';
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const w = await invoke<{
      id: number; title: string; appName: string;
      x: number; y: number; width: number; height: number;
      isFocused: boolean;
    } | null>('cu_get_active_window');
    if (!w) return '当前没有聚焦的窗口';
    return `[${w.id}] ${w.appName} · ${w.title} - ${w.width}×${w.height} @ (${w.x}, ${w.y})`;
  } catch (err) {
    return `查询聚焦窗口失败：${(err as { message?: string }).message || String(err)}`;
  }
}

/** 16. delegate_to_employee — sub-agent 委派 */
/**
 * v0.3.0：invoke_skill — 让模型主动调用当前角色挂着的某个 skill。
 *
 * 配合 buildSystemPrompt 的 L1 skill 索引段：模型从索引看到有哪些 skill +
 * 各自的 whenToUse 触发场景，识别匹配时通过此工具调用。
 *
 * handler 由 runtime 注入（需要访问 this.role.skills + invokeSkillByModel 逻辑）。
 *
 * Gate 三层（在 runtime executeTool 特判里）：
 *   - find skill by slug，找不到返回错误（列出可用）
 *   - disableModelInvocation === true → denied
 *   - sideEffects === 'high' → 不立即执行，登记 pendingSkillConfirms 等用户 UI 确认
 *   - 其他：渲染 promptTemplate + 拼 outputFormat 作为 tool result 返回
 */
const invokeSkillDef: ToolDefinition = {
  name: 'invoke_skill',
  description:
    '主动调用当前角色挂着的某个 skill（system prompt L1 索引里列了的那些）。'
    + '使用条件：用户当前需求**明确匹配**某 skill 的 "何时用" 描述。不匹配就别硬调，正常对话即可。'
    + '调用后 runtime 会按 sideEffects 决定是 silent 跑 / 等用户偏好 / 弹用户确认；'
    + 'skill 的 promptTemplate 渲染结果会以 tool result 形式返回给你，你基于此继续完成任务。'
    + '注意：slug 不含 / 前缀（"tour" 而非 "/tour"），params 按 skill 参数 name 填字符串值（无参可省略）。',
  parameters: {
    type: 'object',
    properties: {
      slug: {
        type: 'string',
        description: '要调用的 skill 的 slug，不含 / 前缀。例如索引里写 "/tour" 就传 "tour"',
      },
      params: {
        type: 'object',
        description: '传给 skill promptTemplate 的参数键值对（按 skill.parameters 定义的 name 填）。无参 skill 可省略或传 {}',
        additionalProperties: { type: 'string' },
      },
    },
    required: ['slug'],
  },
  sensitive: false, // 不走通用 PermissionDialog；gate 在 sideEffects 里更精细
};

/**
 * v0.4 H：spawn_subagent — ephemeral sub-runtime（对标 Claude Code Agent tool）。
 *
 * 与 delegate_to_employee 区别：
 *   - delegate_to_employee 要求目标 employee 已存在 + 用 target 自己的角色/记忆
 *   - spawn_subagent 复用当前角色 + 当前 llm config + 临时 employee（隔离 messages）
 *     适合做 isolated exploratory work（不污染主对话上下文）
 *
 * subagent_type：
 *   - "explore" → sub 内部强制 plan 模式（只 read-only 工具），适合做调研而不动状态
 *   - "general" → sub 继承父的权限模式，能动东西
 */
/**
 * v0.4-L: MCP resources 读取工具
 * 让 agent 查询 + 读取 MCP server 暴露的"文档/知识库"条目（resources 而非 tools）。
 * 命名：built-in 工具（不像 mcp:server:tool 动态命名），固定 mcp_list_resources / mcp_read_resource。
 */
const mcpListResourcesDef: ToolDefinition = {
  name: 'mcp_list_resources',
  description:
    '列出当前所有 MCP server 暴露的 resources（文档 / 知识库 / 结构化数据条目）。'
    + 'resource 不是 tool — tool 是"做事"，resource 是"读东西"。'
    + '用在：想知道 MCP server 暴露了哪些可读的内容，再用 mcp_read_resource 拿具体内容。'
    + '返回 [{server, uri, name?, description?, mimeType?}] 数组。'
    + '若用户没配 MCP server（settings.mcpServers 空）或 server 不支持 resources，返回空数组。',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  sensitive: false,
};

const mcpReadResourceDef: ToolDefinition = {
  name: 'mcp_read_resource',
  description:
    '读取某 MCP server 某 uri 的 resource 内容。先调 mcp_list_resources 拿到 server + uri 再调本工具。'
    + '返回 MCP 协议 ReadResourceResult：contents 数组，每条带 uri + mimeType + text 或 blob (base64)。'
    + '达客只处理 text 内容；blob (binary) 类型返回 "[binary content, length N bytes]"。',
  parameters: {
    type: 'object',
    properties: {
      server: { type: 'string', description: 'MCP server 名（从 mcp_list_resources 返回的 server 字段）' },
      uri: { type: 'string', description: 'resource uri（从 mcp_list_resources 返回的 uri 字段）' },
    },
    required: ['server', 'uri'],
  },
  sensitive: true,
};

/**
 * v0.5-γ: Dynamic Workflows — JS 脚本驱动 orchestrate 多 agent（对标 CC Workflows）
 *
 * Agent 收到用户复杂任务（codebase audit / 多源研究 / 跨多 file 并发处理）时，写一段
 * JS 用 wf API 编排，调本工具执行。wf API:
 *   - wf.spawnAgent({task, type?, tools?}) → Promise<{result, durationMs, error?}>
 *   - wf.parallel(items, fn) → Promise.all 并发
 *   - wf.log/warn/checkpoint(...args) → 进 transcript
 *   - wf.maxConcurrent (16) / wf.maxTotal (1000) — 内置硬上限
 * 脚本 wrap 在 async fn body 里跑，可顶层 await，return 值作为 workflow 最终 result。
 */
// v0.5.1-I: ToolSearch 用 — lazy 模式 agent 用这 2 个 meta-tool 替代直接调用 MCP tools
const mcpSearchToolsDef: ToolDefinition = {
  name: 'mcp_search_tools',
  description:
    'v0.5.1-I lazy MCP 模式专用：列已连接 MCP server 的工具 catalog（仅 server + name + 截断 description，无完整 schema）。'
    + 'query 可选 — 空时列全部；非空时按 server/name/description 子串过滤（case-insensitive）。'
    + '通过此工具发现可用 MCP 工具后，再用 mcp_invoke_tool 调用。lazy 模式禁了直接调用 mcp:<server>:<tool>。',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '可选过滤词（子串匹配 server/name/description）' },
    },
    required: [],
  },
  sensitive: false,
};

const mcpInvokeToolDef: ToolDefinition = {
  name: 'mcp_invoke_tool',
  description:
    'v0.5.1-I lazy MCP 模式专用：调用某 MCP server 的具体 tool。先用 mcp_search_tools 拿 server+name，再调本 tool。'
    + 'args 严格按 MCP server 提供的 inputSchema 给（用 mcp_search_tools 拿不到 schema 时，可先无参试调，看错误返回再补）。',
  parameters: {
    type: 'object',
    properties: {
      server: { type: 'string', description: 'MCP server name（mcp_search_tools 返回的 server 字段）' },
      name: { type: 'string', description: 'MCP tool name（mcp_search_tools 返回的 name 字段）' },
      args: { type: 'object', description: '调用参数（按 MCP tool 的 inputSchema），默认 {}' },
    },
    required: ['server', 'name'],
  },
  sensitive: true,
};

const saveWorkflowScriptDef: ToolDefinition = {
  name: 'save_workflow_script',
  description:
    'v0.5-δ：把一段 workflow 脚本保存到 employee 的 .duck/workflows/saved/<name>.json，便于复用。'
    + '用在：跑出满意的 workflow 后保存为下次复用 → 用 run_saved_workflow(name) 即可重跑。'
    + 'name 必须 kebab-case（小写字母 + 数字 + 连字符），最长 60 字符。重名覆盖（runCount + 1）。',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'workflow 名（kebab-case，唯一）' },
      script: { type: 'string', description: 'JS 脚本源（同 run_workflow_script 格式）' },
      description: { type: 'string', description: '可选 UI 描述' },
    },
    required: ['name', 'script'],
  },
  sensitive: false,
};

const listSavedWorkflowsDef: ToolDefinition = {
  name: 'list_saved_workflows',
  description:
    'v0.5-δ：列出所有已保存的 workflow（.duck/workflows/saved/*.json）。返回 [{name, description, runCount, createdAt, updatedAt}]。',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  sensitive: false,
};

const runSavedWorkflowDef: ToolDefinition = {
  name: 'run_saved_workflow',
  description:
    'v0.5-δ：跑一个已保存的 workflow。先用 list_saved_workflows 看有哪些。'
    + 'runCount 自动 +1，更新 updatedAt。',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: '已保存的 workflow name' },
    },
    required: ['name'],
  },
  sensitive: true,
};

const runWorkflowScriptDef: ToolDefinition = {
  name: 'run_workflow_script',
  description:
    'Dynamic Workflow：你写一段 JS 脚本（async body），通过 wf API orchestrate 几十-几百 sub-agent，'
    + '中间结果在脚本变量里不进你的上下文，runtime 后台执行，最后返回 result + transcript 摘要。'
    + '用在：1) codebase-wide audit（grep 80 个 endpoint）2) 多源 cross-check 调研（30 web sources）'
    + '3) 大规模处理（500 文件 migration / 100 paper extract）4) 多角度对抗式 review。'
    + '示例脚本：`const findings = await wf.parallel(files, async (f) => { return await wf.spawnAgent({type:"code-reviewer", task:"审 " + f}); }); return findings.filter(f => !f.error);`'
    + '上限：16 并发 / 1000 总 agent / 30 min 硬超时。不适合简单任务（直接 chat 或 spawn_subagent 即可）。',
  parameters: {
    type: 'object',
    properties: {
      script: {
        type: 'string',
        description: 'JS 脚本源（async 函数 body），可顶层 await wf.*，最后 return 值作为 workflow 结果',
      },
      description: {
        type: 'string',
        description: '可选：一句话描述这个 workflow 干啥，记进 transcript 便于 user 看',
      },
    },
    required: ['script'],
  },
  sensitive: true,
};

/**
 * v0.5-α: MCP SSE notifications drain（agent-facing）
 *
 * MCP server 通过 SSE 推送 server→client notifications（tool/resource list 改变 /
 * sampling 请求 / 长任务进度更新）。达客 Rust 侧 buffer 累计，agent 调本工具取走。
 * 仅在 spawn 时配了 sseUrl 的 server 上有数据。
 */
const mcpDrainNotificationsDef: ToolDefinition = {
  name: 'mcp_drain_notifications',
  description:
    'v0.5-α: 取走某 MCP server 累积的 server→client notifications。返回数组 [{jsonrpc, method, params}]。'
    + '只对配了 sseUrl 的 server 有数据（stdio + 纯 HTTP 没有 server-push channel）。'
    + '调用后 buffer 清空。常见场景：tool/resource list 变化通知 / 长任务 progress / sampling 请求。'
    + 'cap 200 条 FIFO，超出丢最旧的，所以应定期取（agent 用 schedule_wakeup 设定间隔）。',
  parameters: {
    type: 'object',
    properties: {
      server: { type: 'string', description: 'MCP server 名（在 mcpServers 配置里）' },
    },
    required: ['server'],
  },
  sensitive: false,
};

const mcpListPromptsDef: ToolDefinition = {
  name: 'mcp_list_prompts',
  description:
    '列出当前所有 MCP server 暴露的 prompts（templated prompt，server 提供的"现成 prompt 模板"，'
    + '可带参数）。和 skill 不同：skill 是达客内部 user 定义的；mcp prompt 是 MCP server 上游提供的。'
    + '用在：想知道 MCP server 提供了哪些可用 prompt 模板，再用 mcp_use_prompt 渲染拿到 messages。'
    + '返回 [{server, name, description?, arguments?}] 数组。',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  sensitive: false,
};

const mcpUsePromptDef: ToolDefinition = {
  name: 'mcp_use_prompt',
  description:
    '渲染 MCP server 上某 prompt 模板，传入参数后返回 messages 数组。'
    + '返回 MCP 协议 GetPromptResult 的 messages 字段（[{role, content:{type,text}}]）。'
    + '你可以拼到自己当前思考中作为 reference / 模板。注意：本工具不"执行" prompt，只渲染并返回文本。',
  parameters: {
    type: 'object',
    properties: {
      server: { type: 'string', description: 'MCP server 名（从 mcp_list_prompts 返回的 server 字段）' },
      name: { type: 'string', description: 'prompt 名（从 mcp_list_prompts 返回的 name 字段）' },
      args: {
        type: 'object',
        description: '可选；prompt 参数键值对（按 arguments schema 填）',
        additionalProperties: { type: 'string' },
      },
    },
    required: ['server', 'name'],
  },
  sensitive: false,
};

/**
 * v0.4 I：schedule_wakeup — autonomous 定时唤醒（对标 Claude Code ScheduleWakeup）
 */
const scheduleWakeupDef: ToolDefinition = {
  name: 'schedule_wakeup',
  description:
    'Schedule 未来某时刻给当前 employee 发一条 user message 触发 agent 唤醒。'
    + '用在：1) 用户说"30 分钟后提醒我做 X" → schedule once；'
    + '2) 用户说"每天早 9 点报告" → schedule recurring；'
    + '3) 长任务等外部异步完成（部署/CI）→ 30s 后唤醒自己 check。'
    + 'fireAtMs 是绝对 ms timestamp，应基于 current_datetime + delta 算出（如 now + 30 * 60 * 1000）。'
    + 'recurrenceMs 可选填 — 填了表示每 X ms 重复；最小 60000（1 min），防 spam。'
    + 'fire 时 App 守护进程查 due → 注入 user message 到 employee runtime（runtime 必须在缓存里，'
    + '即用户最近至少切到过该 employee 一次；v0.4 minimal 限制）。',
  parameters: {
    type: 'object',
    properties: {
      fireAtMs: {
        type: 'number',
        description: '触发的绝对 ms timestamp（Date.now() 兼容）',
      },
      prompt: {
        type: 'string',
        description: '触发时发给 employee 的 user message',
      },
      recurrenceMs: {
        type: 'number',
        description: '可选；填了表示每 X ms 重复；最小 60000（1 min）。与 cronExpr 二选一',
      },
      cronExpr: {
        type: 'string',
        description: 'v0.4-J 可选；5-field crontab 字符串（"min hour dom month dow"，例 "0 9 * * 1-5" = 工作日早 9 点）。比 recurrenceMs 更灵活，二选一；都填则 cronExpr 优先',
      },
      description: {
        type: 'string',
        description: '可选；UI 列表里识别的简短描述',
      },
    },
    required: ['fireAtMs', 'prompt'],
  },
  sensitive: true,
};

const spawnSubagentDef: ToolDefinition = {
  name: 'spawn_subagent',
  description:
    'Fork 一个 ephemeral sub-runtime 跑 isolated 任务 — 不污染你当前对话上下文。'
    + 'sub 用你同样的角色 + 模型 + 工具，但消息流隔离（sub 看不到你之前的对话，你也只拿到 sub 的最终结果）。'
    + '用在：1) 调研/探索性任务（不想让 web_search/grep 一堆结果塞满你的 context）；'
    + '2) explore 子类型在 read-only 下做无副作用调研；'
    + '3) 想测试一个想法但不想污染主对话历史。'
    + '与 delegate_to_employee 区别：不需要目标员工已存在，复用当前角色 + ephemeral employee 隔离 messages。'
    + 'subagent_type："explore" 强制 plan 模式只读；"general" 继承父权限模式（默认 general）。',
  parameters: {
    type: 'object',
    properties: {
      task: {
        type: 'string',
        description: '给 sub 跑的完整任务描述。给足上下文，sub 看不到你之前的对话',
      },
      subagent_type: {
        type: 'string',
        description:
          'sub 类型，决定 sub 的人设 + 默认权限模式：'
          + ' "general"（默认，继承父权限模式）'
          + ' / "explore"（强制 plan 模式做无副作用调研）'
          + ' / "researcher"（plan 模式 + 重点 web_search/fetch 多源比对）'
          + ' / "code-reviewer"（plan 模式 + 重点 grep/read 给出审查意见）'
          + ' / "planner"（plan 模式 + 用 todo_write 出可执行 plan 让 user 决定执行）',
        enum: ['explore', 'general', 'researcher', 'code-reviewer', 'planner'],
      },
      run_in_background: {
        type: 'boolean',
        description: 'v0.4-T2：true → 后台跑，立即返回 subId 不等结束（用于 sub 任务耗时 >30s 时）；false（默认）→ 同步 await sub 完成再返回。后台模式下 user 可继续聊，agent 自己 schedule_wakeup 或 user 触发 read_subagent_status 查进度',
      },
      isolation: {
        type: 'string',
        description:
          'v0.5.1-N：子 agent 隔离模式（对标 CC isolation:worktree）：'
          + ' "inherit"（默认）— sub 跟父共享 cwd / git working tree'
          + ' / "worktree" — sub 跑在独立 git worktree（`git worktree add`），改动隔离不污染主分支；'
          + ' sub 结束后 git status 干净 → 删 worktree；有改动 → 保留路径返给你，可手动 cherry-pick 或 git worktree remove。'
          + ' 适用：试验性 refactor / 让 sub 改代码但不想合并就先看效果。',
        enum: ['inherit', 'worktree'],
      },
      persona_name: {
        type: 'string',
        description:
          'v0.8（实验区角色飞轮）：给这个临时成员起个有辨识度的名字（如「财报分析师」「文案打磨师」）。'
          + '起名后活动流会显示真名而非匿名，用户也能一键「另存为角色」沉淀进团队。'
          + '当你为一类「以后可能反复用到」的子任务造 worker 时，强烈建议起名 + 配 persona_prompt。',
      },
      persona_prompt: {
        type: 'string',
        description:
          'v0.8（实验区角色飞轮）：这个临时成员的人设/专长说明（system prompt），会注入 sub。'
          + '与 persona_name 配套使用 —— 写清它的视角、专业、工作方式，越像一个可复用的角色越好。',
      },
    },
    required: ['task'],
  },
  sensitive: true,
};

const readSubagentStatusDef: ToolDefinition = {
  name: 'read_subagent_status',
  description:
    'v0.4-T2：读后台 sub-agent 的状态 + 结果。返回 { subagent_id, type, task, status, result, error, duration_ms }。'
    + 'status："running" / "done" / "error" / "killed"。done 时 result 为 sub 最终答复；error 时 error 是错误描述。'
    + '用法：spawn_subagent 用 run_in_background:true 拿 subagent_id → 后续调本工具查进度。'
    + '别频繁 poll（每次 ≥ 10s 间隔），用 schedule_wakeup 控制节奏。',
  parameters: {
    type: 'object',
    properties: {
      subagent_id: { type: 'string', description: 'spawn_subagent 返回的后台 subagent_id' },
    },
    required: ['subagent_id'],
  },
  sensitive: false,
};

const killSubagentDef: ToolDefinition = {
  name: 'kill_subagent',
  description:
    'v0.4-T2：显式 kill 某后台 sub-agent。已完成的 sub 调本工具无副作用。'
    + '用在：sub 跑得太久确认不需要 / sub 明显挂了 / user 主动叫停。',
  parameters: {
    type: 'object',
    properties: {
      subagent_id: { type: 'string', description: 'spawn_subagent 返回的后台 subagent_id' },
    },
    required: ['subagent_id'],
  },
  sensitive: true,
};

const listSubagentsDef: ToolDefinition = {
  name: 'list_subagents',
  description:
    'v0.4-T2：列出当前所有 bg sub-agent（含 running / done / error / killed）。返回数组 [{subagent_id, type, task 前 60 字, status, started_at_ms, duration_ms}]。',
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },
  sensitive: false,
};

const delegateDef: ToolDefinition = {
  name: 'delegate_to_employee',
  description:
    '把一个子任务委派给另一位员工去做。目标员工会独立执行（有自己的角色、记忆、工具集），执行完会返回完整答复。'
    + '用在：1) 当前任务超出你的专业范围；2) 需要平行处理多个独立子任务；3) 想让专门角色（如"研究员"）先做调研再给你。'
    + '别用它做你自己能做的事，避免死循环。',
  parameters: {
    type: 'object',
    properties: {
      employee_id: {
        type: 'string',
        description: '目标员工的 id，从用户告诉你的或 todo 里获得',
      },
      employee_name: {
        type: 'string',
        description: '或者目标员工的名字（模糊匹配也行）',
      },
      task: {
        type: 'string',
        description: '要他做的具体事情，一段完整的描述，给他足够的上下文',
      },
    },
    required: ['task'],
  },
  sensitive: true,
};

// ========== handlers（无状态的）==========

/** 工位锚定：相对路径（非 `/` 非 `~` 开头）解析到工位下；无工位或已绝对则原样返回。
 *  在注册表 wrapper 层调用，handler 本体保持无状态。 */
export function anchorToWorkspace(p: unknown, workspaceDir?: string): unknown {
  if (typeof p !== 'string' || !workspaceDir) return p;
  const t = p.trim();
  if (!t || t.startsWith('/') || t === '~' || t.startsWith('~/')) return p;
  return `${workspaceDir.replace(/\/+$/, '')}/${t.replace(/^\.\//, '')}`;
}

/** 把 args 里指定的路径参数按工位锚定后返回新 args（不改原对象）。 */
function withAnchoredArgs(
  args: Record<string, unknown>,
  ctx: ToolContext,
  keys: string[],
): Record<string, unknown> {
  if (!ctx.workspaceDir) return args;
  const next = { ...args };
  for (const k of keys) next[k] = anchorToWorkspace(next[k], ctx.workspaceDir);
  return next;
}

async function handleReadFile(args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === 'string' ? args.path : '';
  if (!path) return '错误：path 参数为空';
  try {
    const { readBytesAbs, extractDocumentBytes, statPath, expandPath } = await import('./fs-local');
    const abs = await expandPath(path);
    const s = await statPath(abs);
    if (s.isDirectory) {
      return `错误：${abs} 是目录，不是文件。用 list_directory 列目录`;
    }
    if (s.size > 5 * 1024 * 1024) {
      return `错误：文件 ${abs} 太大（${(s.size / 1024 / 1024).toFixed(1)}MB），超过 5MB 上限`;
    }
    const bytes = await readBytesAbs(abs);
    const text = await extractDocumentBytes(abs, bytes);
    const trimmed = text.length > 60000
      ? text.slice(0, 60000) + `\n\n[... 原文 ${text.length} 字，截断至前 60000 ...]`
      : text;
    return `文件：${abs}\n大小：${s.size} 字节\n\n${trimmed}`;
  } catch (err) {
    return `读取失败：${(err as Error).message}`;
  }
}

async function handleListDirectory(args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === 'string' ? args.path : '';
  if (!path) return '错误：path 参数为空';
  try {
    const { listDirAbs } = await import('./fs-local');
    const listing = await listDirAbs(path);
    if (listing.entries.length === 0) {
      return `目录 ${listing.path} 是空的`;
    }
    const lines = listing.entries.map((e) => {
      const tag = e.isDirectory ? '[DIR]  ' : '[FILE] ';
      return `${tag}${e.name}`;
    });
    return `目录：${listing.path}\n共 ${listing.entries.length} 项\n\n${lines.join('\n')}`;
  } catch (err) {
    return `列目录失败：${(err as Error).message}`;
  }
}

async function handleWriteFile(args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === 'string' ? args.path : '';
  const content = typeof args.content === 'string' ? args.content : '';
  const modeArg = typeof args.mode === 'string' ? args.mode : 'overwrite';
  if (!path) return '错误：path 参数为空';
  if (!['overwrite', 'append', 'create'].includes(modeArg)) {
    return `错误：mode 只能是 overwrite / append / create，收到 ${modeArg}`;
  }
  try {
    const { writeTextFileAbs } = await import('./fs-local');
    const result = await writeTextFileAbs(path, content, {
      mode: modeArg as 'overwrite' | 'append' | 'create',
    });
    return `写入成功：${result.path}\n大小：${result.bytes} 字节\n${result.created ? '新文件' : '已存在文件已更新'}`;
  } catch (err) {
    return `写入失败：${(err as Error).message}`;
  }
}

async function handleEditFile(args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === 'string' ? args.path : '';
  const oldString = typeof args.old_string === 'string' ? args.old_string : '';
  const newString = typeof args.new_string === 'string' ? args.new_string : '';
  if (!path) return '错误：path 参数为空';
  if (!oldString) return '错误：old_string 参数为空';
  try {
    const { readTextFileAbs, writeTextFileAbs, expandPath } = await import('./fs-local');
    const abs = await expandPath(path);
    const original = await readTextFileAbs(abs);
    const occurrences = original.split(oldString).length - 1;
    if (occurrences === 0) {
      return `错误：文件里找不到 old_string，改都没法改`;
    }
    if (occurrences > 1) {
      return `错误：old_string 在文件里出现了 ${occurrences} 次，不唯一。带更多上下文让它只匹配一处`;
    }
    const next = original.replace(oldString, newString);
    await writeTextFileAbs(abs, next, { mode: 'overwrite' });
    const removedLines = oldString.split('\n').length;
    const addedLines = newString.split('\n').length;
    return `编辑成功：${abs}\n替换 1 处，-${removedLines}/+${addedLines} 行`;
  } catch (err) {
    return `编辑失败：${(err as Error).message}`;
  }
}

async function handleGlobFiles(args: Record<string, unknown>): Promise<string> {
  const root = typeof args.root === 'string' ? args.root : '';
  const pattern = typeof args.pattern === 'string' ? args.pattern : '';
  if (!root || !pattern) return '错误：root 和 pattern 都要填';
  try {
    const { globFiles } = await import('./fs-local');
    const paths = await globFiles(root, pattern);
    if (paths.length === 0) return `没找到匹配 "${pattern}" 的文件（root=${root}）`;
    return `找到 ${paths.length} 个文件：\n${paths.slice(0, 200).join('\n')}`;
  } catch (err) {
    return `查找失败：${(err as Error).message}`;
  }
}

async function handleGrepContent(args: Record<string, unknown>): Promise<string> {
  const root = typeof args.root === 'string' ? args.root : '';
  const pattern = typeof args.pattern === 'string' ? args.pattern : '';
  const glob = typeof args.glob === 'string' ? args.glob : undefined;
  const ignoreCase = args.ignore_case === true;
  if (!root || !pattern) return '错误：root 和 pattern 都要填';
  try {
    const { grepFiles } = await import('./fs-local');
    const matches = await grepFiles(root, pattern, { glob, ignoreCase });
    if (matches.length === 0) return `没有匹配 "${pattern}" 的行`;
    const lines = matches.map((m) => `${m.path}:${m.line}: ${m.text}`);
    return `匹配 ${matches.length} 行：\n${lines.join('\n')}`;
  } catch (err) {
    return `搜索失败：${(err as Error).message}`;
  }
}

async function handleRunCommand(args: Record<string, unknown>): Promise<string> {
  const command = typeof args.command === 'string' ? args.command : '';
  const workDir = typeof args.work_dir === 'string' ? args.work_dir : undefined;
  if (!command.trim()) return '错误：command 参数为空';

  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return '错误：当前不在桌面应用里，无法执行 shell 命令';
  }

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const result = await invoke<{
      stdout: string;
      stderr: string;
      exit_code: number | null;
      duration_ms: number;
      truncated: boolean;
      work_dir: string;
    }>('run_command', { command, workDir });

    const parts: string[] = [
      `命令：${command}`,
      `工作目录：${result.work_dir}`,
      `退出码：${result.exit_code ?? '未知'}`,
      `耗时：${result.duration_ms}ms`,
    ];
    if (result.stdout) parts.push(`\n---- stdout ----\n${result.stdout}`);
    if (result.stderr) parts.push(`\n---- stderr ----\n${result.stderr}`);
    if (result.truncated) parts.push('\n（输出已截断到 50KB）');
    return parts.join('\n');
  } catch (err) {
    const e = err as { kind?: string; message?: string } | string;
    if (typeof e === 'object' && e && 'message' in e) {
      return `命令执行失败（${e.kind || 'UNKNOWN'}）：${e.message}`;
    }
    return `命令执行失败：${String(err)}`;
  }
}

// ========== v0.4-T1: bash 后台执行 handlers ==========

interface BgSpawnInfo {
  bg_id: string;
  command: string;
  work_dir: string;
  started_at_ms: number;
}

interface BgOutputInfo extends BgSpawnInfo {
  status: 'running' | 'done' | 'killed';
  exit_code: number | null;
  stdout: string;
  stderr: string;
  duration_ms: number | null;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
}

interface BgListItem {
  bg_id: string;
  command: string;
  status: 'running' | 'done' | 'killed';
  started_at_ms: number;
  duration_ms: number | null;
  exit_code: number | null;
}

async function tauriInvokeBg<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    throw new Error('bg commands 只在桌面 app 下可用');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

async function handleRunCommandBg(args: Record<string, unknown>): Promise<string> {
  const command = typeof args.command === 'string' ? args.command : '';
  const work_dir = typeof args.work_dir === 'string' ? args.work_dir : undefined;
  if (!command.trim()) return '错误：command 参数为空';
  try {
    const info = await tauriInvokeBg<BgSpawnInfo>('run_command_bg', { command, workDir: work_dir });
    return `后台启动成功\nbg_id: ${info.bg_id}\n命令：${info.command}\n工作目录：${info.work_dir}\n启动时间：${new Date(info.started_at_ms).toLocaleString('zh-CN')}\n\n用 read_bg_output("${info.bg_id}") 读输出 / kill_bg_command("${info.bg_id}") 杀进程`;
  } catch (err) {
    const e = err as { kind?: string; message?: string };
    return `后台启动失败 (${e.kind || 'UNKNOWN'})：${e.message || String(err)}`;
  }
}

async function handleReadBgOutput(args: Record<string, unknown>): Promise<string> {
  const bg_id = typeof args.bg_id === 'string' ? args.bg_id : '';
  if (!bg_id) return '错误：bg_id 参数为空';
  try {
    const info = await tauriInvokeBg<BgOutputInfo>('bg_output', { bgId: bg_id });
    const parts: string[] = [
      `bg_id: ${info.bg_id}`,
      `命令：${info.command}`,
      `状态：${info.status}${info.exit_code !== null ? ` (exit_code=${info.exit_code})` : ''}`,
    ];
    if (info.duration_ms !== null) parts.push(`耗时：${info.duration_ms}ms`);
    if (info.stdout) {
      parts.push('', '--- stdout ---', info.stdout);
      if (info.stdout_truncated) parts.push('[stdout 已截断，超 256KB 保留最新]');
    }
    if (info.stderr) {
      parts.push('', '--- stderr ---', info.stderr);
      if (info.stderr_truncated) parts.push('[stderr 已截断，超 256KB 保留最新]');
    }
    if (!info.stdout && !info.stderr) {
      parts.push('', '(暂无输出)');
    }
    return parts.join('\n');
  } catch (err) {
    const e = err as { kind?: string; message?: string };
    return `读 bg 输出失败 (${e.kind || 'UNKNOWN'})：${e.message || String(err)}`;
  }
}

async function handleKillBgCommand(args: Record<string, unknown>): Promise<string> {
  const bg_id = typeof args.bg_id === 'string' ? args.bg_id : '';
  if (!bg_id) return '错误：bg_id 参数为空';
  try {
    await tauriInvokeBg<null>('bg_kill', { bgId: bg_id });
    return `已 kill bg 命令 ${bg_id}`;
  } catch (err) {
    const e = err as { kind?: string; message?: string };
    return `kill bg 失败 (${e.kind || 'UNKNOWN'})：${e.message || String(err)}`;
  }
}

async function handleListBgCommands(): Promise<string> {
  try {
    const list = await tauriInvokeBg<BgListItem[]>('bg_list');
    if (list.length === 0) return '当前没有后台命令';
    const lines = list.map((p) => {
      const tag = p.status === 'running' ? '[运行]' : p.status === 'done' ? `[完成 ${p.exit_code ?? '?'}]` : '[killed]';
      const dur = p.duration_ms !== null ? ` ${p.duration_ms}ms` : '';
      const cmdShort = p.command.length > 60 ? p.command.slice(0, 60) + '…' : p.command;
      return `${tag} ${p.bg_id}${dur}\n  ${cmdShort}`;
    });
    return `${list.length} 个后台命令：\n\n${lines.join('\n\n')}`;
  } catch (err) {
    const e = err as { kind?: string; message?: string };
    return `list bg 失败 (${e.kind || 'UNKNOWN'})：${e.message || String(err)}`;
  }
}

// ========== HTML 辅助 ==========

function stripHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ');
}

/** 从 HTML 里粗暴抽可读正文：去 script/style/nav/footer，剩下的纯文本 */
function extractReadableText(html: string): string {
  let s = html;
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, '');
  s = s.replace(/<nav[\s\S]*?<\/nav>/gi, '');
  s = s.replace(/<footer[\s\S]*?<\/footer>/gi, '');
  s = s.replace(/<header[\s\S]*?<\/header>/gi, '');
  s = s.replace(/<aside[\s\S]*?<\/aside>/gi, '');
  // 换行标签保留
  s = s.replace(/<\/(p|div|h[1-6]|li|tr|br|hr)>/gi, '\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = stripHtml(s);
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

// ========== 注册表 ==========

export const BUILTIN_TOOLS: Record<string, { def: ToolDefinition; handler?: ToolHandler }> = {
  // 网络
  web_search: {
    def: webSearch,
    handler: async (args) => handleWebSearch(args),
  },
  web_fetch: {
    def: webFetch,
    handler: async (args) => handleWebFetch(args),
  },
  // 记忆 & 时间
  save_note: {
    def: saveNote,
    // handler 由 runtime 注入（需要 employeeId + storage）
  },
  current_datetime: {
    def: currentDatetime,
    handler: async (args) => handleCurrentDatetime(args),
  },
  calculator: {
    def: calculator,
    handler: async (args) => handleCalculator(args),
  },
  // 达客自身知识库（dada 用，其他角色也能用）
  search_product_kb: {
    def: searchProductKbDef,
    handler: async (args) => handleSearchProductKb(args),
  },
  // 文件系统 —— wrapper 层做工位锚定（相对路径落到 ctx.workspaceDir 下）
  read_file: {
    def: readFileDef,
    handler: async (args, ctx) => handleReadFile(withAnchoredArgs(args, ctx, ['path'])),
  },
  list_directory: {
    def: listDirectoryDef,
    handler: async (args, ctx) => handleListDirectory(withAnchoredArgs(args, ctx, ['path'])),
  },
  write_file: {
    def: writeFileDef,
    handler: async (args, ctx) => handleWriteFile(withAnchoredArgs(args, ctx, ['path'])),
  },
  edit_file: {
    def: editFileDef,
    handler: async (args, ctx) => handleEditFile(withAnchoredArgs(args, ctx, ['path'])),
  },
  glob_files: {
    def: globFilesDef,
    handler: async (args, ctx) => handleGlobFiles(withAnchoredArgs(args, ctx, ['root'])),
  },
  grep_content: {
    def: grepContentDef,
    handler: async (args, ctx) => handleGrepContent(withAnchoredArgs(args, ctx, ['root'])),
  },
  // 执行 —— 未传 work_dir 时默认工位
  run_command: {
    def: runCommandDef,
    handler: async (args, ctx) => handleRunCommand(
      !args.work_dir && ctx.workspaceDir ? { ...args, work_dir: ctx.workspaceDir } : args,
    ),
  },
  // v0.4-T1: bash 后台执行套件 — handler 走 Tauri invoke
  run_command_bg: {
    def: runCommandBgDef,
    handler: async (args, ctx) => handleRunCommandBg(
      !args.work_dir && ctx.workspaceDir ? { ...args, work_dir: ctx.workspaceDir } : args,
    ),
  },
  read_bg_output: {
    def: readBgOutputDef,
    handler: async (args) => handleReadBgOutput(args),
  },
  kill_bg_command: {
    def: killBgCommandDef,
    handler: async (args) => handleKillBgCommand(args),
  },
  list_bg_commands: {
    def: listBgCommandsDef,
    handler: async () => handleListBgCommands(),
  },
  // 任务清单 — handler 由 runtime 注入（需要 employeeId）
  todo_add: { def: todoAddDef },
  todo_update: { def: todoUpdateDef },
  todo_list: { def: todoListDef },
  todo_write: { def: todoWriteDef }, // v0.4 G：原子替换
  // 委派 — handler 由 runtime 注入（需要访问全局 employees/roles + runtime factory）
  delegate_to_employee: { def: delegateDef },
  // v0.4 H：ephemeral sub-runtime — handler 由 runtime 注入
  spawn_subagent: { def: spawnSubagentDef },
  // v0.4-T2: bg sub-agent 查询 — handler 由 runtime 注入
  read_subagent_status: { def: readSubagentStatusDef },
  kill_subagent: { def: killSubagentDef },
  list_subagents: { def: listSubagentsDef },
  // v0.4 I：定时唤醒 — handler 由 runtime 注入（写 .duck/schedules.json）
  schedule_wakeup: { def: scheduleWakeupDef },
  // v0.4-L: MCP resources 读取（agent-facing built-in tools）
  mcp_list_resources: { def: mcpListResourcesDef },
  mcp_read_resource: { def: mcpReadResourceDef },
  // v0.4-N: MCP prompts agent 集成
  mcp_list_prompts: { def: mcpListPromptsDef },
  mcp_use_prompt: { def: mcpUsePromptDef },
  // v0.5-α: MCP SSE notifications drain
  mcp_drain_notifications: { def: mcpDrainNotificationsDef },
  // v0.5-γ: Dynamic Workflows
  run_workflow_script: { def: runWorkflowScriptDef },
  // v0.5-δ: saved workflows
  save_workflow_script: { def: saveWorkflowScriptDef },
  list_saved_workflows: { def: listSavedWorkflowsDef },
  run_saved_workflow: { def: runSavedWorkflowDef },
  // v0.5.1-I: ToolSearch lazy MCP（仅 settings.mcpLazyLoad=true 时注入到 agent；runtime.ts 控制）
  mcp_search_tools: { def: mcpSearchToolsDef },
  mcp_invoke_tool: { def: mcpInvokeToolDef },
  // v0.3.0：skill 智能调用 — handler 由 runtime 注入（需要访问 this.role.skills + pendingSkillConfirms）
  invoke_skill: { def: invokeSkillDef },
  // ===== v0.2.0 computer_use Phase 1（默认 OFF，不进 DEFAULT_ENABLED_TOOLS） =====
  screen_capture: {
    def: screenCaptureDef,
    handler: async (args) => handleScreenCapture(args),
  },
  list_windows: {
    def: listWindowsDef,
    handler: async () => handleListWindows(),
  },
  get_active_window: {
    def: getActiveWindowDef,
    handler: async () => handleGetActiveWindow(),
  },
  // ===== Phase 2：键鼠注入（默认 OFF）=====
  mouse_click: {
    def: mouseClickDef,
    handler: async (args) => handleMouseClick(args),
  },
  mouse_move: {
    def: mouseMoveDef,
    handler: async (args) => handleMouseMove(args),
  },
  mouse_drag: {
    def: mouseDragDef,
    handler: async (args) => handleMouseDrag(args),
  },
  mouse_scroll: {
    def: mouseScrollDef,
    handler: async (args) => handleMouseScroll(args),
  },
  keyboard_type: {
    def: keyboardTypeDef,
    handler: async (args) => handleKeyboardType(args),
  },
  keyboard_press: {
    def: keyboardPressDef,
    handler: async (args) => handleKeyboardPress(args),
  },
  focus_window: {
    def: focusWindowDef,
    handler: async (args) => handleFocusWindow(args),
  },
};

/** 默认每个角色启用的工具集（角色编辑器里可 override）*/
export const DEFAULT_ENABLED_TOOLS: string[] = [
  'web_search',
  'web_fetch',
  'save_note',
  'current_datetime',
  'calculator',
  'search_product_kb',
  'read_file',
  'list_directory',
  'write_file',
  'edit_file',
  'glob_files',
  'grep_content',
  'run_command',
  'run_command_bg', // v0.4-T1
  'read_bg_output',
  'kill_bg_command',
  'list_bg_commands',
  'todo_add',
  'todo_update',
  'todo_list',
  'todo_write', // v0.4 G：原子替换工具，推荐优先用
  'delegate_to_employee',
  'spawn_subagent', // v0.4 H：ephemeral sub-runtime
  'read_subagent_status', // v0.4-T2
  'kill_subagent',
  'list_subagents',
  'schedule_wakeup', // v0.4 I：autonomous 定时唤醒
  'mcp_list_resources', // v0.4-L: MCP resources 列表
  'mcp_read_resource', // v0.4-L: MCP resource 读取
  'mcp_list_prompts', // v0.4-N: MCP prompts 列表
  'mcp_use_prompt', // v0.4-N: MCP prompt 渲染
  'mcp_drain_notifications', // v0.5-α: MCP SSE notifications drain
  'run_workflow_script', // v0.5-γ: Dynamic Workflows
  'save_workflow_script', // v0.5-δ: saved workflows
  'list_saved_workflows',
  'run_saved_workflow',
  // v0.3.0：skill 智能调用 — 所有角色默认开（即使角色没挂 skill 也无害，
  // 模型看 L1 索引发现是空就不会调）
  'invoke_skill',
  // v0.2.0 computer_use read-only 三件套（看屏幕，不动屏幕）—— 默认开
  // sensitive: true 仍带 PermissionDialog，用户每次调用可拒。
  // 键鼠注入类（mouse_*/ keyboard_*/ focus_window）默认 OFF，要在 RoleEditor 手动加。
  'screen_capture',
  'list_windows',
  'get_active_window',
];

/**
 * v0.2.0 cu read-only 三件套 —— 任何角色 + 任何权限模式都自动并入。
 * 看屏幕 / 列窗口 / 拿活跃窗口；不改动屏幕状态。
 * 即使角色 role.tools 显式没列（如凉子陪聊），也并入，否则用户切了员工就用不了 cu。
 */
export const CU_READ_TOOLS: string[] = [
  'screen_capture',
  'list_windows',
  'get_active_window',
];

/**
 * v0.2.0 cu 写控工具集 —— 在 auto-edit / yolo 模式下并入工具列表。
 * 这些工具会真改动用户屏幕（点击 / 输入 / 拖拽 / 滚动 / 切窗口），所以默认 suggest 模式下不放。
 */
export const CU_WRITE_TOOLS: string[] = [
  'mouse_click',
  'mouse_move',
  'mouse_drag',
  'mouse_scroll',
  'keyboard_type',
  'keyboard_press',
  'focus_window',
];

/**
 * v0.4 F：Plan mode 准入清单 —— read-only 工具集。
 * Plan 模式下 resolveEnabledTools 严格 intersect 这个集合（含 CU_READ_TOOLS），
 * 不让 agent 调任何能改状态的工具（write/edit/run_command/save_note/delegate/cu_write）。
 *
 * 设计原则：user 进 Plan 模式 = 明确表态"只调研/规划，不动东西"。
 * 让 agent 做完计划后 user 切回 auto-edit 再执行。
 */
export const PLAN_MODE_READ_ONLY_TOOLS: string[] = [
  // 网络只读
  'web_search',
  'web_fetch',
  // 本地只读
  'read_file',
  'list_directory',
  'glob_files',
  'grep_content',
  // 计算 / 时间 / 知识库
  'current_datetime',
  'calculator',
  'search_product_kb',
  // 任务规划本身就是 Plan mode 的核心动作
  'todo_add',
  'todo_update',
  'todo_list',
  'todo_write', // v0.4 G：原子替换工具同样允许 plan 模式（不动外部状态）
  // skill 调用（skill 内若用写工具仍由 skill 自身 allowedTools 控制 — 这里只放白名单 enable）
  'invoke_skill',
  // cu 只读三件套（看屏幕但不动）已在 CU_READ_TOOLS，下面 resolveEnabledTools 合并
];

/**
 * 解析「当前 runtime 真启用的工具名单」—— 纯函数，便于单测。
 *
 * 规则（无论 role.tools 写不写）：
 * - base = role.tools ?? DEFAULT_ENABLED_TOOLS
 * - plan 模式：base ∩ PLAN_MODE_READ_ONLY_TOOLS ∪ CU_READ_TOOLS。短路 — 不并入 cu_write
 * - 非 plan 任何模式：base ∪ CU_READ_TOOLS（cu 看屏幕永远在）
 * - 非 plan 且不是 suggest：再 ∪ CU_WRITE_TOOLS（鼠标键盘 + focus_window 解锁）
 *
 * 注：yolo 跳过 PermissionDialog + plan 模式自动放行的逻辑在 App 层
 * （requestPermission 短路），不在 runtime。
 */
export function resolveEnabledTools(
  roleTools: string[] | undefined,
  mode: 'suggest' | 'auto-edit' | 'yolo' | 'plan',
): string[] {
  const base = roleTools ?? DEFAULT_ENABLED_TOOLS;
  if (mode === 'plan') {
    const readOnly = new Set<string>(PLAN_MODE_READ_ONLY_TOOLS);
    const set = new Set<string>();
    for (const n of base) {
      if (readOnly.has(n)) set.add(n);
    }
    for (const n of CU_READ_TOOLS) set.add(n);
    return [...set];
  }
  const set = new Set<string>(base);
  for (const n of CU_READ_TOOLS) set.add(n);
  if (mode !== 'suggest') {
    for (const n of CU_WRITE_TOOLS) set.add(n);
  }
  return [...set];
}

/** 把工具定义转成 OpenAI function calling 格式 */
export function toOpenAITools(enabledNames: string[]): Array<{
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: ToolParameterSchema;
  };
}> {
  return enabledNames
    .map((n) => BUILTIN_TOOLS[n]?.def)
    .filter((d): d is ToolDefinition => !!d)
    .map((d) => ({
      type: 'function' as const,
      function: {
        name: d.name,
        description: d.description,
        parameters: d.parameters,
      },
    }));
}

export function getToolDef(name: string): ToolDefinition | undefined {
  return BUILTIN_TOOLS[name]?.def;
}
