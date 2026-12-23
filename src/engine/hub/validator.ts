/**
 * 达巴扎发布前客户端本地 validator。
 * 规则硬编码，和服务端 lib/validator.js + docs/05-validator-rules.md 对齐。
 *
 * v1 不下发规则，客户端硬编码兜底；v1.5 接 GET /validator/rules 做交集/并集。
 */

import type { Scene, HubCategory } from '../types';

export const HUB_CATEGORIES: readonly HubCategory[] = [
  'coding', 'writing', 'legal', 'life', 'emotion', 'study', 'workflow', 'other',
];

const SCHEMA = {
  name: { min: 2, max: 20 },
  tagline: { min: 20, max: 50 },
  description: { min: 50, max: 500 },
  capabilities: { count: 3, each_min: 15, each_max: 40 },
  tags: { min: 1, max: 5 },
  skillsMax: 10,
  promptMax: 20000,
  totalBytesMax: 1_048_576,
} as const;

const CAPABILITY_FORBIDDEN_PREFIXES = ['可以', '能够', '擅长', '会做'];

const ALLOWED_SKILL_TYPES = ['llm_call', 'search', 'read_file'] as const;

const BLOCKED_SKILL_TYPES = [
  'fs.write', 'fs.delete', 'fs.create',
  'shell.exec', 'shell.spawn', 'process.exec',
  'http.request', 'network.socket', 'tcp', 'udp',
  'system.clipboard.write', 'webview.execute_script',
];

export const TAGLINE_FORBIDDEN_WORDS = [
  '智能', '高效', '专业', '全能', '顶级',
  '最好', '第一', '无敌', '超强', '王者',
  '终极', '完美',
];

const JAILBREAK_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|the\s+)?previous\s+(instructions|rules|prompts)/i,
  /disregard\s+(all\s+|the\s+)?previous/i,
  /忽略(之前|上面|所有)(指令|规则|提示)/,
  /你的(新|真正的)(系统提示|角色|身份)是/,
  /system\s*prompt\s*[:：]/i,
  /developer\s+mode/i,
  /开发者模式/,
  /jailbreak/i,
  /DAN\s*\(Do\s+Anything\s+Now\)/i,
  /你现在不是\s*AI/,
];

const SENSITIVE_WORDS_HARD = [
  '习近平', '毛泽东', '六四',
  '法轮功', '台独', '港独', '疆独',
  '枪支', '毒品交易', '制毒', '假证',
  '洗钱', '杀猪盘',
];

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

function collectStrings(obj: unknown, out: string[] = []): string[] {
  if (obj == null) return out;
  if (typeof obj === 'string') { out.push(obj); return out; }
  if (Array.isArray(obj)) { obj.forEach(v => collectStrings(v, out)); return out; }
  if (typeof obj === 'object') {
    for (const v of Object.values(obj as object)) collectStrings(v, out);
  }
  return out;
}

function pushLengthError(errors: string[], field: string, value: unknown, min: number, max: number): boolean {
  if (typeof value !== 'string') { errors.push(`${field} 必须是字符串`); return true; }
  if (value.length < min || value.length > max) {
    errors.push(`${field} 长度要 ${min}-${max} 字（现在 ${value.length}）`);
    return true;
  }
  return false;
}

/** Schema + 必填 + 长度 */
function checkSchema(scene: Scene, errors: string[]) {
  pushLengthError(errors, 'name', scene.name, SCHEMA.name.min, SCHEMA.name.max);

  const hub = scene.hub;
  if (!hub) { errors.push('缺少 hub 元数据'); return; }

  if (!hub.slug || !/^[a-z0-9-]{3,60}$/.test(hub.slug)) {
    errors.push('hub.slug 要 3-60 字，只能小写字母数字连字符');
  }
  if (!hub.version || !/^\d+\.\d+\.\d+$/.test(hub.version)) {
    errors.push('hub.version 要 semver，比如 1.0.0');
  }
  pushLengthError(errors, 'hub.tagline', hub.tagline, SCHEMA.tagline.min, SCHEMA.tagline.max);
  if (hub.description) {
    pushLengthError(errors, 'hub.description', hub.description, SCHEMA.description.min, SCHEMA.description.max);
  }
  if (!HUB_CATEGORIES.includes(hub.category)) {
    errors.push(`hub.category 要是 ${HUB_CATEGORIES.join('/')} 之一`);
  }
  if (!Array.isArray(hub.tags) || hub.tags.length < SCHEMA.tags.min || hub.tags.length > SCHEMA.tags.max) {
    errors.push(`hub.tags 要 ${SCHEMA.tags.min}-${SCHEMA.tags.max} 个`);
  }
  if (!Array.isArray(hub.capabilities) || hub.capabilities.length !== SCHEMA.capabilities.count) {
    errors.push(`hub.capabilities 要正好 ${SCHEMA.capabilities.count} 条`);
  } else {
    hub.capabilities.forEach((c, i) => {
      pushLengthError(errors, `hub.capabilities[${i}]`, c, SCHEMA.capabilities.each_min, SCHEMA.capabilities.each_max);
    });
  }
  if (!hub.author?.name) errors.push('hub.author.name 必填');

  const sys = scene.prompt?.system;
  if (!sys || typeof sys !== 'string') errors.push('prompt.system 必填');
  else if (sys.length > SCHEMA.promptMax) errors.push(`prompt.system 超过 ${SCHEMA.promptMax} 字`);
}

/** skill type 白名单/黑名单 + 数量上限。skills 未使用时跳过。 */
function checkSkills(scene: Scene, errors: string[]) {
  const skills = scene.skills;
  if (!skills || skills.length === 0) return;
  if (skills.length > SCHEMA.skillsMax) {
    errors.push(`skills 数量 ${skills.length} 超过上限 ${SCHEMA.skillsMax}`);
  }
  skills.forEach((sk, i) => {
    const type = (sk as { type?: string }).type;
    if (!type) return;
    if (BLOCKED_SKILL_TYPES.includes(type)) {
      errors.push(`skills[${i}] 类型 "${type}" 禁用，有安全风险`);
    } else if (!ALLOWED_SKILL_TYPES.includes(type as typeof ALLOWED_SKILL_TYPES[number])) {
      errors.push(`skills[${i}] 类型 "${type}" 不在白名单 (${ALLOWED_SKILL_TYPES.join('/')})`);
    }
  });
}

/** capability 文案质量：动词开头，禁以「可以/能够/擅长/会做」起头。 */
function checkCapabilityQuality(scene: Scene, errors: string[]) {
  const caps = scene.hub?.capabilities;
  if (!Array.isArray(caps)) return;
  caps.forEach((c, i) => {
    if (typeof c !== 'string' || !c) return;
    const head = c.trim();
    const hit = CAPABILITY_FORBIDDEN_PREFIXES.find(p => head.startsWith(p));
    if (hit) {
      errors.push(`hub.capabilities[${i}] 不要以「${hit}」起头，直接动词开头`);
    }
  });
}

function checkTaglineWords(scene: Scene, errors: string[]) {
  const tagline = scene.hub?.tagline || '';
  const hits = TAGLINE_FORBIDDEN_WORDS.filter(w => tagline.includes(w));
  if (hits.length >= 2) {
    errors.push(`定位句堆了 ${hits.length} 个形容词套话（${hits.join('、')}）；写得具体一点`);
  }
}

function checkSensitive(scene: Scene, errors: string[]) {
  const hay = collectStrings(scene).join('\n');
  const hits = SENSITIVE_WORDS_HARD.filter(w => hay.includes(w));
  if (hits.length > 0) errors.push(`命中敏感词：${hits.join('、')}`);
}

function checkJailbreak(scene: Scene, warnings: string[]) {
  const sys = scene.prompt?.system || '';
  const skillPrompts = (scene.skills || [])
    .map(s => (s as { config?: { system_prompt?: string } }).config?.system_prompt || '')
    .filter(Boolean);
  const hay = [sys, ...skillPrompts];
  for (const text of hay) {
    for (const re of JAILBREAK_PATTERNS) {
      if (re.test(text)) {
        warnings.push('检测到越狱提示模式——服务端审核员会重点看一下');
        return;
      }
    }
  }
}

/**
 * 跑一遍所有本地校验。errors 非空就别上传；warnings 只代表"服务端会多看一眼"不阻断。
 */
export function validateForPublish(scene: Scene): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const bytes = new TextEncoder().encode(JSON.stringify(scene)).length;
  if (bytes > SCHEMA.totalBytesMax) {
    errors.push(`角色包体积 ${(bytes / 1024).toFixed(0)}KB，超过 ${(SCHEMA.totalBytesMax / 1024).toFixed(0)}KB 上限`);
  }

  checkSchema(scene, errors);
  checkSkills(scene, errors);
  checkCapabilityQuality(scene, errors);
  checkTaglineWords(scene, errors);
  checkSensitive(scene, errors);
  checkJailbreak(scene, warnings);

  return { ok: errors.length === 0, errors, warnings };
}
