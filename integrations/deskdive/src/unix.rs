use super::{Focus, Point};
use deskdive::desktop::MonitorInfo;
use std::ffi::{CStr, c_char};

unsafe extern "C" {
    fn hg_focus(window: *mut c_char, field: *mut c_char, at_point: bool);
    #[cfg(target_os = "linux")]
    fn hg_cursor(x: *mut i32, y: *mut i32) -> bool;
    #[cfg(target_os = "macos")]
    fn hg_display_cursor(id: u32, x: *mut f64, y: *mut f64) -> bool;
}
pub struct Guard {
    #[cfg(target_os = "macos")]
    monitors: std::cell::RefCell<Vec<MonitorInfo>>,
}
impl Guard {
    pub fn new() -> Self {
        Self {
            #[cfg(target_os = "macos")]
            monitors: Default::default(),
        }
    }
    pub fn remember(&self, _monitors: &[MonitorInfo]) {
        #[cfg(target_os = "macos")]
        self.monitors.replace(_monitors.to_vec());
    }
    pub fn tick(&self, epoch: u32) -> Option<u32> {
        Some(epoch)
    }
    pub fn cursor(&self) -> Option<Point> {
        #[cfg(target_os = "macos")]
        {
            for m in self.monitors.borrow().iter() {
                let (mut x, mut y) = (0., 0.);
                if unsafe { hg_display_cursor(m.id.parse().ok()?, &mut x, &mut y) } {
                    return Some((
                        m.bounds.x + (x * m.scale_factor).floor() as i32,
                        m.bounds.y + (y * m.scale_factor).floor() as i32,
                    ));
                }
            }
            None
        }
        #[cfg(target_os = "linux")]
        {
            let (mut x, mut y) = (0, 0);
            unsafe { hg_cursor(&mut x, &mut y) }.then_some((x, y))
        }
    }
    fn sample(&self, point: bool) -> Focus {
        let mut window = [0; 128];
        let mut field = [0; 256];
        unsafe {
            hg_focus(window.as_mut_ptr(), field.as_mut_ptr(), point);
        }
        let text = |s: &[c_char]| {
            let value = unsafe { CStr::from_ptr(s.as_ptr()) }.to_str().ok()?;
            (!value.is_empty()).then(|| value.to_owned())
        };
        Focus {
            window: text(&window),
            keyboard: text(&field),
        }
    }
    pub fn window(&self) -> Option<String> {
        self.focus().window
    }
    pub fn focus(&self) -> Focus {
        self.sample(false)
    }
    pub fn edit_at(&self, p: Point) -> Option<String> {
        if self.cursor() != Some(p) {
            return None;
        }
        self.sample(true).keyboard
    }
}
