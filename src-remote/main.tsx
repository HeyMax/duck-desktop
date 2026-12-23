import React from 'react';
import ReactDOM from 'react-dom/client';
import { RemoteApp } from './RemoteApp';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RemoteApp />
  </React.StrictMode>,
);

// PWA service worker（离线壳 + 后续 push 入口）
if ('serviceWorker' in navigator && !import.meta.env.DEV) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/duck/remote/sw.js', { scope: '/duck/remote/' }).catch(() => {});
  });
}
