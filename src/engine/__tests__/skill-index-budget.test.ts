/**
 * v0.3.0 task #20：L1 skill 索引 token budget 边界单测。
 *
 * 覆盖：
 *   - 0 skill → 空串
 *   - 全无 whenToUse → 空串（向后兼容 v0.2.x 老角色）
 *   - whenToUse 但 disableModelInvocation=true → 不入选
 *   - 1 skill 正常 → 入选 + 不截断
 *   - 多 skill 超 budget → 截断 + 尾部加"未列出 N 个"
 *   - 第一个 skill 就超 budget（极端） → 空串
 *
 * 这是 v0.3 验收标准 (e) "100 skill 时 budget 截断到 1500 token 且尾部加未列出提示" 的硬保障。
 */
import { describe, it, expect } from 'vitest';
import { buildSkillIndexBlock, SKILL_INDEX_MAX_CHARS } from '../runtime';
import type { Skill } from '../types';

function mkSkill(overrides: Partial<Skill> = {}): Skill {
  const now = '2026-05-25T00:00:00.000Z';
  return {
    id: overrides.id || `s-${Math.random()}`,
    name: overrides.name || 'Test Skill',
    slug: overrides.slug || 'test',
    description: overrides.description || '一句话描述',
    promptTemplate: overrides.promptTemplate || '',
    parameters: overrides.parameters ?? [],
    whenToUse: overrides.whenToUse,
    disableModelInvocation: overrides.disableModelInvocation,
    userInvocable: overrides.userInvocable,
    sideEffects: overrides.sideEffects,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('buildSkillIndexBlock — L1 skill 索引', () => {
  it('skills 为 undefined → 空串（向后兼容老角色）', () => {
    expect(buildSkillIndexBlock(undefined)).toBe('');
  });

  it('空数组 → 空串', () => {
    expect(buildSkillIndexBlock([])).toBe('');
  });

  it('全 skill 无 whenToUse → 空串（老 v0.2.x preset 升级零回归）', () => {
    const skills = [
      mkSkill({ slug: 'a' }),
      mkSkill({ slug: 'b' }),
    ];
    expect(buildSkillIndexBlock(skills)).toBe('');
  });

  it('skill 有 whenToUse 但 disableModelInvocation=true → 不入选', () => {
    const skills = [
      mkSkill({ slug: 'a', whenToUse: '某场景', disableModelInvocation: true }),
    ];
    expect(buildSkillIndexBlock(skills)).toBe('');
  });

  it('1 skill 正常入选 → 含 header + entry + 无截断提示', () => {
    const skills = [
      mkSkill({ slug: 'tour', description: '功能导览', whenToUse: '用户问怎么用时' }),
    ];
    const block = buildSkillIndexBlock(skills);
    expect(block).toContain('## 你挂着的 skills');
    expect(block).toContain('/tour — 功能导览');
    expect(block).toContain('何时用：用户问怎么用时');
    expect(block).not.toContain('因 token budget 截断');
  });

  it('混合入选/不入选 → 只列入选的', () => {
    const skills = [
      mkSkill({ slug: 'a', whenToUse: '场景 a' }), // 入选
      mkSkill({ slug: 'b' }), // 无 whenToUse 不入选
      mkSkill({ slug: 'c', whenToUse: '场景 c', disableModelInvocation: true }), // 被禁不入选
      mkSkill({ slug: 'd', whenToUse: '场景 d' }), // 入选
    ];
    const block = buildSkillIndexBlock(skills);
    expect(block).toContain('/a');
    expect(block).toContain('/d');
    expect(block).not.toContain('/b');
    expect(block).not.toContain('/c');
  });

  it('100 skill 超 budget → 截断 + 尾部加"未列出 N 个"', () => {
    const skills: Skill[] = [];
    for (let i = 0; i < 100; i += 1) {
      skills.push(
        mkSkill({
          slug: `skill-${i}`,
          description: `描述 ${i}`.repeat(5),
          whenToUse: `场景 ${i} 的详细触发条件描述，需要至少几十个字符来达到 budget cap 测试效果`.repeat(2),
        }),
      );
    }
    const block = buildSkillIndexBlock(skills);
    expect(block.length).toBeLessThanOrEqual(SKILL_INDEX_MAX_CHARS + 200); // header + 截断提示余量
    expect(block).toContain('因 token budget 截断');
    expect(block).toMatch(/共 100 个 skill，因 token budget 截断了 \d+ 个/);
  });

  it('自定义 maxChars 严格生效（只够塞 1 个）', () => {
    const skills: Skill[] = [
      mkSkill({ slug: 'a', description: '描述 A 长一点占字符', whenToUse: '场景 A 触发条件描述' }),
      mkSkill({ slug: 'b', description: '描述 B 长一点占字符', whenToUse: '场景 B 触发条件描述' }),
      mkSkill({ slug: 'c', description: '描述 C 长一点占字符', whenToUse: '场景 C 触发条件描述' }),
    ];
    // header ~130 char + 1 entry ~40 char = 170。给 180 → 装下 1 entry，第 2 个加上 ~210 > 180 截断
    const block = buildSkillIndexBlock(skills, 180);
    expect(block).toContain('/a');
    expect(block).not.toContain('/b'); // 被截断
    expect(block).not.toContain('/c');
    expect(block).toContain('因 token budget 截断');
  });

  it('第一个 skill 就超 budget（极端） → 空串', () => {
    const skills = [
      mkSkill({
        slug: 'huge',
        description: 'X'.repeat(5000),
        whenToUse: 'Y'.repeat(5000),
      }),
    ];
    expect(buildSkillIndexBlock(skills, 1000)).toBe('');
  });

  it('SKILL_INDEX_MAX_CHARS 默认值合理（≈ 1500 token）', () => {
    // 4500 char ≈ 1500 token 保守估
    expect(SKILL_INDEX_MAX_CHARS).toBeGreaterThanOrEqual(3000);
    expect(SKILL_INDEX_MAX_CHARS).toBeLessThanOrEqual(6000);
  });
});
