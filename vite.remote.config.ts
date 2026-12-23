/**
 * duck-remote 手机 PWA 独立构建（v0.7）
 *
 * 与主应用/桌宠分开打包：base 固定 /duck/remote/，产物 dist-remote/
 * 自包含（不含主应用 chunk），可独立部署到静态站点。
 *
 *   npm run dev:remote    本地调试（http://localhost:1430/duck/remote/）
 *   npm run build:remote  产出 dist-remote/
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig({
  root: 'src-remote',
  base: '/duck/remote/',
  plugins: [react()],
  server: {
    port: 1430,
  },
  build: {
    outDir: resolve(__dirname, 'dist-remote'),
    emptyOutDir: true,
  },
});
