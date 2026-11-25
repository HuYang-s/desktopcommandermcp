#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod manager;

use tauri::{image::Image, menu::{Menu, MenuItem, PredefinedMenuItem}, tray::TrayIconBuilder, AppHandle, Manager, RunEvent, WindowEvent};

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

fn reveal_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "windows")]
        let _ = window.set_skip_taskbar(false);
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

// Keep the window and supervisor alive, but remove ordinary app presence.
fn hide_main(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else { return false; };
    if window.hide().is_err() { return false; }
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
        .setup(|app| {
            // Never return Err through Tauri's Ready callback: it panics.
            if let Err(error) = manager::verify_startup_lock(app.handle()) {
                eprintln!("Startup failed: {error}");
                app.handle().exit(1);
                return Ok(());
            }
            if let Err(error) = setup_tray(app.handle()) {
                eprintln!("Tray initialization failed: {error}");
                app.handle().exit(1);
                return Ok(());
            }
            manager::launch_supervisor(app.handle().clone());
            #[cfg(target_os = "windows")]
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
                    if window.app_handle().tray_by_id(TRAY_ID).is_some() {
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
