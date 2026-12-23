/**
 * 桌宠动画行规格 —— 与 OpenAI Codex pet 格式完全一致。
 *
 * Atlas: 1536×1872 px, 8 列 × 9 行, 单 cell 192×208 px
 * 来源: https://github.com/openai/skills/blob/main/skills/.curated/hatch-pet/references/animation-rows.md
 *
 * 守 Codex 兼容铁律：行号、帧数、节奏一字不改；后续若 Codex 升 spec
 * 也要保证向下兼容。
 */

export const ATLAS_WIDTH = 1536;
export const ATLAS_HEIGHT = 1872;
export const FRAME_WIDTH = 192;
export const FRAME_HEIGHT = 208;
export const GRID_COLS = 8;
export const GRID_ROWS = 9;

export type PetAnimState =
  | 'idle'
  | 'running-right'
  | 'running-left'
  | 'waving'
  | 'jumping'
  | 'failed'
  | 'waiting'
  | 'running'
  | 'review';

export interface AnimRow {
  /** atlas 行索引 0-8 */
  row: number;
  /** 该状态使用的帧数（从该行第 0 cell 算起）*/
  frames: number;
  /** 每帧停留毫秒数，长度 = frames */
  durations: number[];
  /** 是否单次播放（jumping/waving/failed 等一次性事件后回 idle）*/
  oneShot?: boolean;
}

export const ANIM_ROWS: Record<PetAnimState, AnimRow> = {
  idle: {
    row: 0,
    frames: 6,
    durations: [320, 280, 320, 300, 280, 300],
  },
  'running-right': {
    row: 1,
    frames: 8,
    durations: [120, 120, 120, 120, 120, 120, 120, 220],
  },
  'running-left': {
    row: 2,
    frames: 8,
    durations: [120, 120, 120, 120, 120, 120, 120, 220],
  },
  waving: {
    row: 3,
    frames: 4,
    durations: [140, 140, 140, 280],
    oneShot: true,
  },
  jumping: {
    row: 4,
    frames: 5,
    durations: [140, 140, 140, 140, 280],
    oneShot: true,
  },
  failed: {
    row: 5,
    frames: 8,
    durations: [140, 140, 140, 140, 140, 140, 140, 240],
    oneShot: true,
  },
  waiting: {
    row: 6,
    frames: 6,
    durations: [150, 150, 150, 150, 150, 260],
  },
  running: {
    row: 7,
    frames: 6,
    durations: [120, 120, 120, 120, 120, 220],
  },
  review: {
    row: 8,
    frames: 6,
    durations: [150, 150, 150, 150, 150, 280],
  },
};

/**
 * 用户可见的 3 档高层状态（与 Codex 设计哲学一致）。
 * 每个高层状态对应一组底层动画行，runtime 状态机决定具体用哪个。
 */
export type PetUserState = 'working' | 'waiting' | 'ready';

export const USER_STATE_TO_ANIM: Record<PetUserState, PetAnimState[]> = {
  working: ['running', 'running-right', 'running-left', 'jumping'],
  waiting: ['waiting', 'waving'],
  ready: ['idle', 'review'],
};
