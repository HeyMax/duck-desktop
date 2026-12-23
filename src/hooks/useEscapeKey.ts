import { useEffect, useRef } from 'react';

type Handler = () => void;
type Entry = { current: Handler };

const stack: Entry[] = [];
let listenerAttached = false;

function ensureListener() {
  if (listenerAttached) return;
  listenerAttached = true;
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const top = stack[stack.length - 1];
    if (!top) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    top.current();
  });
}

export function useEscapeKey(onClose: Handler, enabled: boolean = true) {
  const ref = useRef<Handler>(onClose);
  ref.current = onClose;

  useEffect(() => {
    if (!enabled) return;
    ensureListener();
    stack.push(ref);
    return () => {
      const idx = stack.lastIndexOf(ref);
      if (idx !== -1) stack.splice(idx, 1);
    };
  }, [enabled]);
}
