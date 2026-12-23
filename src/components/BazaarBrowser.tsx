/**
 * 达巴扎浏览器 modal — 浏览 + 一键安装 角色 / workflow / pet / bundle。
 *
 * v0.5.2-ι：角色（Scene）下载安装链。
 * v0.5.2-κ：借鉴 Zenova 技能广场的「低门槛」设计，强化角色 tab：
 *   - 顶部「输入你想解决的问题 → 自动推荐角色」（不逼用户先懂"角色"概念）
 *   - 分类 chips + 排序（最热 / 最新）
 *   - 空状态给示例问题引导（"不知道用什么？试试这些"）
 *   - 装前 fewShot「对话预览」（用角色现成的 fewShot 样片）
 *   - 卡片「已安装」角标 + 详情「立即使用」（装完一步到位雇员工，不用自己去角色库找）
 */
import { useState, useEffect, useMemo } from 'react';
import {
  Search, X, Download, Shield, AlertTriangle, Loader2, Check,
  Sparkles, Play, CheckCircle2, Flame, Clock,
} from 'lucide-react';
import { Skeleton } from './Skeleton';
import { loadScenes, saveEmployee } from '../engine/storage';
import type { Employee } from '../engine/types';
import {
  listBazaarWorkflows,
  fetchBazaarWorkflow,
  installBazaarWorkflow,
  listBazaarPets,
  fetchBazaarPet,
  installBazaarPet,
  listBazaarBundles,
  fetchBazaarBundle,
  installBazaarBundle,
  listBazaarRoles,
  fetchBazaarRole,
  installBazaarRole,
  type WorkflowSummary,
  type WorkflowArtifact,
  type PetSummary,
  type PetArtifact,
  type BundleSummary,
  type BundleArtifact,
  type RoleSummary,
  type RoleArtifact,
  type TrustTier,
} from '../engine/bazaar';

interface BazaarBrowserProps {
  open: boolean;
  onClose: () => void;
  onInstalled?: (name: string) => void;
  /** 「立即使用」：装完/已装的角色一键雇成员工。父组件负责切到该员工的对话。 */
  onUseRole?: (employee: Employee) => void;
}

const TIER_BADGE: Record<TrustTier, { label: string; color: string; icon?: React.ReactNode }> = {
  official: { label: '🏛️ 官方', color: 'bg-blue-100 text-blue-700' },
  verified: { label: '✓ 已审核', color: 'bg-green-100 text-green-700' },
  community: { label: 'community', color: 'bg-amber-100 text-amber-700' },
  anonymous: { label: '⚠ 匿名', color: 'bg-red-100 text-red-700' },
};

type ArtifactKind = 'role' | 'workflow' | 'pet' | 'bundle';
type RoleSort = 'hot' | 'new';

/** 低门槛引导：空状态的示例问题（点一下就自动推荐角色）。 */
const EXAMPLE_QUERIES = ['帮我写一封邮件', '分析一段代码', '做一次市场调研', '润色我的文案'];

/** 一句话问题 → 角色相关性打分（CJK 按字重叠 + 拉丁按词，标题/标签加权）。
 *  低门槛推荐的启发式：让用户不用懂"角色"概念，输入问题就浮出最相关的。 */
function scoreRole(r: RoleSummary, q: string): number {
  const qq = q.toLowerCase().replace(/\s+/g, '');
  if (!qq) return 0;
  const strong = (r.title + r.tags.join('')).toLowerCase();
  const all = (r.title + r.tagline + r.tags.join('') + r.capabilities.join('') + r.category).toLowerCase();
  let score = 0;
  // 拉丁词整词匹配（如 "code" / "pr"）
  for (const w of qq.match(/[a-z0-9]+/g) || []) {
    if (strong.includes(w)) score += 5;
    else if (all.includes(w)) score += 2;
  }
  // CJK 逐字重叠（去重，跳过拉丁与常见虚词）
  const common = new Set(['的', '了', '我', '你', '帮', '一', '个', '下', '们', '和', '与']);
  const seen = new Set<string>();
  for (const ch of qq) {
    if (/[a-z0-9]/.test(ch) || common.has(ch) || seen.has(ch)) continue;
    seen.add(ch);
    if (strong.includes(ch)) score += 3;
    else if (all.includes(ch)) score += 1;
  }
  return score;
}

export function BazaarBrowser({ open, onClose, onInstalled, onUseRole }: BazaarBrowserProps) {
  const [kind, setKind] = useState<ArtifactKind>('role');
  const [roleList, setRoleList] = useState<RoleSummary[]>([]);
  const [wfList, setWfList] = useState<WorkflowSummary[]>([]);
  const [petList, setPetList] = useState<PetSummary[]>([]);
  const [bundleList, setBundleList] = useState<BundleSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [roleDetail, setRoleDetail] = useState<RoleArtifact | null>(null);
  const [wfDetail, setWfDetail] = useState<WorkflowArtifact | null>(null);
  const [petDetail, setPetDetail] = useState<PetArtifact | null>(null);
  const [bundleDetail, setBundleDetail] = useState<BundleArtifact | null>(null);
  const [installing, setInstalling] = useState(false);
  // 角色 tab 低门槛增强
  const [category, setCategory] = useState<string>('all');
  const [sort, setSort] = useState<RoleSort>('hot');
  /** 已安装角色：slug → { 本地 sceneId, 显示名, 图标 }，用于「已安装」角标 + 「立即使用」雇员工 */
  const [installedScenes, setInstalledScenes] = useState<Map<string, { id: string; name: string; icon: string }>>(new Map());

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError(null);
    const loader =
      kind === 'role' ? listBazaarRoles()
      : kind === 'workflow' ? listBazaarWorkflows()
      : kind === 'pet' ? listBazaarPets()
      : listBazaarBundles();
    Promise.resolve(loader)
      .then((items) => {
        if (kind === 'role') setRoleList(items as RoleSummary[]);
        else if (kind === 'workflow') setWfList(items as WorkflowSummary[]);
        else if (kind === 'pet') setPetList(items as PetSummary[]);
        else setBundleList(items as BundleSummary[]);
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
    setSelectedName(null);
    setQuery('');
    setCategory('all');
  }, [open, kind]);

  // 加载「已安装角色」：扫本地 scenes，带 hub 的即来自达巴扎
  useEffect(() => {
    if (!open) return;
    let alive = true;
    loadScenes()
      .then((scenes) => {
        if (!alive) return;
        const m = new Map<string, { id: string; name: string; icon: string }>();
        for (const s of scenes) {
          if (s.hub?.slug) m.set(s.hub.slug, { id: s.id, name: s.name, icon: s.icon });
        }
        setInstalledScenes(m);
      })
      .catch(() => { /* 读不到就当没装 */ });
    return () => { alive = false; };
  }, [open]);

  useEffect(() => {
    if (!selectedName) {
      setWfDetail(null);
      setPetDetail(null);
      setBundleDetail(null);
      setRoleDetail(null);
      return;
    }
    setWfDetail(null);
    setPetDetail(null);
    setBundleDetail(null);
    setRoleDetail(null);
    if (kind === 'workflow') {
      fetchBazaarWorkflow(selectedName).then(setWfDetail).catch(() => setWfDetail(null));
    } else if (kind === 'pet') {
      fetchBazaarPet(selectedName).then(setPetDetail).catch(() => setPetDetail(null));
    } else if (kind === 'bundle') {
      fetchBazaarBundle(selectedName).then(setBundleDetail).catch(() => setBundleDetail(null));
    } else {
      fetchBazaarRole(selectedName).then(setRoleDetail).catch(() => setRoleDetail(null));
    }
  }, [selectedName, kind]);

  /** 角色 tab 的分类列表（全部 + 数据里出现过的分类）。 */
  const roleCategories = useMemo(() => {
    const set = new Set<string>();
    for (const r of roleList) if (r.category) set.add(r.category);
    return ['all', ...Array.from(set)];
  }, [roleList]);

  /** 角色 tab 的展示列表：分类过滤 → 有问题就按相关性推荐，否则按最热/最新。 */
  const roleView = useMemo(() => {
    let list = category === 'all' ? roleList : roleList.filter((r) => r.category === category);
    const q = query.trim();
    if (q) {
      const scored = list
        .map((r) => ({ r, s: scoreRole(r, q) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s);
      return scored.map((x) => x.r);
    }
    list = [...list];
    if (sort === 'hot') list.sort((a, b) => b.installCount - a.installCount);
    else list.sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : 1));
    return list;
  }, [roleList, category, query, sort]);

  /** 非角色 tab 沿用原始搜索过滤。 */
  const otherFiltered = useMemo(() => {
    const q = query.toLowerCase().trim();
    const list: Array<WorkflowSummary | PetSummary | BundleSummary> =
      kind === 'workflow' ? wfList : kind === 'pet' ? petList : bundleList;
    if (!q) return list;
    return list.filter((w) =>
      w.name.toLowerCase().includes(q) ||
      w.title.toLowerCase().includes(q) ||
      w.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [wfList, petList, bundleList, kind, query]);

  const listForRender: Array<RoleSummary | WorkflowSummary | PetSummary | BundleSummary> =
    kind === 'role' ? roleView : otherFiltered;

  const detail =
    kind === 'workflow' ? wfDetail
    : kind === 'pet' ? petDetail
    : kind === 'bundle' ? bundleDetail
    : roleDetail;

  const roleIsInstalled = kind === 'role' && !!detail && installedScenes.has(detail.name);

  const handleInstall = async () => {
    if (!detail) return;
    if (detail.trustTier === 'anonymous') {
      const kindLabel = kind === 'workflow' ? 'workflow' : 'pet';
      const ok = confirm(
        `⚠️ 警告：${detail.name} 是匿名作者发布的 ${kindLabel}。\n\n` +
        (kind === 'workflow'
          ? `脚本会运行在 Web Worker sandbox 中（无 Tauri/window 访问），但仍建议先看一遍源码。\n\n`
          : `spritesheet 可能含不当内容，建议人工查看后再启用。\n\n`) +
        `确认安装？`,
      );
      if (!ok) return;
    }
    setInstalling(true);
    try {
      if (kind === 'role') {
        const result = await installBazaarRole(detail as RoleArtifact);
        // 记住已装 → 卡片/按钮翻成「已安装 / 立即使用」，不自动关闭，让用户一步点「立即使用」
        setInstalledScenes((prev) => {
          const m = new Map(prev);
          m.set((detail as RoleArtifact).name, {
            id: result.sceneId,
            name: result.sceneName,
            icon: result.sceneIcon || '',
          });
          return m;
        });
        alert(
          result.warning
            ? `已安装角色「${result.sceneName}」\n\n注意：${result.warning}\n\n点「立即使用」即可开始对话`
            : `已安装角色「${result.sceneName}」\n\n点「立即使用」即可开始对话`,
        );
        onInstalled?.(result.sceneId);
      } else if (kind === 'workflow') {
        const result = await installBazaarWorkflow(detail as WorkflowArtifact);
        const msg = result.warning
          ? `已安装 /wf-${result.saved.name}\n\n注意：${result.warning}\n\nsandbox 模式：${result.saved.sandboxOverride || 'inline'}`
          : `已安装 /wf-${result.saved.name}\n\nsandbox 模式：${result.saved.sandboxOverride || 'inline'}`;
        alert(msg);
        onInstalled?.(result.saved.name);
        onClose();
      } else if (kind === 'pet') {
        const result = await installBazaarPet(detail as PetArtifact);
        const msg = result.warning
          ? `已安装 pet "${result.petId}"\n\n注意：${result.warning}\n\nspritesheet: ${result.spritesheetPath}\nmanifest: ${result.manifestPath}\n\n手动切桌宠到此 pet 才生效（员工切换或重启）`
          : `已安装 pet "${result.petId}"\n\nspritesheet: ${result.spritesheetPath}\nmanifest: ${result.manifestPath}`;
        alert(msg);
        onInstalled?.(result.petId);
        onClose();
      } else {
        const result = await installBazaarBundle(detail as BundleArtifact);
        const head = `bundle "${result.bundleName}" 安装结果：\n✓ ${result.installed.length} 装好 · ✗ ${result.failed.length} 失败`;
        const installedLines = result.installed.map((i) => `  ✓ ${i.kind}:${i.name}`).join('\n');
        const failedLines = result.failed.map((f) => `  ✗ ${f.kind}:${f.name} — ${f.error}`).join('\n');
        const warningLine = result.warning ? `\n\n注意：${result.warning}` : '';
        alert(`${head}\n\n${installedLines}${failedLines ? '\n' + failedLines : ''}${warningLine}`);
        onInstalled?.(result.bundleName);
        onClose();
      }
    } catch (e) {
      alert(`安装失败：${(e as Error).message}`);
    } finally {
      setInstalling(false);
    }
  };

  /** 立即使用：把已装角色雇成员工，交给父组件切到它的对话（装完一步到位）。 */
  const handleUseRole = async () => {
    if (kind !== 'role' || !detail) return;
    const inst = installedScenes.get(detail.name);
    if (!inst) return;
    const emp: Employee = {
      id: crypto.randomUUID(),
      roleId: inst.id,
      name: inst.name,
      avatar: inst.icon,
      level: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    try {
      await saveEmployee(emp);
      onUseRole?.(emp);
      onClose();
    } catch (e) {
      alert(`雇员工失败：${(e as Error).message}`);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-8" onClick={onClose}>
      <div
        className="bg-[color:var(--color-surface)] rounded-[18px] shadow-2xl w-full max-w-[1000px] h-[80vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-[color:var(--color-line)]">
          <div className="flex items-center gap-3">
            <Download size={16} className="text-[color:var(--color-duck-600)]" />
            <h2 className="text-[14px] font-medium text-[color:var(--color-ink-900)]">浏览达巴扎</h2>
            <div className="flex bg-[color:var(--color-line-soft)] rounded-md p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setKind('role')}
                className={`px-3 py-1 rounded ${kind === 'role' ? 'bg-[color:var(--color-surface)] shadow-sm' : 'text-[color:var(--color-ink-500)]'}`}
              >
                角色
              </button>
              <button
                type="button"
                onClick={() => setKind('workflow')}
                className={`px-3 py-1 rounded ${kind === 'workflow' ? 'bg-[color:var(--color-surface)] shadow-sm' : 'text-[color:var(--color-ink-500)]'}`}
              >
                Workflows
              </button>
              <button
                type="button"
                onClick={() => setKind('pet')}
                className={`px-3 py-1 rounded ${kind === 'pet' ? 'bg-[color:var(--color-surface)] shadow-sm' : 'text-[color:var(--color-ink-500)]'}`}
              >
                Pets
              </button>
              <button
                type="button"
                onClick={() => setKind('bundle')}
                className={`px-3 py-1 rounded ${kind === 'bundle' ? 'bg-[color:var(--color-surface)] shadow-sm' : 'text-[color:var(--color-ink-500)]'}`}
              >
                Bundles
              </button>
            </div>
            <span className="text-[11px] text-[color:var(--color-ink-300)]">
              v0.5.2 · 角色 / 工作流 / 桌宠 / 套装
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[color:var(--color-line-soft)]"
          >
            <X size={14} />
          </button>
        </div>

        {/* Search bar — 角色 tab 改成「输入问题自动推荐」 */}
        <div className="px-5 py-2 border-b border-[color:var(--color-line)] flex items-center gap-2">
          {kind === 'role'
            ? <Sparkles size={12} className="text-[color:var(--color-duck-600)]" />
            : <Search size={12} className="text-[color:var(--color-ink-300)]" />}
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={kind === 'role' ? '输入你想解决的问题，自动推荐角色（如：帮我写一封邮件）' : '搜 name / title / tag'}
            className="flex-1 text-[12px] bg-transparent focus:outline-none"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="p-0.5 rounded hover:bg-[color:var(--color-line-soft)]">
              <X size={12} className="text-[color:var(--color-ink-300)]" />
            </button>
          )}
        </div>

        {/* 角色 tab：分类 chips + 排序 */}
        {kind === 'role' && !query && (
          <div className="px-5 py-2 border-b border-[color:var(--color-line)] flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {roleCategories.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCategory(c)}
                  className={`text-[11px] px-2 py-0.5 rounded-full border ${
                    category === c
                      ? 'bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] border-transparent'
                      : 'border-[color:var(--color-line)] text-[color:var(--color-ink-500)] hover:bg-[color:var(--color-line-soft)]'
                  }`}
                >
                  {c === 'all' ? '全部' : c}
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSort('hot')}
                className={`text-[11px] px-2 py-0.5 rounded flex items-center gap-1 ${sort === 'hot' ? 'text-[color:var(--color-duck-600)]' : 'text-[color:var(--color-ink-300)]'}`}
              >
                <Flame size={11} /> 最热
              </button>
              <button
                type="button"
                onClick={() => setSort('new')}
                className={`text-[11px] px-2 py-0.5 rounded flex items-center gap-1 ${sort === 'new' ? 'text-[color:var(--color-duck-600)]' : 'text-[color:var(--color-ink-300)]'}`}
              >
                <Clock size={11} /> 最新
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 flex overflow-hidden">
          {/* List */}
          <div className="w-[340px] border-r border-[color:var(--color-line)] overflow-y-auto">
            {loading && (
              <div className="p-3 flex flex-col gap-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-2.5 px-2 py-2">
                    <Skeleton className="w-9 h-9 rounded-[10px] shrink-0" />
                    <div className="flex-1 flex flex-col gap-1.5">
                      <Skeleton className="h-3 w-[60%]" />
                      <Skeleton className="h-2.5 w-[85%]" />
                    </div>
                  </div>
                ))}
              </div>
            )}
            {error && (
              <div className="p-4 text-[11px] text-red-600">{error}</div>
            )}
            {!loading && !error && listForRender.length === 0 && (
              <div className="p-4 text-[11px] text-[color:var(--color-ink-300)]">
                {kind === 'role' && query ? '没找到匹配的角色，换个说法试试' : '无匹配结果'}
              </div>
            )}
            {listForRender.map((w) => {
              const installed = kind === 'role' && installedScenes.has(w.name);
              return (
              <button
                key={w.name}
                type="button"
                onClick={() => setSelectedName(w.name)}
                className={`w-full text-left px-4 py-3 border-b border-[color:var(--color-line-soft)] transition-colors ${
                  selectedName === w.name
                    ? 'bg-[color:var(--color-duck-50)]'
                    : 'hover:bg-[color:var(--color-line-soft)]'
                }`}
              >
                <div className="flex items-center gap-1.5 mb-1">
                  <span className="text-[12px] font-medium text-[color:var(--color-ink-900)] truncate flex-1">
                    {w.title}
                  </span>
                  {installed && (
                    <span className="text-[11px] px-1 py-0.5 rounded bg-green-100 text-green-700 shrink-0 flex items-center gap-0.5">
                      <CheckCircle2 size={10} /> 已安装
                    </span>
                  )}
                  <span className={`text-[11px] px-1 py-0.5 rounded ${TIER_BADGE[w.trustTier].color} shrink-0`}>
                    {TIER_BADGE[w.trustTier].label}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-[color:var(--color-duck-600)] mb-0.5">
                  {kind === 'role' ? (w as RoleSummary).category : `/wf-${w.name} · v${w.version}`}
                </div>
                <div className="text-[11px] text-[color:var(--color-ink-500)] line-clamp-2 mb-1">
                  {w.description}
                </div>
                <div className="flex items-center gap-2 text-[11px] text-[color:var(--color-ink-300)]">
                  <span>{w.author.displayName}</span>
                  <span>·</span>
                  <span>{w.installCount}↓</span>
                </div>
              </button>
              );
            })}
          </div>

          {/* Detail */}
          <div className="flex-1 overflow-y-auto p-5">
            {!selectedName && kind === 'role' && (
              // 低门槛空状态引导：不留白，给可点的示例问题
              <div className="mt-8 flex flex-col items-center gap-4 text-center">
                <Sparkles size={22} className="text-[color:var(--color-duck-500)]" />
                <div className="text-[13px] text-[color:var(--color-ink-700)]">不知道用什么？试试这些</div>
                <div className="flex flex-wrap gap-2 justify-center max-w-[420px]">
                  {EXAMPLE_QUERIES.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setQuery(q)}
                      className="text-[12px] px-3 py-1.5 rounded-full border border-[color:var(--color-line)] text-[color:var(--color-ink-600)] hover:bg-[color:var(--color-duck-50)] hover:border-[color:var(--color-duck-300)]"
                    >
                      {q}
                    </button>
                  ))}
                </div>
                <div className="text-[11px] text-[color:var(--color-ink-300)] mt-1">或直接在上方输入你的问题，自动推荐合适的角色</div>
              </div>
            )}
            {!selectedName && kind !== 'role' && (
              <div className="text-[12px] text-[color:var(--color-ink-300)] text-center mt-12">
                左侧选一个看详情
              </div>
            )}
            {selectedName && !detail && (
              <div className="text-[11px] text-[color:var(--color-ink-300)] flex items-center gap-2">
                <Loader2 size={12} className="animate-spin" /> 拉详情中
              </div>
            )}
            {detail && (
              <div className="flex flex-col gap-3">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="text-[16px] font-medium text-[color:var(--color-ink-900)]">{detail.title}</h3>
                    {roleIsInstalled && (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-green-100 text-green-700 flex items-center gap-0.5">
                        <CheckCircle2 size={11} /> 已安装
                      </span>
                    )}
                    <span className={`text-[11px] px-1.5 py-0.5 rounded ${TIER_BADGE[detail.trustTier].color}`}>
                      {TIER_BADGE[detail.trustTier].label}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-[color:var(--color-duck-600)]">
                    {kind === 'role'
                      ? `${(detail as RoleArtifact).category} · v${detail.version} · by ${detail.author.displayName}`
                      : `/wf-${detail.name} · v${detail.version} · by ${detail.author.displayName}`}
                  </div>
                </div>

                <p className="text-[12px] text-[color:var(--color-ink-700)]">{detail.description}</p>

                {/* sandbox decision preview — 仅 workflow 有意义 */}
                {kind === 'workflow' && (
                <div className="rounded-md bg-[color:var(--color-line-soft)] p-2.5 text-[11px] flex items-start gap-2">
                  <Shield size={12} className="text-[color:var(--color-ink-500)] shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <div className="font-medium mb-0.5">安装后沙箱模式</div>
                    <div className="text-[color:var(--color-ink-500)]">
                      {detail.trustTier === 'official' || detail.trustTier === 'verified'
                        ? 'inline — 在主 webview 上下文跑，性能最好，信任的代码'
                        : 'worker — 在 Web Worker 隔离 sandbox 跑，无 Tauri/window 访问；可在 ConnectorsTab 手动改'}
                    </div>
                  </div>
                </div>
                )}

                {detail.trustTier === 'anonymous' && (
                  <div className="rounded-md bg-red-50 p-2.5 text-[11px] flex items-start gap-2">
                    <AlertTriangle size={12} className="text-red-600 shrink-0 mt-0.5" />
                    <div className="flex-1 text-red-700">
                      匿名作者。建议先看完整脚本源码再安装。
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-1">
                  {detail.tags.map((t) => (
                    <span key={t} className="text-[11px] px-1.5 py-0.5 rounded bg-[color:var(--color-line-soft)] text-[color:var(--color-ink-500)]">
                      {t}
                    </span>
                  ))}
                </div>

                {kind === 'role' && (
                  <div className="flex flex-col gap-3 text-[11px]">
                    <div>
                      <div className="text-[color:var(--color-ink-500)] mb-1">能力</div>
                      <ul className="flex flex-col gap-1">
                        {(detail as RoleArtifact).capabilities.map((c, i) => (
                          <li key={i} className="flex items-start gap-1.5 text-[color:var(--color-ink-700)]">
                            <Check size={12} className="text-[color:var(--color-duck-600)] shrink-0 mt-0.5" />
                            <span>{c}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    {(() => {
                      const content = (detail as RoleArtifact).content as {
                        prompt?: { system?: string; fewShot?: Array<{ input: string; output: string }> };
                        skills?: Array<{ name: string; slug: string }>;
                      };
                      const sys = content.prompt?.system || '';
                      const fewShot = Array.isArray(content.prompt?.fewShot) ? content.prompt!.fewShot! : [];
                      const skills = Array.isArray(content.skills) ? content.skills : [];
                      return (
                        <>
                          {/* 装前对话预览（用角色现成的 fewShot 样片）—— 装之前先看它怎么聊 */}
                          {fewShot.length > 0 && (
                            <div>
                              <div className="text-[color:var(--color-ink-500)] mb-1.5">对话预览</div>
                              <div className="flex flex-col gap-2 rounded-md bg-[color:var(--color-line-soft)] p-2.5 max-h-64 overflow-y-auto">
                                {fewShot.slice(0, 2).map((ex, i) => (
                                  <div key={i} className="flex flex-col gap-1.5">
                                    <div className="self-end max-w-[85%] rounded-lg rounded-br-sm bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] px-2.5 py-1.5 text-[11px] whitespace-pre-wrap">
                                      {ex.input}
                                    </div>
                                    <div className="self-start max-w-[92%] rounded-lg rounded-bl-sm bg-[color:var(--color-surface)] border border-[color:var(--color-line)] px-2.5 py-1.5 text-[11px] whitespace-pre-wrap line-clamp-6">
                                      {ex.output}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {skills.length > 0 && (
                            <div>
                              <div className="text-[color:var(--color-ink-500)] mb-1">自带技能 {skills.length} 个</div>
                              <div className="flex flex-wrap gap-1">
                                {skills.map((s) => (
                                  <code key={s.slug} className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[color:var(--color-line-soft)] text-[color:var(--color-duck-600)]">
                                    /{s.slug}
                                  </code>
                                ))}
                              </div>
                            </div>
                          )}
                          {sys && (
                            <details className="text-[11px]">
                              <summary className="cursor-pointer text-[color:var(--color-ink-500)] mb-1">
                                查看角色设定（system prompt，{sys.length} 字）
                              </summary>
                              <pre className="mt-2 p-3 rounded bg-[color:var(--color-line-soft)] text-[11px] font-mono overflow-x-auto whitespace-pre-wrap max-h-72 overflow-y-auto">
                                {sys}
                              </pre>
                            </details>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}

                {kind === 'workflow' && (detail as WorkflowArtifact).requires?.tools && (detail as WorkflowArtifact).requires!.tools!.length > 0 && (
                  <div className="text-[11px]">
                    <div className="text-[color:var(--color-ink-500)] mb-1">需要工具：</div>
                    <div className="flex flex-wrap gap-1">
                      {(detail as WorkflowArtifact).requires!.tools!.map((t) => (
                        <code key={t} className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[color:var(--color-line-soft)]">
                          {t}
                        </code>
                      ))}
                    </div>
                  </div>
                )}

                {kind === 'bundle' && (
                  <div className="text-[11px]">
                    <div className="text-[color:var(--color-ink-500)] mb-1">
                      包含 {(detail as BundleArtifact).components.length} 个组件：
                    </div>
                    <div className="flex flex-col gap-1">
                      {(detail as BundleArtifact).components.map((c) => (
                        <div key={`${c.kind}-${c.name}`} className="px-2 py-1 rounded bg-[color:var(--color-line-soft)] flex items-center gap-2">
                          <code className="text-[11px] font-mono text-[color:var(--color-duck-600)]">
                            {c.kind === 'workflow' ? '/wf-' : 'pet:'}{c.name}
                          </code>
                          <span className="text-[11px] text-[color:var(--color-ink-300)]">v{c.version}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2 pt-2 border-t border-[color:var(--color-line)]">
                  {roleIsInstalled ? (
                    <button
                      type="button"
                      onClick={handleUseRole}
                      className="px-3 py-1.5 rounded-md bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] text-[12px] hover:bg-[color:var(--color-duck-600)] flex items-center gap-1.5"
                    >
                      <Play size={12} /> 立即使用
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleInstall}
                      disabled={installing}
                      className="px-3 py-1.5 rounded-md bg-[color:var(--color-duck-500)] text-[color:var(--color-on-brand)] text-[12px] hover:bg-[color:var(--color-duck-600)] disabled:opacity-50 flex items-center gap-1.5"
                    >
                      {installing ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                      {installing ? '安装中...' : kind === 'role' ? '一键安装' : '安装到本地'}
                    </button>
                  )}
                  <span className="text-[11px] text-[color:var(--color-ink-300)]">
                    {kind === 'role'
                      ? (roleIsInstalled ? '雇一个员工，直接开始对话' : '一键装进角色库，装完即可立即使用')
                      : kind === 'workflow'
                      ? `保存到 .duck/workflows/saved/${detail.name}.json`
                      : kind === 'pet'
                      ? `保存到 .duck/pets/${detail.name}/`
                      : `安装 ${(detail as BundleArtifact).components.length} 个组件（workflow + pet）`}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
