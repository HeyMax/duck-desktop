/// <reference types="vite/client" />

/** 构建时由 vite define 注入（package.json version），Tauri getVersion() 不可用时的兜底 */
declare const __APP_VERSION__: string;

declare module '*.md?raw' {
  const content: string;
  export default content;
}

declare module 'pdfjs-dist/build/pdf.worker.mjs' {
  const WorkerMessageHandler: unknown;
  export { WorkerMessageHandler };
}
