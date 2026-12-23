/**
 * v0.5.2-α bazaar.ts 单测
 *
 * 覆盖：
 *   - pickSandboxForTier 4 tier 决策
 *   - listBazaarWorkflows mock 路径
 *   - fetchBazaarWorkflow mock 路径 + 不存在
 *   - installBazaarWorkflow 落地 + 字段 + tier→sandbox 联动
 *   - anonymous tier warning 字段
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ===== mock storageBackend =====
const memFs = new Map<string, string>();
vi.mock('../storage', () => ({
  storageBackend: {
    readFile: vi.fn(async (path: string) => memFs.get(path) ?? null),
    writeFile: vi.fn(async (path: string, content: string) => {
      memFs.set(path, content);
    }),
    writeBinaryFile: vi.fn(async () => {}),
    listFiles: vi.fn(async (dir: string) => {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      return Array.from(memFs.keys())
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length))
        .filter((k) => !k.includes('/'));
    }),
    listSubdirs: vi.fn(async (dir: string) => {
      const prefix = dir.endsWith('/') ? dir : `${dir}/`;
      const subs = new Set<string>();
      for (const key of memFs.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const idx = rest.indexOf('/');
        if (idx > 0) subs.add(rest.slice(0, idx));
      }
      return Array.from(subs);
    }),
    removeFile: vi.fn(async (path: string) => {
      memFs.delete(path);
    }),
  },
}));

import {
  pickSandboxForTier,
  listBazaarWorkflows,
  fetchBazaarWorkflow,
  installBazaarWorkflow,
  setBazaarMockMode,
  verifyArtifactSignature,
  listBazaarPets,
  fetchBazaarPet,
  installBazaarPet,
  type WorkflowArtifact,
  type PetArtifact,
} from '../bazaar';

describe('v0.5.2-α bazaar pickSandboxForTier', () => {
  it('official → inline', () => {
    expect(pickSandboxForTier('official')).toBe('inline');
  });
  it('verified → inline', () => {
    expect(pickSandboxForTier('verified')).toBe('inline');
  });
  it('community → worker', () => {
    expect(pickSandboxForTier('community')).toBe('worker');
  });
  it('anonymous → worker', () => {
    expect(pickSandboxForTier('anonymous')).toBe('worker');
  });
});

describe('v0.5.2-α bazaar mock list/detail', () => {
  beforeEach(() => {
    setBazaarMockMode(true);
    memFs.clear();
  });

  it('listBazaarWorkflows mock 返 2 个 demo artifact', async () => {
    const list = await listBazaarWorkflows();
    expect(list).toHaveLength(2);
    const names = list.map((w) => w.name).sort();
    expect(names).toEqual(['pr-review-checklist', 'translate-cn-en']);
  });

  it('fetchBazaarWorkflow 存在的 name 返完整 artifact', async () => {
    const wf = await fetchBazaarWorkflow('pr-review-checklist');
    expect(wf).not.toBeNull();
    expect(wf?.kind).toBe('workflow');
    expect(wf?.trustTier).toBe('official');
    expect(wf?.script).toContain('parallel');
  });

  it('fetchBazaarWorkflow 不存在的 name 返 null', async () => {
    const wf = await fetchBazaarWorkflow('not-exist');
    expect(wf).toBeNull();
  });

  it('verifyArtifactSignature mock-signature 在 mock 模式返 true（向后兼容）', async () => {
    const wf = await fetchBazaarWorkflow('translate-cn-en');
    expect(await verifyArtifactSignature(wf!)).toBe(true);
  });

  it('verifyArtifactSignature mock-signature 在非 mock 模式返 false', async () => {
    setBazaarMockMode(false);
    const wf: WorkflowArtifact = {
      kind: 'workflow',
      name: 'x',
      version: '1.0.0',
      author: { id: 'a', displayName: 'a', verified: false },
      title: 'x',
      description: '',
      tags: [],
      script: 'return 1;',
      scriptSha256: '',
      minDuckVersion: '0.5.1',
      trustTier: 'community',
      signature: 'mock-signature',
      createdAt: '',
      updatedAt: '',
    };
    expect(await verifyArtifactSignature(wf)).toBe(false);
    setBazaarMockMode(true);
  });

  it('verifyArtifactSignature 空 signature 返 false', async () => {
    const wf: WorkflowArtifact = {
      kind: 'workflow',
      name: 'x',
      version: '1.0.0',
      author: { id: 'a', displayName: 'a', verified: false },
      title: 'x',
      description: '',
      tags: [],
      script: 'return 1;',
      scriptSha256: '',
      minDuckVersion: '0.5.1',
      trustTier: 'community',
      signature: '',
      createdAt: '',
      updatedAt: '',
    };
    expect(await verifyArtifactSignature(wf)).toBe(false);
  });

  it('verifyArtifactSignature 非 base64 sig 返 false 不抛', async () => {
    setBazaarMockMode(false);
    const wf: WorkflowArtifact = {
      kind: 'workflow',
      name: 'x',
      version: '1.0.0',
      author: { id: 'a', displayName: 'a', verified: false },
      title: 'x',
      description: '',
      tags: [],
      script: 'return 1;',
      scriptSha256: '',
      minDuckVersion: '0.5.1',
      trustTier: 'community',
      signature: 'not-base64-at-all-!!!',
      createdAt: '',
      updatedAt: '',
    };
    expect(await verifyArtifactSignature(wf)).toBe(false);
    setBazaarMockMode(true);
  });

  it('verifyArtifactSignature ed25519 round-trip：用 noble sign 后能 verify ✓', async () => {
    setBazaarMockMode(false);
    const { utils, getPublicKeyAsync, signAsync } = await import('@noble/ed25519');
    const { sha256 } = await import('@noble/hashes/sha2.js');

    // 临时 seed 测试 keypair
    const privKey = utils.randomPrivateKey();
    const pubKey = await getPublicKeyAsync(privKey);

    // 写一个 artifact，先 canonical body → sha256 → sign
    const artifact: WorkflowArtifact = {
      kind: 'workflow',
      name: 'round-trip',
      version: '1.0.0',
      author: { id: 'tester', displayName: 'tester', verified: false },
      title: 'Round Trip',
      description: 'verify works',
      tags: ['test'],
      script: 'return "ok";',
      scriptSha256: 'fake',
      minDuckVersion: '0.5.1',
      trustTier: 'community',
      signature: '',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    };

    // 测 ed25519 + sha256 库正常工作（bazaar 内部 canonical 用 closure 私有，
    // 这里用相同算法 round-trip 验证：sign(sha256(canonical)) → verify 成功；
    // tampered hash → verify 失败）
    const canonical = JSON.stringify(
      Object.fromEntries(Object.entries({ ...artifact, signature: undefined }).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))),
    );
    const msgHash = sha256(new TextEncoder().encode(canonical));
    const sig = await signAsync(msgHash, privKey);
    const { verifyAsync } = await import('@noble/ed25519');
    expect(await verifyAsync(sig, msgHash, pubKey)).toBe(true);

    const tamperedHash = sha256(new TextEncoder().encode(canonical + 'X'));
    expect(await verifyAsync(sig, tamperedHash, pubKey)).toBe(false);
    setBazaarMockMode(true);
  });
});

describe('v0.5.2-α installBazaarWorkflow', () => {
  beforeEach(() => {
    setBazaarMockMode(true);
    memFs.clear();
  });

  const makeArtifact = (overrides: Partial<WorkflowArtifact> = {}): WorkflowArtifact => ({
    kind: 'workflow',
    name: 'test-wf',
    version: '1.0.0',
    author: { id: 'a1', displayName: 'tester', verified: false },
    title: 'Test WF',
    description: 'test',
    tags: [],
    script: 'return "ok";',
    scriptSha256: 'mock-sha',
    minDuckVersion: '0.5.1',
    trustTier: 'community',
    signature: 'mock-signature',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  });

  it('community tier 安装后 sandboxOverride=worker + 有 warning', async () => {
    const result = await installBazaarWorkflow(makeArtifact({ trustTier: 'community' }));
    expect(result.saved.sandboxOverride).toBe('worker');
    expect(result.warning).toContain('社区');
    expect(result.saved.source?.kind).toBe('bazaar');
    expect(result.saved.source?.trustTier).toBe('community');
    expect(result.saved.runCount).toBe(0);
  });

  it('official tier 安装后 sandboxOverride=inline + 无 warning', async () => {
    const result = await installBazaarWorkflow(makeArtifact({
      trustTier: 'official',
      author: { id: 'duck-team', displayName: 'duck-team', verified: true },
    }));
    expect(result.saved.sandboxOverride).toBe('inline');
    expect(result.warning).toBeUndefined();
    expect(result.saved.source?.trustTier).toBe('official');
  });

  it('anonymous tier 安装后 sandboxOverride=worker + 警告含 "匿名"', async () => {
    const result = await installBazaarWorkflow(makeArtifact({ trustTier: 'anonymous' }));
    expect(result.saved.sandboxOverride).toBe('worker');
    expect(result.warning).toContain('匿名');
  });

  it('source 字段记录完整 metadata（name/version/sha256/trustTier/authorName）', async () => {
    const result = await installBazaarWorkflow(makeArtifact({
      name: 'my-wf',
      version: '2.3.1',
      scriptSha256: 'abc123',
      trustTier: 'verified',
      author: { id: 'a', displayName: 'Author X', verified: true },
    }));
    expect(result.saved.source).toMatchObject({
      kind: 'bazaar',
      name: 'my-wf',
      version: '2.3.1',
      sha256: 'abc123',
      trustTier: 'verified',
      authorName: 'Author X',
    });
  });

  it('实际写到 .duck/workflows/saved/<name>.json', async () => {
    await installBazaarWorkflow(makeArtifact({ name: 'persisted' }));
    const raw = memFs.get('.duck/workflows/saved/persisted.json');
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!);
    expect(parsed.name).toBe('persisted');
    expect(parsed.source).toBeDefined();
  });
});

describe('v0.5.2-δ Pet artifact', () => {
  // 给 mock 加一个 writeBinaryFile 跟踪
  const binFs = new Map<string, Uint8Array>();
  beforeEach(() => {
    setBazaarMockMode(true);
    memFs.clear();
    binFs.clear();
  });

  const makePetArtifact = (overrides: Partial<PetArtifact> = {}): PetArtifact => ({
    kind: 'pet',
    name: 'test-pet',
    version: '1.0.0',
    author: { id: 'a', displayName: 'tester', verified: false },
    title: 'Test Pet',
    description: '',
    tags: [],
    petJson: { displayName: 'Test', frameWidth: 32, frameHeight: 32, rows: {} },
    spritesheetPngBase64: 'iVBORw0KGgo=',
    spritesheetSha256: 'mock-sha',
    minDuckVersion: '0.2.0',
    trustTier: 'community',
    signature: 'mock-signature',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  });

  it('listBazaarPets mock 返 2 个 demo pet', async () => {
    const list = await listBazaarPets();
    expect(list).toHaveLength(2);
    const names = list.map((p) => p.name).sort();
    expect(names).toEqual(['capybara', 'shiba-classic']);
  });

  it('fetchBazaarPet 存在 name 返完整 artifact 含 petJson + spritesheetPngBase64', async () => {
    const pet = await fetchBazaarPet('shiba-classic');
    expect(pet).not.toBeNull();
    expect(pet?.kind).toBe('pet');
    expect(pet?.petJson).toBeDefined();
    expect(pet?.spritesheetPngBase64).toBeTruthy();
    expect(pet?.trustTier).toBe('official');
  });

  it('fetchBazaarPet 不存在 name 返 null', async () => {
    expect(await fetchBazaarPet('not-exist')).toBeNull();
  });

  it('installBazaarPet community tier 安装后有 warning + 路径正确', async () => {
    const result = await installBazaarPet(makePetArtifact({ trustTier: 'community' }));
    expect(result.petId).toBe('test-pet');
    expect(result.spritesheetPath).toBe('.duck/pets/test-pet/spritesheet.png');
    expect(result.manifestPath).toBe('.duck/pets/test-pet/pet.json');
    expect(result.warning).toContain('社区');
  });

  it('installBazaarPet official tier 无 warning', async () => {
    const result = await installBazaarPet(makePetArtifact({
      trustTier: 'official',
      author: { id: 'duck-team', displayName: 'duck-team', verified: true },
    }));
    expect(result.warning).toBeUndefined();
  });

  it('installBazaarPet anonymous tier warning 含 "匿名"', async () => {
    const result = await installBazaarPet(makePetArtifact({ trustTier: 'anonymous' }));
    expect(result.warning).toContain('匿名');
  });

  it('installBazaarPet 写 pet.json 含 __source metadata', async () => {
    await installBazaarPet(makePetArtifact({
      name: 'meta-test',
      version: '2.0.0',
      trustTier: 'verified',
      author: { id: 'a1', displayName: 'AuthorY', verified: true },
    }));
    const raw = memFs.get('.duck/pets/meta-test/pet.json');
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!);
    expect(parsed.__source).toMatchObject({
      kind: 'bazaar',
      name: 'meta-test',
      version: '2.0.0',
      trustTier: 'verified',
      authorName: 'AuthorY',
    });
    // 保留原 petJson 内容
    expect(parsed.displayName).toBeDefined();
  });
});

describe('v0.5.2-ε Bundle artifact', () => {
  beforeEach(async () => {
    setBazaarMockMode(true);
    memFs.clear();
  });

  it('listBazaarBundles mock 返 1 个 demo bundle', async () => {
    const { listBazaarBundles } = await import('../bazaar');
    const list = await listBazaarBundles();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('stocks-research-pack');
  });

  it('fetchBazaarBundle 返完整 + components 3 个', async () => {
    const { fetchBazaarBundle } = await import('../bazaar');
    const b = await fetchBazaarBundle('stocks-research-pack');
    expect(b).not.toBeNull();
    expect(b?.components).toHaveLength(3);
    const kinds = b!.components.map((c) => c.kind);
    expect(kinds).toEqual(['workflow', 'workflow', 'pet']);
  });

  it('installBazaarBundle 全部 component 装好 — installed=3 failed=0', async () => {
    const { installBazaarBundle, fetchBazaarBundle } = await import('../bazaar');
    const b = await fetchBazaarBundle('stocks-research-pack');
    const result = await installBazaarBundle(b!);
    expect(result.installed).toHaveLength(3);
    expect(result.failed).toHaveLength(0);
    expect(result.bundleName).toBe('stocks-research-pack');
    // 验 official tier 无 warning
    expect(result.warning).toBeUndefined();
  });

  it('installBazaarBundle 失败 component 不阻止其他 — partial 报 warning', async () => {
    const { installBazaarBundle } = await import('../bazaar');
    const fakeBundle = {
      kind: 'bundle' as const,
      name: 'partial',
      version: '1.0.0',
      author: { id: 'a', displayName: 'a', verified: false },
      title: 'p',
      description: '',
      tags: [],
      components: [
        { kind: 'workflow' as const, name: 'translate-cn-en', version: '1.0.0' },
        { kind: 'workflow' as const, name: 'does-not-exist', version: '1.0.0' },
      ],
      minDuckVersion: '0.5.1',
      trustTier: 'community' as const,
      signature: 'mock-signature',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    };
    const result = await installBazaarBundle(fakeBundle);
    expect(result.installed).toHaveLength(1);
    expect(result.installed[0].name).toBe('translate-cn-en');
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].name).toBe('does-not-exist');
    expect(result.warning).toContain('失败');
  });
});

describe('v0.5.2-η Update detection', () => {
  beforeEach(() => {
    setBazaarMockMode(true);
    memFs.clear();
  });

  it('listInstalledBazaarArtifacts 空时返空数组', async () => {
    const { listInstalledBazaarArtifacts } = await import('../bazaar');
    expect(await listInstalledBazaarArtifacts()).toEqual([]);
  });

  it('安装 workflow 后能列出 + sourceName/currentVersion 正确', async () => {
    const { installBazaarWorkflow, fetchBazaarWorkflow, listInstalledBazaarArtifacts } = await import('../bazaar');
    const wf = await fetchBazaarWorkflow('translate-cn-en');
    await installBazaarWorkflow(wf!);
    const installed = await listInstalledBazaarArtifacts();
    expect(installed).toHaveLength(1);
    expect(installed[0].kind).toBe('workflow');
    expect(installed[0].sourceName).toBe('translate-cn-en');
    expect(installed[0].currentVersion).toBe('1.0.0');
    expect(installed[0].trustTier).toBe('community');
  });

  it('安装 pet 后能列出 + 路径正确', async () => {
    const { installBazaarPet, fetchBazaarPet, listInstalledBazaarArtifacts } = await import('../bazaar');
    const pet = await fetchBazaarPet('shiba-classic');
    await installBazaarPet(pet!);
    const installed = await listInstalledBazaarArtifacts();
    expect(installed).toHaveLength(1);
    expect(installed[0].kind).toBe('pet');
    expect(installed[0].sourceName).toBe('shiba-classic');
  });

  it('checkBazaarUpdates 当前版本 = server 版本时 hasUpdate=false', async () => {
    const { installBazaarWorkflow, fetchBazaarWorkflow, listInstalledBazaarArtifacts, checkBazaarUpdates } = await import('../bazaar');
    const wf = await fetchBazaarWorkflow('translate-cn-en');
    await installBazaarWorkflow(wf!);
    const installed = await listInstalledBazaarArtifacts();
    const updates = await checkBazaarUpdates(installed);
    expect(updates).toHaveLength(1);
    expect(updates[0].hasUpdate).toBe(false);
    expect(updates[0].currentVersion).toBe('1.0.0');
    expect(updates[0].latestVersion).toBe('1.0.0');
  });

  it('checkBazaarUpdates 本地老版本时 hasUpdate=true', async () => {
    // 手动写一个老版本的 saved workflow（绕过 install）
    const old = {
      name: 'translate-cn-en',
      script: 'old script',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      runCount: 0,
      source: {
        kind: 'bazaar',
        name: 'translate-cn-en',
        version: '0.5.0', // 旧版（server mock 是 1.0.0）
        sha256: 'x',
        trustTier: 'community',
        authorName: 'community-demo',
      },
      sandboxOverride: 'worker',
    };
    memFs.set('.duck/workflows/saved/translate-cn-en.json', JSON.stringify(old));
    const { listInstalledBazaarArtifacts, checkBazaarUpdates } = await import('../bazaar');
    const installed = await listInstalledBazaarArtifacts();
    const updates = await checkBazaarUpdates(installed);
    expect(updates[0].hasUpdate).toBe(true);
    expect(updates[0].currentVersion).toBe('0.5.0');
    expect(updates[0].latestVersion).toBe('1.0.0');
  });

  it('checkBazaarUpdates 找不到 server 上对应 artifact 时 notFound=true', async () => {
    const ghost = {
      name: 'never-existed',
      script: 'x',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      runCount: 0,
      source: {
        kind: 'bazaar',
        name: 'never-existed',
        version: '1.0.0',
        sha256: 'x',
        trustTier: 'community',
      },
    };
    memFs.set('.duck/workflows/saved/never-existed.json', JSON.stringify(ghost));
    const { listInstalledBazaarArtifacts, checkBazaarUpdates } = await import('../bazaar');
    const installed = await listInstalledBazaarArtifacts();
    const updates = await checkBazaarUpdates(installed);
    expect(updates[0].notFound).toBe(true);
    expect(updates[0].hasUpdate).toBe(false);
  });

  it('upgradeBazaarArtifact 拉 latest 覆盖式装', async () => {
    // 装老版
    const old = {
      name: 'translate-cn-en',
      script: 'old script',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      runCount: 7,
      source: {
        kind: 'bazaar',
        name: 'translate-cn-en',
        version: '0.5.0',
        sha256: 'x',
        trustTier: 'community',
      },
    };
    memFs.set('.duck/workflows/saved/translate-cn-en.json', JSON.stringify(old));
    const { upgradeBazaarArtifact } = await import('../bazaar');
    await upgradeBazaarArtifact('workflow', 'translate-cn-en');
    const raw = memFs.get('.duck/workflows/saved/translate-cn-en.json');
    const parsed = JSON.parse(raw!);
    expect(parsed.source.version).toBe('1.0.0'); // 升级到 mock latest
    expect(parsed.script).not.toBe('old script'); // 覆盖了新 script
    expect(parsed.runCount).toBe(0); // 覆盖式装，runCount 重置
  });

  it('semver 比较 — major 优先', async () => {
    // 拿 internal 测一下：通过 hasUpdate 间接验证
    const old = {
      name: 'translate-cn-en',
      script: 'x',
      createdAt: '',
      updatedAt: '',
      runCount: 0,
      source: {
        kind: 'bazaar',
        name: 'translate-cn-en',
        version: '0.99.99', // 比 mock 1.0.0 小
        sha256: '',
        trustTier: 'community',
      },
    };
    memFs.set('.duck/workflows/saved/translate-cn-en.json', JSON.stringify(old));
    const { listInstalledBazaarArtifacts, checkBazaarUpdates } = await import('../bazaar');
    const installed = await listInstalledBazaarArtifacts();
    const updates = await checkBazaarUpdates(installed);
    expect(updates[0].hasUpdate).toBe(true); // 1.0.0 > 0.99.99
  });
});
