/**
 * 圆形头像组件
 * src 字段：
 *   - 'data:image/...' 开头 → 渲染 <img>
 *   - 否则当作文字 fallback（emoji 或汉字单字）
 *
 * 不再支持 Lucide 图标名映射 — 用户要求所有头像都是图片或单字符号
 */

interface AvatarProps {
  src: string;
  size?: number;
  /** 圆形背景色（仅 fallback 文字头像生效） */
  bgClassName?: string;
  /** 文字 fallback 的字体颜色 */
  textClassName?: string;
  className?: string;
  ringClassName?: string;
}

export function isImageData(src: string): boolean {
  if (typeof src !== 'string') return false;
  if (src.startsWith('data:image')) return true;
  // public/ 静态资源（/duck-logo.png 之类）或 http(s) URL
  if (src.startsWith('/') || src.startsWith('http://') || src.startsWith('https://')) return true;
  return false;
}

export function Avatar({
  src,
  size = 40,
  bgClassName = 'bg-[color:var(--color-duck-50)]',
  textClassName = 'text-[color:var(--color-duck-700)]',
  className = '',
  ringClassName = '',
}: AvatarProps) {
  const isImg = isImageData(src);
  const dim = { width: size, height: size };

  // 文字 fallback：取首字符（汉字 / 英文 / emoji 都按 1 个字符处理）
  // 注意 emoji 可能是多 UTF-16 单元，用 Array.from 处理
  const firstChar = src ? Array.from(src)[0] || '?' : '?';
  const fontSize = Math.round(size * 0.46);

  if (isImg) {
    return (
      <div
        style={dim}
        className={`shrink-0 rounded-full overflow-hidden flex items-center justify-center bg-[color:var(--color-surface)] ${ringClassName} ${className}`}
      >
        <img
          src={src}
          alt=""
          draggable={false}
          className="w-full h-full object-cover select-none"
        />
      </div>
    );
  }

  return (
    <div
      style={{ ...dim, fontSize }}
      className={`shrink-0 rounded-full flex items-center justify-center font-semibold ${bgClassName} ${textClassName} ${ringClassName} ${className}`}
    >
      {firstChar}
    </div>
  );
}
