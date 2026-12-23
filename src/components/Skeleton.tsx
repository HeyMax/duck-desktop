/**
 * 骨架屏 —— 300ms-2s 加载场景稳定布局（design.md 状态反馈时序）。
 * 用 surface-inset 底 + 高光扫过（只动 transform，合规），不用转圈避免闪烁。
 */

/** 单个骨架块。宽高由 className 控制（Tailwind w- / h- 工具类）。 */
export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <div
      className={`relative overflow-hidden rounded-[8px] bg-[color:var(--color-surface-alt)] ${className}`}
      aria-hidden="true"
    >
      <div className="absolute inset-0 -translate-x-full animate-shimmer bg-gradient-to-r from-transparent via-[color:var(--color-surface)]/70 to-transparent" />
    </div>
  );
}

/** 文档骨架 —— 模拟一段正在读取的文字/文件内容，若干行不等宽骨架条。 */
export function SkeletonDoc({ lines = 6 }: { lines?: number }) {
  // 不等宽让骨架看起来像真实段落，最后一行短
  const widths = ['w-[92%]', 'w-[78%]', 'w-[85%]', 'w-[70%]', 'w-[88%]', 'w-[55%]'];
  return (
    <div className="flex flex-col gap-3 px-6 py-6" role="status" aria-label="加载中">
      <Skeleton className="h-5 w-[45%] mb-1" />
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton key={i} className={`h-3.5 ${widths[i % widths.length]}`} />
      ))}
    </div>
  );
}
