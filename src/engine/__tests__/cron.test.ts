/**
 * v0.4-J cron parser + nextFireAt 单测
 *
 * 覆盖：
 * - parseField 各种语法（* / 数字 / 范围 / step / 列表 / 组合）
 * - parseField 错误（超出范围 / 非法格式 / 倒序范围）
 * - parseCron 5 段校验 + dow 7→0 映射
 * - nextFireAt 各种 cron + 起点的下次 fire 时间
 * - 边界（夜半 / 月末 / 跨年）
 * - 无解 cron（如 "0 0 30 2 *" 2/30 不存在）→ null
 */
import { describe, it, expect } from 'vitest';
import { parseCron, nextFireAt } from '../cron';

describe('v0.4-J parseCron', () => {
  it('5 段全 *', () => {
    const c = parseCron('* * * * *');
    expect(c.fields[0].size).toBe(60); // minute 0-59
    expect(c.fields[1].size).toBe(24); // hour 0-23
    expect(c.fields[2].size).toBe(31); // dom 1-31
    expect(c.fields[3].size).toBe(12); // month 1-12
    expect(c.fields[4].size).toBe(7);  // dow 0-6 (7 映射到 0 去重)
  });

  it('段数不是 5 → throw', () => {
    expect(() => parseCron('* * * *')).toThrow(/5 段/);
    expect(() => parseCron('* * * * * *')).toThrow(/5 段/);
  });

  it('单一数字', () => {
    const c = parseCron('5 9 1 6 0'); // 6 月 1 日早 9:05 周日
    expect(c.fields[0]).toEqual(new Set([5]));
    expect(c.fields[1]).toEqual(new Set([9]));
    expect(c.fields[2]).toEqual(new Set([1]));
    expect(c.fields[3]).toEqual(new Set([6]));
    expect(c.fields[4]).toEqual(new Set([0]));
  });

  it('范围 1-5', () => {
    const c = parseCron('* * * * 1-5'); // 工作日
    expect(c.fields[4]).toEqual(new Set([1, 2, 3, 4, 5]));
  });

  it('step */15 = 每 15 分钟', () => {
    const c = parseCron('*/15 * * * *');
    expect(c.fields[0]).toEqual(new Set([0, 15, 30, 45]));
  });

  it('范围 + step：0-30/5', () => {
    const c = parseCron('0-30/5 * * * *');
    expect(c.fields[0]).toEqual(new Set([0, 5, 10, 15, 20, 25, 30]));
  });

  it('列表 1,3,5', () => {
    const c = parseCron('* * * * 1,3,5'); // 周一、三、五
    expect(c.fields[4]).toEqual(new Set([1, 3, 5]));
  });

  it('组合 1,3-5,*/10', () => {
    const c = parseCron('1,3-5,*/10 * * * *');
    expect(c.fields[0]).toEqual(new Set([0, 1, 3, 4, 5, 10, 20, 30, 40, 50]));
  });

  it('dow 7 → 0（周日兼容）', () => {
    const c = parseCron('* * * * 7');
    expect(c.fields[4]).toEqual(new Set([0]));
  });

  it('超出范围 → throw', () => {
    expect(() => parseCron('60 * * * *')).toThrow(/超出范围/);
    expect(() => parseCron('* 24 * * *')).toThrow(/超出范围/);
    expect(() => parseCron('* * 32 * *')).toThrow(/超出范围/);
    expect(() => parseCron('* * * 13 *')).toThrow(/超出范围/);
    expect(() => parseCron('* * * * 8')).toThrow(/超出范围/);
  });

  it('范围倒序 → throw', () => {
    expect(() => parseCron('5-1 * * * *')).toThrow(/倒序/);
  });

  it('非法 step → throw', () => {
    expect(() => parseCron('*/0 * * * *')).toThrow(/step/);
    expect(() => parseCron('*/abc * * * *')).toThrow(/step/);
  });
});

describe('v0.4-J nextFireAt', () => {
  // 用固定 timestamp 测，避免 timezone 依赖（用 Date 本地时间 — 测试假设本地 = UTC+0 也接受其他，
  // 关键是各组测试结果之间的相对时间差）
  // 选 2026-05-27 周三 12:34:56 作起点
  const FROM = new Date(2026, 4, 27, 12, 34, 56).getTime(); // month is 0-indexed: 4 = May

  it('每分钟（* * * * *）→ 下一分钟整点', () => {
    const c = parseCron('* * * * *');
    const next = nextFireAt(c, FROM)!;
    const d = new Date(next);
    expect(d.getMinutes()).toBe(35);
    expect(d.getSeconds()).toBe(0);
    expect(d.getMilliseconds()).toBe(0);
  });

  it('整点（0 * * * *）→ 下一个整点 hour:00', () => {
    const c = parseCron('0 * * * *');
    const next = nextFireAt(c, FROM)!;
    const d = new Date(next);
    expect(d.getMinutes()).toBe(0);
    expect(d.getHours()).toBe(13); // 12:34 → 13:00
  });

  it('每天早 9 点（0 9 * * *）从 12:34 推 → 第二天 09:00', () => {
    const c = parseCron('0 9 * * *');
    const next = nextFireAt(c, FROM)!;
    const d = new Date(next);
    expect(d.getMinutes()).toBe(0);
    expect(d.getHours()).toBe(9);
    expect(d.getDate()).toBe(28); // 第二天
  });

  it('工作日早 9 点（0 9 * * 1-5）从周三 12:34 → 周四 09:00', () => {
    const c = parseCron('0 9 * * 1-5');
    const next = nextFireAt(c, FROM)!;
    const d = new Date(next);
    expect(d.getMinutes()).toBe(0);
    expect(d.getHours()).toBe(9);
    expect(d.getDay()).toBe(4); // Thursday
  });

  it('工作日早 9 点从周五 12:34 → 下周一 09:00', () => {
    const friday = new Date(2026, 4, 29, 12, 34).getTime(); // 5/29 Friday
    expect(new Date(friday).getDay()).toBe(5);
    const c = parseCron('0 9 * * 1-5');
    const next = nextFireAt(c, friday)!;
    const d = new Date(next);
    expect(d.getDay()).toBe(1); // Monday
  });

  it('每月 1 号 00:00（0 0 1 * *）从月中 → 下月 1 号 00:00', () => {
    const c = parseCron('0 0 1 * *');
    const next = nextFireAt(c, FROM)!;
    const d = new Date(next);
    expect(d.getMinutes()).toBe(0);
    expect(d.getHours()).toBe(0);
    expect(d.getDate()).toBe(1);
    expect(d.getMonth()).toBe(5); // 6 月 (0-indexed 5)
  });

  it('每 15 分钟（*/15 * * * *）从 12:34 → 12:45', () => {
    const c = parseCron('*/15 * * * *');
    const next = nextFireAt(c, FROM)!;
    const d = new Date(next);
    expect(d.getHours()).toBe(12);
    expect(d.getMinutes()).toBe(45);
  });

  it('严格大于 fromMs（fromMs 命中 cron 也要前进）', () => {
    // 12:35:00 命中 "* * * * *" → next 应是 12:36，不是 12:35
    const exactly = new Date(2026, 4, 27, 12, 35, 0, 0).getTime();
    const c = parseCron('* * * * *');
    const next = nextFireAt(c, exactly)!;
    expect(new Date(next).getMinutes()).toBe(36);
  });

  it('无解 cron 返回 null（"0 0 30 2 *" 2/30 不存在）', () => {
    const c = parseCron('0 0 30 2 *');
    const next = nextFireAt(c, FROM);
    expect(next).toBeNull();
  });

  it('跨年（12 月 31 日 23:55 → "0 0 1 1 *" → 第二年 1/1 00:00）', () => {
    const nye = new Date(2026, 11, 31, 23, 55).getTime();
    const c = parseCron('0 0 1 1 *');
    const next = nextFireAt(c, nye)!;
    const d = new Date(next);
    expect(d.getMonth()).toBe(0); // 1 月
    expect(d.getDate()).toBe(1);
    expect(d.getHours()).toBe(0);
    expect(d.getFullYear()).toBe(2027);
  });
});
