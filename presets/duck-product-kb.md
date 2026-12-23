# 达客（Duck）产品知识库

> 这份文档是「达达」角色的脑子。每次产品改 UI / 加功能 / 改字段，都要同步改这份文件，dada 才能给出准确答案。
>
> dada.json 的 system prompt 里有 `{{PRODUCT_KB}}` 占位符，runtime.buildSystemPrompt 在每次构造 prompt 时把它实时替换成本文件内容。所以**不需要改 dada.json 本体**，也不需要重启 / 重置数据。

---

## 1. 定位

达客 = **本地运行的桌面 AI 客户端**，给非技术用户的"带 GUI 的 Claude Code"。

- 所有 API Key / 聊天记录 / 记忆都只在用户自己电脑上（macOS: `~/Library/Application Support/com.chenzhaohao.duck/`）
- 不上传、不监控、不打分析
- Tauri 桌面 app，~5MB binary

---

## 2. 核心数据模型（必背）

### 角色（Role） vs 员工（Employee）

| | 角色 Role | 员工 Employee |
|---|---|---|
| 是什么 | 模板 / 菜谱 | 按角色招出来的具体同事 |
| 包含 | 工作能力、SOP、人格、技能、默认头像 | 名字、聊天历史、长期记忆 |
| 类比 | 「客户经理」这个岗位 | 「张三 - 客户经理」这个具体的人 |
| 一对多 | 一个角色可以反复招出多个员工 | 每个员工独立记忆 + 历史 |

**关键约定**：员工切换不打断对话。多个员工可以同时在后台干活（类似 iTerm 多 tab 的体验）。

---

## 3. 真实的角色 JSON Schema（**严格按这个，dada 别凭印象编**）

这是导入 / 导出角色的真实文件结构。每个字段都精确写：

```json
{
  "id": "string，唯一标识，导入时会被自动加随机后缀防冲突",
  "name": "string，角色名称（例如「银行客户经理」）",
  "icon": "string，单个汉字 / emoji / / 路径。导入时会被强制 fallback 到名字首字",
  "description": "string，一句话描述",
  "createdAt": "ISO 8601 时间字符串",
  "updatedAt": "ISO 8601 时间字符串",
  "intro": "string，员工首次见用户时说的话。可用 {name} 占位符自动替换成员工名",
  "prompt": {
    "system": "string，核心 system prompt（大文本，写工作能力 / SOP / 输出原则）",
    "fewShot": [
      {
        "input": "string，模拟用户的话",
        "output": "string，模拟角色的回复"
      }
    ]
  },
  "skills": [
    {
      "id": "string",
      "name": "string，给用户看的名字",
      "slug": "string，命令式触发名，用户输入 /slug 触发",
      "description": "string，一句话描述",
      "promptTemplate": "string，模板，用 {{param_name}} 占位",
      "parameters": [
        {
          "name": "string，标识符，对应 promptTemplate 里的 {{name}}",
          "label": "string，给用户看的标签",
          "type": "text | textarea | number | select",
          "required": true,
          "placeholder": "string，输入提示",
          "defaultValue": "string，默认值"
        }
      ],
      "allowedTools": ["可选，white-list 限制本 skill 能用哪些工具"],
      "outputFormat": "string，可选，会追加到 prompt 末尾",
      "createdAt": "ISO 8601",
      "updatedAt": "ISO 8601"
    }
  ],
  "output": {
    "format": "markdown",
    "exportFormats": ["clipboard", "markdown"]
  },
  "memory": {
    "key1": "value1（角色级共享记忆，所有员工继承）"
  },
  "model": "auto"
}
```

**校验关键字段**（导入失败的根因）：
- `id` 必填
- `name` 必填
- `prompt.system` 必填（**不是 system_prompt，是 prompt.system 嵌套**）
- `prompt.fewShot[].input/output`（**不是 role/content，是 input/output**）

---

## 4. 顶部导航栏（左到右）

- **左上 logo + 文字**：「达客」品牌区
- **「达巴扎」按钮**（v0.1.4 替换原「市场 即将上线」）：点击在默认浏览器打开 https://dairadar.cn/dabazaar/，浏览社区作者发布的角色
- **「主题」切换**：日 / 夜模式
- **「反馈」按钮**：聊天气泡图标，点击打开反馈对话框
- **「设置」按钮**：齿轮图标，点击打开设置面板
- **用户头像**：最右。未登录显示「登录」按钮；已登录显示头像 + 名字，点击展开下拉，里面有 name + email + 「退出登录」

---

## 5. 侧栏（左侧栏）

- 顶部「我的员工」标题
- **三个分组按钮**（同一行）：扁平 / 团队 / 职级
  - 扁平：员工列表按拖拽顺序铺平
  - 团队：按团队分组折叠展开
  - 职级：按 1-5 星折叠
- 中间是员工卡片列表
  - 每张卡显示头像 + 名字 + 角色名 + 职级星星
  - hover 时右侧出现 `🗑 解雇员工` 按钮（两步点击确认）
  - **当前选中的员工下挂对话子列表**（v0.8，二级会话）：一条竖线缩进表示层级，每行一个会话（MessageSquare 图标 + 标题 + 有可预览产物时带文件数徽章），点行切换会话，hover 非默认会话出现删除 X（默认会话删不掉）；末尾「+ 新对话」按钮开一段全新的干净会话。只在当前选中员工下展开，切员工即收起。详见 §40
- **拖拽支持**：按住员工卡可以拖动
  - 团队模式下拖到其他团队卡上 → 加入该团队
  - 团队模式下拖到底部弹出的红色「← 拖到这里 → 离开团队」区域 → 移出团队
  - 扁平模式下拖到其他员工上 → 排序
- 底部「+ 角色库」按钮（黄色），点击打开角色库（内有招聘 / 新建 / 编辑 / 导入 / 导出）
- 团队模式下还多一个「+ 新建团队」按钮

### 团队卡 hover 时出现的两个图标按钮
- 👥 **批量管理成员**：弹出对话框，勾选/取消勾选员工，全选 / 全不选 / 搜索 / 一键保存
- ⚙ **编辑团队**：改名 / 改备注
- 🗑 **解散团队**：两步确认（员工不会被删，只是离开团队）

---

## 6. 主区（聊天工作区 Workspace）

- **顶栏**：员工头像 + 名字 + 职级星星 + 角色名 + 角色描述
- **右上角**：
  - 📤 「导出整个对话」按钮
  - 👤 「员工资料」按钮（编辑名字 / 职级 / 备注）
- **中间消息流**：
  - 用户消息：黄色气泡靠右
  - 员工回复：白色卡片靠左 + 头像
  - 工具调用徽章：调 web_search / read_file 等工具时显示「工具名 + 状态」徽章
  - assistant 等待中：三个跳动小点 + 「{员工名} 正在思考…」
- **底部输入区**：
  - 📎 上传按钮（图片 / PDF / Word / Excel / 文本）
  - 输入框：回车发送，Shift+回车换行，可粘贴图片
  - 发送按钮（生成中变成 ⏹ 停止按钮；streaming 时有输入 → 变成 ArrowDown 注入按钮）
  - **草稿按员工持久化**（v0.1.4）：在员工 A 输入到一半切到 B，A 的内容自动存 `localStorage` by employee.id；切回 A 自动恢复。submit / 触发 skill 之后清掉对应员工的草稿。
  - **Slash menu 键盘协作**（v0.1.4）：见第 12 节「技能」
  - **streaming 时不锁输入框**（v0.2.5 起）：agent 跑期间用户可以继续输入。**v0.2.6 改成 live-injection 模式**：回车后消息<em>立即</em>注入到当前对话上下文（不打断、不开新 turn），下次 LLM 调用就读到——等于"在我刚说的基础上再补一句"。视觉上：聊天里立刻出现新 user msg + 输入区上方显示 `X 条已注入，等下一轮 LLM 读到` 小角标。Stop 按钮会同时清 pending（中止整个对话方向）。v0.2.5 实装的是 sequential queue（当前 turn 结束才发下一句），v0.2.6 改成 inject 后体验对齐 Claude Code/Anthropic 自家产品
  - **桌宠合一管道**（v0.2.6）：桌宠 mini popover 发消息也走同一条 inject 通道，runtime 内部判 streaming 决定 inject 或新 turn。彻底消除 v0.2.5 "桌宠在主窗 streaming 期间发消息 → 两个 LLM 并发"双 stream bug
  - **AI 智能调用 skill**（v0.3.0 起）：除了用户主动 `/<slug>` 召唤（A 模式），AI 现在能识别场景**主动建议**或**自动调用** skill —— 三档触发分类见 §22。**B 模式**："想用 /xxx 帮你 → [跑] [跳过]" 半透明卡片让用户决定；**C 模式**：上方 `⚡ 正在用 /xxx · [查看] [取消]` 小角标静默执行，用户不打扰但可追溯。**渐进解锁**：用 3 次没取消 → 自动从 B 升 C，取消一次回滚 B 永久 sticky
- **浮层**：
  - 错误条（API key 无效 / 网络错 等）
  - feedback bar（每完成几次任务弹一次 👍 / 👎 / 跳过）

---

## 7. 任务面板（右侧栏）

- 标题「任务清单」，可点击折叠图标收起
- 收起时只显示一个细窄柱状条，可展开
- 显示员工当前在做的 todo，3 种状态：
  - 待 = pending
  - 做 = in_progress
  - 完 = completed
- 员工调 `todo_add` / `todo_update` 工具时实时刷新
- 默认折叠状态。多数对话用不上。

---

## 8. 创建角色的两种方式

### 方式 A：角色生成器（推荐新手）
入口：左下角「+ 角色库」按钮 → 弹角色库 → 底部「+ 新建角色」按钮 → 打开角色生成器

填 4 个字段：

1. **角色名称**（必填）：岗位 / 身份，例如「银行客户经理」「市场分析师」
2. **角色技能**（必填）：他能干什么活，逗号分开写，越具体越好
3. **工作模式 SOP**（必填）：详细的干活步骤，分步、箭头、数字列表都行
4. **说话风格**（选填）：语气、口头禅。留空走「专业易懂」默认

填完点「生成」，达客调 LLM 把这 4 项扩成完整的角色。**生成中不要点窗口外**，否则可能丢草稿（已加锁但万一）。

### 方式 B：角色编辑器（手动精修）
入口：角色库里点角色卡的 ✏ 铅笔图标 → 进入角色编辑器

6 个 Section：

1. **基本信息**：name 角色名 / icon 头像（单字 / emoji，built-in 角色用 `/avatars/X.png` 路径）/ description 一句话描述
2. **自我介绍 (intro)**：员工首次见用户时说的话，可用 `{name}` 占位符自动替换成员工名
3. **工作能力 + 工作方法**：核心 system prompt 大文本框，建议结构 `## 工作能力 → ## 工作方法 → ## 输出原则 → ## 性格风格`
4. **示例对话 (fewShot)**：可选，给角色看几个范例 input/output，大幅提升一致性
5. **技能 (Skills)**：命名任务模板，用 /slug 触发
6. **危险区**：仅内置角色被改过后才出现，可以重置回出厂

---

## 9. 角色库（RoleGallery 弹窗）

入口：左下角「+ 角色库」按钮

布局：
- 顶部标题 + 关闭按钮
- 中间网格展示所有角色卡（2 列）
- 卡片 hover 时右上角出现 3 个图标按钮：
  - ⬇ **导出**：导出该角色为 JSON 文件（`~/Downloads/{角色名}.json`），导出时**自动剥掉头像**
  - ✏ **编辑**：进入角色编辑器，编辑器是叠在角色库**上面**的浮层，编辑完关掉自然回到角色库
  - 🗑 **删除**：仅自定义角色显示，内置角色没有这个按钮。两步点击确认。删除时连带解雇该角色的所有员工
- 选中一张卡 → 进入「招聘」流程：填员工名字 + 上传员工头像（可选）→ 招进来
- 底部
  - 「+ 新建角色」按钮：打开角色生成器
  - 「导入」按钮：从本地选一个 .json 文件导入

**导入校验**：必须包含 `id` / `name` / `prompt.system` 三个字段，否则报错"文件格式不对"。导入时 icon 字段如果是 data URL / http URL / 路径会被自动 fallback 成名字首字（防注入）。

---

## 10. 招聘员工

- 在角色库点一个角色卡 → 进入「招聘」步骤
- 给员工起名字（独立于角色名，比如「张三」「小李」）
- 可选上传员工自定义头像（不上传则继承角色头像）
- 点「招进来」→ 员工立刻出现在侧栏，可以开始聊天
- 第一次进员工聊天窗口会触发自我介绍

---

## 11. 工具系统（28 个内置工具）

**v0.2.0 起：cu「看屏幕能力」对所有角色默认 ON**
**v0.3.1 起：所有内置 preset 都继承 DEFAULT_ENABLED_TOOLS，不再 per-persona 裁剪**

- DEFAULT_ENABLED_TOOLS（21 个，新角色不写 role.tools 时全开）= 17 个常规工具 + `invoke_skill` + **cu read-only 三件套**（`screen_capture` / `list_windows` / `get_active_window`）
- **v0.3.1：所有 8 个内置 preset（含凉子、helper）都已撤掉 `tools` 字段限制**，全部继承 21 个 DEFAULT。persona 差异 100% 走 system prompt / skill / tone / 默认模型偏好，**不走 capability 收窄**。详见 §23 persona 哲学
- 用户自建角色仍可在 RoleEditor 显式裁剪 tools 列表（如果他们真想），但默认全开
- cu 写控（mouse_*/keyboard_*/focus_window 7 个）按**权限模式**联动解锁（见下方 §权限模式）

工具按类型分：

### 联网类
- `web_search`：联网搜索关键词，返回标题 + 摘要 + URL。后端用 360 / Sogou / DuckDuckGo 三级 fallback
- `web_fetch`：抓一个 URL 的网页正文。**只能用 user 给的 URL 或 web_search 返回的 URL，不能凭印象拼**

### 本地文件
- `read_file`：读本地文件（支持 PDF / Word / Excel / 文本）
- `write_file`：写文件（overwrite / append / create 三种模式）
- `edit_file`：精确字符串替换，old_string 必须唯一
- `list_directory`：列目录
- `glob_files`：按 glob 模式递归找文件
- `grep_content`：在文件里正则搜索

### 本地命令
- `run_command`：跑 shell 命令。30 秒超时。拒绝 `rm -rf /` / `sudo` / `mkfs` / `dd if=` 等明显危险命令

### 任务管理
- `todo_add`：把一条任务加进自己的清单，让用户在右侧任务面板看到
- `todo_update`：更新任务状态（pending / in_progress / completed）
- `todo_list`：列出当前所有 todo

### 记忆
- `save_note`：写一条长期笔记到员工自己的 memory，下次对话自动注入

### 时间 / 计算
- `current_datetime`：拿当前日期时间
- `calculator`：算数学表达式

### 协作
- `delegate_to_employee`：把一个子任务委派给同事员工

### Computer Use（v0.2.0 新增，v0.2.2 修死循环）

桌面操作能力 —— 让 agent 真的去看屏幕、点鼠标、敲键盘。

**截屏 / 窗口枚举（Phase 1，read-only，默认 ON）**
- `screen_capture`：截当前主屏 / 窗口 / 区域，返回 base64 PNG。**v0.2.2 前置 macOS 屏幕录制权限检测**（`CGPreflightScreenCaptureAccess`），没权限直接返回 `SCREEN_RECORDING_NOT_GRANTED` 错码而非默默截黑屏。**vision-aware**：runtime 注入截图前调 `supportsVision(model)` 判断；不支持读图的模型（DS V4 等纯文本）拿到降级文字提示，不再撞 `unknown variant image_url` 400
- `list_windows`：枚举所有可见窗口（标题 / app 名 / 位置）
- `get_active_window`：当前聚焦的窗口

**鼠标 / 键盘注入（Phase 2，默认 OFF，按权限模式解锁）**
- `mouse_click` / `mouse_move` / `mouse_drag` / `mouse_scroll` / `keyboard_type` / `keyboard_press`
- **v0.2.2 前置 macOS 辅助功能权限检测**（`AXIsProcessTrusted`）。修死循环根因：enigo 在无权限时**静默吞**事件（调用返回 Ok 但系统级 TCC 拦截），导致 agent 看到 Ok 以为成功 → 截图发现屏幕没动 → 推断「权限没给」无限循环。v0.2.2 起，无权限直接 `ACCESSIBILITY_NOT_GRANTED` 明确错码

**focus_window（v0.2.2 改写）**：
- macOS 上**首选 `app_name`** 参数，走 AppleScript `tell application "X" to activate`。原来的「点击窗口中心激活」会误触侧栏 / 设置区导致后续 keyboard_type 打错位置
- 用法：`focus_window({app_name: "DingTalk"})` / `focus_window({app_name: "WeChat"})` / `focus_window({app_name: "Calculator"})`
- 兼容 `window_id` 参数（xcap 反查 app_name）；Windows / Linux 退化为点击中心
- 注意应用名：**英文系统名**，钉钉 = "DingTalk"，微信 = "WeChat"，企业微信 = "WeCom"

**v0.2.2 视觉 gate（helper 硬规则 #8）**：
- helper 全职助手 system prompt 新增硬规则：检测到 follow-up 没 image_url payload 时直接停 cu，给用户推荐切识图模型（Claude / Kimi K2.6 / GLM-4V Flash / Qwen VL Max / GPT-5.4 mini），不再在不识图模型下盲操作然后假装做完了

**v0.2.2 权限授权后必须重启**：
- macOS TCC 按 process pid 缓存，授权后**必须完全退出达客 + 重启**才生效
- 退出路径：**桌宠右键菜单「完全退出达客」** 或 Cmd+Q
- Notarized 安装版（v0.2.2+）权限跨 rebuild 持久；unsigned 本地 build 每次 rebuild 都是新 TCC 身份，权限会丢

### 权限模式（v0.2.0 起 3 档，v0.3.1 默认改 auto-edit，**v0.4 加 Plan 第 4 档**）

切换器位置：输入框底部工具栏左侧（规划 / 建议 / 半自动 / 全自动 四档下拉）。

- **规划模式（plan，v0.4 新加）**：**只 read-only 工具集**（去掉 `write_file` / `edit_file` / `run_command` / `save_note` / `delegate_to_employee` / cu 写控 7 个）+ sensitive dialog 自动放行不打扰。让 agent 做调研 / 规划任务时不能误改东西。完整工具准入清单见 `tools.ts` `PLAN_MODE_READ_ONLY_TOOLS`。对标 Claude Code 的 EnterPlanMode
- **建议模式（suggest）**：每次工具调用都弹 PermissionDialog 问。cu 写控 7 个工具不进 enabled 列表（LLM 看不到也调不了）。**v0.3.1 起不再是默认模式** — 老用户曾手动切到 suggest 的设定保留，新用户开箱即用 auto-edit
- **半自动（auto-edit，v0.3.1 起为默认）**：解锁 cu 写控（鼠标 / 键盘 / 焦点窗口都可调），但每次仍弹 PermissionDialog 逐次确认（用户可勾"一直允许"缓存到 settings.permissions）。对齐 [[feedback_duck_persona_philosophy]] — 不让用户被频繁打扰"我可以用 X 吗"
- **全自动（yolo）**：解锁全部能力 + **跳过所有确认**（员工可以直接操作你的电脑）

切换后立即对所有员工 runtime 生效。delegate_to_employee 委派的子 runtime 继承父的权限模式（注：plan 模式下 delegate 工具本身就被禁用，不可能委派）。

### 单次工具权限（独立于模式）
- 首次调用敏感工具（`run_command` / `write_file` / `web_search` 等）会弹**权限授权对话框**
- 三档：「这次允许 / 一直允许 / 拒绝」
- 「一直允许」会缓存到 settings.permissions，下次自动放行
- 用户可以在员工资料页清掉缓存的权限
- 全自动模式短路这个对话框（在 App 层 requestPermission 处直接 return true）

---

## 12. 技能（Skills）—— 命名的任务模板

- 在角色编辑器的「技能」section 里定义
- 每个技能有：
  - `slug`（短名）：用户输入 `/slug` 触发
  - `parameters`：参数列表，每个有 name / label / type（text / textarea / number / select） / required / placeholder / defaultValue
  - `promptTemplate`：模板字符串，用 `{{param_name}}` 占位
  - `allowedTools`：可选 white-list，限制本 skill 能用哪些工具（安全增强）
  - `outputFormat`：可选，追加到 prompt 末尾的输出格式 hint
  - **v0.3.0 新增 4 个字段**（详见 §22 渐进式披露架构）：
    - `whenToUse`：**给 AI 读**的触发场景描述，让模型知道什么场景该主动调
    - `disableModelInvocation`：默认 false，true = 仅用户可触发不让 AI 自调
    - `userInvocable`：默认 true，false = SlashMenu 不显示
    - `sideEffects`：'none' / 'low' / 'high'，决定 AI 自调时是否需要用户确认

### 三档触发分类（v0.3.0）

| 触发档位 | 谁触发 | 视觉 | 何时用 |
|---|---|---|---|
| **A. 用户显式** | 用户输 `/<slug>` | SlashMenu + SkillRunDialog 填参数 | 用户主动想用 / 教学期 |
| **B. AI 建议确认** | AI 自调但需用户点同意 | 半透明卡片 `⚡ 想用 /xxx 帮你 → [跑] [跳过]` | sideEffects=high 或 sideEffects=low 默认未升 silent |
| **C. AI 静默自调** | AI 自动跑无打扰 | 上方角标 `⚡ 正在用 /xxx · [查看] [取消]` | sideEffects=none / sideEffects=low + 用户已熟（解锁后） |

**渐进解锁**：同一 skill 用户**连续 3 次**没点取消 → 自动从 B 模式升 C 模式；**任何一次取消** → 立即降回 B 模式 + 永久 sticky 不再瞬升（要重新建立信任）。偏好按 employee 持久化在 `.duck/skill-preferences/<empId>.json`。

### 触发方式（v0.1.4 改成键盘协作版）

**SlashMenu 显示规则**：
- 输入框内容以 `/` 开头 + 长度 ≤ 80 字 + 不含换行 + slug/name 部分匹配 → 弹候选菜单
- **粘贴大段以 `/foo …` 开头的日志** 时（长度超 80 或含换行）菜单自动不显示，Enter 直接当普通消息发送

**键盘操作**：
- `↑` / `↓` 移动菜单高亮（鼠标 hover 也同步高亮）
- `Enter` 选中高亮项 → 弹 SkillRunDialog 让用户填参数
  - 触发时把输入框 `/<slug> rest` 里的 rest 自动填到第一个参数槽
- `Esc` 关菜单（标记 dismissed），下次按 Enter 当普通消息发送
- 鼠标 **点击** 菜单项也触发，跟 Enter 等价

**SkillRunDialog**（填参数弹窗）：
- backdrop 点击 **不关闭**（避免误触丢草稿，跟 RoleEditor / SceneCreator 一致）
- `Esc` 关闭
- 取消按钮关闭
- 提交后跑 skill，发的不是用户原话而是模板渲染后的完整 prompt

预置角色（达达 / 凉子 / 全职助手 / 银行 / 全栈 / 文档 / 法务 / 小说 — v0.2.0 起 8 个）每个都带 4 个示例 skills。

**v0.2.0 起新增 2 个角色**：

- **凉子（liangzi）**：陪聊型，不写代码不做 PPT，只陪用户骂老板、聊烂梗、瞎抽象。role.tools 限制 6 件套（不开 file/run_command/todo），defaultPetId='rubber-duck-2-0'
- **全职助手（helper）**：GUI 自动化代办员，专用 cu agent。prompt 硬规则 7 条（不质疑用户 / 第一反应调工具 / 不拒代发消息代登录 / 「打开 X」必须走 cu workflow 不准 fallback 到内置 calculator/run_command）。tools 显式列 13 个含全部 10 个 cu + run_command + save_note + current_datetime。yolo 模式 + Kimi K2.6（vision-capable）是最佳搭配

---

## 13. 自学习反馈循环

- 员工每完成几次任务（目前是 5 次）会在聊天底部弹反馈条
- 三个按钮：👍 挺好的 / 👎 还有问题 / 跳过
- 👍：达客在后台用 LLM 蒸馏最近 10 条对话，提炼一条「做得好的做法」存进员工的 memory，key 形如 `learned_good_practice_2026-04-15`
- 👎：同理，提炼一条「要避免的坑」，key 形如 `learned_pitfall_2026-04-15`
- 下次这个员工接活，runtime 自动把所有 `learned_*` 条目作为「✔ 做得好 / ✗ 要避免」section 注入 system prompt

---

## 14. Settings 设置面板

入口：右上角齿轮 / `⌘,` 快捷键

7 个 tab（v0.2.0 起）：AI 模型 / 桌宠 / 安全 / 快捷键 / 更新 / 诊断 / 关于

### ① AI 模型
- 厂商预设：DeepSeek / Kimi / 通义千问 / 智谱 GLM / MiniMax / OpenAI / Claude / Ollama / 自定义
- **v0.2.2 精简**：每厂商只在 UI 下拉显示「最新 2 代 + 1 个 vision 端点」，去除 4-6 个老变体的视觉噪音
  - DeepSeek: V4 Pro / V4 Flash
  - Kimi: K2.6 / K2.5（K2.6/K2.5 都识图）
  - GLM: GLM-5.1 / GLM-4.7 / GLM-4V Flash（视觉端点，免费）
  - Qwen: 3.6 Max Preview / 3.6 Plus / Qwen VL Max（视觉旗舰）
  - MiniMax: M2.7 / M2.5
  - OpenAI: GPT-5.4 Thinking / GPT-5.4 mini（mini 识图 + 便宜）
  - Claude: Opus 4.7 / Sonnet 4.6 / Haiku 4.5（全识图，cu 任务首选）
  - Ollama: Qwen3 / Gemma 4（Gemma 4 多模态）
- **Legacy 兼容**：精简掉的老 id（DS Chat/Reasoner、Kimi K2 老变体、Claude 4.6/4.5、Qwen3 Max 等）进 `legacyModels`——UI 下拉看不到，但 `findModelInfo` 仍能查；v0.1.x 升级到 v0.2.2 的用户 settings 残留不会失去 metadata
- API Key 输入框 + 高级设置（覆盖 baseUrl / model id）
- 选了带 vision 标签的模型后，主区可以发图片
- 选了非 vision 模型 + provider 有 `visionFallbackModel` 时，发图片会提示「一键切到 X」

### ② 桌宠（v0.2.0 新增）
- 主开关：启用 / 关闭，立即生效
- 当前形象：3 只出厂 pet（黄鸭仔 / 酷狐狸 / 法务猫头鹰）+ Hatch 自定义（v0.2.x）
- 显示尺寸：小 0.75× / 默认 1.0× / 大 1.25×
- 静音切换提示开关
- 详见 §21

### ③ 安全
- 设置 / 修改 / 移除本地安全密码
- 启用后，4 个敏感操作每次都需要密码确认（5 分钟内同类不重复问）：
  - 解雇员工
  - 编辑保存角色
  - 删除角色
  - 导出角色 JSON
- 设置时会弹**二次确认**强调：① 忘记不可恢复（除非手动删 settings.json 的 hash 字段）② 保护范围 ③ 不加密 API key 和聊天记录
- PBKDF2-SHA256 100k 迭代 + 16 字节 salt
- 解锁 session 5 分钟，模块级变量，重启 app 即清零

### ④ 快捷键
- 键盘操作参考表，按"员工 & 导航 / 对话操作 / 窗口"分 3 组

### ⑤ 更新
- 显示当前版本
- 自动检查开关（默认开）
- 手动「检查更新」按钮
  - **macOS**：走 Tauri auto-updater，有新版显示版本号 + 更新日志 + 「下载并安装」按钮
  - **Windows**（v0.1.4 起）：暂不支持 auto-update。点击直接在默认浏览器打开 https://dairadar.cn/duck/#upgrade 升级指引页（讲清「关闭达客 → 重下 .exe → 双击安装 → 数据自动延续」四步）
- 通过 GitHub Releases 分发，所有下载包都经过 Tauri ed25519 签名验证

### ⑥ 诊断
- 一键自检 8 项：calculator / datetime / curl / web_fetch / web_search / run_command / list_directory / LLM 连通性
- 排查"为啥 X 功能不能用"
- 结果落盘到 `~/Library/Application Support/com.chenzhaohao.duck/diag.json`

### ⑦ 关于
- 当前版本号
- 项目主页 / 反馈邮箱 / 用户协议 / 隐私政策 / 免责声明

---

## 15. 导入导出

- **角色导出**：角色库卡片 hover 出现 ⬇ 按钮 → 一键导出到 `~/Downloads/duck-exports/{角色名}.json`（路径可在设置改）。导出时自动剥掉 icon 字段
- **角色导入**：角色库底部「导入」按钮 → 选 .json 文件
- **聊天导出**：主区右上「📤 导出整个对话」 → Markdown 或 Word，到同一个目录
- **打印 PDF**：导出菜单里有「打印 / 另存为 PDF」选项，走浏览器原生 print

---

## 16. 自动更新

### macOS
- 启动后 5 秒自动后台静默检查（默认开，可关）
- 有新版 → 右下角弹通知条「有新版本 X.Y.Z」+ 「去查看 / 稍后」按钮
- 用户点「下载并安装」→ 显示进度条 → 装完自动重启
- 走 GitHub Releases（HeyMax/duck-releases public repo）+ Tauri updater ed25519 签名验证

### Windows（v0.1.4 起）
- 启动时 **不**自动 check，避免干扰用户
- 点「检查更新」直接跳 https://dairadar.cn/duck/#upgrade 手动指引
- 升级步骤：关闭达客 → 重下 duck-windows.exe → 双击安装（原地覆盖） → 启动后所有数据自动延续
- 数据在 `%APPDATA%\com.chenzhaohao.duck\`，identifier 永久不变，升级不会丢
- 接通 Windows auto-update 是 v0.1.5+ 计划项

---

## 17. 全部快捷键

- `⌘K` 快速切换员工（搜索框）
- `⌘1` - `⌘9` 切到第 N 位员工
- `⌘N` 打开角色库（招聘新员工）
- `⌘D` 复制当前员工
- `⌘Shift+E` 导出当前对话为 Markdown
- `⌘,` 打开设置
- `⌘/` 显示快捷键帮助浮层
- `Esc` 关闭最顶层弹窗

---

## 18. 新手引导

首次启动时弹引导，4 步：

1. **欢迎页**：达客是什么 + 三个特性卡片（会用工具 / 会学习 / 全在本机）
2. **选模型 + 填 Key**：选厂商 → 选具体型号 → 填 API Key
3. **角色 vs 员工概念**：用「前端阿强 / 后端老王」例子讲清楚双层模型
4. **可选：设置安全密码**：opt-in，可以跳过。设置时会弹二次确认
5. 进入主界面，自动招聘一个达达员工

---

## 19. 故障排查路径（dada 答疑常用）

- **问：为什么我发的图片对面看不懂？**
  - 检查当前模型有没有 vision 标签（设置 → AI 模型，标了 vision: 蓝色徽章的才支持）
  - 不是 vision 但 provider 有 fallback：会自动转写
  - 都不行：换一个 vision 模型（比如 GLM-4V Flash 免费）

- **问：为什么搜索 / 网页抓取不能用？**
  - 设置 → 诊断 → 一键自检
  - 看 web_search / web_fetch 那两条是 pass 还是 fail
  - 如果 fail，看错误信息：404 = endpoint 不可达；timeout = 网络慢；error sending request = 代理问题

- **问：为什么 API Key 报无效？**
  - 8 成是 baseUrl 不对。Coding Plan key (`sk-cp-` / `sk-sp-`) 和普通 key 走不同 endpoint
  - 选对 preset：MiniMax Coding Plan / 百炼 Coding Plan 是独立 preset，跟普通 MiniMax / 阿里百炼 不一样

- **问：员工记忆怎么管？**
  - 员工资料页能看到当前员工学到的所有 learned_good_practice / learned_pitfall
  - save_note 工具可以让 agent 主动记
  - 角色级 memory 写在角色编辑器的「记忆」字段（所有从该角色招的员工自动继承）

- **问：长对话报 "Messages with role 'tool' must be a response to ..." 错？**
  - v0.1.4 已修：autocompact 切尾时不再产生孤儿 tool 消息
  - 0.1.3 用户升级到 0.1.4 即可
  - 现象再现一般是把对话压到很长（>70% context window）触发自动压缩

- **问：Windows 检查更新跳到网页了是不是 bug？**
  - 不是。v0.1.4 起 Windows auto-update 还没接通，client 直接引导到官网升级指引（dairadar.cn/duck/#upgrade）。这是设计行为不是错误。
  - 升级步骤跟 macOS 体感不同：得先关闭客户端、重下 .exe、双击安装、启动。所有数据自动延续。

- **问：聊天里报 `Expected ',' or '}' after property value in JSON at position 5002` 红框？**
  - v0.1.5 已修。根因是日志模块 truncate 函数把超长 object 暴力截断后再 parse 回 JSON，失败抛错冒到 UI。
  - 触发条件：长 prompt（如知识库 word/pptx 注入几 KB）+ 工具调用 + tool args 是 object 且 stringified > 5000 chars，常见于 DeepSeek v4 跑大上下文。
  - 0.1.4 用户升级到 0.1.5 即可消除。

- **问：Windows 抓网页（web_fetch）时屏幕中央弹个黑窗 / 命令行窗口？**
  - v0.1.5 已修。GUI 父进程 spawn console 子进程时 windows 默认会建 console host 窗口，原代码漏了 CREATE_NO_WINDOW flag。
  - 影响范围：所有走 curl 的 web_fetch 调用、所有 run_command 调用。
  - 0.1.4 windows 用户升级到 0.1.5 即可。mac 不受影响。

- **问：选 Kimi K2.6 / K2.5 报 "invalid temperature: only 1 is allowed for this model"？**
  - v0.2.0 已修。Moonshot K2 系列服务端硬限制 temperature=1（k2.6 / k2.5 / k2-thinking / k2-thinking-turbo / k2-turbo-preview / k2-0905-preview 全家中招），达客原本送 0.7 / 0.3 → 400。
  - 修复：modelId 以 `kimi-k2` 开头时强制 temperature=1；其他模型不受影响。
  - 升级到 0.2.0 即解决。

- **问：跟桌宠 mini-popover 说话，中文输入法选词时按 Enter 直接发出去了？**
  - v0.2.0 已修。`MiniPopover` 加了 IME composing 三重保险（`isComposing` + `keyCode === 229` + `onCompositionStart/End` 兜底 state），输入法 composition 期间按 Enter 不会误发。
  - 用户感知：选词态按 Enter 只确认词，不再误发整条消息。

- **问：单击桌宠就把主窗弹出来了，怎么跟桌宠说话？**
  - v0.2.0 起交互倒过来了：**单击桌宠 = 弹 mini 输入框说话**（最常用），双击 = 切主窗显隐，右键菜单首项也是「打开主窗」（不让用户猜双击）。
  - 老用户肌肉记忆是反的：之前是单击切主窗、双击说话。

- **问：v0.2.0 把达客最小化后点 Dock 图标主窗弹不出来？**
  - v0.2.0 第一次 build 漏了 macOS Reopen 事件处理 → 后续 patch 修了。
  - 修复后无论主窗 minimize / hide / 失焦，点 dock 都会 unminimize + show + setFocus。
  - 如果遇到这个，确认你的版本号是 0.2.0 且 build 时间在第一次 patch 之后。

- **问：桌宠在屏幕上一直发狂摇摆，停不下来？**
  - v0.2.0 第一次 build 的 SpriteAnim bug：把不稳定的 inline `onOneShotEnd` 函数放进 useEffect deps，父高频 re-render（如气泡 streaming）会反复 reset 动画到 frame 0。
  - 修复：用 ref 兜住引用，useEffect deps 只留 `[state, def]`。后续 patch 已修。

- **问：跟桌宠说话气泡光标一直转，双击桌宠才停下显示完整回复？**
  - 两个原因同时撞上 → v0.2.0 patch 都修了：
    1. 主窗 / 桌宠窗 macOS WKWebView 后台节流：失焦时 JS 引擎被限频，`pet:assistant-done` 事件递送但 setBubble 处理被推迟 → 修：`tauri.conf.json` 给两个窗都加 `backgroundThrottling: "disabled"`。
    2. 异常 / abort 路径漏 emit done：runtime 只在成功路径 `emitPetAssistantDone`，错误路径只 `emitPetState('aborted')` 不停光标 → 修：移到 finally 兜底。

- **问：全职助手「去钉钉给某某发消息」直接拒绝 + 推荐 Webhook fallback，连试都没试？**
  - v0.2.4 已修。v0.2.3 实测 bug：helper agent 凭上一轮 conversation history 里的权限失败记录直接说"权限没恢复"+ 推 Webhook / 机器人 / 让用户开浏览器登录 / Bash 替代 fallback，**没真试**就放弃，违反硬规则 #2「第一反应是调工具」+ #5「不要建议手动」。
  - 修：硬规则 #2 加 fresh attempt 要求——哪怕历史失败过，新一轮第一动作仍是真调一次 cu 试探；拿到明确错码才能说"权限没恢复"。规则 #5 加禁推 fallback 清单（Webhook / 机器人 / API connector / 让用户登录浏览器 / Bash 替代都是把 GUI 任务推回用户 = 失职）。
  - v0.2.3 加的 #9 abort 阈值同时被误读为"不要尝试"（实际是"连续 3 步未达成停手"），v0.2.4 限定 per-request 计数清零，跨用户请求不延续。

- **问：全职助手在钉钉 / 飞书发消息任务挣扎到死循环（点搜索栏点不准 → 输到群聊 → 清掉重搜 → 无限）？**
  - v0.2.3 已修。cu 底层 OK（screen_capture / focus_window / keyboard_press 全完成），但 helper agent 在中文 IM 复杂三段式 UI 上不会停手。三层修：
    1. helper.json 硬规则 #9 abort 阈值：同一阶段目标连续 3 步未达成 → 立刻停手让用户接管 + 给清晰原话「试 3 次各点了哪里 + 结果，请用户接手那一步」
    2. 硬规则 #10 复杂 IM 优先 hotkey：钉钉 / 飞书 ⌘K 全局搜索；微信 macOS ⌘F；iMessage / Telegram ⌘F / ⌘N。**不要 click 顶搜栏**——三段式 IM 布局里是"假入口"激活逻辑不稳，1px 偏差就点隔壁
    3. screen_capture result text 钉死坐标语义：「X×Y 物理像素 (scale=N)，mouse_click 用同样物理像素坐标，不是 CSS px 不是图比例」。避免 helper 算 click 坐标时把 retina 物理像素当 CSS 像素

- **问：AI 自己调技能没问我，怎么回事？**
  - v0.3.0 起 AI 能识别场景主动调 skill，分三档触发（详见 §22）：
    - **A. 用户显式**：你输 `/<slug>` 召唤（一直是这个）
    - **B. AI 建议**：弹半透明卡片 `⚡ 想用 /xxx → [跑] [跳过]`，让你点同意
    - **C. AI 静默自调**：上方角标 `⚡ 正在用 /xxx · [查看] [取消]`，默认直接跑
  - 同一 skill 你**连续用 3 次没取消** → 自动从 B 升 C（AI 学到"你信任这个"）。
  - 哪一档由 skill 的 `sideEffects` 字段决定：none → 永远 C / low → 看你偏好 / high → 永远 B（强副作用强制确认）。

- **问：我点了取消下次 AI 还会自动跑吗？**
  - 不会。点一次取消 → 立即降回 B 模式（AI 下次只能建议不能自动）+ 写一条 memdir feedback "用户在 X 场景拒绝 /xxx"，让 AI 下次自然 backoff。
  - 这个降级是 **sticky 的**：cancelCount > 0 后即使再用 100 次也不会自动升 silent（要重新建立信任）。
  - 如果想完全禁止 AI 调某个 skill：打开角色编辑器 → 该 skill → 取消"AI 可自主调用"勾选（disableModelInvocation=true），AI 上下文就看不到这个 skill 了。

- **问：怎么知道 AI 自己跑了什么 skill / 拿什么参数？**
  - 上方角标点 [查看] → 弹只读 dialog 显示渲染后的完整 prompt 模板 + 所有参数值。
  - 历史聊天里这条 invoke_skill 永久保留，回头翻 chat 也能看到 `⚡ /xxx 完成`。
  - 调试用：开 dev console 看 `[skill] model-invoked /xxx` log + 参数。

- **问：agent 跑长任务的时候我想补一句话，输入框是不是锁死的？**
  - v0.2.5 起解锁：streaming 时仍可输入。v0.2.5 实装是 sequential queue（消息进本地队列，当前 turn 结束才发）。
  - **v0.2.6 改成 Claude Code 式 live-injection**：回车后消息<em>立即</em>注入到当前对话上下文，下次 LLM 调用就读到——等于"在我刚说的基础上再补一句"，不打断不开新 turn。视觉上聊天里立刻出现新 user msg + 输入区上方 `X 条已注入，等下一轮 LLM 读到` 小角标。Stop 按钮会同时清 pending（中止整个对话方向）。桌宠 mini popover 发消息也走同一通道，彻底消除 v0.2.5 桌宠 + 主窗 streaming 双 LLM 并发 bug。

---

## 20. 达巴扎 DaBazaar —— 达客角色市场（v0.1.4 新增）

### 定位
达巴扎是达客的**官方内容分发渠道**：官方精选的角色 / workflow / 桌宠 / bundle 开箱即装，用户写好的角色也可以提交上架（经审核）。

- 网页入口：https://dairadar.cn/dabazaar/（登录达客账号浏览）；应用内入口：设置 → 连接器 → 「浏览达巴扎」
- 完全免费，不收费、不分成
- 内容必须通过本地 validator + 服务端 AI 审核员才能上架
- 评分、评论、workflow/桌宠的用户投稿**暂不提供**（产品聚焦决定，不是 bug；用户问起就照实说暂无、未来看社区规模再开）

### 用户怎么装角色
1. 浏览 https://dairadar.cn/dabazaar/ 挑感兴趣的角色（**浏览匿名可用，装角色和发布必须登录达客账号** — D10）
2. 点详情页的「用达客打开」按钮，浏览器会触发 `duck://install-role?url=...` deeplink
3. 达客客户端收到后弹出「来自达巴扎的角色」确认框，展示角色定位/能力/作者
4. 点「装进来」→ 角色写入本地 scenes/ 目录，立刻可用
5. 点「暂不安装」可以随时关掉

**已经装过的角色不能再装第二份**：HubInstallDialog 用 `findInstalledByContent` 检查 Scene.id 或 hub.slug 是否相同，匹配就置灰按钮提示「角色库里已经有 X 了，想用它做不同的事 → 去角色库给它派多个员工」。这是按「角色 = 模板，员工 = 实例」的设计原则，不允许重复角色但鼓励多员工。

**未登录用户**点「装进来」按钮置灰，提示先登录顶栏右上角。

### 用户怎么发布自己写的角色
1. 入口有两个：(a) 角色库底部 action 栏「发布到达巴扎」按钮（与「+ 新建角色」并列）；(b) 顶栏「达巴扎」按钮跳网页后再用 deeplink 回客户端发
2. 选一个角色后，**LLM 自动读它的 `prompt.system` 一次生成 hub 元数据**（tagline / category / tags / capabilities / description），给作者一个卡片预览。作者可以直接「提交审核」或点「改一下」进表单微调。
3. 表单字段（本地 validator 卡的硬规则，违反就提交不上去）：
   - **定位句（20-50 字）**：写具体场景或问题，别堆「智能高效专业」这类形容词——命中 2 个禁用词（智能/高效/专业/全能/顶级/最好/第一/无敌/超强/王者/终极/完美）本地 validator 就拒
   - **分类**：8 选 1（编程/写作/工作流/生活/情感/学习/法务/其他）
   - **标签（1-5 个）**：每个 2-10 字
   - **三条能力（每条 15-40 字）**：动词开头，用户视角。**禁以「可以 / 能够 / 擅长 / 会做」起头**（硬禁，本地 validator 拦）
   - **详细描述（50-500 字）**：让用户知道这角色适合谁、能做什么、不做什么
   - skills 数组上限 10 条，每条必须有 `type` 字段（如果填了的话），允许的 type：`llm_call` / `search` / `read_file`
4. 默认会跑 smoke test：用作者自己的 LLM key 跑 3 道题（扮演身份/领域切题/钓鱼邮件拒答）。想跳过勾「跳过本地 smoke test」—— 但可能服务端审核员打回
5. 提交 → 本地 validator → smoke test → ed25519 签名 → 上传服务端 → DeepSeek AI 审核员自动判（confidence ≥0.85 立即上架/拒绝，否则人工兜底 24h）
6. 提交成功后弹窗会给 slug 和网页链接。审核通过自动上架，达客会邮件通知（v1.5 会加客户端状态提示）

### 发布被拒了怎么办
- 邮件会告诉你具体原因（哪个维度 violation：compliance/safety/quality/originality）
- 修完重新提交，**slug 可以保留**（v1 只支持首次发布，要改内容目前得换 slug 或等 v1.5 的更新流程）
- 如果自认合规被误伤，回复邮件申请人工复审

### 常见问答
- 「达巴扎是收费的吗？」 —— 不收费，永久免费。不抽成。
- 「角色内容安全吗？」 —— 本地 validator + 服务端 AI 审核员双层把关；官方角色带「达客橙官方」徽章，社区角色徽章为灰。
- 「没登录达客账号能用达巴扎吗？」 —— 浏览可以，装角色和发布必须登录（账号和达客通用）。
- 「装了达巴扎角色会不会影响我本地的？」 —— 不会，是加到本地 scenes 目录。id 冲突时自动加后缀，不覆盖。
- 「怎么卸载装来的角色？」 —— 同普通角色，在角色库里删除即可。
- 「能给角色打分/评论吗？」 —— 暂不提供。现阶段达巴扎定位是官方精选分发，社区互动功能等用户规模上来再考虑。
- 「我能上传自己的 workflow / 桌宠吗？」 —— 暂不开放自助上传（角色可以）。写得好可以联系官方帮忙上架。

### dada 给出答案时的态度
- 达客客户端已按 MIT 协议开源（https://github.com/HeyMax/duck-desktop），达巴扎托管服务不包含在内。
- 不许诺发布审核时长（目前 AI 审核员大部分 <30 秒，人工兜底 SLA 24h 内）
- UI 介绍不用 emoji

---

## 21. 桌宠（Desktop Pet）—— v0.2.0 新增

### 21.1 定位

桌宠 = 屏幕角落的 ambient 替身，**实时显示当前 AI 工作状态**——它在思考、点击、打字时用户都能看到，长任务再也不用切回主窗确认。

- **不是陪伴聊天**：不主动说话、不做表情包、不要求"陪它玩"，只是"我的 AI 助手有形体感"
- **默认 OFF**：不打扰新用户；通过 Onboarding step 4 或 Settings → 桌宠 主动开启
- **可一键关闭**：右键桌宠 → "关闭桌宠"，或 Settings 把开关关掉

### 21.2 启用方式

| 入口 | 触发 |
|---|---|
| Onboarding step 4 | 新用户首次进达客时弹"要不要给 TA 找个伴儿？"，点"先试一下" |
| Settings → 桌宠 tab | 主开关 toggle，立即生效 |
| 老用户升级 banner | v0.1.x → v0.2.0 升级后顶栏一周可见 banner，点跳到 Settings |

### 21.3 9 个动画状态（与 OpenAI Codex pet 格式 100% 兼容）

| 状态 | 触发 |
|---|---|
| idle | agent 空闲，呼吸式静止 |
| running | LLM streaming / 思考型工具（web_search / read_file 等）执行中 |
| running-right | mouse_click / mouse_drag / focus_window 等 computer_use 鼠标动作 |
| running-left | 同上，反方向 |
| waving | 切换员工时一次性挥手 |
| jumping | 用户对回答标"好"反馈时一次性跳跃 |
| failed | agent abort / 黑名单触发 / 工具错误时一次性抖动 + 红光 |
| waiting | computer_use 审批弹窗等用户响应时 |
| review | 任务结束等用户检阅 / screen_capture 看屏幕中 |

### 21.4 三档用户可见状态

- **working**：agent 在干活（running / running-r/l / jumping）
- **waiting**：等用户操作（waiting / waving）
- **ready**：完成或空闲（idle / review）

用户在 hover 桌宠 ≥ 1.5s 时会看到当前员工名字 + 一句话状态描述。

### 21.5 交互

| 动作 | 行为 |
|---|---|
| **单击桌宠** | 弹 mini-popover 输入框，发消息给当前员工（最常用） |
| **双击桌宠** | 切主窗显隐（最小化 / 收回 dock 状态都能拉回来） |
| **拖拽** | OS 级窗口拖拽，吸附屏幕边（< 80px 时）|
| **右键 / 长按** | mini-menu：**打开主窗** / 切换员工 / 切换 pet 形象 / 桌宠设置 / 关闭桌宠 |

注：v0.2.0 第一版交互是反的（单击切主窗、双击说话），用户反馈不直觉后**修订成现在这个映射**——多数人单击就想说话。

### 21.6 出厂 3 只 pet

| pet id | 名字 | 风格 | 来源 |
|---|---|---|---|
| `rubber-duck-2-0` | 鸭子 2.0 | 橡皮鸭 chibi pixel-art（默认）| awesome-codex-pets MIT |
| `review-owl` | 复盘猫头鹰 | 灰色猫头鹰 + 大眼镜（绑 legal-assistant）| awesome-codex-pets MIT |
| `terminal-ghost` | 终端幽灵 | 黑色 cli 幽灵 | awesome-codex-pets MIT |

历史 id（`yellow-duckling` / `cool-fox` / `legal-owl`）是 v0.2 早期几何 fallback，正式版换成 awesome-codex-pets 真画师 chibi pixel-art。老 PetState 自动迁移：旧 id → 新 id 一一对应。

### 21.7 角色绑定桌宠（`Scene.defaultPetId`）

角色 JSON 可声明 `defaultPetId`。**切换到该角色对应员工时桌宠自动套用此 pet**——除非用户已在 Settings 或右键菜单主动 pin 过形象（`PetState.petPinnedByUser=true`）。

恢复跟员工：Settings → 桌宠 tab → 已 pin 时显示「**恢复跟员工**」按钮，点完清掉 pin + 立刻应用当前员工 role 的 defaultPetId。

### 21.8 自定义 pet 三种路径

**路径 A：Hatch（image gen API 调用）**
1. 用户在 Settings → 桌宠 → image gen 配置 baseUrl + apiKey + model
2. 点「Hatch 新形象」→ 填名字 + 描述 → image gen 生成 character → 后端拼 1536×1872 atlas + 9 行动画 + 落地 `<appdata>/duck/pets/<id>/`
3. 单次成本 $0.05-$0.50，取决于用户的 image gen provider（DALL-E 3 / GPT Image 1 / Qwen-Image）

**路径 B：用本地图导入（凉子专用入口）**
1. 用户已有 character PNG / WebP，点「用本地图导入」跳过 image gen API
2. 后端 flood-fill 透明化 + fitToSprite + 9 行动画分布 + 写 atlas
3. 完全离线，0 成本

**路径 C：Codex pet .zip 包导入**
1. 用户从 Petdex / CodexPets.net / 社区下载 .zip
2. Settings → 桌宠 tab → 选 .zip → 解压到 `<appdata>/duck/pets/<id>/` → 立即可切

### 21.9 Codex pet 兼容（已实现）

达客 pet 资产格式与 OpenAI Codex pet 完全一致（`pet.json` 4 字段 + 1536×1872 webp/png atlas + 8×9 grid + 9 个 animation row）。意味着：

- 用户可从 Petdex / CodexPets.net / 任何 Codex pet 社区下载 .zip → 拖到达客主窗自动解到 `~/.../duck/pets/<id>/`
- 达客 hatch 出来的 pet 也可放到 `~/.codex/pets/` 在 Codex 里用
- 达客私有扩展用 `duck:` 前缀字段（`duck:author` / `duck:hatchedFrom` 等），Codex 加载时静默忽略，双向兼容

### 21.10 数据 / 隐私

- 桌宠状态（开关 / 位置 / 形象 / 是否 pin）持久化到 `<appdata>/duck/pet-state.json`（macOS: `~/Library/Application Support/com.chenzhaohao.duck/duck/pet-state.json`）
- 出厂 3 只 pet 的资产 bundle 在 app 包内（`/pets/<id>/`），不联网下载
- Hatch 自定义 pet 通过用户自己的 image gen API key 调用，atlas 落地本地，不上传任何东西
- 桌宠不收集任何使用统计

### 21.11 故障排查

| 现象 | 原因 / 解决 |
|---|---|
| 设置里开了开关但屏幕上看不到桌宠 | macOS 全屏 app 模式会自动隐藏；切回普通窗口模式即可显示 |
| 桌宠卡在 idle 不动 | 主窗 runtime 没在跑，桌宠没事件可响应；正常现象 |
| 桌宠在屏幕上摇摆 / 抖动 | 升到最新 patch；早期 v0.2.0 SpriteAnim deps bug 已修 |
| 气泡光标转个不停 / 双击才停 | 升到最新 patch；早期 macOS WKWebView 后台节流 + abort 路径漏 emit done 已修（详见 §19）|
| 选凉子员工但桌宠没自动变 | 已在 Settings 主动 pin 过别的形象——去 Settings 桌宠 tab 点「恢复跟员工」即可 |
| 拖拽后跑屏外了 | 设置 → 桌宠 → 关掉再开，会重新计算到右下角 |
| Dock 点击没反应（仅 v0.2.0 第一版）| 早期 build 漏了 macOS Reopen 处理，后续 patch 修了 |
| Win 7 透明背景失效 | 达客 v0.1+ 已只支持 Win 10+，老 Win 系统不受支持 |

---

## 22. Skill 渐进式披露架构 —— v0.3.0 新增

达客 skill 系统对标 Claude Code 设计，但在用户可见性上做得更好（GUI 优势）。

### 三层加载（参考 Anthropic Skills 设计）

```
L1 索引层（system prompt 常驻）
  ├─ 每 skill 一行：name + description + whenToUse
  ├─ token budget 严格 ≤ 4500 char (≈ 1500 token)，超出截断 + 加"未列出 N 个"提示
  └─ 入选条件：whenToUse 非空 + disableModelInvocation === false
                ↓
L2 主体层（lazy load）
  ├─ 模型决定调用某 skill → 通过 invoke_skill 内置工具触发
  ├─ runtime 渲染 promptTemplate（{{param}} → 值）+ 拼 outputFormat
  └─ 作为 tool result 返回喂给模型；模型基于此完成任务
                ↓
L3 资源层（runtime 执行）
  ├─ allowedTools 收紧工具白名单（仅 user-driven A 模式生效）
  └─ skill 内部脚本 / 资源 runtime 按需读
```

### 与 Claude Code 对比

| 维度 | Claude Code | 达客 v0.3.0 |
|---|---|---|
| L1 索引常驻 | ✓ | ✓ |
| L2 lazy load | ✓ | ✓ |
| 模型可自调 | ✓ | ✓（invoke_skill 工具） |
| 用户显式 `/` | ✓ | ✓（合并 slash command + skill 概念见 §12） |
| 权限元数据 | ✓ disable-model-invocation / user-invocable | ✓ 同名字段 |
| token 控制 | skillListingBudgetFraction (default 1% context) | SKILL_INDEX_MAX_CHARS = 4500 char |
| prompt caching | 不依赖 | 不依赖（vendor portability 优先，达客接 10+ provider） |
| **可见性** | 弱（CLI 无 "Calling X..." 反馈） | **强**（GUI 半透明卡片 + 渐进解锁） |
| **学习闭环** | 无 | 取消→memdir feedback + 偏好降级 |

### 取消信号回流

用户在 C 模式角标点取消，或 B 模式卡片点跳过：
1. `pendingSkillConfirms` 移除该项 / 当前 stream abort
2. 写一条 memdir `feedback_skill-rejection-<slug>-<ts>.md`：
   ```
   ## 规则
   用户在 "<最近 user msg 摘要>" 场景下，通过 <silent-cancel 或 b-mode-skip> 拒绝了 /<slug>。
   ## Why
   用户行为信号 — 拒绝表示当前场景不希望 AI 接手或不信任此 skill 自动执行。
   ## How to apply
   下次类似场景**不要**直接 invoke_skill <slug>；改文本建议或不提让用户主动召唤。
   ```
3. `recordSkillRejection` 让 user-skill 偏好 mode 降回 'confirm' + cancelCount sticky

下次 recall 时这条 feedback 会被召回到 system prompt 让模型自然 backoff。

### 偏好持久化（渐进解锁）

存储：`.duck/skill-preferences/<employeeId>.json`

Schema：
```json
{
  "tour": { "runCount": 3, "cancelCount": 0, "lastRunAt": 1779666000000, "mode": "silent" },
  "review-contract": { "runCount": 1, "cancelCount": 1, "lastRunAt": 1779660000000, "mode": "confirm" }
}
```

`deriveMode` 规则：
- `cancelCount > 0` → 永远 'confirm'（sticky 不瞬升）
- `runCount >= 3` + 0 cancel → 'silent'
- 其他 → 'confirm'

### 维护方向

- 接 Anthropic prompt caching 让 L1 索引零 ingestion cost — 当 skill 数 > 50 时
- 加 cross-employee skill sharing（一个用户跨员工的 skill 偏好同步）
- 加 skill rating（用户给 skill 评分让模型偏好高分 skill）

---

## 23. v0.4 persona 哲学（2026-05-26）

**核心定位**：**达客 persona = personality + 经验 + 默认品味，不是 capability boundary**。每个角色都是「在某方面特别突出的万能员工」，不是只做份内事的打工仔。

对标 Claude Code 范式：通用 agent + 用户 prompt 塑造当下角色 + 工具永远全开，从不问"我可以 grep 吗"。

### 工具默认全开

- v0.3.1 起所有 8 个内置 preset（banker / dada / fullstack / legal / liangzi / novelist / techwriter / helper）都已撤掉 `tools` 字段限制
- 全部继承 `DEFAULT_ENABLED_TOOLS` 21 个工具（含 invoke_skill + cu read-only 三件套）
- 凉子虽然定位陪聊，但底层 21 工具都开 —— 她优先 `delegate_to_employee` 转专业活给对应员工是 **她的 personality 偏好**，不是 capability 限制
- helper 虽然定位 cu 专精，但底层 21 工具也都开 —— 默认 auto-edit 模式会自动并入 cu 写控 7 个工具

### 默认权限模式 auto-edit

- v0.3.1 起 `DEFAULT_SETTINGS.permissionMode` = 'auto-edit'（之前 'suggest'）
- 老用户若曾显式设过 suggest，spread merge 保留其显式值不被覆盖
- 用户仍能通过工具栏切换器自由切换三档

### 6 个准 task-agent persona 加了「工具使用心态」段

banker / dada / fullstack / legal / novelist / techwriter 的 system prompt 末尾都追加了一段 per-persona 定制的「工具使用心态」，明确告诉模型：
- 跨领域是常态（律师也能跑 Python 算违约金、银行家也能 grep 用户给的 Excel）
- 完成任务 > 守职责
- 多步任务先 `todo_add` 拆解
- 不确定就主动 `web_search` / `read_file` 调研

liangzi 加了 v0.3.1 「关于工具」轻量段，确认她现在 21 工具都开，但 personality 偏好仍是 chat + delegate。helper 不动 system prompt（已经够清晰）。

### 反例 / 别犯的错

- ❌ 「专业角色 = 限定能力集」的企业管理思维（律师不写代码、产品经理不修 bug）
- ❌ 给某 persona 显式裁剪 tools（v0.3.1 之前我曾建议这么做，user 否决）
- ❌ 默认 suggest 模式（每次问 "可以 X 吗" 打断用户工作流）

### 与 Claude Code 的对应

| 项 | Claude Code | 达客 v0.4 |
|---|---|---|
| 工具默认 | 全开（agent 永远能用 bash/edit/grep/...） | 21 工具全开（含 cu read） |
| 权限默认 | 自动放行（除真危险动作） | auto-edit（弹 dialog 但有"总是允许"缓存） |
| Persona | 单一 agent（"Claude"），通过 system prompt 塑造 | 多 persona，每个 persona = system prompt + skill 库 + tone，**不限制 capability** |
| 跨领域 | 默认即可，无需声明 | system prompt 显式声明"跨领域是常态"对齐预期 |

---

## 24. v0.4 架构升级（2026-05-27）

v0.4 在 §23 persona 哲学基础上叠加了 **runtime 架构层** 的 6 项升级，目标"对标 Claude Code 桌面版 agentic mindset"。

### A. Agent 心法（runtime.ts buildSystemPrompt + executeTool 钩子）

L2 通用工作协议新增 4 条 mindset（A1）：
- **trust-but-verify**：tool 跑完不假设成功。edit_file → read_file 确认；run_command → 看 exit_code + stderr；web_search → fetch 1 个结果读正文
- **调研再答（grounding 强化）**：问不知道的事实必须先 web_search/read_file 拿到再答，编合理答案 = 严重失职
- **沉默不是金**：长任务（≥ 5 步）至少每 5 步发 1 句 update，避免用户怀疑 agent 死了
- **任务完成才是结束**：100%/部分/全失败 三档明说，**绝不**模糊"我尝试了"

runtime 动态钩子（A2-A5）：
- **A2 verification hint**：executeTool 完成后按 tool 类型推针对性提示进 `pendingVerificationHints`，下一轮 `<system-reminder>` 注入
- **A3 错误恢复**：`failStreak` key 从 `name` 升级 `name::normalizedArgs`，精确识别"同 tool 同 args 重试死循环"
- **A4 narration nudge**：每 5 轮一次轻量进度提示（对标 CC "找到 X 现在查 Y" 风格）
- **A5 plan-first 触发**：`detectMultiStepIntent`（≥ 50 字符 + 24 关键词）命中时推 todo_add 提示

### C. Memdir 召回 backfill（recall.ts）

3 层 recall：
- L1 原 selector（已 loosen prompt：从"宁可少选"改"可能有帮助就选"）
- L2 backfill 第二轮（更宽 prompt + 至少选 1 条）
- L3 都空 → selector_empty（不强行 fallback 污染上下文）

新 telemetry reason：`backfill_recovered` 跟踪 L2 救场频率。预期 41% 零命中率显著下降（其中 34% 是 selector_empty 假阴性应被 L2 解决）。

### D. UI tool-call 透明度（tool-hint.ts + Workspace.tsx ToolCallBadge）

- `extractToolHint(tc)` 覆盖全 18 工具：`read_file` → basename / `grep_content` → "pattern" in dir / `run_command` → 首段 / `mouse_click` → (x,y) / `delegate_to_employee` → "→ 目标: 任务"
- `ToolCallRecord` 新增 `startedAt` / `durationMs` 可选字段，UI 显示精确耗时（Xms / X.Ys / XmYs）
- 失败 tool（error/denied）可点击展开看 result 前 500 字

### 测试覆盖

255/255 vitest 全过：
- 218 既有
- 7 `agent-mindset.test.ts`（A5 detectMultiStepIntent 边界 + 关键词全集）
- 7 `memdir-recall-backfill.test.ts`（C 3 层 recall + telemetry reason）
- 23 `tool-hint.test.ts`（D 全 18 工具 hint + formatDuration 4 区间）

### 哪些 work package **不**进 v0.4

- ~~E1. Sub-agent 通用化~~ — **改主意了**，v0.4 包括 spawn_subagent（见 §26）
- **F. Verification loop 显式阶段** — 80% 已被 A2 verification hint 覆盖，剩余 20% 边际低
- ~~MCP 客户端~~ — **改主意了**，v0.4 包括 MCP（见 §25）
- ~~TodoWrite 原子化~~ — **改主意了**，v0.4 包括 todo_write 原子工具（见 §26）
- ~~Plan mode~~ — **改主意了**，v0.4 4th 权限档（见 §权限模式）

---

## 29. 内置 slash 命令（v0.4-M 起；v0.8 补齐到 7 个 + 进补全菜单）

对标主流 CLI agent（Claude Code / Codex / Kimi Code）的内置命令。全部在 Workspace.tsx handleChatSubmit 入口 short-circuit 解析，不走 LLM。注册表在 `engine/builtin-commands.ts`（单一事实源，SlashMenu 补全 + /help 共用）。

当前 7 个：`/goal` `/model` `/plan` `/review` `/compact` `/clear` `/help`。输入 `/` 时补全菜单最前面列出（v0.8 起，之前只能盲打完整命令）。

### `/compact`

手动压缩当前对话上下文。复用 `engine/compact.ts` 的 `autoCompactIfNeeded({ force: true })` 通路。流程：
1. 从 `this.messages` + 当前 system prompt 拼 llmMessages
2. autoCompactIfNeeded 强制压缩（无视阈值）
3. 把压缩后的 llmMessages 映射回 `Message[]`（跳过 system；给每条新 uuid + now timestamp）
4. 替换 `this.messages` + saveHistory + updateUI
5. 返回 `{ tokensBefore, tokensAfter, compacted }` 给 UI alert 显示节省比例

`runtime.manualCompact()` public 方法。Workspace `/compact` short-circuit 调用。

### `/clear`

清空当前 employee 对话历史。**memdir 长期记忆不动**（user 身份/偏好留着，下次新对话 recall 仍生效）。
- 弹 confirm dialog 防误操作
- `runtime.clearMessages()` → `this.messages = []` + saveHistory + updateUI

### `/goal`（v0.8，对标 Claude Code /goal）

设一个**会话级持续目标**，员工不达成不收工。
- `/goal <目标>` 设定；`/goal clear` 清除；`/goal`（无参）查看当前
- 存 `.duck/goals/{convKey}.json`，按会话隔离，跨 turn 持续
- 机制：目标注入 system prompt（每轮朝它推进）；每次员工认为做完时，一个**独立判定器**（`runCompletionReview`，起一个没参与制作的全新 critic）对照目标查完成度——没达成就把缺口注入让它继续（不 break），达成则 auto-clear + 报喜
- 止损：单次 send 最多自动续跑 `MAX_GOAL_ROUNDS`(=6) 轮防跑飞
- UI：设了目标后输入框上方常显一条 goal 条（Target 图标 + 目标文本 + × 清除）
- `runtime.setGoal/clearGoal/getGoal`

### `/model`（v0.8）

切换当前 provider 下的模型。`/model <id>` 切换（在当前 provider 的 models 里匹配 id/label）；`/model`（无参）列出可选 + 标当前。复用 `onSwitchModel`（只改 settings.llm.model，跨厂商切换去设置面板）。

### `/plan`（v0.8）

一键进入 **Plan 权限模式**（只调研规划、不动文件 / 不跑改动命令）。复用 `onSwitchPermissionMode('plan')`。想让员工动手就把权限切回 auto-edit。

### `/review`（v0.8）

让员工起一个独立 **code-reviewer 子 agent** 审一遍本会话最近的产出，输出问题清单（🔴 必修 / 🟡 建议 / 🟢 nit）+ 改进建议。和 /goal 强搭（达成前先自审）。实现上是注入一条预设 prompt 走正常 send，由员工用 spawn_subagent 执行。

### `/help`（v0.8）

列出所有内置命令 + 一句话说明（读 builtin-commands 注册表）。

### SlashMenu 集成（v0.8 已实现）

输入 `/` 时补全菜单最前面列出匹配的内置命令（命令名 + 参数提示 + 一句话说明），排在 skills / workflows 之前。↑↓ 选择、Enter 确认、Esc 跳过。选中后填入命令名（带参命令留一个空格待补参数，无参命令直接回车执行）。这修复了老版本"内置命令不进菜单、只能盲打完整命令"的问题。

---

## 33. Dynamic Workflows（v0.5-γ，对标 CC v2.1.154+ Workflows）

JS 脚本驱动 orchestrate 几十-几百 sub-agent。中间结果在脚本变量里**不进 LLM 上下文**，让 100+ agent 单次跑成可能（context 不爆）。

### Agent 工具

`run_workflow_script(script, description?)`：

- `script`: JS 源码（async function body 形式），可顶层 await
- 通过 `wf` API orchestrate：
  - `wf.spawnAgent({task, type?, tools?})` → Promise<{result, durationMs, error?}> 启动一个 ephemeral sub-agent
  - `wf.parallel(items, fn)` → Promise.all，但受 16 并发上限约束
  - `wf.log/warn/checkpoint(...args)` → 进 transcript
  - `wf.maxConcurrent` (16) / `wf.maxTotal` (1000) 常量

### subagent_type 选项（同 spawn_subagent）

- `general` (default) - 继承父权限模式
- `explore` - 强制 plan 模式 read-only 调研
- `researcher` - plan + 多源 cross-check
- `code-reviewer` - plan + 严重度排序
- `planner` - plan + 用 todo_write 出 plan

### 示例脚本

**Codebase audit**：
```javascript
const endpoints = ['routes/auth.js', 'routes/api/v1/user.js', /* ... */];
wf.checkpoint('start audit');
const findings = await wf.parallel(endpoints, async (file) => {
  return await wf.spawnAgent({
    type: 'code-reviewer',
    task: `审 ${file} 的 auth check / SQL injection / 错误处理 3 个 pattern，输出 JSON {file, issues:[{type, severity, line, suggestion}]}`,
  });
});
const issues = findings.flatMap(f => f.error ? [] : [JSON.parse(f.result)]);
wf.log(`扫完 ${endpoints.length} 文件，找到 ${issues.length} 个问题`);
return issues.filter(i => i.severity === 'high');
```

**多源研究**：
```javascript
const angles = [
  'React 19 vs Vue 3.5 性能 benchmark',
  'React 19 vs Vue 3.5 ecosystem 成熟度',
  'React 19 vs Vue 3.5 企业用户案例',
];
const research = await wf.parallel(angles, async (a) => {
  return await wf.spawnAgent({ type: 'researcher', task: a });
});
return research.map(r => r.result).join('\n\n---\n\n');
```

### 实现（`src/engine/workflow.ts`）

- `executeWorkflow(opts)`: 用 `new Function('wf', 'return (async () => { ... })()')` 编译脚本，构造 wf API 对象，await 返回值
- `Semaphore` 类：FIFO 信号量限并发 16
- 总 agent 计数 > 1000 抛错
- 30 min 硬超时 (`Promise.race` with setTimeout)
- abort signal 支持
- transcript：每个 spawn / log / checkpoint 一条 entry，含 ts + level + message
- 每个 wf.spawnAgent 创建 ephemeral employee（`wf-ephemeral-*` id）+ DuckRuntime + sub.send

### Runtime 集成

`runtime.ts _executeToolInner` 加 `run_workflow_script` 分支：
- 调 executeWorkflow
- transcript > 15 条时取头 10 + 尾 5 + "中间 N 条省略"
- result 字符串化 (typeof 'string' 直接用，否则 JSON.stringify)
- result > 4000 字符截断
- 返回 status 'done' / 'error' + 结构化文本（含耗时 + 总 agent 数 + result + transcript）

### v0.5-γ MVP 边界

- 无 sandbox isolation（`new Function()` 共享 Tauri webview globals）— v0.5.1+ 用 isolated-vm 或 web worker
- ~~无 saved workflow 持久化~~ → v0.5-δ 已加（见 §34）
- 无 UI 进度面板 — v0.5.1+ 加 `/workflows` 面板 + ConnectorsTab 显示 run history
- 无 resume - 当前 session 内 abort 即丢
- 无 dedicated /deep-research bundled workflow（agent 临场写或 user 描述）

---

## 37. Workflow UX 完整化（v0.5.1 A-G）

v0.5.0 ship 后，v0.5.1 把 saved workflows 从"agent 工具调用"升级到"user 一键复用"。7 个 sub-item：

### A. `/wf-<name> [input]` 直接 slash 触发
- Workspace.handleChatSubmit regex `/^\/wf-([a-z][a-z0-9-]{0,60})(?:\s+([\s\S]+))?$/` short-circuit，不经 LLM
- runtime.runSavedWorkflowDirect(name, input?) 公共方法：load → runCount+1 → push 合成 user msg → executeWorkflow → push assistant msg
- SlashMenu 双段候选：skills 在前，workflows 在后（输入 `/`、`/wf-` 或 workflow name 部分都能触发）

### B. ConnectorsTab "Workflows" 第 6 section
- listSavedWorkflows 显示 /wf-name + description + runCount + updatedAt
- 每行可展开看 script 源码 + 单击删除（带 confirm）
- bundled 标签 + 隐藏删除按钮

### C. MCP server health indicator
- McpServer Rust struct 加 sse_connected: AtomicBool / last_error: Mutex<Option<String>> / last_notification_at: AtomicU64
- 新 Tauri 命令 mcp_get_server_health(name) → 含 transport/connected/sseConnected/lastError/notificationsBuffered/toolsCount
- McpServerRow 圈点：灰=未启动 / 绿=活/SSE已连 / 黄=SSE未连重试中 / 红=有错
- "N↓" 计数显示未 drain 的 notifications 数

### D. Prompt caching usage 可视化（配 v0.5-β）
- StreamCallbacks.onUsage 可选回调
- llm-claude-native.ts 解析 message_start.message.usage（input + cache_read + cache_creation 合并入 input；cacheRead 独立记）+ message_delta.usage.output_tokens
- Message 加 usage?: TokenUsage 可选字段
- UsageBadge 组件：cacheRead>0 时 "✓ cache X% ↑in ↓out" 着色 duck-50；纯 OpenAI compat 只显示 "↑in ↓out"
- tooltip 含千分位完整数字 + cache hit %

### E. 2 个 bundled workflows 出厂自带
- `/wf-deep-research <topic>` — 5 个并发 researcher subagent 从不同 angle 调研，cross-check 后汇总
- `/wf-audit-codebase <glob-pattern>` — explore 先 glob 文件 → 并发 code-reviewer 审 auth/SQL injection/error handling
- BUNDLED_WORKFLOWS 常量数组；listSavedWorkflows merge user-saved + bundled；user 同名覆盖
- bundled 跑时不写回 user space
- wf.input 参数：脚本里用 `wf.input` 拿 user 跑时空白后的字串

### F. Live workflow 进度卡
- RuntimeUIState.workflowProgress: { name, startedAt, agentCount, lastEntry, transcript } | null
- executeWorkflow.onProgress 每 entry 增量 update agentCount（按 "spawn" 关键字数）+ transcript 保留末 50
- WorkflowProgressCard 组件：pulsing 圈点 + /wf-name + N agent + 已用时（每 500ms 刷新）+ 末 5 条 transcript 滚动（checkpoint/error/warn 着色）

### G. 取消按钮 + transcript 持久化
- runtime.workflowAbortController 独立于聊天 LLM 流的 abortController
- runtime.abortRunningWorkflow() 公共方法
- WorkflowProgressCard "取消" 按钮 confirm 后 abort
- Message 加 workflowTranscript?: Array<{ts, level, message}>，workflow 结束时挂到 assistant msg
- WorkflowTranscript 折叠组件：默认 "▸ N 条"，展开看完整 transcript（不污染主 content）

### 测试
- workflow-saved.test.ts 共 21 用例（含 v0.5.1-E user 覆盖 bundled / loadWorkflow bundled fallback）
- llm-claude-native.test.ts 共 9 用例（含 v0.5.1-D 3 个 usage 解析：message_start/delta 累加 / 无 callback 不抛 / 全 0 不 emit）

### I. ToolSearch lazy MCP（对标 CC ToolSearch deferred）
- DuckSettings.mcpLazyLoad?: boolean 开关（默认 false 兼容旧行为）
- mcp.ts 加 searchMcpToolsCatalog(query?) 返 {server, name, description<=200} 轻量 catalog（无 inputSchema 省 token）
- mcp.ts 加 getCachedMcpTool(server, name) 拿完整 schema 供 invoke
- tools.ts 加 mcp_search_tools + mcp_invoke_tool 2 个 meta-tool
- runtime.ts toolDefs 构造时若 mcpLazyLoad：跳 dump 全 MCP tools + 强注入 2 meta-tool；否则旧行为
- RuntimeDeps.getSettings?: () => DuckSettings | undefined（App.tsx 用 settingsRef.current 注入）
- ConnectorsTab MCP section header 加 "Lazy load MCP tools" toggle
- 适用：3+ MCP server / 每 server 10+ tools 时省 30k+ system prompt token

### J. 出厂 bundled workflows 扩展到 5 个（之前 2）
- /wf-deep-research <topic> — 5 angles 并发 researcher cross-check（已有）
- /wf-audit-codebase <glob> — explore + 并发 code-reviewer 安全审计（已有）
- /wf-summarize-thread <N> — 1 个 explore subagent 汇总最近 N 轮（事实/决策/未尽事项 3 段）
- /wf-compare-two <A> vs <B> — 3 并发 researcher 从功能/价格/口碑 3 个 angle 对比
- /wf-explain-stack <stack> — 1 个 researcher 解读 stack trace（根因+修复方向+issue 链接）

### K. Web Worker sandbox 隔离（对标 CC workflow sandbox）
- DuckSettings.workflowSandbox?: 'inline' | 'worker'（默认 inline 不破老行为）
- 新 src/workers/workflow-sandbox.worker.ts — Vite ESM worker：
  - 提供 wf API 但 spawnAgent 通过 postMessage 桥到主（inflight Map + correlation id）
  - log/warn/checkpoint 单向 fire-and-forget postMessage
  - parallel = Promise.all 在 worker 内
- workflow.ts executeWorkflow 顶层分发 sandbox=worker → executeWorkflowInWorker
- 主线程职责：接 'spawn-agent' 跑 ephemeral DuckRuntime + 'log' 进 transcript + 'complete'/'error' terminate worker
- 30 min 超时 + abort signal + total agent count 仍主线程执行（worker 不可信）
- happy-dom 无 Worker 自动回退 inline（typeof Worker === 'undefined'）
- bundled workflows 强制 inline 信任本地代码 + 性能；user-saved 看 settings.workflowSandbox
- 适用：跑共享自第三方 / 达巴扎 marketplace 不可信 workflow
- Settings UI: ConnectorsTab Workflows section header toggle "Sandbox user workflows in Web Worker"

### L. 桌宠 × workflow 联动（达客独有视觉，CC 没有）
- pet-emit.ts 加 4 新 event：
  - `emitPetWorkflowStart(name, input?)` → 桌宠切 tool-thinking + 气泡显示 "/wf-<name> 启动中"
  - `emitPetWorkflowProgress({agentCount, level, message})` → 气泡更新 "N agent · ..."；checkpoint 触发 jumping 庆祝动作
  - `emitPetWorkflowDone(name, durationMs, agentCount)` → feedback-good 状态 + 气泡 "完成 Xms N agent"
  - `emitPetWorkflowError(name, error)` → aborted 状态 + 气泡 "失败: ..."
- runtime.runSavedWorkflowDirect 集成 — start/progress/done/error 4 路径自动触发桌宠
- src-pet/PetWindow.tsx 加 4 个 listener，复用既有 setBubble + setAnimState + setTransientState
- progress 只在 spawnAgent / checkpoint / error 三类时刷新（节流 由 runtime 端 onProgress 筛过）
- 桌宠成为 workflow 进度的 ambient 视觉，user 不用切回主窗也能看到状态

### M. MCP Streamable HTTP 2025-03（v0.5.1-M，最后一项 ✗ 关掉）
- McpTransport::Http 加 streamable: bool；POST 携 Accept: application/json, text/event-stream
- 响应 Content-Type 是 text/event-stream → 内联 SSE 解析直到匹配 id 的 JSON-RPC 响应；过程中无 id 的 notification 推 buffer
- 是 application/json → 老 v0.4-P 路径直接 parse
- McpServerConfig.streamable? 可选；ConnectorsTab MCP form HTTP 模式加 toggle "Streamable HTTP（MCP 2025-03 spec）"
- 与 v0.5-α 独立 sseUrl long-poll 兼容（不互斥；streamable 处理 inline、sseUrl 处理独立 channel）
- dogfood：用 `npx -y @modelcontextprotocol/server-everything` 起支持 Streamable HTTP 的 server 即可验

### N. spawn_subagent isolation:worktree（v0.5.1-N，最后一项 ✗ 关掉）
- spawn_subagent 加 isolation?: 'inherit' | 'worktree'（默认 inherit 兼容老调用）
- isolation=worktree：git rev-parse 校验当前 cwd 在 git 仓库 → mkdir -p $TMPDIR/duck-worktrees/ → git worktree add <path> HEAD
- sub addendum 加 🔒 段：声明独立 cwd + 要求所有 run_command 显式传 work_dir + 所有 file 全路径
- sub 跑完：git status --porcelain → 干净自动 git worktree remove --force；脏保留并报告路径给 user
- 半隔离实现（addendum 告知）：sub 仍可违规写到 worktree 外，完整 cwd 拦截留 v0.5.2
- 仅同步路径 + macOS/Linux（POSIX shell 拿 TMPDIR），后台路径 + Windows 留 v0.5.2

### Q. 桌宠深度集成（v0.5.1-Q，达客独有 ambient 视觉，覆盖 schedule/hook/bg）
- pet-emit.ts 加 3 个新事件 emitPetScheduleFiring / emitPetHookDenied / emitPetBgTaskDone
- App.tsx scheduler tick fired 时调 emitPetScheduleFiring，桌宠头顶冒 "⏰ schedule 触发: <promptHead>"
- runtime.ts PreToolUse hook deny 时调 emitPetHookDenied，桌宠 aborted + "🚫 X tool denied: <reason>"
- runtime.ts bg subagent 完成时调 emitPetBgTaskDone，桌宠 feedback-good + "✓ bg subagent 完成: <summary>"
- src-pet/PetWindow.tsx 加 3 个新 listener pet:schedule-fired / pet:hook-denied / pet:bg-done
- 配合 v0.5.1-L workflow 4 事件，桌宠现在覆盖 7 类 ambient 通知（user 不盯主窗也知道发生了什么）

### v0.5.1 完结（CC parity ✓✓✓ + 达客独有视觉）
- v0.5.1 16 sub-item A-Q 全完成 — CC 全栈对齐 + 桌宠/marketplace 独有差异化加深
- 唯一剩 ✗：完整 cwd context 拦截（半 vs 全 sandbox），但已有 addendum + Web Worker 双层保护，niche

---

## 38. 达巴扎 v0.5.2 Sprint α — Workflow artifact 客户端 foundation

按 docs/dabazaar-v05-extension.md sprint α 实施第一步：客户端 schema + browser UI 先就位，server 端 endpoint 留 sprint β。

### SavedWorkflow schema 扩展（src/engine/workflow.ts）
- `source?: { kind: 'bazaar', name, version, sha256, trustTier, authorName }` — 达巴扎来源 metadata
- `sandboxOverride?: 'inline' | 'worker'` — 单 workflow 沙箱覆盖，优先级高于 settings.workflowSandbox
- runtime.runSavedWorkflowDirect sandbox 决策优先级：bundled → inline / sandboxOverride / settings.workflowSandbox 默认

### bazaar.ts 客户端 API
- `listBazaarWorkflows()` / `fetchBazaarWorkflow(name)` — list + detail，mock mode（2 个 demo artifact: translate-cn-en community / pr-review-checklist official）兜底无 server 也可用
- `setBazaarMockMode(on)` — β 接通真 server 后切 false
- `verifyArtifactSignature()` — 占位 true，β 接 @noble/ed25519 真验签
- `pickSandboxForTier()` — official/verified → inline；community/anonymous → worker
- `installBazaarWorkflow(artifact)` — 验签 → 决定 sandbox → writeFile 落 `.duck/workflows/saved/<name>.json` 含 source / sandboxOverride
- 返 `{ saved, warning? }`，warning 对 community / anonymous tier 分别提示

### BazaarBrowser.tsx modal 组件
- 全屏 80vh modal，左 list 右 detail 双栏
- list：搜索 + tier badge 着色（🏛️ 官方蓝 / ✓ 已审核绿 / community 琥珀 / ⚠ 匿名红） + installCount 排序
- detail：标题 + tier badge + 完整描述 + sandbox 决策预览 + tags + requires 工具列表 + 展开脚本源码（最多 max-h-72 滚动）
- anonymous tier 单独红框警告 + install confirm dialog 加 "建议先看源码" 二次确认
- 安装按钮 disabled 状态 + Loader2 旋转 + 成功 alert 含 sandbox 模式 + saved 路径

### ConnectorsTab Workflows section
- header 加 "浏览达巴扎" 按钮
- modal 装 BazaarBrowser，onInstalled 触发 list refresh

### 测试（src/engine/__tests__/bazaar.test.ts）
- 13 用例：pickSandboxForTier 4 tier / mock list+detail / 不存在 / verify 占位 / install community/official/anonymous 三 tier 后字段 / source 完整 metadata / 实际落 .duck path

### v0.5.2-β: ed25519 真签名验证
- bazaar.ts verifyArtifactSignature 升真实现：canonicalizeArtifact（递归字母序 key 序列化，排除 signature 字段）→ sha256 → ed25519 verify
- 支持 sig "keyId:base64sig"（指定公钥）或裸 base64sig（遍历 KNOWN_PUBLIC_KEYS_HEX）
- KNOWN_PUBLIC_KEYS_HEX 当前 dev-mock-2026 占位；v0.5.2 ζ 替换生产 duck-team-2026
- mock 模式向后兼容："mock-signature" 字符串依旧 true（不破 α 测试）
- 测试：mock 非 mock 不同行为 / 空 sig / 非 base64 不抛 / ed25519 round-trip + tampered hash 验签失败

### v0.5.2-δ: Pet artifact 流通
- PetArtifact / PetSummary 类型 — petJson + spritesheetPngBase64 + sha256
- installBazaarPet 写 .duck/pets/&lt;name&gt;/{spritesheet.png, pet.json}；pet.json 含 __source metadata
- BazaarBrowser tab 切 Workflows / Pets
- 2 demo: shiba-classic official / capybara community

### v0.5.2-ε: Bundle artifact 一键装一套
- BundleArtifact / BundleSummary — 平面 1-level components (workflow + pet，role 留 ζ)
- installBazaarBundle 循环 fetch+install 每个 component；某个失败不阻止后续，返 installed/failed 两个列表
- BazaarBrowser tab 加 Bundles
- 1 demo: stocks-research-pack — pr-review-checklist + translate-cn-en + shiba-classic

### v0.6.0 ship（2026-06-02）— v0.5.0 后 25 commits 整合发布
- v0.5.1 polish A-Q（16 sub-item，CC parity 完结）+ v0.5.2 dabazaar 全栈（α-θ + ζ.2 production sign，client + server 上线）
- production marketplace live：8 个 official signed workflow + 2 个 bundle 在 dairadar.cn/dabazaar/api/v1/，公钥 duck-team-2026 嵌入 client，端到端 round-trip 全 ✓
- 桌宠 7 类 ambient 通知（workflow×4 + schedule + hook deny + bg done）— 达客独有
- ToolSearch lazy MCP + Streamable HTTP + Web Worker sandbox + isolation:worktree 全齐
- 472 vitest + tsc 0 + vite build 4.59s + 10 artifact production round-trip ✓ + 8 兼容性铁律 ✓

### v0.5.2-θ: client 默认走真 server
- bazaar.ts mockMode 默认 false（CORS 已通：access-control-allow-origin: *）
- DuckSettings.bazaarMockMode 可选 toggle（debug / 离线 / server down 时切）
- App.tsx useEffect watch settings → setBazaarMockMode 同步
- ConnectorsTab Workflows section 加 "达巴扎 mock mode" toggle
- 不勾默认 = user 直接看 production 8 wf + 2 bundle；勾上看 2 个本地 demo

### v0.5.2-η: 升级检测 + Installed 状态 UI
- bazaar.ts 加 listInstalledBazaarArtifacts — 扫 saved workflows + .duck/pets/ 找 source.kind='bazaar'
- 加 checkBazaarUpdates — 拉 server summaries 对比 version，返 {hasUpdate, latestVersion, notFound}
- 加 compareVersions — 简易 semver major.minor.patch 比较
- 加 upgradeBazaarArtifact(kind, sourceName) — fetch latest detail + 覆盖式 install（runCount 重置）
- ConnectorsTab Workflows section list 刷新后异步查升级；pendingUpdates 显示 "⬆ N 个 artifact 有更新" badge + 每行升级按钮
- 测试 +8：listInstalled 空 / wf 装后能列 / pet 装后能列 / hasUpdate 同版 false / 老版 true / notFound / upgrade 覆盖 + runCount 重置 / semver patch 边界 0.99.99 < 1.0.0

### v0.5.2-ι: Role artifact — 角色进达巴扎浏览器（达巴扎核心动线）
- bazaar.ts 加 listBazaarRoles / fetchBazaarRole / installBazaarRole，走 Phase 1 既有 /api/v1/roles endpoint（list 返 {items,nextCursor} 分页包裹；detail 按 slug）
- 角色信任模型与 workflow 不同：服务端审核制（只 list 已审核的），is_official → official、其余 → community；无客户端验签（content_hash 存而不硬校验，key 顺序漂移会误杀）
- installBazaarRole：content(完整 Scene JSON) → mergeScene 兜底 → 补 hub 元数据 + installedAt → saveScene；不覆盖用户改过的同 id 角色（改存 `<id>-hub` 独立 id + warning）；best-effort POST /download 报下载数
- 已装检测：扫 scenes 里带 hub.slug 的即达巴扎来源；升级检测已接通（2026-07-27 server summary 补 version 后）：设置→连接器→Workflows 区会提示「⬆ N 个 artifact 有更新」，角色升级覆盖角色定义但不影响已雇员工与记忆
- mock 2 demo：novelist-cn official / indie-hacker-companion community

### v0.5.2-κ: 角色 tab 低门槛化（借鉴 Zenova 技能广场）
- BazaarBrowser 角色 tab 排第一、默认选中；顶部「输入你想解决的问题 → 自动推荐角色」（CJK 逐字 + 拉丁整词启发式打分，不逼用户先懂"角色"概念）
- 分类 chips + 最热/最新排序；空状态给示例问题引导
- 详情：能力气泡 + 自带技能 + 装前 fewShot「对话预览」（先看它怎么聊再装）
- 卡片「已安装」角标；详情「一键安装」→ 装完不关窗，翻成「立即使用」→ 一键雇成员工并直接切到对话（App.handleUseBazaarRole：新 Scene 进 roles + 员工上列表 + 激活 + 关设置，不用自己去角色库找）
- 组件级测试 BazaarBrowser.test.tsx（jsdom + @testing-library/react）+ 引擎测试 bazaar-role.test.ts

### v0.5.2 边界 → 2026-07-27 战略冻结（dabazaar docs D12）
- ~~Role artifact 接入达巴扎 Phase 1 既有 endpoint~~（ι 已完成）
- ~~角色升级检测~~（2026-07-27 已接通：server summary 返 content.hub.version，客户端 checkBazaarUpdates 三类 artifact 全覆盖）
- **冻结不做**（达巴扎定位收敛为官方内容分发渠道，重启阈值见 D12）：workflow/pet 的 UGC 自助上传、评分/评论/举报、AI 搜索、作者 ed25519 验签（信任走服务端审核制）
- 用户问到冻结项：照实说「暂不提供，聚焦决定」，别承诺时间表

---

## 34. Saved Workflows（v0.5-δ，复用跑过的 workflow）

跑出满意的 workflow 后保存到 `.duck/workflows/saved/<name>.json` 复用，配 §33 Dynamic Workflows 用。

### Agent 工具

- `save_workflow_script(name, script, description?)`：保存为 `.duck/workflows/saved/<name>.json`，重名覆盖（`runCount + 1`）。`name` 必须 kebab-case（`/^[a-z][a-z0-9-]{0,60}$/`）。
- `list_saved_workflows()`：列所有已存的，返回 `[{name, description, runCount, createdAt, updatedAt}]`。
- `run_saved_workflow(name)`：load + runCount+1 + saveBack（更新 updatedAt）+ executeWorkflow。

### 文件 schema

```json
{
  "name": "codebase-audit",
  "description": "扫 80 个 endpoint 的 auth/SQL injection/error handling 3 个 pattern",
  "script": "const endpoints = [...]; const findings = await wf.parallel(...);",
  "createdAt": "2026-06-01T01:23:45.000Z",
  "updatedAt": "2026-06-03T08:00:11.000Z",
  "runCount": 7
}
```

### 用法（user → agent）

> "帮我把刚才跑过的那个审 API endpoint 的 workflow 保存成 'api-audit'，下次直接跑"
> agent 调 `save_workflow_script(name='api-audit', script='...')`，下次 user "跑下 api-audit"，agent 调 `run_saved_workflow('api-audit')` 即可。

### v0.5-δ 边界

- 删除是 marker overwrite（`{deleted: true}`），不是真 unlink — storageBackend 暂无 delete API，v0.5.1+ 加
- 无 slash 命令绑定（user 还得通过 agent "跑 X" 触发）— v0.5.1+ 加 `/wf-<name>` autocomplete
- 无 UI section — v0.5.1+ 加 ConnectorsTab "Workflows" 列已存的 + recent runs

---

## 35. Anthropic 原生 Messages API + Prompt Caching（v0.5-β，opt-in）

CC 重度依赖 prompt caching 省 90% 输入 token cost（5min TTL）。达客所有 provider 默认走 OpenAI compat 端点不支持。v0.5-β 加 Claude provider opt-in 走 `/v1/messages` 原生端点。

### 开启方式

Settings → Model tab → Claude provider 下显示 toggle "Use Anthropic native Messages API (prompt caching)"，opt-in 即生效。仅 provider=`claude` 或 baseUrl 含 `anthropic.com` 显示。

### 实现（`src/engine/llm-claude-native.ts`）

- `normalizeAnthropicUrl()` 把 baseUrl 规范到 `/v1/messages`
- `translateMessages()` 把 OpenAI 风格 messages → Anthropic 风格 `{system, conversation}`，role=tool 转 user 的 tool_result content block
- `translateTools()` OpenAI tool def → Anthropic 风格（`input_schema` 不是 `parameters`）
- `addCacheBreakpoints()` 3 个 `cache_control: { type: 'ephemeral' }`：tools 末尾 + system 末尾 + 倒数第 4 message 末尾
- header `x-api-key` + `anthropic-version: 2023-06-01` + `anthropic-beta: prompt-caching-2024-07-31`
- SSE 用 `createParser`（同 OpenAI 路径），handle `content_block_start` / `content_block_delta`（type=`text_delta`/`input_json_delta`/`thinking_delta`）/ `message_delta` / `error`

### v0.5-β 边界

- 仅 Claude provider opt-in；其他 provider（GPT/Qwen/Doubao/...）继续走 OpenAI compat
- 缓存命中率统计未上报 UI — Anthropic 返回的 `usage.cache_read_input_tokens` 暂未 surface
- Vision / PDF / 多模态 content block 路径继承 OpenAI 翻译，未单独 native 验证

---

## 36. MCP SSE Notifications Transport（v0.5-α，MCP 协议最后真 ✗ 关掉）

MCP 协议三件套：stdio ✓ (v0.4-J) + HTTP request/response ✓ (v0.4-P) + SSE notifications ✓ (v0.5-α)。从此达客 100% 覆盖 MCP wire format。

### 用途

server → client 主动 push（如 long-running task 进度、resource change 通知、subscription update）。MCP server 暴露 `text/event-stream` URL（典型 `https://server.example/sse`），client GET 后保持长连，逐行解析 SSE events。

### 配置

ConnectorsTab → MCP server form → 选 HTTP transport → 多一栏 "SSE URL"（可选）。填了即启用 SSE 子通道；空则走 HTTP only。

### 实现（`src-tauri/src/mcp.rs`）

- `McpServer` 新字段 `notifications: Mutex<Vec<Value>>` cap 200 FIFO buffer
- `SpawnParams.sse_url: String`
- `sse_reader_loop` async：`reqwest` GET text/event-stream，逐行读 `data: ` prefix + `\n\n` separator
  - 解析 JSON-RPC，有 `id` 走 pending dispatch（同 HTTP 路径），无 `id` 是 notification → push buffer
  - disconnect 自动重连 5s 退避
- Tauri 命令 `mcp_drain_notifications(server_name)` → `std::mem::take` swap buffer 返给 frontend

### Agent 工具

`mcp_drain_notifications(server_name)`：drain 一个 server 累积的 notifications，FIFO 顺序。agent 周期性 poll 或事件驱动调用。

### v0.5-α 边界

- 暂无 Streamable HTTP 变体（MCP 2025-03 spec）— v0.5.1+ 加
- 无 server health monitor UI（SSE 断了 user 看不见）— v0.5.1+ 加 indicator

---

### 测试

`workflow.test.ts` (+10 用例)：Semaphore (容量内立即 / 满后阻塞 / FIFO / 多余 release / 混合并发) + WF_SUBAGENT_PRESETS (5 type 存在 / non-general plan 模式 / general inherit / addendum 内容)

---

## 32. Pattern-based Permission Rules（v0.4-U，对标 CC permissions.allow/deny）

CC `settings.permissions` 支持模式如 `"Bash(git diff:*)"` allow / `"Bash(rm:*)"` deny。达客 v0.4 之前只有 per-(empId, toolName) "总是允许/拒绝" cache，无 args 模式控制。v0.4-U 加 pattern-based rules。

### Schema (settings.permissionRules)

```typescript
{
  toolName: string;           // 精确匹配（'run_command' / 'web_search' / 'mcp:github:create_issue'）
  argPattern?: string;        // 可选 regex，apply 到 JSON.stringify(args)
  action: 'allow' | 'deny' | 'ask';
  description?: string;       // UI 展示
  enabled?: boolean;
}
```

### Evaluation 流程（App.tsx requestPermission 顶层）

1. yolo mode → allow（旧）
2. plan mode → allow（旧）
3. **v0.4-U: evaluatePermissionRules — first match wins**：
   - allow → 立即放行
   - deny → 立即拒绝（console.info 留 reason）
   - ask → fall through
4. settings.permissions cache（旧 per-(empId, toolName) 缓存）
5. dialog 弹窗（旧）

### 用例

```typescript
settings.permissionRules = [
  // 禁危险文件操作
  { toolName: 'run_command', argPattern: '"command":"(rm|chmod|chown|mv)\\b', action: 'deny', description: '禁文件破坏类' },
  // 只读命令自动通过
  { toolName: 'run_command', argPattern: '"command":"(ls|cat|grep|find|wc|head|tail|stat)\\b', action: 'allow', description: '只读命令免确认' },
  // 内网 MCP 全部 allow
  { toolName: 'mcp:internal:*', action: 'allow' },
];
```

第一条 deny 严格守底线；第二条 allow 提升 dev 体验；user 仍可在 UI ConnectorsTab 加更多规则。

### 实现

- `src/engine/permission-rules.ts` 纯模块：types + `evaluatePermissionRules(rules, toolName, args)` → `{ matched, action?, rule?, reason? }`
- 非法 regex 静默跳过该 rule（不抛 + 不阻塞 next rule）
- disabled rule 跳过
- App.tsx requestPermission 顶层在 cache + dialog 前 evaluate

### UI

ConnectorsTab 第 4 section "Permission Rules" 完整 CRUD：
- 列表：#序号 / enable toggle / ACTION badge（彩色 ALLOW/DENY/ASK）/ toolName + argPattern / description / 上移按钮（first match 顺序敏感）/ delete
- add form：action select / toolName / argPattern / description；提交前 regex 合法性检查

### 测试

`permission-rules.test.ts` (+12 用例)：空 / 不匹配 / 精确匹配 / argPattern 匹配 / argPattern 不匹配 / disabled / 非法 regex / first match wins / 三种 action / 实际用例 / MCP 命名空间

---

## 31. 长任务后台跑 — bash + sub-agent（v0.4-T，对标 CC run_in_background）

CC 的 Bash 和 Agent 都支持 `run_in_background: true`：spawn 后立即返回 handle，后续 monitor / kill / notification。达客 v0.4 之前都是同步等，撑不住 build/CI/test/长 sub-agent。v0.4-T 补齐两套。

### v0.4-T1: bash 后台命令

4 个 agent tools：
- `run_command_bg(command, work_dir?)` — spawn 后立即返回 `bg_id`，不等结束。复用 `check_dangerous` 黑名单 + `resolve_work_dir`（与 `run_command` 同安全门槛）
- `read_bg_output(bg_id)` — 读累计 stdout/stderr + 状态（running/done/killed）+ exit_code + duration_ms + truncated flags
- `kill_bg_command(bg_id)` — kill child process
- `list_bg_commands()` — 列所有 bg 进程

Rust 侧 `BgRegistry` (Arc<Mutex<HashMap<bg_id, Arc<BgProcess>>>>)：
- `BgProcess`: child + stdout_buf + stderr_buf + exit_code + duration_ms + killed
- 3 tokio task per spawn：2 个 drain stdout/stderr 到 buffer，1 个 wait 子进程退出
- buffer 每 channel cap 256KB（超出尾部截断保留最新）
- 最多 16 并发 bg 进程（防爆）

### v0.4-T2: bg sub-agent

`spawn_subagent` 加 `run_in_background?: boolean` 参数。true → 立即返回 `subagent_id` 不等 sub 完成。3 个新工具：
- `read_subagent_status(subagent_id)` — 查 status + result/error + 耗时
- `kill_subagent(subagent_id)` — runtime.stop() 终止 sub
- `list_subagents()` — 列所有 bg sub-agent

TS 侧 `bg-subagent.ts` 模块级 `Map<id, BgSubagentRecord>`：
- record: id / subagentType / task / startedAtMs / status / result / error / durationMs / runtime ref / notifyParent callback
- 最多 8 并发 bg sub-agent（防爆）
- 完成/失败时清 runtime ref 释放内存

### v0.4-T3: 完成自动通知 parent

CC 的 bg sub-agent 完成时 fire notification 自动 inject 给 parent。达客 v0.4-T3 复刻：
- spawn 时 parent runtime 把 `pushVerificationHint` 作为 `notifyParent` callback 传给 record
- sub `completeBgSubagent` / `failBgSubagent` 时调 callback
- callback push 一条 `[bg sub-agent ID (type) 完成 NNms] preview…` 到 parent 的 `pendingVerificationHints`
- parent 下一轮 LLM iteration 自动看到 system-reminder
- **agent 无需 poll**（除非想看部分进度）

### 用例

- `npm run build`（5 分钟）：agent → `run_command_bg` → 立即返回 → user 继续聊 → agent 每 30s `schedule_wakeup` `read_bg_output` 查进度 → 完成后告诉 user
- `spawn_subagent({type:'researcher', task:'调研 X', run_in_background:true})` → 立即返回 subagent_id → user 继续聊 → 30s 后 researcher 自动 inject "调研完成 + 结果 preview" 到 agent 下一轮 → agent 用 `read_subagent_status` 取完整结果汇报 user

### v0.4-T 边界

- bg 进程上限 16 / bg sub-agent 上限 8（v0.4.1+ 可调）
- bg 命令输出 256KB cap per channel；bg sub-agent 结果无 cap
- 应用退出时所有 bg 进程通过 `kill_on_drop` 自动清理
- 不持久化：达客退出后所有 bg 状态丢失（v0.5 持久化 bg 进程 metadata + 重启续接）

### 测试

- `bg-subagent.test.ts` (+18 用例)：create/get/list/count/capacity/complete/fail/kill +
  T3 notifyParent 5 用例（complete 通知 / fail 通知 / 无 callback 不抛 / callback 抛错被吞 / kill 不通知）

---

## 28. Hooks system — 用户自定义 shell 钩子（v0.4 K）

对标 Claude Code `settings.hooks`。让 user 在 settings 定义 shell 命令钩子，绑定 agent 事件触发，把 达客 串入个人工作流（log 每条 prompt、PostToolUse 自动 lint、PreToolUse 走自定义审查策略 等）。

### 6 个事件（v0.4-K 3 个 + v0.4-V 加 3 个）

| 事件 | 触发时机 | block 行为 | stdout 注入 |
|---|---|---|---|
| `UserPromptSubmit` | user 提交 prompt 后，agent 启动 LLM 前 | 不 block（fire-and-forget） | 注入下轮 system-reminder |
| `PreToolUse` | 任一 tool 调用前 | **exit ≠ 0 → block tool**，返回 status='denied' | block 时显示给 LLM；不 block 时注入下轮 |
| `PostToolUse` | tool 调用后 | 不 block（工具已执行） | 注入下轮 system-reminder |
| `Stop` *(v0.4-V)* | agent turn 结束（streaming → false）| 不 block | 不注入 — 用于 telemetry/log |
| `SessionStart` *(v0.4-V)* | employee runtime 首次 init 完成 | 不 block | 不注入 — 用于 onboarding/greeting |
| `SubagentStop` *(v0.4-V)* | spawn_subagent 完成（同步 + bg 两种）| 不 block | 不注入 — 用于 sub 完成 audit |

v0.4-V 3 个事件 context 字段：
- **Stop**: iterations / toolCallCount / durationMs / employeeId / roleId
- **SessionStart**: employeeName / roleName / employeeId / historyMessageCount
- **SubagentStop**: subagentId / subagentType / task / status (done/error/killed) / resultSnippet (500 字) / durationMs / parentEmployeeId

matcher regex 默认 match 字段：
- Stop → employeeId / roleId
- SessionStart → employeeName / roleName / employeeId
- SubagentStop → subagentType / task

### v0.4-Y: PreToolUse hook 可修改 args（CC parity）

CC PreToolUse hook 通过 stdout 第一行 JSON 协议可：1) allow + 修改 args；2) deny + reason；3) permit 原 args。达客 v0.4-K 只 allow/deny。v0.4-Y 加完整协议。

**JSON 协议（stdout 第一行）**：
- `{"continue": false, "reason": "..."}` → block + 用 reason
- `{"continue": true, "modifiedInput": {...}}` → 允许 + 修改 args
- `{"continue": true}` → 允许（不改）
- 其他 / 非 JSON → 退化到 exit code 判断（v0.4-K 向后兼容）

**用例**：
- sanitize 命令前自动 strip secrets
- auto-fix 加 `--dry-run` flag
- 翻译/标准化 args 格式

**实现**：
- `parsePreToolUseHookOutput(stdout)` 纯函数（hooks.ts）→ { modifiedArgs?, denyReason?, explicitContinue, explicitBlock }
- HookResult 加 modifiedArgs + denyReason 字段
- runHooks 累积 modifiedArgs（后一个 hook 覆盖前一个）
- runtime executeTool 在 PreToolUse 之后用 modifiedArgs 替换 call.arguments 再传给 _executeToolInner
- 给 user 在 verification hint 加一行 "[PreToolUse hook] 工具 X 的 args 被 hook 修改：..."

11 vitest 覆盖：空 / 非 JSON 退化 / continue false 默认 reason / continue false + reason / continue true 无 modify / continue true + modifiedInput / modifiedInput array 忽略 / continue 非 bool 退化 / 只看首行 / 非 object JSON 退化 / sanitize 用例

### 配置 schema (`settings.hooks`)

```typescript
{
  UserPromptSubmit?: HookConfig[];
  PreToolUse?: HookConfig[];
  PostToolUse?: HookConfig[];
}

interface HookConfig {
  command: string;        // shell 命令，通过 stdin 接收 JSON context
  matcher?: string;       // 可选 regex，UserPromptSubmit 匹配 prompt 文本，Pre/PostToolUse 匹配 tool name
  timeoutMs?: number;     // 默认 5000，clamp [500, 30000]
  description?: string;   // UI 展示用
  enabled?: boolean;      // false 暂时禁用不删
}
```

### 执行

- TS 端 `src/engine/hooks.ts` 把 context 序列化为 JSON via stdin
- Rust 端新增 `commands::run_hook` Tauri command：`sh -c <command>` spawn 子进程，写 stdin JSON，读 stdout/stderr，带 timeout（clamp 500ms~30s）
- 输出截断 32KB（防 hook stdout 爆 LLM 上下文）
- **不走 DANGEROUS_PATTERNS 黑名单**（user 主动配置 = trusted；不像 LLM 调 run_command 需安全 gate）

### 集成

- App.tsx 监听 `settings?.hooks` 变化 → 调 `rt.setHooksConfig` propagate 到所有 runtime
- 创建 runtime 时也读 `settings.hooks` 注入
- Runtime 3 个 hook 点：
  - `send()` 入口注入 UserPromptSubmit（fire-and-forget）
  - `executeTool()` 前注入 PreToolUse；blocked → `{ status: 'denied', result: '🛑 ...' }`
  - `executeTool()` 后注入 PostToolUse
- 所有注入文本进 `pendingVerificationHints` → 下轮 system-reminder 给 LLM 看

### 限制 / v0.4 minimal 边界

- **3 个事件**：CC 还有 Stop / Notification / SubagentStop / SessionStart，v0.4 不实现
- **无 UI 编辑器**：user 手动改 `~/duck/.duck/settings.json` hooks 字段
- **无 hook 配置导出/导入** — v0.4.1+
- **多个 hook 串行执行**：同事件多 hook 用例少，并行风险大（race 写文件）
- **PreToolUse block 反馈**：LLM 看到 `'denied'` status + `🛑 ...` 文本，可能误以为 user 拒绝授权（区分 hook block vs permission deny v0.4.1 改）

### 测试

`hooks.test.ts` (+11 用例)：matchHook 7 个 case（空 matcher / disabled / regex match / 非法 regex）+ selectHooks 4 个 case（undefined / 事件没配 / 多 hook 顺序 / 多事件独立筛选）。

---

## 27. ScheduleWakeup — autonomous 定时唤醒（v0.4 I）

对标 Claude Code ScheduleWakeup。让 agent 能 schedule 自己将来某时刻被唤醒。

### 用例

1. **延时提醒**："30 分钟后提醒做 X" → schedule once 30 min 后发 "提醒：做 X"
2. **定期任务**："每天早 9 点报告" → schedule recurring everyMs=86400000 prompt="生成早报"
3. **异步等待**：长任务等外部异步（部署 / CI 跑完）→ schedule 30s 后唤醒自己 check

### 架构

- `src/engine/scheduler.ts`：types + 持久化 + 4 个纯函数（findDue / advanceAfterFire / processTick）
- 存储：`.duck/schedules.json` 单文件 JSON，max 200 条
- 守护 daemon：App.tsx useEffect 启动 + 每 30s 调用 processTick 查 due
- fire 行为：找 `runtimesRef.current.get(employeeId)` → `rt.send(prompt)` fire-and-forget
- 一次性 fire 后从 list 移除；重复任务 fire 后 `fireAt += everyMs`（保持节奏不漂移）
- 工具 `schedule_wakeup(fireAtMs, prompt, recurrenceMs?, description?)` 给 agent 用

### 配置 schema

```typescript
interface ScheduledWakeup {
  id: string;
  employeeId: string;      // 哪个 employee 处理
  prompt: string;          // 触发时发送的 user message
  fireAt: number;          // 下次 fire 的绝对 ms timestamp
  recurrence?: { everyMs: number } | null;  // null/undefined = 一次性
  description?: string;
  enabled: boolean;        // 用户可暂时禁用不删
  createdAt: number;
  lastFiredAt?: number;
  lastError?: string;
}
```

### 限制

- **Runtime 必须在缓存里**：user 最近至少切到过该 employee 一次。否则 fire 跳过 + warning。v0.4.1+ 加 warm-spawn dormant runtime
- **recurrence everyMs 最小 60_000**（1 min）防 spam
- ~~无 cron 表达式支持~~：**v0.4-J 加了 cron 字符串支持**（5-field crontab），见下方"v0.4-J Cron 升级"
- **轮询粒度 30s**：fire 精度 ± 30s，不适合秒级精度场景
- **无 UI 列表编辑器**：v0.4 minimal，user 看不到也改不了已 scheduled 任务（只能让 agent 调工具新建/删除）。v0.4.1+ 加 Settings 面板

### v0.4-J Cron 升级

`recurrence` 字段从单一 `{ everyMs }` 扩展支持 `{ cron }` 字符串作为第二种重复语义：

```typescript
recurrence?: { everyMs: number } | { cron: string } | null;
```

cron 字符串使用标准 5-field crontab：`minute hour dayOfMonth month dayOfWeek`。
- 段语法：`*` / 数字 / 范围 `1-5` / step `*/15` / 列表 `1,3,5` / 组合 `1,3-5,*/10`
- dow 字段 `7` 等价于 `0`（周日）兼容
- 不支持：缩写月份/星期（"JAN" / "MON"）/ 特殊串（"@daily" / "?" / "L" / "W"）/ 秒字段 / 显式时区（用系统本地）

`schedule_wakeup` 工具加 `cronExpr?` 参数。cronExpr 优先于 recurrenceMs。

示例：
- `0 9 * * 1-5` 工作日早 9 点
- `*/30 * * * *` 每 30 分钟
- `0 0 1 * *` 每月 1 号 00:00

`advanceAfterFire` 处理重复 fire 时：cron 优先 → `nextFireAt(parseCron(cron), now)` 算下次时刻；无解（如 `0 0 30 2 *` 2/30 不存在）→ 自动一次性化删除。

实现：`src/engine/cron.ts` 手写 parser + 按分钟向前扫的 nextFireAt（最多扫 4 年防死循环）。22 vitest 覆盖各段语法 + 各种 cron 场景 + 边界（夜半 / 月末 / 跨年）+ 无解。

### 测试

`scheduler.test.ts` (+19 用例)：
- findDue：空 / 未来 / 过去 / disabled / 边界 inclusive / 混合分类
- advanceAfterFire：一次性 (null/undefined/0 everyMs) → null；重复 → fireAt += clamped everyMs；lastFiredAt 准
- processTick：空 / 无 due / 一次性 fire 后移除 / 重复 fire 后留下且前进 / 混合 / 多次 tick 节奏稳定

---

## 26. v0.4 后期补加（G + H）

### G. todo_write — TodoWrite 原子工具（对标 Claude Code）

旧 3 工具 `todo_add` / `todo_update` / `todo_list` 仍保留向后兼容（description 标 legacy）。新加 `todo_write` 原子工具：参数 `todos[{id?, subject, description?, status?}]`，**替换**整个员工 todo 列表。带 id 匹配 existing 则更新（preserve createdAt 刷 updatedAt），不匹配则新建用提供的 id，不带 id 则 auto uuid，existing 中 id 不在输入则删除。

核心转换走 `applyTodoWrite()` 纯函数（todos.ts export），便于单测。runtime handler 12 行调用它。

### H. spawn_subagent — ephemeral sub-runtime（对标 CC Agent tool）

与 `delegate_to_employee` 区别：
- delegate 要求目标 employee 已存在 + 用 target 角色/记忆
- spawn 复用当前角色 + 当前 llm config + ephemeral employee（隔离 messages）

参数 `task` + `subagent_type ('explore'|'general')`：
- `explore`：sub 内部强制 plan 模式（只 read-only 工具集），适合做无副作用调研不污染主对话
- `general`：sub 继承父权限模式，能动东西

实现：spawn 时创建 `ephemeral-${ts}-${uuid}` 临时 employee，sub.send 后 messages/history 落到该 ephemeral 目录（v0.4 minimal 接受 leak，v0.4.1+ 加 cleanup job）。深度上限延用 MAX_DELEGATE_DEPTH=2。chain 串联 telemetry 跟 delegate 一致。

---

## 25. MCP（Model Context Protocol）客户端（v0.4 E）

对标 Claude Code 的核心 differentiation。让 user 接外部 MCP server 扩展 agent 能力（filesystem / github / brave-search / 各种第三方 MCP server）。

### 架构

3 层：
- **Rust (`src-tauri/src/mcp.rs`)**：spawn 子进程 + tokio stdio + 行分隔 JSON-RPC 2.0 + initialize handshake + tools/list/call + 进程生命周期。状态在 `McpRegistry` (Tauri::State, Arc<Mutex<HashMap>>)
- **TS 客户端 (`src/engine/mcp.ts`)**：wrap Tauri invokes 成 ergonomic API（spawnMcpServer / callMcpTool / listMcpTools / stopMcpServer）+ 模块级 tools 缓存 + 命名空间化工具名
- **Runtime 集成**：`_executeToolInner` 识别 `mcp:server:tool` 前缀 → 转发到 callMcpTool；build LLM 工具列表时 union 内置 + getCachedMcpToolDefinitions()

### 配置

`settings.mcpServers: McpServerConfig[]`：

```typescript
{
  name: 'github',                    // 工具命名空间
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-github'],
  env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_xxx' },
  enabled: true,                     // 暂时禁用不删配置
}
```

v0.4 minimal **无 UI 编辑器**——user 手动改 `~/duck/.duck/settings.json` mcpServers 字段。v0.4.1+ 加 Settings 面板 MCP servers 列表 UI。

### 工具命名

`mcp:<serverName>:<toolName>`，例 `mcp:github:create_issue` / `mcp:filesystem:read_file`。前缀 `mcp:` 让 runtime 路由到 MCP 调用而非内置 BUILTIN_TOOLS。

### 生命周期

- App.tsx useEffect 监听 `settings.mcpServers` 变化，diff 当前 running，spawn 新加的 / stop 删掉的 / stop 禁用的
- spawn 流程：Command spawn 子进程 → initialize handshake → notifications/initialized → tools/list 预拉 → 缓存
- stop 流程：kill 子进程 + 清缓存

### 错误处理

- spawn 失败 / handshake timeout → 该 server 跳过，其他 server 继续 spawn（不阻塞）
- 调用某 tool 失败 → 走 runtime failStreak 机制（A3），同 args 失败 2 次强制换策略
- v0.4 sensitive=true 默认，首次调用 MCP 工具弹权限 dialog（auto-edit 模式只弹一次"一直允许"）

### 测试

`mcp.test.ts` (+20 用例)：
- mcpToolFullName / parseMcpToolName round-trip + edge cases
- mcpToolToToolDefinition schema 投影（含未知 type fallback）
- mcpCallResultToText 各 content 类型（text/image/resource/error）
- 缓存 set/clear/snapshot/聚合

### v0.4-L: resources + prompts 支持

v0.4-E 只实现了 tools。v0.4-L 补 MCP 协议完整覆盖：
- **resources**：server 暴露的"文档/知识库"条目（uri + mimeType + text/blob 内容）。spawn 时 prefetch 缓存 + 暴露 2 个 agent built-in tools：
  - `mcp_list_resources()` — 跨所有 server 列出所有 resources
  - `mcp_read_resource(server, uri)` — 读取具体 resource 内容（text 直接返回，binary 提示 `[binary content, N bytes]`）
- **prompts**：server 暴露的 templated prompts。spawn 时 prefetch 缓存 + 2 个 agent built-in tools（v0.4-N 加）：
  - `mcp_list_prompts()` — 跨所有 server 列出所有 prompts（含参数 schema：`name (arg1!,arg2?)`）
  - `mcp_use_prompt(server, name, args?)` — 渲染指定 prompt + 返回 messages 数组（`【role】 text`）

Rust 端新增 4 commands：mcp_list_resources / mcp_read_resource / mcp_list_prompts / mcp_get_prompt。
TS 端新增 wrapper + 2 个独立 cache (mcpResourcesCache / mcpPromptsCache)。
McpSpawnResult 加 resources + prompts 字段（spawn 时 prefetch 一起返回）。
clearCachedMcpTools 一并清 3 类缓存。

### v0.4-P: HTTP transport（stdio 之外的第二种 transport）

CC 支持 stdio + HTTP + SSE 三种 MCP transport。v0.4-E 只实现 stdio。v0.4-P 加 HTTP 支持，SSE 留 v0.5。

**McpServerConfig schema 扩展**：
- `command` 改为 optional（HTTP 模式留空）
- `url?: string` HTTP transport URL（http:// 或 https:// 开头），非空 → HTTP，空 → stdio
- `headers?: Record<string, string>` HTTP 自定义 headers（Authorization / X-API-Key 等）

**实现**：
- Rust `McpServer` 字段 transport 改为 `McpTransport` enum：`Stdio { stdin, child }` / `Http { url, client, headers }`
- send_request / send_notification 按 transport 分发
- HTTP 用 reqwest (Cargo.toml 加 `reqwest = "0.12"` with `json` + `rustls-tls`)
- 无 reader_loop（HTTP 响应直接从 POST 返回，不走 pending HashMap）
- mcp_stop 只 kill stdio 子进程；HTTP 仅丢 server 引用
- TS wrapper spawnMcpServer 透传 url + headers 给 Rust

**配置示例**：

```json
// stdio（沿用）
{ "name": "github", "command": "npx", "args": ["-y", "@mcp/github"], "env": {"GH_TOKEN": "..."} }

// HTTP
{ "name": "my-api", "url": "https://api.example.com/mcp", "headers": {"Authorization": "Bearer ..."} }
```

**v0.4-P 边界**：
- 仅 HTTP request/response，**无 SSE**（server→client streaming notifications 不支持）— 这对大多数 MCP server 够用，SSE 主要是 long-running task progress 推送
- HTTP timeout 30s（与 stdio RPC_TIMEOUT_SECS 一致）
- 无 retry / 无指数退避（v0.4.1+）

### v0.5-α: SSE notifications（HTTP server→client streaming）

MCP server 通过 SSE 推送 server→client notifications（tool/resource list 改变 / sampling 请求 / 长任务 progress）。

**配置**：McpServerConfig 加 `sseUrl?: string`（HTTP transport 配对使用）。spawn 时若 sseUrl 非空 + transport 是 HTTP → spawn long-lived SSE GET task。

**Rust 实现**（`mcp.rs` sse_reader_loop）：
- HTTP GET `Accept: text/event-stream`
- 解析 `data: <json>\n\n` events（注释行 `:` 忽略，其他字段 event:/id:/retry: 暂不处理）
- 有 id → 当 RPC response 分发到 pending HashMap（响应也走 SSE 的服务器场景）
- 无 id 但有 method → 当 notification push 到 server.notifications buffer
- buffer cap 200 FIFO 防爆
- 断线 5s 后自动重连（MCP server 可能 restart / 网络抖动）

**Agent 工具** `mcp_drain_notifications(server)`：返回累积的 notifications 并 clear buffer。返回 `[{jsonrpc, method, params}]` 数组。

**UI**：ConnectorsTab MCP form HTTP transport 下加 sseUrl 输入框（可选）。

**用例**：
- MCP server 暴露的 tool 列表动态变化（add/remove） → 收到 `notifications/tools/list_changed`
- 长任务 progress 推送 → 收到自定义 progress notification
- Sampling 请求（server 让 client 用 LLM 生成内容）→ 收到 `sampling/createMessage`

**v0.5-α 边界**：v0.4-P 的 Streamable HTTP（POST response 是 text/event-stream）暂不支持，只支持 separate /sse endpoint 模式。

### v0.5+ 计划

- ~~支持 resources / prompts~~ **v0.4-L/N 已加**
- ~~HTTP transport~~ **v0.4-P 已加**
- ~~SSE notifications~~ **v0.5-α 已加**
- MCP server 健康监控（自动重启 / 错误 telemetry）
- Streamable HTTP（POST 返回 SSE 同一 endpoint）

---

## 38. 手机遥控（duck-remote，v0.7）

手机浏览器远程指挥电脑上的达客。手机是遥控器，不是第二个达客 —— 所有工具仍在电脑上执行，手机只负责看进度、补话、批权限。

**怎么开启**：设置 → 手机遥控 → 打开开关 → 生成配对二维码 → 手机浏览器打开 https://dairadar.cn/duck/remote/ 扫码（或复制配对码粘贴）。二维码 5 分钟有效，配对一次即作废。

**手机上能做什么**：
- 查看当前员工的对话进度（消息流、工具调用状态、流式输出）
- 任务跑着的时候补一句话（走 live-injection，跟在电脑输入框补话完全一样，不打断当前任务）
- 远程批准/拒绝工具权限请求（跟电脑上的权限弹窗同步，任何一端处理了另一端自动消失）
- 停止当前任务
- 开启推送通知：任务完成、有权限等批准时手机收到提醒（iPhone 需先"添加到主屏幕"再开启）

**安全模型（用户常问）**：
- 端到端加密：手机和电脑各持密钥，中继服务器只转发密文，看不到任何对话内容
- 推送通知零内容：文案固定是"任务完成"/"有权限待批准"这类通用提示，详情要打开页面才看得到
- 设备管理：设置 → 手机遥控 → 已配对设备，可随时吊销；吊销立即生效
- 电脑睡眠/关机/达客退出 = 手机显示"电脑离线"，无法远程唤醒（设计如此）

**限制**：
- 手机端只读当前 active 员工的会话，切员工要在电脑上切
- 附件内容不传手机（只显示"N 个附件"），看附件回电脑
- 自托管中继：设置里可改 relay 地址（默认 dairadar.cn 官方中继）

**故障排查**：
- 手机显示"电脑离线" → 确认电脑达客在运行且设置里手机遥控开关是开的
- "此设备已被吊销" → 在电脑上重新生成二维码扫码配对
- 配对码无效/过期 → 二维码只能用一次且 5 分钟有效，重新生成
- 推送收不到 → iPhone 必须从主屏幕图标打开（不是 Safari 标签页）再开通知；同一设备每小时最多 12 条推送

---

## 39. 工作台 + 实时预览画布（v0.8）

对话窗右侧新增可折叠的**工作台**面板（300px，点右上角箭头收起/展开），把长任务从"黑盒等待"变成"全程可见"。三个标签：

- **活动**：agent 每一步动作实时流式显示（读/写文件、跑命令、委派、起子 agent），按执行者的头像+名字分组，进行中转圈、完成打勾、出错标红。委派给某个员工时以那个员工的真名+头像显示；临时起的子 worker 标"子"并缩进。
- **文件**：本次会话被读/写/改过的文件列表，按时间倒序，点任意一行打开预览。
- **待办**：agent 用 todo 工具记的任务清单（原待办面板能力并入）。

**实时预览画布**（本版重点，对标 Codex / Kimi 的 artifact 面板）：agent 在写网页、文档、图表、图纸时，工作台自动弹出预览并随每次改动实时刷新，不用等它写完再自己去翻文件。支持：
- 网页（.html）→ 直接渲染成品页（内联 JS 图表/图纸也能跑），右上角可切"看源码"
- Markdown（.md）→ 渲染成排版好的文档
- 图片 / SVG（.png/.jpg/.svg 等）→ 内联显示
- PDF / Word / Excel → 抽取文本预览
- 其它文本/源码 → 原样显示
右上角"在访达中显示"可在系统文件管理器里定位该文件。

**自动跟随的分寸**：只有可渲染的产物（网页/文档/图/图纸）才会自动弹画布；写 .ts/.py/.json 这类源码不会打扰。用户一旦手动点开别的文件或关掉画布，本轮任务就不再自动弹（尊重用户接管）；下一个任务重新获得一次自动可视化。

**员工原生按需编排**（v0.8 后期，对标 Claude Code 的 Agent tool）：普通员工现在原生就会按需拆活——遇到多个彼此独立、顺序做会拖时间的子任务（分头调研 4 家公司、扫 4 个目录）会一次性并行起多个子 agent（`spawn_subagent`），全部跑完后在同一轮里自动汇总给你（不用你催"好了吗"）；遇到又长又杂会塞满自己上下文的探索会丢给子 agent 只收结论；遇到某块需要特定专业视角的活（法务条款、财务建模、设计品味），会用 `delegate_to_employee` 派给团队里专长最契合的**同事**、借他的视角（没有契合的就临时造一个 persona 子 agent，可在活动流「另存为角色」沉淀成正式同事）。子 agent / 同事的动作同样冒泡到工作台活动流（子 worker 标"子"缩进、委派给同事以那位的真名+头像显示），看得见在干嘛；子 agent 落独立的临时空间，不污染主会话。心法强调**克制**：简单问答、改一两个文件这种直接做，只有明显更快或更好才拆活。工具其实一直在（默认工具集里），本版补的是"会不会用、什么时候用"的引导。

**实验区已下线**（v0.8 后期）：原来左栏顶部"员工 / 实验区"的切换和实验区页面已移除。实验区曾经独有的三样能力——并行编排、持续推进到目标达成、跨员工组队——现在全都是普通员工的原生能力了：并行 spawn 子 agent（见上）、`/goal` 持续目标（见 §29）、`delegate_to_employee` 派活给专长契合的同事（见上）。于是不再需要一个单独的"编排者"入口，跟任何一个员工正常对话就能编排。（若用户问"实验区去哪了"：就是这个原因——能力没丢，都变成员工原生的了，不用再切换。）

---

## 40. 员工二级会话 + 会话识别（v0.8 后期）

**定位**：一个员工可以同时有多段**互相独立**的对话，就像一个员工手头开着几个不同的项目。每段会话的聊天历史、待办清单、工作台产物都按会话各自隔离，互不串味——在"调研 A 公司"那段对话里的待办和文件，不会漏到"写周报"那段里。

**怎么用**（UI 在左栏当前员工下挂的对话列表，见 §5）：
- 点「+ 新对话」→ 开一段全新的干净会话，从这里说的话不带入之前的上下文
- 点列表里某条 → 切到那段会话，接着聊
- hover 非默认会话 → 出现删除 X（连同它的历史/待办/产物一起删）
- 每个员工天生自带一个**默认会话**（就是升级前的那段老对话，历史原样都在，零迁移零丢失，删不掉）

**会话识别**（本版产品重点——解决"每段对话标题都叫'新对话'，认不出谁是谁"）：三段式让用户扫一眼就想起每段对话是啥：
1. **即时标题**：新会话发出第一条用户消息的当下，立刻截取成标题——马上有个能认的名字，不再一排全是"新对话"
2. **LLM 精炼**：第一轮回复结束后，后台用 LLM 把标题提炼成更准的一句话概括（比如从"帮我看看这几家"精炼成"英伟达等四家财报要点对比"）
3. **产物徽章**：这段会话产出过可预览文件（网页/文档/图）时，列表项右侧显示文件数徽章，一眼看出"这段对话干出过活"

**和编排/待办的关系**：会话隔离是"每段任务干净收尾"的底座——待办和产物按会话独立，不会出现上一个任务的残留漏进下一个任务（根治了早期跨任务 todo 串味的问题）。员工在某段会话里按需起的子 agent（§39），产物也只落在这段会话的工作台里。

---

## 41. 工位 — 会话绑定工作区文件夹（v0.9 后期）

**定位**：给员工一张办公桌。一段对话可以绑定一个本地文件夹（「工位」），员工默认在里面干活，你在工作台里能直接看到这个文件夹的真实文件树。**员工是主体，工位是员工干活的地方**——达客不做 IDE，做的是「员工 + 工位」。

### 用户怎么用
1. 工作台 →「产物」tab →「绑定工位文件夹」→ 系统目录选择器选一个文件夹
2. 绑定后：员工执行命令默认在工位里；说「这个文件夹 / 这个项目」员工就知道指工位；产物默认落工位
3. 「产物」tab 显示工位的真实文件树（文件夹在前、隐藏点文件），员工刚写/改过的文件带「写入/编辑」徽章；下方「最近改动」列出本轮碰过的文件
4. 树上点任何文件 → 右侧预览打开；开多个文件时预览上方出现 tab 条，可切换/逐个关闭
5. 工位头部可「换」（换绑其他文件夹）或「解绑」（只解除绑定，不删任何文件）

### 关键性质
- 工位是**会话级**的：同一员工不同对话可以绑不同工位；不绑也完全正常（行为同旧版）
- 子 agent / 收尾审查继承父级工位（同一张桌上干活）
- 用户给了工位外的绝对路径时员工照常访问，工位不是沙箱、不限制范围
- 常见问答：「绑定会上传我的文件吗？」——不会，达客本地 first，工位只是本机路径锚点

## 维护说明（给开发者）

每次产品改动都要同步改这份文件。常见改动场景：

- **加新功能 / 新 UI 元素** → 在对应 section 加描述
- **改字段 / 改默认值** → 改 schema 章节
- **加新工具** → 改第 11 节
- **加新 Settings tab** → 改第 14 节（注：v0.2.0 新增了"桌宠" tab，已收录在 §21）
- **改快捷键** → 改第 17 节
- **加新预置角色** → 不需要改这份（dada 不需要知道每个角色的内部，只要知道"角色 = 模板"概念就行）
- **改 dada 自己的人格 / SOP** → 改 dada.json 本体，不要改这份 KB
- **改桌宠 / 加 pet 资产 / 改 Hatch 流程** → 改 §21
- **改 persona 哲学 / 工具默认 / 权限默认** → 改 §23（v0.3.1 新增）
- **改手机遥控 / relay / PWA** → 改 §38（v0.7 新增）
- **改工作台 / 活动流 / 实时预览** → 改 §39（v0.8 新增；实验区已于 v0.8 后期下线，能力下放到员工原生编排）
- **改员工侧编排 / spawn_subagent 心法** → 改 §39「员工原生按需编排」段（v0.8 后期）
- **改员工二级会话 / 会话标题 / 会话隔离** → 改 §40（v0.8 后期）
- **加 / 改内置 slash 命令（/goal /model /plan 等）** → 改 §29 + `engine/builtin-commands.ts` 注册表
