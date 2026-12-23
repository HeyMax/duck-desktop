import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PET_STATE,
  defaultPetPosition,
  clampPosition,
  snapToEdge,
  pickPetForRole,
} from '../pet-state';

describe('pet-state DEFAULTS', () => {
  it('桌宠默认 OFF（v0.2.0 用户决策）', () => {
    expect(DEFAULT_PET_STATE.enabled).toBe(false);
  });

  it('默认 sizeScale = 1.0', () => {
    expect(DEFAULT_PET_STATE.sizeScale).toBe(1.0);
  });

  it('默认 currentPetId = rubber-duck-2-0（v0.2.0 起改用 awesome-codex-pets MIT 资产）', () => {
    expect(DEFAULT_PET_STATE.currentPetId).toBe('rubber-duck-2-0');
  });

  it('默认 position = -1,-1（待初始化哨兵值）', () => {
    expect(DEFAULT_PET_STATE.position.x).toBe(-1);
    expect(DEFAULT_PET_STATE.position.y).toBe(-1);
  });
});

describe('defaultPetPosition', () => {
  it('1080p 屏幕上桌宠在右下角', () => {
    const pos = defaultPetPosition(1920, 1080);
    expect(pos.x).toBeGreaterThan(1900 - 192 - 30);
    expect(pos.y).toBeGreaterThan(1080 - 208 - 30);
    expect(pos.x).toBeLessThan(1920);
    expect(pos.y).toBeLessThan(1080);
  });

  it('小屏幕不出负坐标', () => {
    const pos = defaultPetPosition(100, 100);
    expect(pos.x).toBeGreaterThanOrEqual(0);
    expect(pos.y).toBeGreaterThanOrEqual(0);
  });
});

describe('clampPosition', () => {
  it('屏内坐标不变', () => {
    const pos = clampPosition({ x: 500, y: 300 }, 1920, 1080);
    expect(pos).toEqual({ x: 500, y: 300 });
  });

  it('负坐标 clamp 到 0', () => {
    const pos = clampPosition({ x: -100, y: -50 }, 1920, 1080);
    expect(pos).toEqual({ x: 0, y: 0 });
  });

  it('超出右下角 clamp 到屏边内', () => {
    const pos = clampPosition({ x: 5000, y: 5000 }, 1920, 1080);
    expect(pos.x).toBe(1920 - 192);
    expect(pos.y).toBe(1080 - 208);
  });
});

describe('snapToEdge', () => {
  it('左边吸附', () => {
    const r = snapToEdge({ x: 30, y: 500 }, 1920, 1080);
    expect(r.x).toBe(8);
    expect(r.snapped).toBe(true);
  });

  it('右边吸附', () => {
    const r = snapToEdge({ x: 1700, y: 500 }, 1920, 1080);
    expect(r.x).toBe(1920 - 192 - 8);
    expect(r.snapped).toBe(true);
  });

  it('顶边吸附', () => {
    const r = snapToEdge({ x: 800, y: 30 }, 1920, 1080);
    expect(r.y).toBe(8);
    expect(r.snapped).toBe(true);
  });

  it('底边吸附', () => {
    const r = snapToEdge({ x: 800, y: 1000 }, 1920, 1080);
    expect(r.y).toBe(1080 - 208 - 8);
    expect(r.snapped).toBe(true);
  });

  it('屏中心不吸附', () => {
    const r = snapToEdge({ x: 800, y: 500 }, 1920, 1080);
    expect(r.snapped).toBe(false);
    expect(r.x).toBe(800);
    expect(r.y).toBe(500);
  });

  it('多边同时触发：左 + 顶 同时吸附', () => {
    const r = snapToEdge({ x: 10, y: 10 }, 1920, 1080);
    expect(r.x).toBe(8);
    expect(r.y).toBe(8);
    expect(r.snapped).toBe(true);
  });
});

describe('pickPetForRole（切员工时桌宠跟 role.defaultPetId）', () => {
  it('用户没 pin + role 有 defaultPetId + 当前不同 → 切', () => {
    const r = pickPetForRole(
      { currentPetId: 'rubber-duck-2-0', petPinnedByUser: false },
      { defaultPetId: 'liangzi' },
    );
    expect(r.changed).toBe(true);
    expect(r.nextPetId).toBe('liangzi');
  });

  it('用户没 pin + 当前已经是 role.defaultPetId → 不改（无变化）', () => {
    const r = pickPetForRole(
      { currentPetId: 'liangzi', petPinnedByUser: false },
      { defaultPetId: 'liangzi' },
    );
    expect(r.changed).toBe(false);
    expect(r.nextPetId).toBe('liangzi');
  });

  it('用户已 pin → 任何情况都不改（pin 优先）', () => {
    const r = pickPetForRole(
      { currentPetId: 'rubber-duck-2-0', petPinnedByUser: true },
      { defaultPetId: 'liangzi' },
    );
    expect(r.changed).toBe(false);
    expect(r.nextPetId).toBe('rubber-duck-2-0');
  });

  it('role 没 defaultPetId（如 dada/banker） → 不改', () => {
    const r = pickPetForRole(
      { currentPetId: 'liangzi', petPinnedByUser: false },
      { defaultPetId: undefined },
    );
    expect(r.changed).toBe(false);
    expect(r.nextPetId).toBe('liangzi');
  });

  it('role = null（员工孤儿） → 不改', () => {
    const r = pickPetForRole(
      { currentPetId: 'rubber-duck-2-0', petPinnedByUser: false },
      null,
    );
    expect(r.changed).toBe(false);
    expect(r.nextPetId).toBe('rubber-duck-2-0');
  });

  it('petPinnedByUser undefined（旧用户没这个字段） → 视为没 pin', () => {
    const r = pickPetForRole(
      { currentPetId: 'rubber-duck-2-0' } as { currentPetId: string; petPinnedByUser?: boolean },
      { defaultPetId: 'liangzi' },
    );
    expect(r.changed).toBe(true);
    expect(r.nextPetId).toBe('liangzi');
  });
});
