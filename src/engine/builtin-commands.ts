/**
 * 内置 slash 命令注册表（agent 级命令，非 skill 的 /<slug>）。
 *
 * 单一事实源：既给 SlashMenu 补全展示用，也给 /help 列表用，避免两处漂移。
 * 执行逻辑仍在 Workspace.handleChatSubmit 里按 name short-circuit（部分要调 runtime
 * 方法、部分要调 App 回调），这里只放「元数据」——名字 / 参数提示 / 一句话说明。
 *
 * 顺序 = 展示顺序，按常用度排。新增命令：在这里加一条 + 在 handleChatSubmit 加分支。
 */
export interface BuiltinCommand {
  /** 完整命令名，含前导斜杠，如 '/goal' */
  name: string;
  /** 参数提示（无参命令省略），如 '[目标 | clear]' */
  arg?: string;
  /** 一句话说明，SlashMenu 右侧 + /help 都用 */
  hint: string;
}

export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  {
    name: '/goal',
    arg: '[目标 | clear]',
    hint: '设一个持续目标，员工不达成不收工；/goal clear 清除，/goal 查看当前',
  },
  {
    name: '/model',
    arg: '[模型名]',
    hint: '切换当前模型；不带参数则列出可切换的模型',
  },
  {
    name: '/plan',
    hint: '进入 Plan 模式：只调研规划、不动文件，适合先想清楚再动手',
  },
  {
    name: '/review',
    hint: '让一个独立子 agent 审一遍本会话最近的产出，给出问题清单',
  },
  {
    name: '/compact',
    hint: '压缩当前对话上下文，释放空间省 token',
  },
  {
    name: '/clear',
    hint: '清空当前对话历史（memdir 长期记忆不动）',
  },
  {
    name: '/help',
    hint: '列出所有可用的内置命令',
  },
];

/** 前缀匹配（用于 SlashMenu 补全）。q 含前导斜杠，如 '/go'。空 '/' 返回全部。 */
export function matchBuiltinCommands(q: string): BuiltinCommand[] {
  const query = q.toLowerCase();
  if (query === '/') return BUILTIN_COMMANDS;
  return BUILTIN_COMMANDS.filter((c) => c.name.toLowerCase().startsWith(query));
}
