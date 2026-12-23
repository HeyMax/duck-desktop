import type { PetAnimState } from './anim-rows';

/**
 * 主窗 runtime 状态 → 桌宠动画状态映射。
 *
 * 由主窗 emit('pet:state', { runtime }) 触发，桌宠监听后转成具体 PetAnimState。
 */

export type RuntimeStateForPet =
  | 'idle'              // agent 空闲
  | 'streaming'          // LLM 文字流式输出
  | 'tool-thinking'      // 执行 web_search / read_file / web_fetch 等思考型工具
  | 'tool-clicking'      // 执行 mouse_click / mouse_drag 等
  | 'tool-typing'        // 执行 keyboard_type / keyboard_press
  | 'tool-screen'        // 执行 screen_capture
  | 'awaiting-approval'  // computer_use 审批弹窗等用户响应
  | 'awaiting-review'    // 任务结束等用户检阅
  | 'feedback-good'      // 用户标"好"
  | 'aborted'            // 用户中断 / 黑名单触发
  | 'employee-switched'; // 切换员工

export function runtimeToAnim(state: RuntimeStateForPet): PetAnimState {
  switch (state) {
    case 'idle': return 'idle';
    case 'streaming':
    case 'tool-thinking': return 'running';
    case 'tool-clicking': return 'running-right';
    case 'tool-typing': return 'running';
    case 'tool-screen': return 'review';
    case 'awaiting-approval': return 'waiting';
    case 'awaiting-review': return 'review';
    case 'feedback-good': return 'jumping';
    case 'aborted': return 'failed';
    case 'employee-switched': return 'waving';
  }
}
