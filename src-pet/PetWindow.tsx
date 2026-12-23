import { useEffect, useMemo, useState } from 'react';
import { SpriteAnim } from './SpriteAnim';
import { runtimeToAnim, type RuntimeStateForPet } from './state-bridge';
import { createDragHandlers } from './interactions/drag';
import { MiniPopover } from './MiniPopover';
import { MiniMenu } from './MiniMenu';
import { MiniPicker, type PickerItem } from './MiniPicker';
import { SpeechBubble } from './SpeechBubble';
import type { PetAnimState } from './anim-rows';

interface PetWindowProps {
  /** 当前选中 pet 的 atlas URL（可能是 bundled `/pets/<id>/spritesheet.png`，
   *  也可能是 user-installed asset:// URL）*/
  atlasUrl: string;
  /** 显示尺寸系数 */
  scale?: number;
}

export function PetWindow({ atlasUrl, scale = 1.0 }: PetWindowProps) {
  const [animState, setAnimState] = useState<PetAnimState>('idle');
  const [transientState, setTransientState] = useState<PetAnimState | null>(null);
  const [tauriWin, setTauriWin] = useState<unknown>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [empPickerOpen, setEmpPickerOpen] = useState(false);
  const [petPickerOpen, setPetPickerOpen] = useState(false);
  const [activeEmpId, setActiveEmpId] = useState<string | undefined>(undefined);
  const [activePetId, setActivePetId] = useState<string | undefined>(undefined);
  // 气泡：从 runtime emit 的 token 流累加 + done 终态
  // userMessage：触发本轮回复的用户问题，顶栏小字展示——12s 自动消失前用户回过头
  // 看气泡时容易忘记当时问的什么，所以一直挂在顶部。
  const [bubble, setBubble] = useState<{
    content: string | null;
    userMessage: string | null;
    streaming: boolean;
  }>({
    content: null, userMessage: null, streaming: false,
  });

  // 气泡显示时把 pet window 往上扩 ~200px 让气泡有空间
  // 气泡消失时缩回原大小（保持底部 anchor，上沿伸缩）
  const PET_BASE_W = 240;
  const PET_BASE_H = 260;
  const PET_EXPANDED_H = 480;
  useEffect(() => {
    if (!tauriWin) return;
    const want = bubble.content !== null ? PET_EXPANDED_H : PET_BASE_H;
    let cancelled = false;
    (async () => {
      try {
        const win = tauriWin as { setSize: (s: unknown) => Promise<void>; outerSize: () => Promise<{ width: number; height: number }>; outerPosition: () => Promise<{ x: number; y: number }>; setPosition: (p: unknown) => Promise<void> };
        const dpr = window.devicePixelRatio || 1;
        const curSize = await win.outerSize();
        const curHeightCss = curSize.height / dpr;
        if (Math.abs(curHeightCss - want) < 4) return; // 已是目标高度
        const pos = await win.outerPosition();
        const { LogicalSize, PhysicalPosition } = await import('@tauri-apps/api/dpi');
        if (cancelled) return;
        await win.setSize(new (LogicalSize as new (w: number, h: number) => unknown)(PET_BASE_W, want));
        // 保持底部 anchor：上沿移动 (newH - oldH) 物理像素
        const dh = Math.round((want - curHeightCss) * dpr);
        await win.setPosition(new (PhysicalPosition as new (x: number, y: number) => unknown)(pos.x, pos.y - dh));
      } catch (err) {
        console.warn('[pet] resize for bubble failed', err);
      }
    })();
    return () => { cancelled = true; };
  }, [bubble.content !== null, tauriWin]);

  // 加载 Tauri Window 句柄（pet 窗自身）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        if (!cancelled) setTauriWin(getCurrentWindow());
      } catch {
        // 浏览器 / vite preview 模式下 Tauri 不可用
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // 监听主窗发来的 runtime 状态事件 + 气泡事件
  useEffect(() => {
    const offs: Array<() => void> = [];
    let cancelled = false;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        offs.push(await listen<{ runtime: RuntimeStateForPet }>(
          'pet:state',
          (e) => {
            if (cancelled) return;
            const next = runtimeToAnim(e.payload.runtime);
            const oneShot = ['jumping', 'waving', 'failed'].includes(next);
            if (oneShot) setTransientState(next);
            else setAnimState(next);
          },
        ));
        // 气泡：assistant 开始（清空主体内容 + 设置当前轮次的用户消息 + 显示打字光标）
        offs.push(await listen<{ userMessage?: string }>('pet:assistant-start', (e) => {
          if (cancelled) return;
          const um = (e.payload?.userMessage ?? '').trim();
          setBubble({
            content: '',
            userMessage: um || null,
            streaming: true,
          });
        }));
        // 气泡：流式更新（throttled 主窗 emit ~150ms 一次）
        // 保留 userMessage（不被 stream payload 覆盖）
        offs.push(await listen<{ content: string }>('pet:assistant-stream', (e) => {
          if (cancelled) return;
          setBubble((prev) => ({
            ...prev,
            content: e.payload.content,
            streaming: true,
          }));
        }));
        // 气泡：结束态（streaming=false → 12s 自动消失）
        offs.push(await listen<{ content: string; celebrate?: boolean }>('pet:assistant-done', (e) => {
          if (cancelled) return;
          setBubble((prev) => ({
            ...prev,
            content: e.payload.content,
            streaming: false,
          }));
          // 真干过活且正常完成 → 放一次庆祝一次性动画（罗哥 = siuuu）
          if (e.payload.celebrate) setTransientState('jumping');
        }));
        // 主窗写完 PetState.currentPetId 后通知 pet 窗 reload 拿新 atlas
        // 用户切员工 → role.defaultPetId 自动套用 → 这里 reload
        offs.push(await listen('pet:reload-atlas', () => {
          if (cancelled) return;
          window.location.reload();
        }));
        // v0.5.1-L: workflow 启动 — 气泡显示 "/wf-<name> 启动" + 切到 tool-thinking 动画
        offs.push(await listen<{ name: string; input?: string }>('pet:wf-start', (e) => {
          if (cancelled) return;
          const inp = (e.payload?.input ?? '').trim();
          const userMsg = inp ? `/wf-${e.payload.name} ${inp}` : `/wf-${e.payload.name}`;
          setBubble({
            content: '启动中...',
            userMessage: userMsg,
            streaming: true,
          });
          setAnimState(runtimeToAnim('tool-thinking'));
        }));
        // v0.5.1-L: workflow 进度 — 气泡更新最新 entry（节流靠主窗 onProgress 已选过滤；这里直接刷）
        offs.push(await listen<{ agentCount: number; level: string; message: string }>('pet:wf-progress', (e) => {
          if (cancelled) return;
          const p = e.payload;
          const text = `${p.agentCount} agent · ${p.message}`;
          setBubble((prev) => ({
            ...prev,
            content: text,
            streaming: true,
          }));
          // checkpoint 触发一次 jumping 庆祝小动作
          if (p.level === 'checkpoint') setTransientState('jumping');
        }));
        // v0.5.1-L: workflow 完成 — 气泡显示结果摘要 + feedback-good 庆祝
        offs.push(await listen<{ name: string; durationMs: number; agentCount: number }>('pet:wf-done', (e) => {
          if (cancelled) return;
          const p = e.payload;
          setBubble((prev) => ({
            ...prev,
            content: `/wf-${p.name} 完成 (${p.durationMs}ms, ${p.agentCount} agent)`,
            streaming: false,
          }));
          setTransientState(runtimeToAnim('feedback-good'));
        }));
        // v0.5.1-L: workflow 失败 — 气泡显示错误 + aborted 状态
        offs.push(await listen<{ name: string; error: string }>('pet:wf-error', (e) => {
          if (cancelled) return;
          const p = e.payload;
          setBubble((prev) => ({
            ...prev,
            content: `/wf-${p.name} 失败: ${p.error}`,
            streaming: false,
          }));
          setAnimState(runtimeToAnim('aborted'));
        }));
        // v0.5.1-Q: schedule 触发 — 头顶冒 ⏰ 气泡
        offs.push(await listen<{ scheduleId: string; employeeName: string; promptHead: string }>('pet:schedule-fired', (e) => {
          if (cancelled) return;
          const p = e.payload;
          setBubble({
            content: `⏰ schedule 触发: ${p.promptHead}`,
            userMessage: `${p.employeeName} ${p.scheduleId}`,
            streaming: false,
          });
          setTransientState(runtimeToAnim('streaming'));
        }));
        // v0.5.1-Q: PreToolUse hook 拒绝 — 桌宠 sad 一下
        offs.push(await listen<{ toolName: string; reason: string }>('pet:hook-denied', (e) => {
          if (cancelled) return;
          const p = e.payload;
          setBubble((prev) => ({
            ...prev,
            content: `🚫 ${p.toolName} denied: ${p.reason}`,
            streaming: false,
          }));
          setAnimState(runtimeToAnim('aborted'));
        }));
        // v0.5.1-Q: 后台任务完成（bg bash / bg subagent）
        offs.push(await listen<{ kind: 'bash' | 'subagent'; taskId: string; summary: string }>('pet:bg-done', (e) => {
          if (cancelled) return;
          const p = e.payload;
          setBubble((prev) => ({
            ...prev,
            content: `✓ bg ${p.kind} 完成: ${p.summary}`,
            streaming: false,
          }));
          setTransientState(runtimeToAnim('feedback-good'));
        }));
      } catch { /* browser preview */ }
    })();
    return () => {
      cancelled = true;
      for (const f of offs) f();
    };
  }, []);

  // 切主窗显隐 / 焦点 —— onDoubleClick 和 mini-menu "打开主窗" 共用
  const toggleMainWindow = async () => {
    try {
      const { getAllWebviewWindows } = await import('@tauri-apps/api/webviewWindow');
      const all = await getAllWebviewWindows();
      const main = all.find((w) => w.label === 'main');
      if (!main) return;
      const isVisible = await main.isVisible();
      if (isVisible) {
        const isFocused = await main.isFocused();
        if (isFocused) await main.minimize();
        else await main.setFocus();
      } else {
        await main.show();
        await main.setFocus();
      }
    } catch (err) {
      console.warn('[pet] toggle main failed', err);
    }
  };

  // 单击桌宠 → 弹 mini-popover（说话）。延迟 220ms 让 dblclick 抢先 cancel 掉。
  // 这里跟之前是反的：原来单击切主窗、双击说话——多数用户单击想说话，所以倒过来。
  const clickTimerRef = useState<{ t: ReturnType<typeof setTimeout> | null }>({ t: null })[0];
  const onClick = () => {
    if (clickTimerRef.t) {
      clearTimeout(clickTimerRef.t);
      clickTimerRef.t = null;
    }
    clickTimerRef.t = setTimeout(() => {
      clickTimerRef.t = null;
      setMenu(null);
      setPopoverOpen(true);
    }, 220);
  };

  // 双击桌宠 → 切主窗显隐（保留老用户肌肉记忆，并且 mini-menu 里也有"打开主窗"项）
  const onDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    if (clickTimerRef.t) {
      clearTimeout(clickTimerRef.t);
      clickTimerRef.t = null;
    }
    void toggleMainWindow();
  };

  // 右键 → mini-menu
  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setPopoverOpen(false);
    setMenu({ x: e.clientX, y: e.clientY });
  };

  // mini-popover 提交：emit 给主窗 runtime
  const sendUserMessage = async (text: string) => {
    try {
      const { emit } = await import('@tauri-apps/api/event');
      await emit('pet:user-message', { content: text });
    } catch (err) {
      console.warn('[pet] mini-popover send failed', err);
    }
  };

  // mini-menu 各项动作：emit 给主窗
  const emitPetRequest = async (event: string, payload?: unknown) => {
    try {
      const { emit } = await import('@tauri-apps/api/event');
      await emit(event, payload ?? {});
    } catch (err) {
      console.warn(`[pet] emit ${event} failed`, err);
    }
  };

  /** 让员工/pet picker 加载 list —— 走主窗的 reply event */
  async function requestList(query: 'list-employees' | 'list-pets'): Promise<PickerItem[]> {
    const { emit, listen } = await import('@tauri-apps/api/event');
    const reqId = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 6);
    return new Promise<PickerItem[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        unlisten?.();
        reject(new Error('主窗未响应（30s 超时）'));
      }, 30_000);
      let unlisten: (() => void) | null = null;
      listen<{ reqId: string; items: PickerItem[]; activeId?: string }>(
        `pet:${query}-reply`,
        (e) => {
          if (e.payload.reqId !== reqId) return;
          clearTimeout(timer);
          if (query === 'list-employees') setActiveEmpId(e.payload.activeId);
          if (query === 'list-pets') setActivePetId(e.payload.activeId);
          unlisten?.();
          resolve(e.payload.items);
        },
      ).then((off) => {
        unlisten = off;
        emit(`pet:${query}-request`, { reqId }).catch(reject);
      }).catch(reject);
    });
  }

  // 拖拽 handler
  // **单位约定**：drag.ts 里 outerPosition() 拿到的是物理像素，所以 getScreenSize
  // 也必须返回物理像素（CSS 像素 × devicePixelRatio）。否则 Retina 屏上算错。
  const dragHandlers = useMemo(
    () =>
      createDragHandlers(
        tauriWin as never,
        () => {
          // 位置持久化：emit 给主窗 runtime 写盘
          (async () => {
            try {
              const { emit } = await import('@tauri-apps/api/event');
              const { getCurrentWindow } = await import('@tauri-apps/api/window');
              const win = getCurrentWindow();
              const pos = await win.outerPosition();
              await emit('pet:position-changed', { x: pos.x, y: pos.y });
            } catch { /* */ }
          })();
        },
        () => {
          const dpr = window.devicePixelRatio || 1;
          return {
            width: Math.round(window.screen.availWidth * dpr),
            height: Math.round(window.screen.availHeight * dpr),
          };
        },
      ),
    [tauriWin],
  );

  return (
    <>
      <div
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onMouseDown={dragHandlers.onMouseDown}
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          // SpeechBubble 和 sprite 一起 column 布局，justifyContent: flex-end 把两者
          // 都压到容器底部 —— 这样气泡自然紧贴鸭子上方，窗口扩高时新增空间在
          // 气泡上方（不再出现"气泡贴顶 / 鸭子贴底 / 中间一片大空白"的丑态）。
          justifyContent: 'flex-end',
          alignItems: 'stretch',
          paddingBottom: 26,
          cursor: 'grab',
        }}
      >
        <SpeechBubble
          content={bubble.content}
          userMessage={bubble.userMessage}
          streaming={bubble.streaming}
          onDismiss={() => setBubble({ content: null, userMessage: null, streaming: false })}
        />
        <div style={{ display: 'flex', justifyContent: 'center', flexShrink: 0 }}>
          <SpriteAnim
            atlasUrl={atlasUrl}
            state={transientState ?? animState}
            scale={scale}
            onOneShotEnd={() => setTransientState(null)}
          />
        </div>
      </div>
      <MiniPopover
        open={popoverOpen}
        onSend={async (text) => {
          await sendUserMessage(text);
          // 不立即关 popover：让用户看到自己发出去；agent 回复展示在头顶气泡
          // 100ms 后关 popover（让 send 动作完成）
          setTimeout(() => setPopoverOpen(false), 100);
        }}
        onClose={() => setPopoverOpen(false)}
      />
      <MiniMenu
        open={menu !== null}
        x={menu?.x ?? 0}
        y={menu?.y ?? 0}
        onClose={() => setMenu(null)}
        onSwitchEmployee={() => setEmpPickerOpen(true)}
        onSwitchPet={() => setPetPickerOpen(true)}
        onOpenSettings={() => void emitPetRequest('pet:request-open-settings')}
        onDisable={async () => {
          // 兜底：先自杀（hide 当前 pet 窗）再 emit。主窗若已被关，emit 没人 listen，
          // 但用户视觉上至少看到桌宠秒消失，不会出现皮皮报的"请神容易送神难"。
          // 主窗活着时它会接 pet:request-disable 改 PetState.enabled=false（持久化）。
          try {
            const { getCurrentWindow } = await import('@tauri-apps/api/window');
            await getCurrentWindow().hide();
          } catch (err) {
            console.warn('[pet] self-hide failed', err);
          }
          await emitPetRequest('pet:request-disable');
        }}
        onQuitApp={async () => {
          // 完全退出达客 —— emit 给主窗去 exit(0)。
          // 主窗 X 关闭只是 hide，React tree 仍在跑，listener 还活着；走 emit 不用
          // 在 pet-window.json 加 process:default 权限。
          // 用户场景：X 关主窗只 hide，要彻底退出走桌宠右键；Windows 没 Cmd+Q 这是主路径。
          await emitPetRequest('app:request-quit');
        }}
      />
      <MiniPicker
        open={empPickerOpen}
        title="切换员工"
        loadItems={() => requestList('list-employees')}
        activeId={activeEmpId}
        onPick={async (id) => {
          await emitPetRequest('pet:switch-employee', { employeeId: id });
          setActiveEmpId(id);
        }}
        onClose={() => setEmpPickerOpen(false)}
      />
      <MiniPicker
        open={petPickerOpen}
        title="换个形象"
        loadItems={() => requestList('list-pets')}
        activeId={activePetId}
        onPick={async (id) => {
          await emitPetRequest('pet:switch-pet', { petId: id });
          setActivePetId(id);
          // 立即换 atlas（不等主窗响应）
          window.location.reload();
        }}
        onClose={() => setPetPickerOpen(false)}
      />
    </>
  );
}
