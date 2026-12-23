/**
 * v0.4 J：5-field crontab parser + nextFireAt 计算
 *
 * 格式："minute hour dayOfMonth month dayOfWeek"（标准 5 段，不含秒）。
 *
 * 每段支持：
 *   - `*` 任意值
 *   - 数字 `5`
 *   - 范围 `1-5`
 *   - 步长 `*​/15` 或 `1-30/5`
 *   - 列表 `1,3,5`
 *   - 组合 `1,3-5,*​/10`
 *
 * 不支持（v0.4 minimal）：
 *   - 缩写月份/星期（"JAN" / "MON"）
 *   - 特殊串（"@daily" / "@hourly" / "?" / "L" / "W"）
 *   - 秒字段（CC 5-field 标准）
 *   - 时区（统一用本地时区，与系统 timezone 一致）
 *
 * 用例：
 *   parseCron("0 9 * * 1-5") → 工作日早 9:00
 *   parseCron("​*​/30 * * * *") → 每 30 分钟
 *   parseCron("0 0 1 * *") → 每月 1 号 00:00
 *
 * nextFireAt(expr, fromMs) → 计算严格大于 fromMs 的下一个 fire 时间。
 * 算法：从 fromMs+1min 开始按分钟向前推，最多扫 4 年（防 expr 无解死循环）。
 */

const FIELD_RANGES: ReadonlyArray<{ name: string; min: number; max: number }> = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dom', min: 1, max: 31 }, // day of month
  { name: 'month', min: 1, max: 12 }, // 1-12
  { name: 'dow', min: 0, max: 7 }, // 0 = Sunday, 7 也是 Sunday（兼容）
];

const MAX_SCAN_MINUTES = 4 * 365 * 24 * 60; // 扫 4 年防死循环

export interface CronExpr {
  raw: string;
  /** 每段是允许值的 Set（minute / hour / dom / month / dow） */
  fields: ReadonlySet<number>[];
}

/**
 * 解析单段的 cron 字段，返回允许值 Set。
 */
function parseField(text: string, min: number, max: number): Set<number> {
  const allowed = new Set<number>();
  for (const piece of text.split(',')) {
    const trimmed = piece.trim();
    if (!trimmed) throw new Error(`空字段段：${text}`);
    let stepStr: string | undefined;
    let rangeOrStar = trimmed;
    if (trimmed.includes('/')) {
      const parts = trimmed.split('/');
      if (parts.length !== 2) throw new Error(`非法 step 段：${trimmed}`);
      rangeOrStar = parts[0];
      stepStr = parts[1];
    }
    const step = stepStr ? parseInt(stepStr, 10) : 1;
    if (!Number.isFinite(step) || step <= 0) {
      throw new Error(`非法 step：${stepStr}`);
    }
    let rangeMin: number;
    let rangeMax: number;
    if (rangeOrStar === '*') {
      rangeMin = min;
      rangeMax = max;
    } else if (rangeOrStar.includes('-')) {
      const [a, b] = rangeOrStar.split('-');
      rangeMin = parseInt(a, 10);
      rangeMax = parseInt(b, 10);
      if (!Number.isFinite(rangeMin) || !Number.isFinite(rangeMax)) {
        throw new Error(`非法范围：${rangeOrStar}`);
      }
      if (rangeMin > rangeMax) throw new Error(`范围倒序：${rangeOrStar}`);
    } else {
      const single = parseInt(rangeOrStar, 10);
      if (!Number.isFinite(single)) throw new Error(`非法值：${rangeOrStar}`);
      rangeMin = single;
      rangeMax = single;
    }
    if (rangeMin < min || rangeMax > max) {
      throw new Error(`值 ${rangeMin}-${rangeMax} 超出范围 ${min}-${max}`);
    }
    for (let v = rangeMin; v <= rangeMax; v += step) {
      allowed.add(v);
    }
  }
  return allowed;
}

/**
 * 解析 cron 字符串。失败抛 Error。
 */
export function parseCron(expr: string): CronExpr {
  const raw = expr.trim();
  const parts = raw.split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`cron 必须是 5 段（minute hour dom month dow），收到 ${parts.length} 段：${raw}`);
  }
  const fields: Set<number>[] = [];
  for (let i = 0; i < 5; i++) {
    const { min, max } = FIELD_RANGES[i];
    try {
      const allowed = parseField(parts[i], min, max);
      // dow 字段 7 等价于 0（周日）
      if (i === 4 && allowed.has(7)) {
        allowed.delete(7);
        allowed.add(0);
      }
      fields.push(allowed);
    } catch (err) {
      throw new Error(`cron 字段 ${i + 1} (${FIELD_RANGES[i].name}) 解析失败: ${(err as Error).message}`);
    }
  }
  return { raw, fields };
}

/**
 * 计算严格大于 fromMs 的下一个 fire 时间（本地时区）。
 *
 * 算法：把 fromMs 的下一分钟（秒/毫秒清零）作起点，按分钟向前推，
 * 检查 (minute, hour, dom, month, dow) 都匹配的第一个时刻。
 * 最多扫 MAX_SCAN_MINUTES（4 年）防 expr 无解死循环（如 "0 0 30 2 *" 2/30 不存在）。
 *
 * 返回 ms timestamp，无解则返回 null。
 */
export function nextFireAt(expr: CronExpr, fromMs: number): number | null {
  const start = new Date(fromMs);
  // 下一分钟整点（秒+毫秒清零）
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1);

  const [minSet, hourSet, domSet, monthSet, dowSet] = expr.fields;

  for (let i = 0; i < MAX_SCAN_MINUTES; i++) {
    const minute = start.getMinutes();
    const hour = start.getHours();
    const dom = start.getDate();
    const month = start.getMonth() + 1; // JS 0-11 → cron 1-12
    const dow = start.getDay(); // 0-6, 0 = Sunday

    if (
      minSet.has(minute)
      && hourSet.has(hour)
      && monthSet.has(month)
      && domSet.has(dom)
      && dowSet.has(dow)
    ) {
      return start.getTime();
    }
    start.setMinutes(start.getMinutes() + 1);
  }
  return null; // 扫 4 年无解
}
