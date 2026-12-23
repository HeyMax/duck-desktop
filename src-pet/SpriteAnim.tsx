import { useEffect, useRef, useState } from 'react';
import {
  ANIM_ROWS,
  ATLAS_HEIGHT,
  ATLAS_WIDTH,
  FRAME_HEIGHT,
  FRAME_WIDTH,
  type PetAnimState,
} from './anim-rows';

interface SpriteAnimProps {
  atlasUrl: string;
  state: PetAnimState;
  scale?: number;
  /** 单次动画播完后回调（仅 oneShot 状态用）*/
  onOneShotEnd?: () => void;
}

/**
 * 桌宠 spritesheet 动画核心。
 *
 * 用 background-position 切帧，CSS image-rendering: pixelated 保留 pixel-art 锐利感。
 * 不依赖 lottie/rive；setTimeout 驱动节奏；CPU < 0.3% idle。
 */
export function SpriteAnim({ atlasUrl, state, scale = 1.0, onOneShotEnd }: SpriteAnimProps) {
  const def = ANIM_ROWS[state];
  const [frame, setFrame] = useState(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playedRef = useRef(false);
  // onOneShotEnd 通常是父组件 inline 写法 () => setTransientState(null)，每次父 render
  // 引用都变。如果直接进 useEffect deps，父高频 re-render（streaming 时 bubble 一直更新）
  // 会反复 reset 动画到 frame 0 → 桌宠看上去像发狂在摇摆。用 ref 兜住引用，让 deps 只依赖 state。
  const oneShotEndRef = useRef(onOneShotEnd);
  oneShotEndRef.current = onOneShotEnd;

  useEffect(() => {
    setFrame(0);
    playedRef.current = false;
    let cancelled = false;

    const tick = (i: number) => {
      if (cancelled) return;
      setFrame(i);
      const next = i + 1;
      const isLast = next >= def.frames;
      if (isLast && def.oneShot) {
        if (!playedRef.current) {
          playedRef.current = true;
          // 末帧停留完之后通知一次
          timerRef.current = setTimeout(() => {
            if (!cancelled) oneShotEndRef.current?.();
          }, def.durations[i]);
        }
        return;
      }
      timerRef.current = setTimeout(
        () => tick(isLast ? 0 : next),
        def.durations[i],
      );
    };
    tick(0);

    return () => {
      cancelled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
    // 故意不把 onOneShotEnd 放进 deps（用 ref 引用最新值）；def 由 state 派生，跟着 state 一起变
  }, [state, def]);

  const displayW = FRAME_WIDTH * scale;
  const displayH = FRAME_HEIGHT * scale;

  return (
    <div
      data-pet-anim={state}
      style={{
        width: displayW,
        height: displayH,
        backgroundImage: `url(${atlasUrl})`,
        backgroundPosition: `-${frame * FRAME_WIDTH * scale}px -${def.row * FRAME_HEIGHT * scale}px`,
        backgroundSize: `${ATLAS_WIDTH * scale}px ${ATLAS_HEIGHT * scale}px`,
        backgroundRepeat: 'no-repeat',
        imageRendering: 'pixelated',
        pointerEvents: 'auto',
      }}
    />
  );
}
