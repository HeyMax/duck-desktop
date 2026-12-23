# 达客 Duck

达客是一款桌面 AI 客户端。你可以为写作、调研和编程分别创建助手，给每位助手配置模型、记忆、技能和工具权限，再把对话绑定到本地工作目录。

Duck is a desktop workspace for AI assistants. Give each assistant a role, its own memory, a model and a set of tools. Work with local files, delegate tasks and pick up conversations where you left off.

[下载安装包 / Downloads](https://github.com/HeyMax/duck-releases/releases) · [MIT License](LICENSE)

## 从源码运行

需要 Node.js 22.12+（推荐使用当前 LTS）、npm、Rust stable 和对应系统的 [Tauri 2 开发环境](https://v2.tauri.app/start/prerequisites/)。

```bash
git clone https://github.com/HeyMax/duck-desktop.git
cd duck-desktop
npm ci
npm run tauri dev
```

首次启动后，在设置中选择模型提供商并填写自己的 API 密钥，或者配置本机的 Ollama。请先使用不含敏感信息的测试目录。文件写入、命令执行和桌面控制会影响本机，请按任务需要授权。

本仓库基于 0.9.0 开发线。源码构建沿用正式客户端的应用标识和本地数据目录。已安装达客的用户请先备份数据，建议用单独的系统用户测试。自行构建时不生成官方签名更新包。应用内更新指向官方发布渠道。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| `src/` | React 工作台、角色管理、对话、记忆、工具和 MCP 集成 |
| `src-tauri/` | Rust 桌面应用与本地系统接口 |
| `src-pet/` | 独立桌宠窗口 |
| `src-remote/` | 手机遥控网页客户端 |
| `presets/` | 预置角色、模板和产品帮助 |
| `tests/playwright/` | 浏览器测试脚本 |

## 开发与验证

```bash
npm test
npm run build
npm run build:remote
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

`npm run dev` 可单独预览前端。文件系统、系统钥匙串和桌面控制等功能需要 Tauri。使用 `npm run tauri build` 构建本地安装包。默认测试不连接生产中继服务。

## 服务与数据

开源范围包括桌面客户端、桌宠及手机遥控客户端。账号服务、达巴扎服务和远程中继的服务端不在本仓库内。使用这些功能需要连接对应服务。应用提供更新检查和使用统计，使用统计可在设置中关闭。模型调用会将请求发送给你选择的模型服务商，请勿在公开问题或日志中附上凭据和私人对话。

This repository contains the desktop, pet and remote clients. Hosted authentication, marketplace and relay services are separate. Use your own model credentials or a local model. Review tool permissions before granting file, terminal or desktop access.

## 授权

达客客户端源码按 [MIT](LICENSE) 发布。第三方依赖沿用各自的许可。内置的 rubber-duck-2-0、review-owl 和 terminal-ghost 来自 Gennadii Kuzmin 的 [awesome-codex-pets](https://github.com/gennadi-kuzmin/awesome-codex-pets)，详见[原始 MIT 声明](THIRD-PARTY-PETS-LICENSE)。公开源码版仅附带这三套桌宠素材。
