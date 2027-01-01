use tauri::WebviewWindow;

/// Replaces the Win32 window class background brush with pure BLACK_BRUSH so sub-pixel
/// DPI rounding behind transparent WebView2 / embedded libmpv can never bleed white at edges.
#[cfg(target_os = "windows")]
pub fn set_window_black_brush(hwnd_raw: i64) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{GetStockObject, BLACK_BRUSH};
    use windows::Win32::UI::WindowsAndMessaging::{SetClassLongPtrW, GCLP_HBRBACKGROUND};

    let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
    unsafe {
        let brush = GetStockObject(BLACK_BRUSH);
        if !brush.is_invalid() {
            SetClassLongPtrW(hwnd, GCLP_HBRBACKGROUND, brush.0 as isize);
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_window_black_brush(_hwnd_raw: i64) {}

#[cfg(target_os = "windows")]
pub fn apply_dark_crimson_titlebar(window: &WebviewWindow, caption_bgr: u32, border_bgr: u32) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWINDOWATTRIBUTE};

    if let Ok(handle) = window.window_handle() {
        if let RawWindowHandle::Win32(win32) = handle.as_raw() {
            let hwnd_raw = win32.hwnd.get() as i64;
            set_window_black_brush(hwnd_raw);
            let hwnd = HWND(win32.hwnd.get() as *mut std::ffi::c_void);
            unsafe {
                let dark: i32 = 1;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWINDOWATTRIBUTE(20),
                    &dark as *const _ as *const _,
                    std::mem::size_of::<i32>() as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWINDOWATTRIBUTE(35),
                    &caption_bgr as *const _ as *const _,
                    std::mem::size_of::<u32>() as u32,
                );
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWINDOWATTRIBUTE(34),
                    &border_bgr as *const _ as *const _,
                    std::mem::size_of::<u32>() as u32,
                );
                let text_color: u32 = 0x00F6F4F3;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWINDOWATTRIBUTE(36),
                    &text_color as *const _ as *const _,
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_dark_crimson_titlebar(_window: &WebviewWindow, _caption_bgr: u32, _border_bgr: u32) {}

#[cfg(target_os = "windows")]
pub fn get_hwnd_i64(window: &WebviewWindow) -> Option<i64> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    let handle = window.window_handle().ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(win32) => Some(win32.hwnd.get() as i64),
        _ => None,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn get_hwnd_i64(_window: &WebviewWindow) -> Option<i64> {
    None
}

/// Ensures any mpv child HWND inside the Tauri main window sits at HWND_BOTTOM
/// (behind WebView2's transparent surface) and covers the full client rect with zero 1px gaps.
#[cfg(target_os = "windows")]
pub fn sync_mpv_child_behind_webview(parent_hwnd: i64) {
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumChildWindows, GetClassNameW, GetClientRect, SetWindowPos, HWND_BOTTOM,
        SWP_NOACTIVATE, SWP_SHOWWINDOW,
    };

    unsafe extern "system" fn enum_proc(child: HWND, lparam: LPARAM) -> BOOL {
        let mut buf = [0u16; 128];
        let len = GetClassNameW(child, &mut buf);
        if len > 0 {
            let cls = String::from_utf16_lossy(&buf[..len as usize]);
            if cls.eq_ignore_ascii_case("mpv") || cls.contains("mpv") {
                let parent = HWND(lparam.0 as *mut std::ffi::c_void);
                let mut rc = RECT::default();
                let _ = GetClientRect(parent, &mut rc);
                let w = (rc.right - rc.left).max(1);
                let h = (rc.bottom - rc.top).max(1);
                let _ = EnableWindow(child, false);
                let _ = SetWindowPos(
                    child,
                    HWND_BOTTOM,
                    0,
                    0,
                    w,
                    h,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
        }
        BOOL(1)
    }

    set_window_black_brush(parent_hwnd);
    unsafe {
        let parent = HWND(parent_hwnd as *mut std::ffi::c_void);
        let _ = EnumChildWindows(parent, Some(enum_proc), LPARAM(parent_hwnd as isize));
    }
}

#[cfg(not(target_os = "windows"))]
pub fn sync_mpv_child_behind_webview(_parent_hwnd: i64) {}

/// Saved Win32 window chrome & placement before entering atomic borderless fullscreen.
#[cfg(target_os = "windows")]
#[derive(Clone, Copy)]
pub struct SavedWin32Placement {
    pub style: i32,
    pub ex_style: i32,
    pub placement: windows::Win32::UI::WindowsAndMessaging::WINDOWPLACEMENT,
}

#[cfg(not(target_os = "windows"))]
#[derive(Clone, Copy)]
pub struct SavedWin32Placement;

/// Atomic, synchronous Raymond-Chen Win32 borderless fullscreen with Windows 11 DWM chrome stripped:
/// - Disables DWM non-client rendering (`DWMWA_NCRENDERING_POLICY = DISABLED`)
/// - Removes 1px Windows 11 border (`DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE`)
/// - Disables corner rounding (`DWMWA_WINDOW_CORNER_PREFERENCE = DONOTROUND`)
/// - Resets DWM extended frame margins to 0 (eliminates the 1px light top hairline at y=0!)
/// - Promotes window to pure borderless `WS_POPUP` across `mi.rcMonitor` for zero-edge DirectFlip presentation.
#[cfg(target_os = "windows")]
pub fn apply_win32_fullscreen(
    hwnd_raw: i64,
    enable: bool,
    saved_slot: &mut Option<SavedWin32Placement>,
) -> bool {
    use std::mem::size_of;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Dwm::{
        DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWINDOWATTRIBUTE,
    };
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::Controls::MARGINS;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, GetWindowPlacement, SetWindowLongW, SetWindowPlacement, SetWindowPos,
        GWL_EXSTYLE, GWL_STYLE, HWND_TOP, SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOOWNERZORDER,
        SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, WINDOWPLACEMENT, WS_BORDER, WS_CAPTION,
        WS_DLGFRAME, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME, WS_EX_STATICEDGE, WS_EX_WINDOWEDGE,
        WS_MAXIMIZE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
    set_window_black_brush(hwnd_raw);
    unsafe {
        if enable {
            if saved_slot.is_none() {
                let style = GetWindowLongW(hwnd, GWL_STYLE);
                let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
                let mut wp = WINDOWPLACEMENT {
                    length: size_of::<WINDOWPLACEMENT>() as u32,
                    ..Default::default()
                };
                let _ = GetWindowPlacement(hwnd, &mut wp);
                *saved_slot = Some(SavedWin32Placement {
                    style,
                    ex_style,
                    placement: wp,
                });
            }

            let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut mi = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !GetMonitorInfoW(hmon, &mut mi).as_bool() {
                return saved_slot.is_some();
            }
            let rc: RECT = mi.rcMonitor;
            let w = (rc.right - rc.left).max(640);
            let h = (rc.bottom - rc.top).max(480);

            let base_style = saved_slot.as_ref().map(|s| s.style).unwrap_or_else(|| GetWindowLongW(hwnd, GWL_STYLE));
            let base_ex = saved_slot.as_ref().map(|s| s.ex_style).unwrap_or_else(|| GetWindowLongW(hwnd, GWL_EXSTYLE));

            let strip_style = (WS_CAPTION.0
                | WS_THICKFRAME.0
                | WS_BORDER.0
                | WS_DLGFRAME.0
                | WS_MINIMIZEBOX.0
                | WS_MAXIMIZEBOX.0
                | WS_SYSMENU.0
                | WS_MAXIMIZE.0) as i32;
            let strip_ex = (WS_EX_DLGMODALFRAME.0
                | WS_EX_WINDOWEDGE.0
                | WS_EX_CLIENTEDGE.0
                | WS_EX_STATICEDGE.0) as i32;

            SetWindowLongW(hwnd, GWL_STYLE, (base_style & !strip_style) | (WS_POPUP.0 as i32));
            SetWindowLongW(hwnd, GWL_EXSTYLE, base_ex & !strip_ex);

            // Strip Windows 11 DWM border, rounded corners, and 1px top hairline completely
            let ncrp_disabled: i32 = 1; // DWMNCRP_DISABLED
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWINDOWATTRIBUTE(2),
                &ncrp_disabled as *const _ as *const _,
                size_of::<i32>() as u32,
            );
            let corner_none: i32 = 1; // DWMWCP_DONOTROUND
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWINDOWATTRIBUTE(33),
                &corner_none as *const _ as *const _,
                size_of::<i32>() as u32,
            );
            let border_none: u32 = 0xFFFFFFFE; // DWMWA_COLOR_NONE
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWINDOWATTRIBUTE(34),
                &border_none as *const _ as *const _,
                size_of::<u32>() as u32,
            );
            let zero_margins = MARGINS {
                cxLeftWidth: 0,
                cxRightWidth: 0,
                cyTopHeight: 0,
                cyBottomHeight: 0,
            };
            let _ = DwmExtendFrameIntoClientArea(hwnd, &zero_margins);

            let _ = SetWindowPos(
                hwnd,
                HWND_TOP,
                rc.left,
                rc.top,
                w,
                h,
                SWP_NOOWNERZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
            );
            sync_mpv_child_behind_webview(hwnd_raw);
            true
        } else {
            if let Some(saved) = saved_slot.take() {
                use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWMAXIMIZED};
                // Restore Windows 11 DWM non-client chrome & rounded corners cleanly
                let ncrp_default: i32 = 0; // DWMNCRP_USEWINDOWSTYLE
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWINDOWATTRIBUTE(2),
                    &ncrp_default as *const _ as *const _,
                    size_of::<i32>() as u32,
                );
                let corner_default: i32 = 0; // DWMWCP_DEFAULT
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWINDOWATTRIBUTE(33),
                    &corner_default as *const _ as *const _,
                    size_of::<i32>() as u32,
                );

                let restore_style = saved.style & !(WS_MAXIMIZE.0 as i32);
                SetWindowLongW(hwnd, GWL_STYLE, restore_style);
                SetWindowLongW(hwnd, GWL_EXSTYLE, saved.ex_style);
                let _ = SetWindowPlacement(hwnd, &saved.placement);
                if saved.placement.showCmd == SW_SHOWMAXIMIZED.0 as u32 {
                    let _ = ShowWindow(hwnd, SW_SHOWMAXIMIZED);
                }
                let _ = SetWindowPos(
                    hwnd,
                    HWND(std::ptr::null_mut()),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
                );
            }
            sync_mpv_child_behind_webview(hwnd_raw);
            false
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_win32_fullscreen(
    _hwnd_raw: i64,
    enable: bool,
    saved_slot: &mut Option<SavedWin32Placement>,
) -> bool {
    if enable {
        *saved_slot = Some(SavedWin32Placement);
        true
    } else {
        *saved_slot = None;
        false
    }
}

