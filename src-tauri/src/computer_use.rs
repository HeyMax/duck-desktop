//! computer_use Phase 1：跨平台截屏（read-only）
//!
//! v0.2.0 桌面 agent 的视觉感知层，**目前只支持读取**——
//! 鼠标键盘注入 (cu_mouse_event / cu_keyboard_event) 在 Phase 2 加。
//!
//! 安全策略：
//! - 这一层 Rust 命令永远可用；前端 BUILTIN_TOOLS 里 `screen_capture` 是 sensitive
//!   且默认 OFF（不在 DEFAULT_ENABLED_TOOLS 里），必须用户在角色编辑器里显式启用
//! - 首次截屏时 macOS 系统会弹 Screen Recording 权限对话框；用户拒绝则后续调用失败
//!
//! API:
//!   cu_capture_screen { target?: 'main'|'window'|'region', window_id?: u32, region?, scale? }
//!     → { width, height, scale, data_url }
//!   cu_list_windows()
//!     → Vec<{ id, title, app_name, x, y, width, height, is_focused }>

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use enigo::{
    Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings as EnigoSettings,
};
use image::{codecs::png::PngEncoder, ColorType, ImageEncoder};
use serde::{Deserialize, Serialize};
use tauri::Manager;
use xcap::{Monitor, Window};

// ============================================================
// macOS 辅助功能 / 屏幕录制权限预检（v0.2.2 P0.1）
//
// 背景：enigo 在 macOS 无 Accessibility 权限时 **静默吞** 事件 ——
// `.text()` / `.button()` 仍返回 Ok(())，但系统级 TCC 拦截了事件，
// agent 看到 Ok 以为成功 → 死循环要用户授权。
// 修法：调用 enigo 前先 AXIsProcessTrusted()，没权限直接返回明确 Err，
// agent 拿到清晰错误才能正确分支处理（提示用户授权 + 完全退出重启）。
// ============================================================
#[cfg(target_os = "macos")]
mod macos_perm {
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }

    pub fn is_accessibility_granted() -> bool {
        unsafe { AXIsProcessTrusted() }
    }
    pub fn is_screen_capture_granted() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }
}

#[cfg(not(target_os = "macos"))]
mod macos_perm {
    // Windows / Linux 不需要这套 TCC 体系；默认放行让 enigo 自己跑。
    pub fn is_accessibility_granted() -> bool { true }
    pub fn is_screen_capture_granted() -> bool { true }
}

fn ensure_accessibility() -> Result<(), String> {
    if macos_perm::is_accessibility_granted() {
        return Ok(());
    }
    Err(
        "ACCESSIBILITY_NOT_GRANTED: macOS 辅助功能权限未授权。\
         请打开 系统设置 → 隐私与安全性 → 辅助功能，找到「达客」勾上开关；\
         然后从桌宠右键菜单选「完全退出达客」再重启 —— 权限按进程 pid 缓存，\
         必须重启进程才生效（仅勾选不重启 → 权限不生效是已知 macOS 行为）。"
            .into(),
    )
}

fn ensure_screen_capture() -> Result<(), String> {
    if macos_perm::is_screen_capture_granted() {
        return Ok(());
    }
    Err(
        "SCREEN_RECORDING_NOT_GRANTED: macOS 屏幕录制权限未授权。\
         请打开 系统设置 → 隐私与安全性 → 屏幕录制与系统录音，找到「达客」勾上开关；\
         然后从桌宠右键菜单选「完全退出达客」再重启 —— 权限按进程 pid 缓存。"
            .into(),
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRegion {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CaptureArgs {
    /// "main"（默认主屏）/ "window" / "region"
    #[serde(default)]
    pub target: Option<String>,
    /// target=window 时使用
    #[serde(default)]
    pub window_id: Option<u32>,
    /// target=region 时使用
    #[serde(default)]
    pub region: Option<CaptureRegion>,
    /// 输出缩放系数（0 < scale ≤ 1.0），降采样省 token；默认 1.0
    #[serde(default)]
    pub scale: Option<f32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    pub width: u32,
    pub height: u32,
    pub scale: f32,
    /// data:image/png;base64,...
    pub data_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub id: u32,
    pub title: String,
    pub app_name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_focused: bool,
}

fn encode_png_data_url(rgba: &[u8], width: u32, height: u32) -> Result<String, String> {
    let mut buf = Vec::new();
    PngEncoder::new(&mut buf)
        .write_image(rgba, width, height, ColorType::Rgba8.into())
        .map_err(|e| format!("PNG encode failed: {}", e))?;
    Ok(format!("data:image/png;base64,{}", B64.encode(&buf)))
}

#[tauri::command]
pub async fn cu_capture_screen(args: CaptureArgs) -> Result<CaptureResult, String> {
    ensure_screen_capture()?;
    let scale = args.scale.unwrap_or(1.0).clamp(0.1, 1.0);
    let target = args.target.unwrap_or_else(|| "main".to_string());

    let img = match target.as_str() {
        "window" => {
            let id = args.window_id.ok_or("target=window 时必须传 window_id")?;
            let windows = Window::all().map_err(|e| format!("枚举窗口失败: {}", e))?;
            let w = windows
                .into_iter()
                .find(|w| w.id().unwrap_or(0) == id)
                .ok_or_else(|| format!("找不到 window_id={}", id))?;
            w.capture_image().map_err(|e| format!("窗口截图失败: {}", e))?
        }
        "region" => {
            let _r = args.region.as_ref().ok_or("target=region 时必须传 region")?;
            // xcap 0.6 暂不直接支持区域截图；先全屏截再裁剪
            let monitors = Monitor::all().map_err(|e| format!("枚举显示器失败: {}", e))?;
            let primary = monitors.into_iter().next().ok_or("找不到主显示器")?;
            let full = primary.capture_image().map_err(|e| format!("主屏截图失败: {}", e))?;
            let r = args.region.as_ref().unwrap();
            let max_w = full.width().saturating_sub(r.x.max(0) as u32);
            let max_h = full.height().saturating_sub(r.y.max(0) as u32);
            let crop_w = r.width.min(max_w);
            let crop_h = r.height.min(max_h);
            image::imageops::crop_imm(&full, r.x.max(0) as u32, r.y.max(0) as u32, crop_w, crop_h).to_image()
        }
        _ => {
            // main / 默认：主屏
            let monitors = Monitor::all().map_err(|e| format!("枚举显示器失败: {}", e))?;
            let primary = monitors.into_iter().next().ok_or("找不到主显示器")?;
            primary.capture_image().map_err(|e| format!("主屏截图失败: {}", e))?
        }
    };

    // 缩放（降采样）省 token —— 1280 宽内最经济
    let (orig_w, orig_h) = img.dimensions();
    let final_img = if scale < 0.999 {
        let new_w = ((orig_w as f32) * scale).max(1.0) as u32;
        let new_h = ((orig_h as f32) * scale).max(1.0) as u32;
        image::imageops::resize(&img, new_w, new_h, image::imageops::FilterType::Triangle)
    } else {
        img
    };

    let (w, h) = final_img.dimensions();
    let data_url = encode_png_data_url(final_img.as_raw(), w, h)?;
    Ok(CaptureResult {
        width: w,
        height: h,
        scale,
        data_url,
    })
}

#[tauri::command]
pub async fn cu_list_windows() -> Result<Vec<WindowInfo>, String> {
    let windows = Window::all().map_err(|e| format!("枚举窗口失败: {}", e))?;
    let mut out = Vec::new();
    for w in windows {
        let id = w.id().unwrap_or(0);
        let title = w.title().unwrap_or_default();
        let app_name = w.app_name().unwrap_or_default();
        let x = w.x().unwrap_or(0);
        let y = w.y().unwrap_or(0);
        let width = w.width().unwrap_or(0);
        let height = w.height().unwrap_or(0);
        let is_focused = w.is_focused().unwrap_or(false);
        // 跳掉系统 / 0 尺寸的辅助窗口
        if width < 50 || height < 50 {
            continue;
        }
        if title.is_empty() && app_name.is_empty() {
            continue;
        }
        out.push(WindowInfo {
            id,
            title,
            app_name,
            x,
            y,
            width,
            height,
            is_focused,
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn cu_get_active_window() -> Result<Option<WindowInfo>, String> {
    let windows = cu_list_windows().await?;
    Ok(windows.into_iter().find(|w| w.is_focused))
}

// ============================================================
// Phase 2：键鼠注入
//
// **重要**：每次调用前 frontend 必须已经过 PermissionDialog 拿到用户授权
// （所有这些工具在 BUILTIN_TOOLS 里 sensitive: true）。
// 后端不再做权限检查——前端 runtime 的 requestPermission 已经 gate 过。
// ============================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseClickArgs {
    pub x: i32,
    pub y: i32,
    /// "left" / "right" / "middle"，默认 "left"
    #[serde(default)]
    pub button: Option<String>,
    /// 1 = 单击, 2 = 双击；默认 1
    #[serde(default)]
    pub clicks: Option<u8>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseMoveArgs {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseDragArgs {
    pub from_x: i32,
    pub from_y: i32,
    pub to_x: i32,
    pub to_y: i32,
    /// 拖拽过程中的中间步数，默认 12（更顺滑）
    #[serde(default)]
    pub steps: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseScrollArgs {
    /// 滚轮发生位置（先移到这里再滚）
    pub x: i32,
    pub y: i32,
    /// 垂直滚动步数，正数下滚，负数上滚
    pub dy: i32,
    /// 横向滚动步数（不少应用支持）
    #[serde(default)]
    pub dx: Option<i32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardTypeArgs {
    pub text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardPressArgs {
    /// 例如 ["cmd","shift","p"] 或 ["ctrl","c"]
    pub keys: Vec<String>,
}

fn make_enigo() -> Result<Enigo, String> {
    // Phase 2 所有写控前先做权限预检——这是 v0.2.2 修死循环的关键。
    // 不在这里 ensure_screen_capture（写控只要 Accessibility 一项）。
    ensure_accessibility()?;
    Enigo::new(&EnigoSettings::default()).map_err(|e| format!("Enigo init 失败: {}", e))
}

/// 把闭包 dispatch 到 main thread 跑（async 等结果）。
/// 修 v0.2.2 crash 的关键：enigo macOS 调 TSMGetInputSourceProperty 必须在
/// main thread，否则 dispatch_assert_queue_fail → SIGTRAP。tauri command 默认在
/// tokio worker 跑，所以所有 enigo 调用必须包到这个 helper 里。
async fn run_on_main_thread_blocking<F, T>(app: tauri::AppHandle, f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<T, String>>();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| format!("dispatch 到 main thread 失败: {}", e))?;
    rx.await
        .map_err(|e| format!("main thread 任务 channel 中断: {}", e))?
}

fn parse_button(s: &str) -> Button {
    match s.to_ascii_lowercase().as_str() {
        "right" => Button::Right,
        "middle" => Button::Middle,
        _ => Button::Left,
    }
}

/// 把"cmd" / "ctrl" / "shift" / "alt" / "f1".."f12" / "enter" / "esc" 等
/// 字符串映射成 enigo Key。未知字符串 fallback 到 Layout（按字面量当一个字符按）
fn parse_key(s: &str) -> Option<Key> {
    let lower = s.to_ascii_lowercase();
    let key = match lower.as_str() {
        "cmd" | "command" | "win" | "meta" | "super" => Key::Meta,
        "ctrl" | "control" => Key::Control,
        "shift" => Key::Shift,
        "alt" | "option" => Key::Alt,
        "enter" | "return" => Key::Return,
        "esc" | "escape" => Key::Escape,
        "tab" => Key::Tab,
        "space" => Key::Space,
        "backspace" => Key::Backspace,
        "delete" => Key::Delete,
        "up" => Key::UpArrow,
        "down" => Key::DownArrow,
        "left" => Key::LeftArrow,
        "right" => Key::RightArrow,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" | "page_up" => Key::PageUp,
        "pagedown" | "page_down" => Key::PageDown,
        "f1" => Key::F1, "f2" => Key::F2, "f3" => Key::F3, "f4" => Key::F4,
        "f5" => Key::F5, "f6" => Key::F6, "f7" => Key::F7, "f8" => Key::F8,
        "f9" => Key::F9, "f10" => Key::F10, "f11" => Key::F11, "f12" => Key::F12,
        single if single.chars().count() == 1 => {
            return single.chars().next().map(Key::Unicode);
        }
        _ => return None,
    };
    Some(key)
}

#[tauri::command]
pub async fn cu_mouse_click(app: tauri::AppHandle, args: MouseClickArgs) -> Result<(), String> {
    let button = parse_button(args.button.as_deref().unwrap_or("left"));
    let clicks = args.clicks.unwrap_or(1).max(1).min(2);
    run_on_main_thread_blocking(app, move || {
        let mut enigo = make_enigo()?;
        enigo
            .move_mouse(args.x, args.y, Coordinate::Abs)
            .map_err(|e| format!("移动鼠标失败: {}", e))?;
        for _ in 0..clicks {
            enigo
                .button(button, Direction::Click)
                .map_err(|e| format!("点击失败: {}", e))?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn cu_mouse_move(app: tauri::AppHandle, args: MouseMoveArgs) -> Result<(), String> {
    run_on_main_thread_blocking(app, move || {
        let mut enigo = make_enigo()?;
        enigo
            .move_mouse(args.x, args.y, Coordinate::Abs)
            .map_err(|e| format!("移动鼠标失败: {}", e))?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn cu_mouse_drag(app: tauri::AppHandle, args: MouseDragArgs) -> Result<(), String> {
    let steps = args.steps.unwrap_or(12).max(2).min(60);
    run_on_main_thread_blocking(app, move || {
        let mut enigo = make_enigo()?;
        enigo
            .move_mouse(args.from_x, args.from_y, Coordinate::Abs)
            .map_err(|e| format!("移到起点失败: {}", e))?;
        enigo
            .button(Button::Left, Direction::Press)
            .map_err(|e| format!("按下鼠标失败: {}", e))?;
        let dx = (args.to_x - args.from_x) as f32 / steps as f32;
        let dy = (args.to_y - args.from_y) as f32 / steps as f32;
        for i in 1..=steps as i32 {
            let nx = args.from_x + (dx * i as f32) as i32;
            let ny = args.from_y + (dy * i as f32) as i32;
            let _ = enigo.move_mouse(nx, ny, Coordinate::Abs);
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        enigo
            .button(Button::Left, Direction::Release)
            .map_err(|e| format!("松开鼠标失败: {}", e))?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn cu_mouse_scroll(app: tauri::AppHandle, args: MouseScrollArgs) -> Result<(), String> {
    run_on_main_thread_blocking(app, move || {
        let mut enigo = make_enigo()?;
        enigo
            .move_mouse(args.x, args.y, Coordinate::Abs)
            .map_err(|e| format!("移动鼠标失败: {}", e))?;
        if args.dy != 0 {
            enigo
                .scroll(args.dy, Axis::Vertical)
                .map_err(|e| format!("纵向滚动失败: {}", e))?;
        }
        if let Some(dx) = args.dx {
            if dx != 0 {
                enigo
                    .scroll(dx, Axis::Horizontal)
                    .map_err(|e| format!("横向滚动失败: {}", e))?;
            }
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn cu_keyboard_type(app: tauri::AppHandle, args: KeyboardTypeArgs) -> Result<(), String> {
    run_on_main_thread_blocking(app, move || {
        let mut enigo = make_enigo()?;
        enigo
            .text(&args.text)
            .map_err(|e| format!("输入文本失败: {}", e))?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn cu_keyboard_press(app: tauri::AppHandle, args: KeyboardPressArgs) -> Result<(), String> {
    if args.keys.is_empty() {
        return Err("keys 数组不能为空".into());
    }
    let parsed: Vec<Key> = args
        .keys
        .iter()
        .map(|k| parse_key(k).ok_or_else(|| format!("无法识别的键: {}", k)))
        .collect::<Result<_, _>>()?;
    run_on_main_thread_blocking(app, move || {
        let mut enigo = make_enigo()?;
        // 修饰键先按下（除最后一个键之外的全部按下，最后一个 click，再依次释放）
        for k in &parsed[..parsed.len() - 1] {
            enigo
                .key(*k, Direction::Press)
                .map_err(|e| format!("按下修饰键失败: {}", e))?;
        }
        let last = *parsed.last().unwrap();
        enigo
            .key(last, Direction::Click)
            .map_err(|e| format!("按主键失败: {}", e))?;
        for k in parsed[..parsed.len() - 1].iter().rev() {
            enigo
                .key(*k, Direction::Release)
                .map_err(|e| format!("松开修饰键失败: {}", e))?;
        }
        Ok(())
    })
    .await
}

// ============================================================
// Hatch atlas 拼合：v0.2.0 桌宠 Hatch skill 用
//
// 输入：单张 character PNG（base64 data URL 或 raw bytes）
// 输出：1536×1872 atlas PNG（base64），按 9 行 Codex 标准布局，
//       每帧用简单 translate 模拟动画
// ============================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeAtlasArgs {
    /// 角色单图：data:image/png;base64,... 或纯 base64
    pub character_data_url: String,
    /// pet id (落盘到 .duck/pets/<id>/)；若空则只返回 atlas，不落盘
    #[serde(default)]
    pub pet_id: Option<String>,
    /// pet.json manifest 字段
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeAtlasResult {
    pub width: u32,
    pub height: u32,
    pub atlas_data_url: String,
    /// 落盘成功时返回写入的目录路径
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_path: Option<String>,
}

/// 9 个动画行的帧数（与 src-pet/anim-rows.ts 完全一致）
const ANIM_ROW_FRAMES: [(u32, u32); 9] = [
    (0, 6), (1, 8), (2, 8), (3, 4), (4, 5),
    (5, 8), (6, 6), (7, 6), (8, 6),
];

/// 每个状态的简易帧偏移：(x_offset, y_offset, mirror)
fn frame_transform(row: u32, frame: u32) -> (i32, i32, bool) {
    match row {
        // idle: 上下浮动 ±2
        0 => {
            let arr = [0, -1, -2, -1, 0, 1];
            (0, arr[frame as usize % 6], false)
        }
        // running-right
        1 => {
            let xs = [-14, -10, -6, 0, 6, 10, 14, 0];
            let ys = [0, -1, 0, -1, 0, -1, 0, 0];
            (xs[frame as usize % 8], ys[frame as usize % 8], false)
        }
        // running-left（mirror）
        2 => {
            let xs = [14, 10, 6, 0, -6, -10, -14, 0];
            let ys = [0, -1, 0, -1, 0, -1, 0, 0];
            (xs[frame as usize % 8], ys[frame as usize % 8], true)
        }
        // waving（轻微 yOff）
        3 => {
            let ys = [0, -1, -1, 0];
            (0, ys[frame as usize % 4], false)
        }
        // jumping（抛物线）
        4 => {
            let ys = [0, -10, -18, -10, 0];
            (0, ys[frame as usize % 5], false)
        }
        // failed（抖动）
        5 => {
            let xs = [-4, 4, -4, 4, -3, 3, -2, 0];
            (xs[frame as usize % 8], 0, false)
        }
        // waiting（缓慢呼吸）
        6 => {
            let ys = [0, -1, -2, -1, 0, 0];
            (0, ys[frame as usize % 6], false)
        }
        // running（活跃 bounce）
        7 => {
            let ys = [0, -3, -5, -3, 0, 0];
            (0, ys[frame as usize % 6], false)
        }
        // review（微倾）
        8 => {
            let xs = [0, 1, 2, 1, 0, 0];
            (xs[frame as usize % 6], 0, false)
        }
        _ => (0, 0, false),
    }
}

fn decode_data_url(s: &str) -> Result<Vec<u8>, String> {
    let comma = s.find(',').unwrap_or(0);
    let pure = if comma > 0 && s.starts_with("data:") {
        &s[comma + 1..]
    } else {
        s
    };
    B64.decode(pure)
        .map_err(|e| format!("base64 解码失败: {}", e))
}

#[tauri::command]
pub async fn cu_compose_pet_atlas(
    app: tauri::AppHandle,
    args: ComposeAtlasArgs,
) -> Result<ComposeAtlasResult, String> {
    use image::{imageops, ImageBuffer, Rgba, RgbaImage};

    let bytes = decode_data_url(&args.character_data_url)?;
    let character = image::load_from_memory(&bytes)
        .map_err(|e| format!("character 图解码失败: {}", e))?
        .to_rgba8();

    // 缩到适配 192×208 cell（保留 ~16px margin）
    let max_w: u32 = 160;
    let max_h: u32 = 176;
    let (cw, ch) = character.dimensions();
    let ratio = (max_w as f32 / cw as f32).min(max_h as f32 / ch as f32).min(1.0);
    let scaled_w = ((cw as f32) * ratio).max(1.0) as u32;
    let scaled_h = ((ch as f32) * ratio).max(1.0) as u32;
    let scaled = imageops::resize(&character, scaled_w, scaled_h, imageops::FilterType::Lanczos3);

    // 镜像版本（左跑用）
    let mirrored = imageops::flip_horizontal(&scaled);

    // 创建透明 atlas
    let mut atlas: RgbaImage = ImageBuffer::from_pixel(1536, 1872, Rgba([0, 0, 0, 0]));

    let cell_w: i32 = 192;
    let cell_h: i32 = 208;
    let center_x = (cell_w - scaled_w as i32) / 2;
    let center_y = (cell_h - scaled_h as i32) / 2;

    for (row, frames) in ANIM_ROW_FRAMES.iter() {
        for f in 0..*frames {
            let (xo, yo, mirror) = frame_transform(*row, f);
            let cell_origin_x = (f as i32) * cell_w;
            let cell_origin_y = (*row as i32) * cell_h;
            let paste_x = cell_origin_x + center_x + xo;
            let paste_y = cell_origin_y + center_y + yo;
            let src = if mirror { &mirrored } else { &scaled };
            // overlay：alpha 合成
            for (sx, sy, p) in src.enumerate_pixels() {
                let dx = paste_x + sx as i32;
                let dy = paste_y + sy as i32;
                if dx < 0 || dy < 0 || dx >= 1536 || dy >= 1872 {
                    continue;
                }
                if p[3] == 0 {
                    continue;
                }
                atlas.put_pixel(dx as u32, dy as u32, *p);
            }
        }
    }

    // 编码 PNG
    let mut buf = Vec::new();
    PngEncoder::new(&mut buf)
        .write_image(atlas.as_raw(), 1536, 1872, ColorType::Rgba8.into())
        .map_err(|e| format!("PNG encode 失败: {}", e))?;
    let atlas_data_url = format!("data:image/png;base64,{}", B64.encode(&buf));

    // 可选：落盘
    let mut installed_path: Option<String> = None;
    if let Some(pet_id) = args.pet_id.as_ref() {
        // 简单 id 校验：不允许路径穿越
        if pet_id.contains('/') || pet_id.contains('\\') || pet_id.contains("..") {
            return Err(format!("非法 pet_id: {}", pet_id));
        }
        let resolver = app.path();
        let appdata = resolver
            .app_data_dir()
            .map_err(|e| format!("拿 appdata 路径失败: {}", e))?;
        let pets_dir = appdata.join("duck").join("pets").join(pet_id);
        std::fs::create_dir_all(&pets_dir)
            .map_err(|e| format!("创建目录失败: {}", e))?;
        std::fs::write(pets_dir.join("spritesheet.png"), &buf)
            .map_err(|e| format!("写 atlas 失败: {}", e))?;
        let manifest = serde_json::json!({
            "id": pet_id,
            "displayName": args.display_name.clone().unwrap_or_else(|| pet_id.clone()),
            "description": args.description.clone().unwrap_or_default(),
            "spritesheetPath": "spritesheet.png",
            "duck:hatchedFrom": "user-image",
            "duck:author": "Duck Hatch",
            "duck:license": "CC-BY-NC-4.0",
        });
        std::fs::write(
            pets_dir.join("pet.json"),
            serde_json::to_vec_pretty(&manifest)
                .map_err(|e| format!("序列化 manifest 失败: {}", e))?,
        )
        .map_err(|e| format!("写 manifest 失败: {}", e))?;
        installed_path = Some(pets_dir.to_string_lossy().to_string());
    }

    Ok(ComposeAtlasResult {
        width: 1536,
        height: 1872,
        atlas_data_url,
        installed_path,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusWindowArgs {
    /// 优先用：xcap 给的 window id（list_windows 返回的 id 字段）
    #[serde(default)]
    pub window_id: Option<u32>,
    /// 兜底用：应用名（如 "DingTalk" / "微信" / "Calculator"）。
    /// macOS 上首选这条 —— AppleScript activate 比点击中心激活靠谱得多。
    #[serde(default)]
    pub app_name: Option<String>,
}

#[tauri::command]
pub async fn cu_focus_window(app: tauri::AppHandle, args: FocusWindowArgs) -> Result<(), String> {
    // v0.2.2 P1：优先用 AppleScript `tell application "X" to activate`，
    // 不再用"点击窗口中心"（之前会误触侧边栏 / 设置区域 → 后续 keyboard_type 打错位置）。
    //
    // 决策：
    //   - 给了 app_name → 直接 osascript activate（推荐）
    //   - 只给 window_id → xcap 查 app_name 后再 osascript activate
    //   - 都没给 → 报错
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let app_name = resolve_app_name(&args)?;
        return activate_app_via_osascript(&app_name).await;
    }

    // 非 macOS：保留老的"点击中心"兜底（Windows / Linux 没简单 AppleScript 等价物）。
    // enigo 调用包到 main thread（macOS 那条路径已经不走 enigo 了，但 Linux/Windows
    // 写控同样要在 main thread 跑保险）。
    #[cfg(not(target_os = "macos"))]
    {
        let window_id = args
            .window_id
            .ok_or_else(|| "windowId is required on this platform".to_string())?;
        let windows = Window::all().map_err(|e| format!("枚举窗口失败: {}", e))?;
        let target = windows
            .into_iter()
            .find(|w| w.id().unwrap_or(0) == window_id)
            .ok_or_else(|| format!("找不到 window_id={}", window_id))?;
        let cx = target.x().unwrap_or(0) + (target.width().unwrap_or(0) as i32) / 2;
        let cy = target.y().unwrap_or(0) + (target.height().unwrap_or(0) as i32) / 2;
        run_on_main_thread_blocking(app, move || {
            let mut enigo = make_enigo()?;
            enigo
                .move_mouse(cx, cy, Coordinate::Abs)
                .map_err(|e| format!("移动鼠标失败: {}", e))?;
            enigo
                .button(Button::Left, Direction::Click)
                .map_err(|e| format!("点击激活失败: {}", e))?;
            Ok(())
        })
        .await
    }
}

#[cfg(target_os = "macos")]
fn resolve_app_name(args: &FocusWindowArgs) -> Result<String, String> {
    if let Some(name) = args.app_name.as_ref().filter(|s| !s.trim().is_empty()) {
        return Ok(name.clone());
    }
    let window_id = args
        .window_id
        .ok_or_else(|| "需要 appName 或 windowId 其中之一".to_string())?;
    let windows = Window::all().map_err(|e| format!("枚举窗口失败: {}", e))?;
    let target = windows
        .into_iter()
        .find(|w| w.id().unwrap_or(0) == window_id)
        .ok_or_else(|| format!("找不到 window_id={}", window_id))?;
    let app = target.app_name().unwrap_or_default();
    if app.is_empty() {
        return Err(format!("xcap 没拿到 window_id={} 的 app_name", window_id));
    }
    Ok(app)
}

#[cfg(target_os = "macos")]
async fn activate_app_via_osascript(app_name: &str) -> Result<(), String> {
    // AppleScript 字符串里的 " 要转义；其余字符照原样塞进去
    let escaped = app_name.replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!(r#"tell application "{}" to activate"#, escaped);
    let output = tokio::process::Command::new("osascript")
        .args(["-e", &script])
        .output()
        .await
        .map_err(|e| format!("osascript 启动失败: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "AppleScript activate「{}」失败：{}",
            app_name,
            stderr.trim()
        ));
    }
    Ok(())
}
