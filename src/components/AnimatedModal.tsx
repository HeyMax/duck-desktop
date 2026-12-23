/**
 * 弹窗外壳组件 —— 背景淡入 + 面板 spring 缩放进出。
 * 给新弹窗用；旧弹窗的 CSS 动画暂不强制迁移，逐步 retrofit。
 *
 * 使用：
 *   <AnimatedModal open={show} onClose={...}>
 *     <div className="rounded-[20px] bg-[color:var(--color-surface)] ...">面板内容</div>
 *   </AnimatedModal>
 */

import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import { useEscapeKey } from '../hooks/useEscapeKey';

interface AnimatedModalProps {
  open: boolean;
  onClose: () => void;
  /** 面板最大宽度，默认 460 */
  maxWidth?: number;
  children: React.ReactNode;
}

export function AnimatedModal({ open, onClose, maxWidth = 460, children }: AnimatedModalProps) {
  useEscapeKey(onClose, open);
  // 打开时锁定 body 滚动
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
        >
          <motion.div
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth }}
            className="w-full"
            initial={{ opacity: 0, scale: 0.94, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 4 }}
            transition={{ type: 'spring', stiffness: 360, damping: 28, mass: 0.6 }}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
