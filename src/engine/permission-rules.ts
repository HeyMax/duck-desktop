/**
 * v0.4-U: Pattern-based permission rules（对标 CC permissions.allow/deny）
 *
 * 现有 `settings.permissions` 是 per-(empId, toolName) "总是允许/拒绝" cache，
 * 粒度粗 — `run_command("rm -rf X")` 和 `run_command("ls")` 同档。
 *
 * CC 支持模式如 `"Bash(git diff:*)"` allow / `"Bash(rm:*)"` deny — 按 args 模式细
 * 控。本模块加 settings.permissionRules: PermissionRule[]，App.tsx
 * requestPermission 入口前置 evaluate，first-match 决定 allow / deny / ask（ask
 * 则 fall through 现有 dialog/cache 流程）。
 */

export type PermissionAction = 'allow' | 'deny' | 'ask';

export interface PermissionRule {
  /** 工具名（精确匹配，如 'run_command' / 'web_search' / 'mcp:github:create_issue'）*/
  toolName: string;
  /**
   * 可选 regex 字符串，apply 到 JSON.stringify(args)。空 = 仅按 toolName 匹配。
   * 例：toolName='run_command' + argPattern='"command":"(ls|cat|grep|find|wc|head|tail)\\b' → 安全读类命令 allow
   */
  argPattern?: string;
  action: PermissionAction;
  /** UI 列表展示用 */
  description?: string;
  /** 暂时禁用不删 */
  enabled?: boolean;
}

export interface PermissionEvaluation {
  matched: boolean;
  action?: PermissionAction;
  rule?: PermissionRule;
  reason?: string;
}

/**
 * Evaluate rules in order，first match wins。无 match → matched: false（调用方继续走
 * dialog/cache 流程）。disabled / 非法 regex 的 rule 自动跳过。
 */
export function evaluatePermissionRules(
  rules: PermissionRule[] | undefined,
  toolName: string,
  args: Record<string, unknown>,
): PermissionEvaluation {
  if (!rules || rules.length === 0) return { matched: false };
  let argsJson: string;
  try {
    argsJson = JSON.stringify(args);
  } catch {
    argsJson = '';
  }
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    if (rule.toolName !== toolName) continue;
    if (rule.argPattern && rule.argPattern.trim()) {
      let re: RegExp;
      try {
        re = new RegExp(rule.argPattern);
      } catch {
        continue; // 非法 regex 跳过（不抛 + 不阻塞其他 rule）
      }
      if (!re.test(argsJson)) continue;
    }
    return {
      matched: true,
      action: rule.action,
      rule,
      reason: rule.description || `rule: ${toolName}${rule.argPattern ? ` / ${rule.argPattern}` : ''} → ${rule.action}`,
    };
  }
  return { matched: false };
}
