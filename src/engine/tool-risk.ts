/**
 * v0.8 工作台：auto-edit 模式下「安全只读类」工具静默放行。
 *
 * 背景：auto-edit 默认模式原本对每个工具首次调用都弹 PermissionDialog（再"总是允许"缓存），
 * 长任务里会被打断很多次。按产品决策，auto-edit 应对齐 Cowork 但更激进——
 * 安全操作（只读 / 检索 / 计算 / 任务 / 看屏幕）静默执行，只有「不可逆 / 外发 / 控屏」才弹窗
 * （即把 PermissionDialog 当作「预览效果再决定」的 checkpoint）。
 *
 * 单一事实源：复用 tools.ts 已定义的 PLAN_MODE_READ_ONLY_TOOLS（plan 模式只读白名单）
 * + CU_READ_TOOLS（看屏幕三件套）。这两个集合本就是「不改变外部状态」的工具，语义对齐。
 *
 * 不在静默集合（仍走 dialog / cache）：
 *   write_file / edit_file / run_command / run_command_bg / save_note /
 *   delegate_to_employee / spawn_subagent / mcp_invoke_tool / schedule_wakeup /
 *   mouse_* / keyboard_* / focus_window（CU_WRITE_TOOLS）
 */
import { PLAN_MODE_READ_ONLY_TOOLS, CU_READ_TOOLS } from './tools';

export const AUTO_EDIT_SILENT_TOOLS: ReadonlySet<string> = new Set<string>([
  ...PLAN_MODE_READ_ONLY_TOOLS,
  ...CU_READ_TOOLS,
]);

/** auto-edit 模式下该工具是否静默放行（无需弹 PermissionDialog） */
export function isAutoEditSilent(toolName: string): boolean {
  return AUTO_EDIT_SILENT_TOOLS.has(toolName);
}
