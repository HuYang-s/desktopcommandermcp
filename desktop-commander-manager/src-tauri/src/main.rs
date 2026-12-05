#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod manager;

use tauri::{image::Image, menu::{Menu, MenuItem, PredefinedMenuItem}, tray::TrayIconBuilder, AppHandle, Emitter, Manager, RunEvent, WindowEvent};

const TRAY_ID: &str = "dc-manager-tray";
const SHOW_ID: &str = "dc-show-window";
const HIDE_ID: &str = "dc-hide-window";
const QUIT_ID: &str = "dc-quit-manager";

// Antialiased connection-link icon; monochrome template on macOS, teal on Windows.
fn status_icon() -> Image<'static> {
    let size = if cfg!(target_os = "macos") { 22u32 } else { 32u32 };
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    for y in 0..size {
        for x in 0..size {
            let (mut ink, mut bg) = (0u32, 0u32);
            for sy in 0..4 {
                for sx in 0..4 {
                    let px = (x as f32 + (sx as f32 + 0.5) / 4.0) * 22.0 / size as f32 - 11.0;
                    let py = (y as f32 + (sy as f32 + 0.5) / 4.0) * 22.0 / size as f32 - 11.0;
                    let u = (px - py) * std::f32::consts::FRAC_1_SQRT_2;
                    let v = (px + py) * std::f32::consts::FRAC_1_SQRT_2;
                    let ring = |cx: f32| {
                        let dx = ((u - cx).abs() - 2.3).max(0.0);
                        let d = (dx * dx + v * v).sqrt();
                        d >= 2.1 && d <= 3.65
                    };
                    if ring(-3.6) || ring(3.6) { ink += 1; }
                    if px * px + py * py <= 10.4 * 10.4 { bg += 1; }
                }
            }
            let i = ((y * size + x) * 4) as usize;
            if cfg!(target_os = "macos") {
                rgba[i + 3] = (ink * 255 / 16) as u8;
            } else if bg > 0 {
                let mix = ink.min(bg);
                rgba[i] = ((17 * (bg - mix) + 255 * mix) / bg) as u8;
                rgba[i + 1] = ((118 * (bg - mix) + 255 * mix) / bg) as u8;
                rgba[i + 2] = ((120 * (bg - mix) + 255 * mix) / bg) as u8;
                rgba[i + 3] = (bg * 255 / 16) as u8;
            }
        }
    }
    Image::new_owned(rgba, size, size)
}

// WebView2 can trim its own caches without killing the renderer or tunnel.
#[cfg(target_os = "windows")]
fn set_webview_memory_target(window: &tauri::WebviewWindow, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;
    let _ = window.with_webview(move |view| {
        let result = unsafe {
            view.controller().CoreWebView2().and_then(|core| {
                let core: ICoreWebView2_19 = core.cast()?;
                core.SetMemoryUsageTargetLevel(if low {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                } else {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                })
            })
        };
        if let Err(error) = result {
            // Older WebView2 runtimes do not implement this interface.
            eprintln!("WebView2 memory target unavailable: {error}");
        }
    });
}

// The native supervisor owns the tunnels; the WebView is only a client UI.
// Drop a safe idle Windows dashboard after the low-memory grace period.
#[derive(Default)]
struct WindowLifecycle {
    safe: std::sync::atomic::AtomicBool,
    generation: std::sync::atomic::AtomicU64,
}

fn cancel_hibernate(app: &AppHandle) {
    app.state::<WindowLifecycle>().generation.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
}

#[cfg(target_os = "windows")]
fn schedule_hibernate(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    let state = app.state::<WindowLifecycle>();
    let generation = state.generation.fetch_add(1, Ordering::AcqRel) + 1;
    if !state.safe.load(Ordering::Acquire) { return; }
    if !app.get_webview_window("main").is_some_and(|w| matches!(w.is_visible(), Ok(false))) { return; }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(15));
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let state = app.state::<WindowLifecycle>();
            if state.generation.load(Ordering::Acquire) != generation || !state.safe.load(Ordering::Acquire) { return; }
            if let Some(window) = app.get_webview_window("main") {
                if matches!(window.is_visible(), Ok(false)) {
                    state.safe.store(false, Ordering::Release);
                    if let Err(error) = window.destroy() { eprintln!("Idle WebView release failed: {error}"); }
                }
            }
        });
    });
}

#[tauri::command]
fn set_window_idle_for_hibernate(app: AppHandle, idle: bool) {
    let state = app.state::<WindowLifecycle>();
    let changed = state.safe.swap(idle, std::sync::atomic::Ordering::AcqRel) != idle;
    if !changed { return; }
    cancel_hibernate(&app);
    #[cfg(target_os = "windows")]
    if idle { schedule_hibernate(&app); }
}

fn reveal_main(app: &AppHandle) {
    cancel_hibernate(app);
    let window = app.get_webview_window("main").or_else(|| {
        #[cfg(target_os = "windows")]
        {
            let config = app.config().app.windows.iter().find(|w| w.label == "main")?;
            app.state::<WindowLifecycle>().safe.store(false, std::sync::atomic::Ordering::Release);
            match tauri::WebviewWindowBuilder::from_config(app, config).and_then(|builder| builder.build()) {
                Ok(window) => Some(window),
                Err(error) => { eprintln!("Restore manager window failed: {error}"); None }
            }
        }
        #[cfg(not(target_os = "windows"))]
        { None }
    });
    if let Some(window) = window {
        #[cfg(target_os = "windows")]
        let _ = window.set_skip_taskbar(false);
        #[cfg(target_os = "windows")]
        set_webview_memory_target(&window, false);
        let _ = window.show();
        let _ = window.emit("manager-window-visible", true);
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

// Keep the window and supervisor alive, but remove ordinary app presence.
fn hide_main(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else { return false; };
    if window.hide().is_err() { return false; }
    let _ = window.emit("manager-window-visible", false);
    #[cfg(target_os = "windows")]
    set_webview_memory_target(&window, true);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_visible(true);
        #[cfg(target_os = "macos")]
        let _ = tray.with_inner_tray_icon(|inner| {
            if let Some(item) = inner.ns_status_item() { item.setVisible(true); }
        });
    }
    write_tray_diagnostics(app);
    #[cfg(target_os = "windows")]
    let _ = window.set_skip_taskbar(true);
    #[cfg(target_os = "windows")]
    schedule_hibernate(app);
    true
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, SHOW_ID, "打开管理器", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, HIDE_ID, "隐藏到后台", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT_ID, "退出管理器并停止自管隧道", true, None::<&str>)?;
    let divider = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &hide, &divider, &quit])?;
    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(status_icon())
        .icon_as_template(cfg!(target_os = "macos"))
        .tooltip("Desktop Commander Manager · 后台运行")
        .menu(&menu)
        .show_menu_on_left_click(true);
    #[cfg(target_os = "macos")]
    let builder = builder.title("DC");
    let tray = builder.on_menu_event(|app, event| match event.id().as_ref() {
            SHOW_ID => reveal_main(app),
            HIDE_ID => { hide_main(app); }
            QUIT_ID => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            #[cfg(target_os = "windows")]
            if let tauri::tray::TrayIconEvent::DoubleClick { button: tauri::tray::MouseButton::Left, .. } = event {
                reveal_main(tray.app_handle());
            }
            #[cfg(not(target_os = "windows"))]
            let _ = (tray, event);
        })
        .build(app)?;
    tray.set_visible(true)?;
    #[cfg(target_os = "macos")]
    tray.with_inner_tray_icon(|inner| {
        if let Some(item) = inner.ns_status_item() { item.setVisible(true); }
    })?;
    // Hold an explicit app-owned handle, in addition to Tauri's resource table.
    app.manage(TrayLifetime { _tray: tray });
    Ok(())
}

struct TrayLifetime { _tray: tauri::tray::TrayIcon }

fn tray_diagnostics(app: &AppHandle) -> serde_json::Value {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return serde_json::json!({"registered":false}); };
    let rect = tray.rect().ok().flatten().map(|r| format!("{r:?}"));
    #[cfg(target_os = "macos")]
    let native_visible = tray.with_inner_tray_icon(|inner| inner.ns_status_item().is_some_and(|item| item.isVisible())).unwrap_or(false);
    #[cfg(not(target_os = "macos"))]
    let native_visible = rect.is_some();
    serde_json::json!({"registered":true,"nativeVisible":native_visible,"rect":rect})
}

fn write_tray_diagnostics(app: &AppHandle) {
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = std::fs::write(dir.join("tray-diagnostics.json"), tray_diagnostics(app).to_string());
    }
}

fn main() {
    let context = tauri::generate_context!();
    let state = match manager::acquire_startup_state(&context.config().identifier) {
        Ok(Some(state)) => state,
        Ok(None) => { eprintln!("Desktop Commander Manager is already running."); return; }
        Err(error) => { eprintln!("Startup lock failed: {error}"); std::process::exit(1); }
    };
    let builder = tauri::Builder::default()
        .manage(state)
        .manage(WindowLifecycle::default())
        .setup(|app| {
            // Never return Err through Tauri's Ready callback: it panics.
            if let Err(error) = manager::verify_startup_lock(app.handle()) {
                eprintln!("Startup failed: {error}");
                app.handle().exit(1);
                return Ok(());
            }
            if let Err(error) = setup_tray(app.handle()) {
                eprintln!("Tray initialization failed: {error}");
                #[cfg(not(target_os = "linux"))]
                { app.handle().exit(1); return Ok(()); }
            }
            manager::launch_supervisor(app.handle().clone());
            {
                let args = std::env::args().collect::<Vec<_>>();
                if let Some(id) = args.windows(2).find(|w| w[0] == "--resume-profile").map(|w| w[1].clone()) {
                    let app = app.handle().clone();
                    std::thread::spawn(move || {
                        let result = manager::start_tunnel(app.clone(), app.state::<manager::ManagerState>(), id);
                        if let Ok(dir) = app.path().app_config_dir() {
                            let status = match result { Ok(_) => "STARTED", Err(_) => "FAILED" };
                            let _ = std::fs::write(dir.join("resume-profile.status"), status);
                        }
                    });
                }
            }

            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1000));
                let app = handle.clone();
                let _ = handle.run_on_main_thread(move || write_tray_diagnostics(&app));
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if !cfg!(target_os = "linux") && window.app_handle().tray_by_id(TRAY_ID).is_some() {
                        api.prevent_close();
                        // Defer hide until the native close callback returns.
                        let app = window.app_handle().clone();
                        std::thread::spawn(move || {
                            let handle = app.clone();
                            let _ = app.run_on_main_thread(move || { hide_main(&handle); });
                        });
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_window_idle_for_hibernate,
            manager::get_bootstrap,
            manager::save_profile,
            manager::delete_profile,
            manager::save_settings,
            manager::discover_tunnels,
            manager::diagnose_tunnel,
            manager::get_credential_status,
            manager::save_credential,
            manager::delete_credential,
            manager::start_tunnel,
            manager::stop_tunnel,
            manager::list_managed_tunnels,
            manager::get_logs,
            manager::clear_logs
        ])
        ;
    let app = match builder.build(context) {
        Ok(app) => app,
        Err(error) => { eprintln!("Manager build failed: {error}"); std::process::exit(1); }
    };
    app.run(|app, event| match event {
            #[cfg(debug_assertions)]
            RunEvent::Ready if std::env::args().any(|a| a == "--tray-self-test") => tray_self_test(app.clone()),
            #[cfg(debug_assertions)]
            RunEvent::Ready if std::env::args().any(|a| a == "--memory-self-test") => memory_self_test(app.clone()),
            #[cfg(target_os = "windows")]
            RunEvent::ExitRequested { code: None, api, .. } if app.tray_by_id(TRAY_ID).is_some() => api.prevent_exit(),
            RunEvent::Exit => manager::shutdown_owned(app),
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => reveal_main(app),
            _ => {}
        });
}

// Debug-only integration test drives the actual native close callback and
// tray reveal handler, without starting any tunnel or reading credentials.
#[cfg(debug_assertions)]
fn tray_self_test(app: AppHandle) {
    std::thread::spawn(move || {
        use std::time::Duration;
        fn main_call<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> T + Send + 'static) -> Option<T> {
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            let handle = app.clone();
            app.run_on_main_thread(move || { let _ = tx.send(f(&handle)); }).ok()?;
            rx.recv_timeout(Duration::from_secs(5)).ok()
        }
        std::thread::sleep(Duration::from_millis(900));
        let mut rounds = 0;
        let mut reason = "passed";
        for _ in 0..10 {
            if main_call(&app, |a| a.get_webview_window("main").is_some_and(|w| w.close().is_ok())) != Some(true) {
                reason = "close dispatch failed"; break;
            }
            std::thread::sleep(Duration::from_millis(180));
            if main_call(&app, |a| tray_diagnostics(a)["nativeVisible"] == true && a.get_webview_window("main").is_some_and(|w| matches!(w.is_visible(), Ok(false)))) != Some(true) {
                reason = "window not hidden or tray missing"; break;
            }
            if main_call(&app, |a| { reveal_main(a); true }) != Some(true) { reason = "reveal dispatch failed"; break; }
            std::thread::sleep(Duration::from_millis(180));
            if main_call(&app, |a| a.get_webview_window("main").is_some_and(|w| matches!(w.is_visible(), Ok(true)))) != Some(true) {
                reason = "window not visible after reveal"; break;
            }
            rounds += 1;
        }
        let report = serde_json::json!({"status":if rounds==10 {"PASS"} else {"FAIL"},"rounds":rounds,"reason":reason,"pid":std::process::id()});
        if let Ok(dir) = app.path().app_config_dir() { let _ = std::fs::write(dir.join("tray-self-test.json"), report.to_string()); }
        app.exit(if rounds==10 {0} else {1});
    });
}

#[cfg(test)]
mod tray_tests {
    #[test]
    fn icon_has_visible_ink_and_transparent_corners() {
        let icon = super::status_icon();
        let rgba = icon.rgba();
        assert_eq!(rgba.len(), (icon.width() * icon.height() * 4) as usize);
        assert_eq!(rgba[3], 0);
        assert!(rgba.chunks_exact(4).any(|p| p[3] == 255));
        assert!(rgba.chunks_exact(4).any(|p| p[3] > 0 && p[3] < 255));
    }
}

// Real native window lifecycle test in an isolated candidate installation.
#[cfg(debug_assertions)]
fn memory_self_test(app: AppHandle) {
    std::thread::spawn(move || {
        use std::time::Duration;
        fn main_call<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> T + Send + 'static) -> Option<T> {
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            let handle = app.clone();
            app.run_on_main_thread(move || { let _ = tx.send(f(&handle)); }).ok()?;
            rx.recv_timeout(Duration::from_secs(5)).ok()
        }
        #[cfg(target_os = "windows")]
        fn memory_target(app: &AppHandle) -> Option<i32> {
            use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL};
            use windows_core::Interface;
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            let window = app.get_webview_window("main")?;
            window.with_webview(move |view| {
                let value = unsafe {
                    view.controller().CoreWebView2().and_then(|core| {
                        let core: ICoreWebView2_19 = core.cast()?;
                        let mut level = COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL(0);
                        core.MemoryUsageTargetLevel(&mut level)?;
                        Ok(level.0)
                    })
                };
                let _ = tx.send(value.ok());
            }).ok()?;
            rx.recv_timeout(Duration::from_secs(5)).ok().flatten()
        }
        #[cfg(not(target_os = "windows"))]
        fn memory_target(_app: &AppHandle) -> Option<i32> { None }
        let dir = match app.path().app_config_dir() {
            Ok(dir) => dir,
            Err(_) => { app.exit(1); return; }
        };
        let phase = |name: &str| { let _ = std::fs::write(dir.join("memory-test-phase.txt"), name); };
        let mut checks = Vec::new();
        std::thread::sleep(Duration::from_secs(2));
        phase("visible");
        std::thread::sleep(Duration::from_secs(5));
        let visible = main_call(&app, |a| a.get_webview_window("main").is_some_and(|w| matches!(w.is_visible(), Ok(true)))) == Some(true);
        let normal = memory_target(&app);
        checks.push(serde_json::json!({"phase":"visible","window":visible,"memoryTarget":normal}));
        let mut passed = visible && (!cfg!(target_os = "windows") || normal == Some(0));
        let hidden = main_call(&app, |a| hide_main(a)) == Some(true);
        phase("hidden");
        std::thread::sleep(Duration::from_secs(10));
        let invisible = main_call(&app, |a| a.get_webview_window("main").is_some_and(|w| matches!(w.is_visible(), Ok(false)))) == Some(true);
        let low = memory_target(&app);
        checks.push(serde_json::json!({"phase":"hidden","windowHidden":invisible,"memoryTarget":low}));
        passed &= hidden && invisible && (!cfg!(target_os = "windows") || low == Some(1));
        #[cfg(target_os = "windows")]
        {
            // Allow startup discovery to finish and the real frontend to report
            // safe dashboard state. The existing hidden window must disappear.
            let deadline = std::time::Instant::now() + Duration::from_secs(45);
            while std::time::Instant::now() < deadline && app.get_webview_window("main").is_some() {
                std::thread::sleep(Duration::from_millis(250));
            }
            let released = app.get_webview_window("main").is_none();
            checks.push(serde_json::json!({"phase":"hibernated","webviewReleased":released}));
            passed &= released;
            phase("hibernated");
            std::thread::sleep(Duration::from_secs(8));
        }
        let _ = main_call(&app, |a| reveal_main(a));
        phase("restored");
        std::thread::sleep(Duration::from_secs(3));
        let restored = main_call(&app, |a| a.get_webview_window("main").is_some_and(|w| matches!(w.is_visible(), Ok(true)))) == Some(true);
        let normal = memory_target(&app);
        checks.push(serde_json::json!({"phase":"restored","window":restored,"memoryTarget":normal}));
        passed &= restored && (!cfg!(target_os = "windows") || normal == Some(0));
        let report = serde_json::json!({"status":if passed {"PASS"} else {"FAIL"},"checks":checks,"pid":std::process::id()});
        let _ = std::fs::write(dir.join("memory-self-test.json"), report.to_string());
        phase("finished");
        app.exit(if passed {0} else {1});
    });
}
