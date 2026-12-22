//! Match HexiGrid's Windows focus guard, including UI Automation runtime IDs.
//! No field contents, element names, or window titles leave this process.
use super::{Focus, Point};
use windows::Win32::{
    Foundation::POINT,
    System::{Com::*, Ole::*},
    UI::{Accessibility::*, HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

pub struct Guard(Option<IUIAutomation>);

impl Guard {
    pub fn new() -> Self {
        unsafe {
            let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
                return Self(None);
            }
            Self(CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok())
        }
    }

    pub fn cursor(&self) -> Option<Point> {
        unsafe {
            let mut point = POINT::default();
            GetPhysicalCursorPos(&mut point).ok()?;
            Some((point.x, point.y))
        }
    }

    pub fn tick(&self, _: u32) -> Option<u32> {
        let mut last = LASTINPUTINFO {
            cbSize: size_of::<LASTINPUTINFO>() as u32,
            ..Default::default()
        };
        unsafe { GetLastInputInfo(&mut last) }
            .as_bool()
            .then_some(last.dwTime)
    }

    pub fn window(&self) -> Option<String> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_invalid() {
                return None;
            }
            let mut pid = 0;
            let tid = GetWindowThreadProcessId(hwnd, Some(&mut pid));
            let mut gui = GUITHREADINFO {
                cbSize: size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            if tid == 0 || GetGUIThreadInfo(tid, &mut gui).is_err() || gui.hwndActive != hwnd {
                return None;
            }
            Some(format!(
                "{pid}:{tid}:{}:{}",
                hwnd.0 as isize, gui.hwndFocus.0 as isize
            ))
        }
    }

    pub fn focus(&self) -> Focus {
        // Request the properties together on each sample. Never reuse a
        // focused element or its password state between observations.
        let keyboard = self.0.as_ref().and_then(|uia| unsafe {
            let request = uia.CreateCacheRequest().ok()?;
            request.SetTreeScope(TreeScope_Element).ok()?;
            request.SetTreeFilter(&uia.RawViewCondition().ok()?).ok()?;
            request.AddProperty(UIA_IsEnabledPropertyId).ok()?;
            request.AddProperty(UIA_IsPasswordPropertyId).ok()?;
            request.AddProperty(UIA_RuntimeIdPropertyId).ok()?;
            let field = uia.GetFocusedElementBuildCache(&request).ok()?;
            if field.CachedIsPassword().ok()?.as_bool() || !field.CachedIsEnabled().ok()?.as_bool()
            {
                return None;
            }
            Self::runtime_id(field)
        });
        Focus {
            window: self.window(),
            keyboard,
        }
    }

    pub fn edit_at(&self, (x, y): Point) -> Option<String> {
        unsafe {
            let field = self.0.as_ref()?.ElementFromPoint(POINT { x, y }).ok()?;
            if field.CurrentControlType().ok()? != UIA_EditControlTypeId
                || field.CurrentIsOffscreen().ok()?.as_bool()
                || field.CurrentIsPassword().ok()?.as_bool()
                || !field.CurrentIsEnabled().ok()?.as_bool()
            {
                return None;
            }
            Self::runtime_id(field)
        }
    }

    fn runtime_id(field: IUIAutomationElement) -> Option<String> {
        unsafe {
            let array = field.GetRuntimeId().ok()?;
            if array.is_null() {
                return None;
            }
            let result = (|| {
                if SafeArrayGetDim(array) != 1 || SafeArrayGetElemsize(array) != 4 {
                    return None;
                }
                let lo = SafeArrayGetLBound(array, 1).ok()?;
                let hi = SafeArrayGetUBound(array, 1).ok()?;
                if !(0..64).contains(&hi.checked_sub(lo)?) {
                    return None;
                }
                let mut parts = vec![];
                for i in lo..=hi {
                    let mut id = 0i32;
                    SafeArrayGetElement(array, &i, (&mut id as *mut i32).cast()).ok()?;
                    parts.push(id.to_string());
                }
                Some(parts.join(":"))
            })();
            let _ = SafeArrayDestroy(array);
            result
        }
    }
}

// Preserve the existing SendInput contract. One checked call for the entire
// UTF-16 string prevents a focus change between separately timed characters.
pub fn keyboard(text: Option<&str>, key: u16) -> Result<u32, &'static str> {
    let mut events = Vec::new();
    let unicode = text.is_some();
    let mut add = |unit: u16| {
        for edge in [KEYBD_EVENT_FLAGS(0), KEYEVENTF_KEYUP] {
            let ki = KEYBDINPUT {
                wVk: VIRTUAL_KEY(if unicode { 0 } else { unit }),
                wScan: if unicode { unit } else { 0 },
                dwFlags: if unicode {
                    edge | KEYEVENTF_UNICODE
                } else {
                    edge
                },
                ..Default::default()
            };
            events.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 { ki },
            });
        }
    };
    if let Some(s) = text {
        s.encode_utf16().for_each(&mut add);
    } else {
        add(key);
    }
    let n = unsafe { SendInput(&events, size_of::<INPUT>() as i32) };
    if n == 0 || n as usize != events.len() {
        return Err("unconfirmed");
    }
    Ok(n)
}

// Preserve the actual cursor shape and hotspot on the lossless desktop image.
pub fn draw_cursor(pixels: &mut image::RgbaImage, bounds: deskdive::desktop::Rect) {
    use windows::Win32::Graphics::Gdi::*;
    unsafe {
        let mut cursor = CURSORINFO {
            cbSize: size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        if GetCursorInfo(&mut cursor).is_err() || cursor.flags != CURSOR_SHOWING {
            return;
        }
        let mut icon = ICONINFO::default();
        if GetIconInfo(HICON(cursor.hCursor.0), &mut icon).is_err() {
            return;
        }
        let mut bitmap = BITMAP::default();
        let has_color = !icon.hbmColor.is_invalid();
        let bitmap_handle = if has_color {
            icon.hbmColor
        } else {
            icon.hbmMask
        };
        GetObjectW(
            bitmap_handle.into(),
            size_of::<BITMAP>() as i32,
            Some((&mut bitmap as *mut BITMAP).cast()),
        );
        for handle in [icon.hbmMask, icon.hbmColor] {
            if !handle.is_invalid() {
                let _ = DeleteObject(handle.into());
            }
        }
        let (w, h) = (
            bitmap.bmWidth,
            if has_color {
                bitmap.bmHeight
            } else {
                bitmap.bmHeight / 2
            },
        );
        if !(1..=512).contains(&w) || !(1..=512).contains(&h) {
            return;
        }
        let x = cursor.ptScreenPos.x - bounds.x - icon.xHotspot as i32;
        let y = cursor.ptScreenPos.y - bounds.y - icon.yHotspot as i32;
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return;
        }
        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        };
        let mut ptr = std::ptr::null_mut();
        if let Ok(dib) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut ptr, None, 0) {
            let old = SelectObject(dc, dib.into());
            if !ptr.is_null() && !old.is_invalid() {
                let patch = std::slice::from_raw_parts_mut(ptr.cast::<[u8; 4]>(), (w * h) as usize);
                let point = |i: usize| ((x + i as i32 % w) as u32, (y + i as i32 / w) as u32);
                for (i, bgra) in patch.iter_mut().enumerate() {
                    let (xx, yy) = point(i);
                    if let Some(p) = pixels.get_pixel_checked(xx, yy) {
                        *bgra = [p[2], p[1], p[0], 255];
                    }
                }
                if DrawIconEx(dc, 0, 0, HICON(cursor.hCursor.0), w, h, 0, None, DI_NORMAL).is_ok()
                    && GdiFlush().as_bool()
                {
                    for (i, p) in patch.iter().enumerate() {
                        let (xx, yy) = point(i);
                        if let Some(pixel) = pixels.get_pixel_mut_checked(xx, yy) {
                            pixel.0 = [p[2], p[1], p[0], 255];
                        }
                    }
                }
                SelectObject(dc, old);
            }
            let _ = DeleteObject(dib.into());
        }
        let _ = DeleteDC(dc);
    }
}
