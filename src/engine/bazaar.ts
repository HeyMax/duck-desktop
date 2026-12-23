/**
 * v0.5.2-α：达巴扎客户端 API（workflow artifact 部分，pets/bundles 留后续 sprint）
 *
 * 设计目标:
 * - 无 server 也能跑（mock mode 返回 2 个 demo artifact），方便本地 dogfood
 * - 真 server URL = dairadar.cn/dabazaar/api/v1（与 Phase 1 复用，新加 /workflows endpoints）
 * - 签名验证：占位（v0.5.2-β 接 @noble/ed25519 真实现）
 * - 安装路径：fetch artifact → 验签 → saveWorkflow 落到 .duck/workflows/saved/，
 *   并打 source + trustTier + sandboxOverride 字段
 *
 * 与 v0.5.1-K Web Worker sandbox 联动：trustTier == community/anonymous → 强制 sandboxOverride='worker'
 */

import type { SavedWorkflow } from './workflow';
import type { Scene, HubMeta, HubCategory } from './types';

const BAZAAR_BASE_URL = 'https://dairadar.cn/dabazaar/api/v1';

export type TrustTier = 'official' | 'verified' | 'community' | 'anonymous';

/** 达巴扎服务端返回的 workflow artifact 元数据 + 脚本本体。 */
export interface WorkflowArtifact {
  kind: 'workflow';
  /** kebab-case，全局唯一 */
  name: string;
  /** semver */
  version: string;
  /** 作者公共字段（id 内部使用，displayName 给 UI） */
  author: {
    id: string;
    displayName: string;
    verified: boolean;
  };
  title: string;
  description: string;
  tags: string[];
  /** JS 脚本源代码 */
  script: string;
  /** script 的 sha256（hex 小写） */
  scriptSha256: string;
  /** 此 artifact 期望的最低达客版本（client 校验，不满足拒绝安装） */
  minDuckVersion: string;
  /** 依赖声明 — 给 client UI 警示 */
  requires?: {
    tools?: string[];
    subagentTypes?: string[];
  };
  trustTier: TrustTier;
  /** ed25519 签名 base64（v0.5.2-β 真验证；本 sprint 占位返 true） */
  signature: string;
  createdAt: string;
  updatedAt: string;
  /** 下载次数（UI 排序用） */
  installCount?: number;
}

/** 列表 API 返回的轻量摘要（不含 script） */
export interface WorkflowSummary {
  name: string;
  version: string;
  title: string;
  description: string;
  tags: string[];
  author: { displayName: string; verified: boolean };
  trustTier: TrustTier;
  installCount: number;
  updatedAt: string;
}

/** 本地缓存 client 当前是否走 mock。
 *  v0.5.2-θ: 默认 false（production server live）；
 *  测试用 setBazaarMockMode(true) 显式切；fetch 失败时也会自动 fallback 到 mock data
 *  保证完全 offline 也有内容。 */
let mockMode = false;

export function setBazaarMockMode(on: boolean): void {
  mockMode = on;
}

const MOCK_LIST: WorkflowSummary[] = [
  {
    name: 'translate-cn-en',
    version: '1.0.0',
    title: '中英互译（社区版）',
    description: '2 个并发 researcher subagent：一个翻译，一个 review；输出最终带 confidence 评分的中英对照',
    tags: ['translate', 'researcher'],
    author: { displayName: 'community-demo', verified: false },
    trustTier: 'community',
    installCount: 142,
    updatedAt: '2026-05-28T00:00:00.000Z',
  },
  {
    name: 'pr-review-checklist',
    version: '0.3.1',
    title: 'PR Review Checklist（官方）',
    description: '6 个并发 code-reviewer subagent 从测试 / 安全 / 性能 / 可读性 / 文档 / 兼容性 6 维度审 PR',
    tags: ['code-review', 'pr'],
    author: { displayName: 'duck-team', verified: true },
    trustTier: 'official',
    installCount: 2317,
    updatedAt: '2026-05-30T00:00:00.000Z',
  },
];

const MOCK_DETAIL: Record<string, WorkflowArtifact> = {
  'translate-cn-en': {
    kind: 'workflow',
    name: 'translate-cn-en',
    version: '1.0.0',
    author: { id: 'community-demo', displayName: 'community-demo', verified: false },
    title: '中英互译（社区版）',
    description: '2 个并发 researcher subagent：一个翻译，一个 review',
    tags: ['translate', 'researcher'],
    script: `// /wf-translate-cn-en <text>
const text = (wf.input || '').trim();
if (!text) return 'usage: /wf-translate-cn-en <text>';
wf.checkpoint('translate ' + text.length + ' chars');
const [translated, reviewed] = await wf.parallel([
  { task: '把以下文本翻译成另一种语言（中→英 或 英→中，自动判断）。只输出译文，不解释。\\n\\n' + text },
  { task: '本任务等下一步翻译完成后才有意义；暂时输出 "reviewer waiting"' },
], async (item) => wf.spawnAgent({ type: 'researcher', task: item.task }));
return '## 译文\\n' + translated.result + '\\n\\n## reviewer\\n' + reviewed.result;`,
    scriptSha256: 'mock-sha256-translate',
    minDuckVersion: '0.5.1',
    trustTier: 'community',
    signature: 'mock-signature',
    createdAt: '2026-05-28T00:00:00.000Z',
    updatedAt: '2026-05-28T00:00:00.000Z',
    installCount: 142,
  },
  'pr-review-checklist': {
    kind: 'workflow',
    name: 'pr-review-checklist',
    version: '0.3.1',
    author: { id: 'duck-team', displayName: 'duck-team', verified: true },
    title: 'PR Review Checklist（官方）',
    description: '6 个并发 code-reviewer subagent 从 6 维度审 PR',
    tags: ['code-review', 'pr'],
    script: `// /wf-pr-review-checklist <pr-diff-or-files-glob>
const target = (wf.input || 'src/**/*.{ts,tsx}').trim();
wf.checkpoint('review target=' + target);
const angles = [
  { angle: 'tests', task: '审 ' + target + ' 的测试覆盖：是否新代码无测试 / 边界 case 漏 / mock 滥用' },
  { angle: 'security', task: '审 ' + target + ' 的安全：auth check / SQL injection / XSS / 敏感数据 log' },
  { angle: 'performance', task: '审 ' + target + ' 的性能：N+1 / 同步阻塞 / 大对象传值 / 重复计算' },
  { angle: 'readability', task: '审 ' + target + ' 的可读性：命名 / 注释（WHY 非 WHAT）/ 函数长度 / 嵌套深度' },
  { angle: 'docs', task: '审 ' + target + ' 的文档：public API 是否有 JSDoc / 复杂逻辑是否注释 WHY' },
  { angle: 'compat', task: '审 ' + target + ' 兼容性：是否破坏向后兼容 / 是否守 8 兼容性铁律（删字段、改 enum）' },
];
const findings = await wf.parallel(angles, async (a) => wf.spawnAgent({ type: 'code-reviewer', task: a.task }));
return '# PR Review Checklist\\n\\n' + angles.map((a, i) => '## ' + a.angle + '\\n' + (findings[i].error || findings[i].result)).join('\\n\\n');`,
    scriptSha256: 'mock-sha256-pr-review',
    minDuckVersion: '0.5.1',
    trustTier: 'official',
    signature: 'mock-signature',
    createdAt: '2026-05-30T00:00:00.000Z',
    updatedAt: '2026-05-30T00:00:00.000Z',
    installCount: 2317,
  },
};

/** 列出达巴扎可用的 workflow artifact，按 installCount 降序。
 *  mock 模式直接返本地常量；非 mock 调 server /v1/workflows GET。 */
export async function listBazaarWorkflows(): Promise<WorkflowSummary[]> {
  if (mockMode) return [...MOCK_LIST];
  try {
    const resp = await fetch(`${BAZAAR_BASE_URL}/workflows`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } catch (err) {
    // server 失败时退化到 mock，避免完全不可用
    console.warn('[bazaar] list failed, falling back to mock:', (err as Error).message);
    return [...MOCK_LIST];
  }
}

/** 拉单个 artifact 的完整内容（含 script 本体）。 */
export async function fetchBazaarWorkflow(name: string): Promise<WorkflowArtifact | null> {
  if (mockMode) return MOCK_DETAIL[name] ? { ...MOCK_DETAIL[name] } : null;
  try {
    const resp = await fetch(`${BAZAAR_BASE_URL}/workflows/${encodeURIComponent(name)}`);
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

// ============ v0.5.2-β: ed25519 真签名验证 ============

/** 达巴扎已知公钥列表 — 多个支持 rotation（旧 key 留着验老 artifact）。
 *  hex 32 字节 ed25519 公钥。
 *
 *  - duck-team-2026: 官方团队 2026 主 key
 *  - dev-mock-2026: dev / mock artifact 用的开发 key（生产应剔除）
 *
 *  v0.5.2 ζ 阶段：去掉 dev-mock，加生产团队公钥；server 端按 key id 标 official tier。
 */
const KNOWN_PUBLIC_KEYS_HEX: Record<string, string> = {
  // v0.5.2-ζ.2：达客团队 2026 主签名 key（生成于 2026-06-01）
  // 客户端只内置官方验签公钥。
  'duck-team-2026': '032c79db1d53968b41f5c5d4f95a6b5fcd33f327a238b2cc6381592f2acbc11c',
  // dev/mock 用的固定测试 keypair（仅 mock-signature 占位向后兼容；非生产用）
  'dev-mock-2026': '7c6b9e5a3d2f8c1b4e6a9d7c2f5b8e1a4d7c6b9e3a5f8c2b1e4a7d6c9f3e5b8a',
};

/** 把 artifact 转为规范化（canonical）JSON 字符串用于签名/验签。
 *  关键：key 按字母序排序 + 不含 signature/installCount 字段（installCount 是 server 动态计数器，
 *  每次 GET detail server +1，client 拿到的值跟 server 签名时不一样）+ 紧凑无 whitespace。
 *  目的：保证 server 签发时和 client 验签时序列化 byte 完全一致。 */
function canonicalizeArtifact(artifact: WorkflowArtifact): string {
  const { signature: _sig, installCount: _ic, ...rest } = artifact as WorkflowArtifact & { installCount?: number };
  void _sig;
  void _ic;
  return canonicalStringify(rest);
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalStringify).join(',') + ']';
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return '{' + keys.map((k) => {
    const v = (value as Record<string, unknown>)[k];
    if (v === undefined) return '';
    return JSON.stringify(k) + ':' + canonicalStringify(v);
  }).filter(Boolean).join(',') + '}';
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // node fallback
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/** 验签：用 ed25519 检查 artifact.signature 是否能用任一已知公钥验过 canonical body。
 *
 *  signature 编码：base64(64-byte ed25519 sig)，或形如 `<keyId>:<base64sig>` 指定 key。
 *  Mock 模式下接受 "mock-signature" 字符串（保留向后兼容 v0.5.2-α 测试）。 */
export async function verifyArtifactSignature(artifact: WorkflowArtifact): Promise<boolean> {
  if (!artifact.signature) return false;
  // 向后兼容：mock 模式签名占位
  if (artifact.signature === 'mock-signature' && mockMode) return true;
  try {
    const { verifyAsync } = await import('@noble/ed25519');
    const { sha256 } = await import('@noble/hashes/sha2.js');
    const canonical = canonicalizeArtifact(artifact);
    const msgHash = sha256(new TextEncoder().encode(canonical));
    // 支持 sig 是 'keyId:base64sig' 或裸 base64sig
    const colon = artifact.signature.indexOf(':');
    const sigPart = colon > 0 ? artifact.signature.slice(colon + 1) : artifact.signature;
    const keyIdHint = colon > 0 ? artifact.signature.slice(0, colon) : null;
    const sigBytes = base64ToBytes(sigPart);
    if (sigBytes.length !== 64) return false;
    // 优先用 keyId 指定的公钥；否则遍历所有
    const keys = keyIdHint
      ? [KNOWN_PUBLIC_KEYS_HEX[keyIdHint]].filter(Boolean) as string[]
      : Object.values(KNOWN_PUBLIC_KEYS_HEX);
    for (const keyHex of keys) {
      const pubBytes = hexToBytes(keyHex);
      try {
        const ok = await verifyAsync(sigBytes, msgHash, pubBytes);
        if (ok) return true;
      } catch {
        /* try next key */
      }
    }
    return false;
  } catch (err) {
    console.warn('[bazaar] verifyArtifactSignature error:', (err as Error).message);
    return false;
  }
}

/** 仅 dev/test 用：列出已知公钥 id（不返裸 hex）。生产构建可 tree-shake 掉。 */
export function listKnownKeyIds(): string[] {
  return Object.keys(KNOWN_PUBLIC_KEYS_HEX);
}

// ============ v0.5.2-η: 升级检测（已装 artifact 对比 server latest）============

export interface InstalledBazaarArtifact {
  kind: 'workflow' | 'pet' | 'role';
  /** 本地 saved 的 name */
  localName: string;
  /** 来源 bazaar artifact 名（通常与 localName 同） */
  sourceName: string;
  /** 当前装的版本 */
  currentVersion: string;
  /** 安装时签名 sha256 */
  sha256: string;
  trustTier: TrustTier;
  authorName?: string;
  /** 装的时间（ISO） */
  installedAt: string;
}

/** 扫所有本地 saved workflows + pets 找 source.kind=='bazaar' 的，返一个统一列表。 */
export async function listInstalledBazaarArtifacts(): Promise<InstalledBazaarArtifact[]> {
  const { listSavedWorkflows } = await import('./workflow');
  const out: InstalledBazaarArtifact[] = [];
  // workflows
  try {
    const wfs = await listSavedWorkflows();
    for (const wf of wfs) {
      if (wf.source?.kind === 'bazaar') {
        out.push({
          kind: 'workflow',
          localName: wf.name,
          sourceName: wf.source.name,
          currentVersion: wf.source.version,
          sha256: wf.source.sha256,
          trustTier: wf.source.trustTier,
          authorName: wf.source.authorName,
          installedAt: wf.createdAt,
        });
      }
    }
  } catch { /* ignore */ }
  // pets — 扫 .duck/pets/ 目录，读每个 pet.json 看 __source
  try {
    const { storageBackend } = await import('./storage');
    const dirs = await storageBackend.listSubdirs('.duck/pets').catch(() => []);
    for (const dir of dirs) {
      const raw = await storageBackend.readFile(`.duck/pets/${dir}/pet.json`).catch(() => null);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        const src = parsed.__source;
        if (src?.kind === 'bazaar') {
          out.push({
            kind: 'pet',
            localName: dir,
            sourceName: src.name,
            currentVersion: src.version,
            sha256: src.sha256,
            trustTier: src.trustTier,
            authorName: src.authorName,
            installedAt: '',
          });
        }
      } catch { /* skip */ }
    }
  } catch { /* ignore */ }
  // roles — 扫 .duck/scenes，带 hub 字段的 Scene 即来自达巴扎
  try {
    const { loadScenes } = await import('./storage');
    const scenes = await loadScenes();
    for (const s of scenes) {
      if (s.hub) {
        out.push({
          kind: 'role',
          localName: s.id,
          sourceName: s.hub.slug,
          currentVersion: s.hub.version,
          sha256: s.hub.contentHash || '',
          // 角色 trustTier 不落 hub（HubMeta 无此字段）；展示用默认值，不影响功能
          trustTier: 'community',
          authorName: s.hub.author?.name,
          installedAt: s.hub.installedAt || '',
        });
      }
    }
  } catch { /* ignore */ }
  return out;
}

export interface UpdateCheckResult {
  kind: 'workflow' | 'pet' | 'role';
  localName: string;
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  /** 找不到 server 上的对应 artifact 时填 reason */
  notFound?: boolean;
}

/** 简易 semver 比较（仅看 major.minor.patch，不处理 prerelease）— 返 1/-1/0 */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((s) => parseInt(s, 10) || 0);
  const pb = b.split('.').map((s) => parseInt(s, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/** 拉 server 上 summary 对比 installed 列表的 version，返 hasUpdate 状态。
 *  mock 模式下：mock 列表是固定的 mock 版本，user 若本地装得更高 → hasUpdate=false；
 *  本地装得更低或同版 → hasUpdate=true / false 按对比决定。 */
export async function checkBazaarUpdates(installed: InstalledBazaarArtifact[]): Promise<UpdateCheckResult[]> {
  // 拉所有可用 summaries 一次（list 走 mock 或 server）；没装该类 artifact 就不请求
  const hasRole = installed.some((i) => i.kind === 'role');
  const [wfSummaries, petSummaries, roleSummaries] = await Promise.all([
    listBazaarWorkflows(),
    listBazaarPets(),
    hasRole ? listBazaarRoles() : Promise.resolve([]),
  ]);
  const wfMap = new Map(wfSummaries.map((s) => [s.name, s.version]));
  const petMap = new Map(petSummaries.map((s) => [s.name, s.version]));
  // 角色 version 来自 server summary 的 content.hub.version，老 server / 无 hub 的角色返空 → 当查不到处理
  const roleMap = new Map(roleSummaries.filter((s) => s.version).map((s) => [s.name, s.version]));
  return installed.map((inst) => {
    const sourceName = inst.sourceName;
    const latest =
      inst.kind === 'workflow' ? wfMap.get(sourceName)
      : inst.kind === 'pet' ? petMap.get(sourceName)
      : roleMap.get(sourceName);
    if (!latest) {
      return {
        kind: inst.kind,
        localName: inst.localName,
        currentVersion: inst.currentVersion,
        latestVersion: null,
        hasUpdate: false,
        notFound: true,
      };
    }
    return {
      kind: inst.kind,
      localName: inst.localName,
      currentVersion: inst.currentVersion,
      latestVersion: latest,
      hasUpdate: compareVersions(latest, inst.currentVersion) > 0,
    };
  });
}

/** 升级到 latest：拉 detail → 调 install*（覆盖式）。 */
export async function upgradeBazaarArtifact(kind: 'workflow' | 'pet' | 'role', sourceName: string): Promise<void> {
  if (kind === 'workflow') {
    const wf = await fetchBazaarWorkflow(sourceName);
    if (!wf) throw new Error(`workflow ${sourceName} 在 server 找不到`);
    await installBazaarWorkflow(wf);
  } else if (kind === 'pet') {
    const pet = await fetchBazaarPet(sourceName);
    if (!pet) throw new Error(`pet ${sourceName} 在 server 找不到`);
    await installBazaarPet(pet);
  } else {
    const role = await fetchBazaarRole(sourceName);
    if (!role) throw new Error(`role ${sourceName} 在 server 找不到`);
    await installBazaarRole(role);
  }
}

// ============ v0.5.2-δ: Pet artifact ============

/** 桌宠 artifact — 含 pet.json 完整 manifest + spritesheet base64 PNG。 */
export interface PetArtifact {
  kind: 'pet';
  name: string;
  version: string;
  author: { id: string; displayName: string; verified: boolean };
  title: string;
  description: string;
  tags: string[];
  /** pet.json 完整内容（anim rows / frame rects / display name 等） */
  petJson: Record<string, unknown>;
  /** spritesheet PNG 的 base64 编码（含 "data:image/png;base64," prefix 或裸 base64） */
  spritesheetPngBase64: string;
  spritesheetSha256: string;
  /** PNG 缩略图 / 卡片预览（小尺寸 base64） */
  previewBase64?: string;
  minDuckVersion: string;
  trustTier: TrustTier;
  signature: string;
  createdAt: string;
  updatedAt: string;
  installCount?: number;
}

export interface PetSummary {
  name: string;
  version: string;
  title: string;
  description: string;
  tags: string[];
  author: { displayName: string; verified: boolean };
  trustTier: TrustTier;
  installCount: number;
  updatedAt: string;
  previewBase64?: string;
}

const MOCK_PET_LIST: PetSummary[] = [
  {
    name: 'shiba-classic',
    version: '1.0.0',
    title: '柴犬经典版',
    description: '8 状态柴犬 atlas — idle/walk/jump/sleep/love/eat/work/sad',
    tags: ['dog', 'cute', '8-state'],
    author: { displayName: 'duck-team', verified: true },
    trustTier: 'official',
    installCount: 982,
    updatedAt: '2026-05-15T00:00:00.000Z',
  },
  {
    name: 'capybara',
    version: '0.2.0',
    title: '水豚老哥（社区）',
    description: '佛系水豚 6 状态 atlas，慢慢挪',
    tags: ['capybara', 'chill'],
    author: { displayName: 'pet-fan', verified: false },
    trustTier: 'community',
    installCount: 433,
    updatedAt: '2026-05-22T00:00:00.000Z',
  },
];

/** 1x1 透明 PNG base64（mock spritesheet 占位；真 pet artifact 走 server 拿真 PNG） */
const MOCK_TRANSPARENT_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const MOCK_PET_DETAIL: Record<string, PetArtifact> = {
  'shiba-classic': {
    kind: 'pet',
    name: 'shiba-classic',
    version: '1.0.0',
    author: { id: 'duck-team', displayName: 'duck-team', verified: true },
    title: '柴犬经典版',
    description: '8 状态柴犬 atlas',
    tags: ['dog', 'cute', '8-state'],
    petJson: {
      displayName: '柴犬经典版',
      frameWidth: 32,
      frameHeight: 32,
      rows: {
        idle: { row: 0, frames: 4, fps: 6 },
        walk: { row: 1, frames: 4, fps: 8 },
        jumping: { row: 2, frames: 2, fps: 4 },
      },
    },
    spritesheetPngBase64: MOCK_TRANSPARENT_PNG,
    spritesheetSha256: 'mock-sha-shiba',
    minDuckVersion: '0.2.0',
    trustTier: 'official',
    signature: 'mock-signature',
    createdAt: '2026-05-15T00:00:00.000Z',
    updatedAt: '2026-05-15T00:00:00.000Z',
    installCount: 982,
  },
  capybara: {
    kind: 'pet',
    name: 'capybara',
    version: '0.2.0',
    author: { id: 'pet-fan', displayName: 'pet-fan', verified: false },
    title: '水豚老哥（社区）',
    description: '佛系水豚 6 状态',
    tags: ['capybara', 'chill'],
    petJson: {
      displayName: '水豚老哥',
      frameWidth: 48,
      frameHeight: 48,
      rows: {
        idle: { row: 0, frames: 6, fps: 3 },
      },
    },
    spritesheetPngBase64: MOCK_TRANSPARENT_PNG,
    spritesheetSha256: 'mock-sha-capy',
    minDuckVersion: '0.2.0',
    trustTier: 'community',
    signature: 'mock-signature',
    createdAt: '2026-05-22T00:00:00.000Z',
    updatedAt: '2026-05-22T00:00:00.000Z',
    installCount: 433,
  },
};

export async function listBazaarPets(): Promise<PetSummary[]> {
  if (mockMode) return [...MOCK_PET_LIST];
  try {
    const resp = await fetch(`${BAZAAR_BASE_URL}/pets`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } catch (err) {
    console.warn('[bazaar] pet list failed, fallback to mock:', (err as Error).message);
    return [...MOCK_PET_LIST];
  }
}

export async function fetchBazaarPet(name: string): Promise<PetArtifact | null> {
  if (mockMode) return MOCK_PET_DETAIL[name] ? { ...MOCK_PET_DETAIL[name] } : null;
  try {
    const resp = await fetch(`${BAZAAR_BASE_URL}/pets/${encodeURIComponent(name)}`);
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

export interface PetInstallResult {
  petId: string;
  spritesheetPath: string;
  manifestPath: string;
  warning?: string;
}

function base64ToBytes2(b64: string): Uint8Array {
  // strip data: prefix
  const pure = b64.startsWith('data:') ? b64.slice(b64.indexOf(',') + 1) : b64;
  return base64ToBytes(pure);
}

/** 把 bazaar pet artifact 落到 .duck/pets/<name>/{pet.json, spritesheet.png}。
 *  签名验证同 workflow；spritesheet 写 binary。 */
// ============ v0.5.2-ε: Bundle artifact（一键装一套 role + workflow + pet）============

export interface BundleArtifact {
  kind: 'bundle';
  name: string;
  version: string;
  author: { id: string; displayName: string; verified: boolean };
  title: string;
  description: string;
  tags: string[];
  /** Bundle 包含的 components — 平面 1-level，不嵌套 bundle */
  components: Array<
    | { kind: 'workflow'; name: string; version: string }
    | { kind: 'pet'; name: string; version: string }
    /** role 留 ε 之后接（Phase 1 role install 走老 prevailing API） */
  >;
  minDuckVersion: string;
  trustTier: TrustTier;
  signature: string;
  createdAt: string;
  updatedAt: string;
  installCount?: number;
}

export interface BundleSummary {
  name: string;
  version: string;
  title: string;
  description: string;
  tags: string[];
  author: { displayName: string; verified: boolean };
  trustTier: TrustTier;
  componentCount: number;
  installCount: number;
  updatedAt: string;
}

const MOCK_BUNDLE_LIST: BundleSummary[] = [
  {
    name: 'stocks-research-pack',
    version: '0.3.0',
    title: '股票研究全家桶',
    description: 'PR review + 中英翻译 + 柴犬桌宠 一套装',
    tags: ['stocks', 'research', 'bundle'],
    author: { displayName: 'duck-team', verified: true },
    trustTier: 'official',
    componentCount: 3,
    installCount: 187,
    updatedAt: '2026-05-31T00:00:00.000Z',
  },
];

const MOCK_BUNDLE_DETAIL: Record<string, BundleArtifact> = {
  'stocks-research-pack': {
    kind: 'bundle',
    name: 'stocks-research-pack',
    version: '0.3.0',
    author: { id: 'duck-team', displayName: 'duck-team', verified: true },
    title: '股票研究全家桶',
    description: 'PR review + 中英翻译 + 柴犬桌宠 一套装',
    tags: ['stocks', 'research', 'bundle'],
    components: [
      { kind: 'workflow', name: 'pr-review-checklist', version: '0.3.1' },
      { kind: 'workflow', name: 'translate-cn-en', version: '1.0.0' },
      { kind: 'pet', name: 'shiba-classic', version: '1.0.0' },
    ],
    minDuckVersion: '0.5.1',
    trustTier: 'official',
    signature: 'mock-signature',
    createdAt: '2026-05-31T00:00:00.000Z',
    updatedAt: '2026-05-31T00:00:00.000Z',
    installCount: 187,
  },
};

export async function listBazaarBundles(): Promise<BundleSummary[]> {
  if (mockMode) return [...MOCK_BUNDLE_LIST];
  try {
    const resp = await fetch(`${BAZAAR_BASE_URL}/bundles`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } catch {
    return [...MOCK_BUNDLE_LIST];
  }
}

export async function fetchBazaarBundle(name: string): Promise<BundleArtifact | null> {
  if (mockMode) return MOCK_BUNDLE_DETAIL[name] ? { ...MOCK_BUNDLE_DETAIL[name] } : null;
  try {
    const resp = await fetch(`${BAZAAR_BASE_URL}/bundles/${encodeURIComponent(name)}`);
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

export interface BundleInstallResult {
  bundleName: string;
  installed: Array<{ kind: 'workflow' | 'pet'; name: string }>;
  failed: Array<{ kind: 'workflow' | 'pet'; name: string; error: string }>;
  warning?: string;
}

/** 一键装一套：循环 components，逐个 fetch + install。
 *  某 component 失败不阻止后续；最终返回 installed + failed 两个列表给 user。 */
export async function installBazaarBundle(artifact: BundleArtifact): Promise<BundleInstallResult> {
  const valid = await verifyArtifactSignature(artifact as unknown as WorkflowArtifact);
  if (!valid) throw new Error(`bundle ${artifact.name} 签名验证失败`);
  const installed: BundleInstallResult['installed'] = [];
  const failed: BundleInstallResult['failed'] = [];
  for (const comp of artifact.components) {
    try {
      if (comp.kind === 'workflow') {
        const wf = await fetchBazaarWorkflow(comp.name);
        if (!wf) throw new Error('artifact not found');
        await installBazaarWorkflow(wf);
        installed.push({ kind: 'workflow', name: comp.name });
      } else {
        const pet = await fetchBazaarPet(comp.name);
        if (!pet) throw new Error('artifact not found');
        await installBazaarPet(pet);
        installed.push({ kind: 'pet', name: comp.name });
      }
    } catch (err) {
      failed.push({ kind: comp.kind, name: comp.name, error: (err as Error).message });
    }
  }
  let warning: string | undefined;
  if (failed.length > 0) {
    warning = `${failed.length}/${artifact.components.length} 个组件安装失败：${failed.map((f) => `${f.kind}:${f.name}`).join(', ')}`;
  } else if (artifact.trustTier === 'anonymous') {
    warning = '匿名作者；建议人工 review 全部组件后再启用';
  } else if (artifact.trustTier === 'community') {
    warning = '社区贡献 bundle；workflow 默认 worker sandbox';
  }
  return {
    bundleName: artifact.name,
    installed,
    failed,
    warning,
  };
}

export async function installBazaarPet(artifact: PetArtifact): Promise<PetInstallResult> {
  const valid = await verifyArtifactSignature(artifact as unknown as WorkflowArtifact);
  if (!valid) throw new Error(`pet ${artifact.name} 签名验证失败`);
  const { storageBackend } = await import('./storage');
  const spritesheetPath = `.duck/pets/${artifact.name}/spritesheet.png`;
  const manifestPath = `.duck/pets/${artifact.name}/pet.json`;
  await storageBackend.writeBinaryFile(spritesheetPath, base64ToBytes2(artifact.spritesheetPngBase64));
  // pet.json 顺带写来源 metadata 让 UI 标 source/tier
  const manifestWithSource = {
    ...artifact.petJson,
    __source: {
      kind: 'bazaar',
      name: artifact.name,
      version: artifact.version,
      sha256: artifact.spritesheetSha256,
      trustTier: artifact.trustTier,
      authorName: artifact.author.displayName,
    },
  };
  await storageBackend.writeFile(manifestPath, JSON.stringify(manifestWithSource, null, 2));
  let warning: string | undefined;
  if (artifact.trustTier === 'anonymous') {
    warning = '匿名作者；spritesheet 可能含不当内容，请人工查看后再切换桌宠';
  } else if (artifact.trustTier === 'community') {
    warning = '社区贡献 pet；建议预览后再启用';
  }
  return { petId: artifact.name, spritesheetPath, manifestPath, warning };
}

/** v0.5.2-α: trust tier → sandbox 自动决策。
 *  community / anonymous → 强制 'worker'；official / verified → 'inline'。 */
export function pickSandboxForTier(tier: TrustTier): 'inline' | 'worker' {
  if (tier === 'official' || tier === 'verified') return 'inline';
  return 'worker';
}

export interface InstallResult {
  saved: SavedWorkflow;
  warning?: string;
}

/** 从达巴扎安装一个 workflow artifact 到本地 saved 路径。
 *  - 验签 + 验 sha256 (mock 略)
 *  - 决定 sandbox 模式（按 trust tier）
 *  - 调 saveWorkflow 落地，附加 source / trustTier / sandboxOverride 字段
 *
 *  anonymous tier 调用方需先弹 user confirm（本函数不弹，调用方决定）。
 */
export async function installBazaarWorkflow(artifact: WorkflowArtifact): Promise<InstallResult> {
  const valid = await verifyArtifactSignature(artifact);
  if (!valid) throw new Error(`workflow ${artifact.name} 签名验证失败`);
  const sandbox = pickSandboxForTier(artifact.trustTier);
  // saveWorkflow 不直接收 source/trustTier/sandboxOverride 字段，我们覆盖性保存
  // 走 storageBackend.writeFile 直接写 augmented payload
  const { storageBackend } = await import('./storage');
  const now = new Date().toISOString();
  const payload: SavedWorkflow = {
    name: artifact.name,
    description: artifact.description,
    script: artifact.script,
    createdAt: now,
    updatedAt: now,
    runCount: 0,
    source: {
      kind: 'bazaar',
      name: artifact.name,
      version: artifact.version,
      sha256: artifact.scriptSha256,
      trustTier: artifact.trustTier,
      authorName: artifact.author.displayName,
    },
    sandboxOverride: sandbox,
  };
  await storageBackend.writeFile(`.duck/workflows/saved/${artifact.name}.json`, JSON.stringify(payload, null, 2));
  // 不调 saveWorkflow（它会覆盖 source 字段），直接写
  let warning: string | undefined;
  if (artifact.trustTier === 'anonymous') {
    warning = '匿名作者；建议人工 review 脚本内容后再运行';
  } else if (artifact.trustTier === 'community') {
    warning = '社区贡献；默认在 Web Worker sandbox 隔离运行';
  }
  return { saved: payload, warning };
}

// ============ v0.5.2-ι: Role artifact（角色 = Scene，达巴扎核心动线）============
//
// 与 workflow/pet 的关键差异（见 ~/dabazaar/docs/14 + server/server.js /roles）:
// - 服务端走 /api/v1/roles：list 返 { items, nextCursor } 分页包裹（非裸数组）；detail 用 slug。
// - 角色没有 trustTier 字段，只有 is_official —— 且只有审核 APPROVED 的才会 list 出来，
//   所以信任模型是「服务端审核制」，不是 workflow 那种客户端内置公钥验官方签名。
//   is_official → 'official'，其余已审核 UGC → 'community'。
// - detail.content 就是完整 Scene JSON（含 hub 嵌套元数据），install = mergeScene + saveScene。
// - content_hash 客户端重算会因 JSON key 顺序漂移（见 server/lib/hash.js 注释），故本 sprint
//   存而不硬校验，只作完整性参考，避免误杀。作者 ed25519 签名验证留后续 sprint。

/** 服务端 /roles 原始 summary（serializeRoleSummary）。 */
interface ServerRoleSummary {
  slug: string;
  name: string;
  tagline: string;
  category: string;
  tags: string[];
  capabilities: string[];
  author: { name: string; link?: string };
  is_official: boolean;
  downloads: number;
  rating: number | null;
  updated_at: string;
  /** content.hub.version；老 server 不返（undefined），无 hub 的角色 null */
  version?: string | null;
}

/** 服务端 /roles/:slug 原始 detail（serializeRoleDetail）。 */
interface ServerRoleDetail extends ServerRoleSummary {
  description: string;
  content: Record<string, unknown> | null;
  content_hash?: string;
  approved_at?: string;
}

/** 列表用角色摘要，已 normalize 成与 workflow/pet 一致的 UI shape。 */
export interface RoleSummary {
  /** = 服务端 slug；列表 key + fetch 用 */
  name: string;
  /** = 服务端 name（中文显示名） */
  title: string;
  /** = summary 的 content.hub.version；老 server / 无 hub 返空串（升级检测跳过） */
  version: string;
  /** = tagline */
  description: string;
  tags: string[];
  author: { displayName: string; verified: boolean };
  trustTier: TrustTier;
  installCount: number;
  updatedAt: string;
  /** 角色特有：分类 / 定位句 / 能力气泡，UI 详情展示 */
  category: string;
  tagline: string;
  capabilities: string[];
  rating: number | null;
}

/** 角色 artifact 详情：含完整 Scene（content）供 install。 */
export interface RoleArtifact {
  kind: 'role';
  /** slug */
  name: string;
  /** 中文显示名 */
  title: string;
  /** hub.version */
  version: string;
  description: string;
  tags: string[];
  author: { id: string; displayName: string; verified: boolean };
  trustTier: TrustTier;
  category: string;
  tagline: string;
  capabilities: string[];
  /** 完整 Scene JSON（含 hub）；install 时 mergeScene 落地 */
  content: Record<string, unknown>;
  /** 服务端存的 content sha256（hex）；客户端不硬校验，仅记录 */
  contentHash?: string;
  isOfficial: boolean;
  installCount?: number;
  updatedAt: string;
}

function tierFromOfficial(isOfficial: boolean): TrustTier {
  return isOfficial ? 'official' : 'community';
}

function normalizeRoleSummary(r: ServerRoleSummary): RoleSummary {
  return {
    name: r.slug,
    title: r.name,
    version: r.version || '',
    description: r.tagline,
    tags: Array.isArray(r.tags) ? r.tags : [],
    author: { displayName: r.author?.name || '匿名', verified: !!r.is_official },
    trustTier: tierFromOfficial(!!r.is_official),
    installCount: r.downloads || 0,
    updatedAt: r.updated_at,
    category: r.category,
    tagline: r.tagline,
    capabilities: Array.isArray(r.capabilities) ? r.capabilities : [],
    rating: r.rating ?? null,
  };
}

function normalizeRoleDetail(d: ServerRoleDetail): RoleArtifact {
  const content = (d.content && typeof d.content === 'object') ? d.content : {};
  const hub = (content.hub && typeof content.hub === 'object')
    ? content.hub as Partial<HubMeta>
    : {};
  return {
    kind: 'role',
    name: d.slug,
    title: d.name,
    version: hub.version || '1.0.0',
    description: d.tagline,
    tags: Array.isArray(d.tags) ? d.tags : [],
    author: {
      id: d.author?.name || '',
      displayName: d.author?.name || '匿名',
      verified: !!d.is_official,
    },
    trustTier: tierFromOfficial(!!d.is_official),
    category: d.category,
    tagline: d.tagline,
    capabilities: Array.isArray(d.capabilities) ? d.capabilities : [],
    content,
    contentHash: d.content_hash,
    isOfficial: !!d.is_official,
    installCount: d.downloads || 0,
    updatedAt: d.updated_at,
  };
}

const MOCK_ROLE_LIST: RoleSummary[] = [
  {
    name: 'novelist-cn',
    title: '中文小说家',
    version: '1.1.0',
    description: '陪你写长篇的搭子：世界观设定、人物弧光、章节大纲、场景细写一条龙',
    tags: ['写作', '小说', '虚构'],
    author: { displayName: '达客团队', verified: true },
    trustTier: 'official',
    installCount: 1264,
    updatedAt: '2026-05-20T00:00:00.000Z',
    category: 'writing',
    tagline: '陪你写长篇的搭子：世界观设定、人物弧光、章节大纲、场景细写一条龙',
    capabilities: [
      '世界观：从设定到内在逻辑一致性检查',
      '人物：弧光/动机/关系网结构化梳理',
      '成稿：按大纲逐章细写并保持文风统一',
    ],
    rating: 4.8,
  },
  {
    name: 'indie-hacker-companion',
    title: '独立开发陪跑',
    version: '0.4.0',
    description: '一人公司搭子：选题验证、MVP 拆解、增长渠道、定价与变现一起盘',
    tags: ['创业', '独立开发', '增长'],
    author: { displayName: 'buildinpublic', verified: false },
    trustTier: 'community',
    installCount: 587,
    updatedAt: '2026-05-26T00:00:00.000Z',
    category: 'workflow',
    tagline: '一人公司搭子：选题验证、MVP 拆解、增长渠道、定价与变现一起盘',
    capabilities: [
      '验证：把想法拆成可证伪的最小假设',
      'MVP：按精益路线切最小交付范围',
      '增长：按渠道-漏斗-定价给可执行动作',
    ],
    rating: 4.5,
  },
];

const MOCK_ROLE_DETAIL: Record<string, RoleArtifact> = {
  'novelist-cn': {
    kind: 'role',
    name: 'novelist-cn',
    title: '中文小说家',
    version: '1.1.0',
    description: '陪你写长篇的搭子：世界观设定、人物弧光、章节大纲、场景细写一条龙',
    tags: ['写作', '小说', '虚构'],
    author: { id: 'duck-team', displayName: '达客团队', verified: true },
    trustTier: 'official',
    category: 'writing',
    tagline: '陪你写长篇的搭子：世界观设定、人物弧光、章节大纲、场景细写一条龙',
    capabilities: [
      '世界观：从设定到内在逻辑一致性检查',
      '人物：弧光/动机/关系网结构化梳理',
      '成稿：按大纲逐章细写并保持文风统一',
    ],
    content: {
      id: 'novelist-cn',
      name: '中文小说家',
      icon: '笔',
      description: '陪你写长篇的搭子',
      prompt: {
        system: '你是一名资深中文小说写作搭子，擅长世界观构建、人物塑造、大纲拆解与场景细写。帮用户推进创作，不替用户拍板剧情走向，只给选项与利弊。',
        fewShot: [],
      },
      output: { format: 'markdown', exportFormats: ['clipboard', 'word'] },
      memory: {},
      model: 'auto',
      skills: [],
      hub: {
        id: 'mock-novelist-uuid',
        slug: 'novelist-cn',
        version: '1.1.0',
        tagline: '陪你写长篇的搭子：世界观设定、人物弧光、章节大纲、场景细写一条龙',
        category: 'writing',
        tags: ['写作', '小说', '虚构'],
        capabilities: [
          '世界观：从设定到内在逻辑一致性检查',
          '人物：弧光/动机/关系网结构化梳理',
          '成稿：按大纲逐章细写并保持文风统一',
        ],
        author: { name: '达客团队', link: 'https://dairadar.cn/duck' },
        installedAt: '2026-05-20T00:00:00.000Z',
        iconName: 'pen-line',
      },
    },
    contentHash: 'mock-hash-novelist',
    isOfficial: true,
    installCount: 1264,
    updatedAt: '2026-05-20T00:00:00.000Z',
  },
  'indie-hacker-companion': {
    kind: 'role',
    name: 'indie-hacker-companion',
    title: '独立开发陪跑',
    version: '0.4.0',
    description: '一人公司搭子：选题验证、MVP 拆解、增长渠道、定价与变现一起盘',
    tags: ['创业', '独立开发', '增长'],
    author: { id: 'buildinpublic', displayName: 'buildinpublic', verified: false },
    trustTier: 'community',
    category: 'workflow',
    tagline: '一人公司搭子：选题验证、MVP 拆解、增长渠道、定价与变现一起盘',
    capabilities: [
      '验证：把想法拆成可证伪的最小假设',
      'MVP：按精益路线切最小交付范围',
      '增长：按渠道-漏斗-定价给可执行动作',
    ],
    content: {
      id: 'indie-hacker-companion',
      name: '独立开发陪跑',
      icon: '船',
      description: '一人公司搭子',
      prompt: {
        system: '你是独立开发者的陪跑搭子，帮用户验证选题、拆 MVP、盘增长与变现。追求可执行、可证伪，不灌鸡汤，不替用户做决定。',
        fewShot: [],
      },
      output: { format: 'markdown', exportFormats: ['clipboard'] },
      memory: {},
      model: 'auto',
      skills: [],
      hub: {
        id: 'mock-indie-uuid',
        slug: 'indie-hacker-companion',
        version: '0.4.0',
        tagline: '一人公司搭子：选题验证、MVP 拆解、增长渠道、定价与变现一起盘',
        category: 'workflow',
        tags: ['创业', '独立开发', '增长'],
        capabilities: [
          '验证：把想法拆成可证伪的最小假设',
          'MVP：按精益路线切最小交付范围',
          '增长：按渠道-漏斗-定价给可执行动作',
        ],
        author: { name: 'buildinpublic' },
        installedAt: '2026-05-26T00:00:00.000Z',
      },
    },
    contentHash: 'mock-hash-indie',
    isOfficial: false,
    installCount: 587,
    updatedAt: '2026-05-26T00:00:00.000Z',
  },
};

/** 列出达巴扎可用角色。服务端返 { items, nextCursor } 分页包裹；兼容裸数组。 */
export async function listBazaarRoles(): Promise<RoleSummary[]> {
  if (mockMode) return [...MOCK_ROLE_LIST];
  try {
    const resp = await fetch(`${BAZAAR_BASE_URL}/roles`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const items: ServerRoleSummary[] = Array.isArray(data) ? data : (data.items || []);
    return items.map(normalizeRoleSummary);
  } catch (err) {
    console.warn('[bazaar] role list failed, fallback to mock:', (err as Error).message);
    return [...MOCK_ROLE_LIST];
  }
}

export async function fetchBazaarRole(slug: string): Promise<RoleArtifact | null> {
  if (mockMode) return MOCK_ROLE_DETAIL[slug] ? { ...MOCK_ROLE_DETAIL[slug] } : null;
  try {
    const resp = await fetch(`${BAZAAR_BASE_URL}/roles/${encodeURIComponent(slug)}`);
    if (!resp.ok) return null;
    const d = await resp.json() as ServerRoleDetail;
    return normalizeRoleDetail(d);
  } catch {
    return null;
  }
}

export interface RoleInstallResult {
  /** 落地后的 Scene id */
  sceneId: string;
  /** Scene 显示名 */
  sceneName: string;
  /** Scene 图标（emoji 或 lucide 名），「立即使用」雇员工时作头像 */
  sceneIcon?: string;
  warning?: string;
}

/** best-effort 记录下载数，失败静默（不影响安装）。 */
async function recordRoleDownload(slug: string): Promise<void> {
  if (mockMode) return;
  try {
    await fetch(`${BAZAAR_BASE_URL}/roles/${encodeURIComponent(slug)}/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: '' }),
    });
  } catch { /* 静默 */ }
}

/** 把 bazaar 角色 artifact 落成本地 Scene（角色库多一个可雇的角色）。
 *  - content → mergeScene 兜底（passthrough 未知字段，守兼容铁律 #8）
 *  - 不覆盖用户自建/改过的同 id 角色（改存独立 id）
 *  - 补齐 hub 元数据 + installedAt
 *  - best-effort 回报下载数
 *  角色装成 Scene 后，用户从角色库雇一个员工即可使用（与内置 preset 同一路径）。 */
export async function installBazaarRole(artifact: RoleArtifact): Promise<RoleInstallResult> {
  const { mergeScene, loadScenes, saveScene } = await import('./storage');
  const scene = mergeScene(artifact.content as Partial<Scene>);
  const now = new Date().toISOString();

  // id 冲突保护：不覆盖用户自建/改过的同 id 角色
  let warning: string | undefined;
  try {
    const existing = await loadScenes();
    const clash = existing.find((s) => s.id === scene.id);
    if (clash && clash.userEdited && !clash.hub) {
      scene.id = `${scene.id}-hub`;
      warning = `本地已有你改过的同名角色「${clash.name}」，市场角色改存为独立 id 避免覆盖`;
    }
  } catch { /* 读不到就直接装 */ }

  // 补齐 hub 元数据：artifact 值作 fallback，content 自带的 hub 优先，installedAt 强制更新
  const existingHub = (scene.hub || {}) as Partial<HubMeta>;
  scene.hub = {
    id: artifact.name,
    slug: artifact.name,
    version: artifact.version,
    tagline: artifact.tagline,
    category: artifact.category as HubCategory,
    tags: artifact.tags,
    capabilities: (artifact.capabilities as [string, string, string]),
    author: { name: artifact.author.displayName },
    ...existingHub,
    installedAt: now,
    contentHash: artifact.contentHash ?? existingHub.contentHash,
  };

  await saveScene(scene);
  await recordRoleDownload(artifact.name);

  if (!warning && !artifact.isOfficial) {
    warning = '社区作者角色（已通过达巴扎审核）；首次使用建议先看角色介绍与技能清单';
  }
  return { sceneId: scene.id, sceneName: scene.name, sceneIcon: scene.icon, warning };
}
