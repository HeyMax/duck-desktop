import { describe, it, expect } from 'vitest';
import {
  ANIM_ROWS,
  ATLAS_HEIGHT,
  ATLAS_WIDTH,
  FRAME_HEIGHT,
  FRAME_WIDTH,
  GRID_COLS,
  GRID_ROWS,
  USER_STATE_TO_ANIM,
} from './anim-rows';

describe('anim-rows (Codex pet 兼容性)', () => {
  it('atlas 尺寸严格符合 Codex spec', () => {
    expect(ATLAS_WIDTH).toBe(1536);
    expect(ATLAS_HEIGHT).toBe(1872);
    expect(FRAME_WIDTH).toBe(192);
    expect(FRAME_HEIGHT).toBe(208);
    expect(GRID_COLS).toBe(8);
    expect(GRID_ROWS).toBe(9);
    expect(GRID_COLS * FRAME_WIDTH).toBe(ATLAS_WIDTH);
    expect(GRID_ROWS * FRAME_HEIGHT).toBe(ATLAS_HEIGHT);
  });

  it('9 个动画 row 全部存在', () => {
    const states = Object.keys(ANIM_ROWS).sort();
    expect(states).toEqual([
      'failed',
      'idle',
      'jumping',
      'review',
      'running',
      'running-left',
      'running-right',
      'waiting',
      'waving',
    ]);
  });

  it('row 索引 0-8 唯一无重复', () => {
    const rows = Object.values(ANIM_ROWS).map((r) => r.row).sort((a, b) => a - b);
    expect(rows).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('每个状态 frames 数与 durations 数组长度一致', () => {
    for (const [state, def] of Object.entries(ANIM_ROWS)) {
      expect(def.durations.length, `${state} durations`).toBe(def.frames);
    }
  });

  it('帧数不超过 GRID_COLS = 8', () => {
    for (const [state, def] of Object.entries(ANIM_ROWS)) {
      expect(def.frames, `${state} frames`).toBeLessThanOrEqual(GRID_COLS);
    }
  });

  it('帧数与 Codex animation-rows.md 完全一致', () => {
    expect(ANIM_ROWS.idle.frames).toBe(6);
    expect(ANIM_ROWS['running-right'].frames).toBe(8);
    expect(ANIM_ROWS['running-left'].frames).toBe(8);
    expect(ANIM_ROWS.waving.frames).toBe(4);
    expect(ANIM_ROWS.jumping.frames).toBe(5);
    expect(ANIM_ROWS.failed.frames).toBe(8);
    expect(ANIM_ROWS.waiting.frames).toBe(6);
    expect(ANIM_ROWS.running.frames).toBe(6);
    expect(ANIM_ROWS.review.frames).toBe(6);
  });

  it('oneShot 状态正确：jumping / waving / failed 标记 oneShot', () => {
    expect(ANIM_ROWS.waving.oneShot).toBe(true);
    expect(ANIM_ROWS.jumping.oneShot).toBe(true);
    expect(ANIM_ROWS.failed.oneShot).toBe(true);
    // 持续循环的不应标 oneShot
    expect(ANIM_ROWS.idle.oneShot).toBeFalsy();
    expect(ANIM_ROWS.running.oneShot).toBeFalsy();
    expect(ANIM_ROWS.waiting.oneShot).toBeFalsy();
  });

  it('USER_STATE_TO_ANIM 覆盖三档高层状态', () => {
    expect(Object.keys(USER_STATE_TO_ANIM).sort()).toEqual([
      'ready',
      'waiting',
      'working',
    ]);
    // 每档对应至少一个底层动画
    for (const list of Object.values(USER_STATE_TO_ANIM)) {
      expect(list.length).toBeGreaterThan(0);
    }
  });
});
