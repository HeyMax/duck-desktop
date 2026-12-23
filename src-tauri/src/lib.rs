// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

mod commands;
mod computer_use;
mod mcp;

use tauri::Manager;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

/// 把已运行的主窗拉前台 —— Reopen / single-instance 第二实例 / 桌宠双击都走这个。
/// 主窗可能 hide() 了（X 关闭走拦截 → hide），也可能 minimize() 了，这里全 cover。
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn focus_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // Windows / Linux 上 macOS 系统级 single-instance 不生效，必须靠 plugin 把
    // "再次双击 duck 图标" 路由到已运行实例（否则就是皮皮报的 4 只凉子叠加）。
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main_window(app);
        }));
    }

    let app = builder
        .manage(mcp::McpRegistry::default())
        .manage(commands::BgRegistry::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_deep_link::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            commands::run_command,
            commands::run_hook,
            // v0.4-T1: bash 后台执行
            commands::run_command_bg,
            commands::bg_output,
            commands::bg_kill,
            commands::bg_list,
            commands::http_get,
            commands::write_export_file,
            commands::keychain_set,
            commands::keychain_get,
            commands::keychain_delete,
            // v0.2.0 computer_use Phase 1（截屏 / 窗口枚举）
            computer_use::cu_capture_screen,
            computer_use::cu_list_windows,
            computer_use::cu_get_active_window,
            // v0.2.0 computer_use Phase 2（键鼠注入）
            computer_use::cu_mouse_click,
            computer_use::cu_mouse_move,
            computer_use::cu_mouse_drag,
            computer_use::cu_mouse_scroll,
            computer_use::cu_keyboard_type,
            computer_use::cu_keyboard_press,
            computer_use::cu_focus_window,
            // v0.2.0 Hatch atlas 拼合
            computer_use::cu_compose_pet_atlas,
            // v0.4 E：MCP 客户端
            mcp::mcp_spawn,
            mcp::mcp_call_tool,
            mcp::mcp_list_tools,
            mcp::mcp_list_servers,
            mcp::mcp_stop,
            // v0.4-L: MCP resources + prompts
            mcp::mcp_list_resources,
            mcp::mcp_read_resource,
            mcp::mcp_list_prompts,
            mcp::mcp_get_prompt,
            // v0.5-α: MCP SSE notifications
            mcp::mcp_drain_notifications,
            // v0.5.1-C: MCP server health snapshot
            mcp::mcp_get_server_health,
        ])
        .on_window_event(|window, event| {
            // 主窗 X 全平台都拦截 → hide 而非 destroy。
            // 不拦的话 destroy 后 get_webview_window("main") 返回 None →
            //   1) macOS Dock 重击的 Reopen handler 拉不起主窗
            //   2) Windows 上桌宠还在桌面但主窗死了 → 桌宠右键"关闭桌宠"emit 的
            //      pet:request-disable 没人 listen → 用户报"请神容易送神难"
            // 完全退出走 Cmd+Q（macOS）/ 桌宠 mini-menu "完全退出达客" / runtime app.exit(0)。
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app, _event| {
        // macOS: 用户从 Dock / Launchpad 再次点应用图标 → Reopen 事件触发
        // 默认 Tauri 不处理 → 主窗 hide 后再也呼不出来
        //
        // 注意 has_visible_windows 把桌宠也算进去，桌宠 alwaysOnTop 永远 visible，
        // 用它做 gate → 永远进不来。无脑把主窗拉前台即可（idempotent，无副作用）。
        //
        // RunEvent::Reopen 是 macOS-only variant，Windows / Linux 上根本没这个枚举值，
        // 不加 cfg gate Windows 编译会直接 E0599 挂掉（v0.2.0/v0.2.1 Windows CI 失败的根因）。
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = _event {
            focus_main_window(_app);
        }
    });
}
