/**
 * 头像图片处理：
 * 1. 读取用户选的文件
 * 2. 用 canvas 缩放到最大 256x256（保持等比，center-crop 成正方形）
 * 3. 导出 JPEG quality 0.85 base64 data URL
 *
 * 必须压缩，不然原图（手机随便一张几 MB）塞 localStorage 直接爆炸
 */

const MAX_SIZE = 256;
const QUALITY = 0.85;

/** 允许的图片 MIME 类型（用在 <input accept> 和运行时 guard）*/
export const IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
] as const;

/** 允许的扩展名（用在 <input accept> 和运行时 guard，防 MIME 缺失）*/
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'] as const;

/** <input type=file> 的 accept 属性值，显式列 MIME + 扩展名，macOS Finder 会乖 */
export const IMAGE_ACCEPT_ATTR = [...IMAGE_EXTENSIONS, ...IMAGE_MIME_TYPES].join(',');

function isImageByMime(mime: string): boolean {
  return (IMAGE_MIME_TYPES as readonly string[]).includes(mime.toLowerCase());
}

function isImageByExt(filename: string): boolean {
  const lower = filename.toLowerCase();
  return (IMAGE_EXTENSIONS as readonly string[]).some((ext) => lower.endsWith(ext));
}

/**
 * 严格图片校验：MIME 和扩展名任一命中白名单就通过；两个都不命中才拒绝。
 * 这样能兜住"合法图片但浏览器没给 MIME"的情况，也兜住"用户改名伪装成图片"
 * （因为 loadImage 还会再解一次，解不出来继续报错）。
 */
export function isValidImageFile(file: File): boolean {
  return isImageByMime(file.type || '') || isImageByExt(file.name || '');
}

export async function readImageFileAsCompressedDataUrl(file: File): Promise<string> {
  if (!isValidImageFile(file)) {
    throw new Error(
      `不支持的文件类型${file.name ? `：${file.name}` : ''}，只接受 PNG / JPG / GIF / WEBP / BMP`,
    );
  }
  const dataUrl = await readAsDataUrl(file);
  const img = await loadImage(dataUrl);

  // 按短边裁剪成正方形，再缩到 MAX_SIZE
  const size = Math.min(img.width, img.height);
  const sx = (img.width - size) / 2;
  const sy = (img.height - size) / 2;

  const canvas = document.createElement('canvas');
  canvas.width = MAX_SIZE;
  canvas.height = MAX_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持 canvas');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, size, size, 0, 0, MAX_SIZE, MAX_SIZE);

  return canvas.toDataURL('image/jpeg', QUALITY);
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解析失败'));
    img.src = src;
  });
}
