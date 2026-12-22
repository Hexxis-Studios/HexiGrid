//! A private, bounded stdin/stdout adapter for the existing HexiGrid desktop
//! grants. DeskDive's model host, daemon, launcher and MCP server never start.
use deskdive::{control::ActionPacing, desktop::*};
use futures::StreamExt;
use image::{
    ImageEncoder,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use serde_json::{Value as Json, json};
use std::{
    io::{self, BufRead, Read, Write},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio_util::sync::CancellationToken;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::Guard;
#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix::Guard;
type Point = (i32, i32);
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default, PartialEq)]
struct Focus {
    window: Option<String>,
    keyboard: Option<String>,
}

struct Session {
    desktop: Arc<dyn DesktopBackend>,
    guard: Guard,
    epoch: Arc<AtomicU32>,
    watching: Arc<AtomicBool>,
    takeover: tokio::sync::watch::Receiver<u32>,
}

fn position(p: Option<Point>) -> Json {
    p.map_or(Json::Null, |(x, y)| json!({"x":x, "y":y}))
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn parse<T: serde::de::DeserializeOwned>(v: &Json) -> Result<T> {
    serde_json::from_value(v.clone()).map_err(|_| "invalid")
}
fn as_point(v: &Json) -> Result<Point> {
    Ok((parse(&v["x"])?, parse(&v["y"])?))
}

impl Session {
    fn start() -> Result<Self> {
        let guard = Guard::new();
        let desktop = platform_desktop().map_err(|_| "unavailable")?;
        let caps = desktop.capabilities();
        if !caps.capture {
            return Err("screen_permission");
        }
        let epoch = Arc::new(AtomicU32::new(0));
        let watching = Arc::new(AtomicBool::new(
            caps.physical_input_monitoring && caps.input_injection,
        ));
        let (tx, takeover) = tokio::sync::watch::channel(0);
        if watching.load(Ordering::Acquire) {
            let (counter, active) = (epoch.clone(), watching.clone());
            let mut events = desktop.events();
            tokio::spawn(async move {
                // Keep only a generation number. Never retain a key, text or event log.
                while let Some(Ok(event)) = events.next().await {
                    if event.source.may_interrupt(true) {
                        tx.send_replace(counter.fetch_add(1, Ordering::AcqRel).wrapping_add(1));
                    }
                }
                active.store(false, Ordering::Release);
            });
        }
        Ok(Self {
            desktop,
            guard,
            epoch,
            watching,
            takeover,
        })
    }

    fn tick(&self) -> Option<u32> {
        if !self.watching.load(Ordering::Acquire) {
            return None;
        }
        self.guard.tick(self.epoch.load(Ordering::Acquire))
    }

    async fn frame(&self, control: bool) -> Result<(Json, Vec<u8>)> {
        // A view-only frame can never authorize input. Avoid accessibility
        // calls entirely, including when the owner has taken back control.
        let before = if control { self.tick() } else { None };
        let focus = if control {
            self.guard.focus()
        } else {
            Focus::default()
        };
        let view = self
            .desktop
            .observe(CaptureRequest::default())
            .await
            .map_err(|_| "capture")?;
        #[cfg(unix)]
        self.guard.remember(&view.monitors);
        let cursor = view
            .pointer
            .and_then(|p| p.point.to_pixel(view.bounds).ok());
        let after = if control {
            self.guard.focus()
        } else {
            Focus::default()
        };
        let reason = if !control {
            Some("view_only")
        } else if before.is_none() {
            Some("input_unavailable")
        } else if focus.window.is_none() {
            Some("window_unavailable")
        } else if focus.window != after.window {
            Some("window_changed")
        } else if focus.keyboard != after.keyboard {
            Some("keyboard_changed")
        } else if self.tick() != before {
            Some("input_changed")
        } else {
            None
        };
        let mut bounds = json!(view.bounds);
        bounds["monitors"] = Json::Array(
            view.monitors
                .iter()
                .map(|m| {
                    let mut rect = json!(m.bounds);
                    rect["primary"] = json!(m.primary);
                    rect
                })
                .collect(),
        );
        let mut meta = json!({"ok":true, "id":view.observation_id, "bounds":bounds, "cursor":position(cursor),
            "inputTick":before, "window":focus.window, "keyboard":focus.keyboard, "guardFailure":reason});
        let pixels = Arc::unwrap_or_clone(view.frame);
        #[cfg(windows)]
        let pixels = {
            let mut p = pixels;
            windows::draw_cursor(&mut p, view.bounds);
            p
        };
        let (w, h) = pixels.dimensions();
        let mut png = Vec::new();
        for compression in [CompressionType::Fast, CompressionType::Default] {
            png.clear();
            PngEncoder::new_with_quality(&mut png, compression, FilterType::Sub)
                .write_image(&pixels, w, h, image::ExtendedColorType::Rgba8)
                .map_err(|_| "capture")?;
            if png.len() <= 12 * 1024 * 1024 {
                break;
            }
        }
        if png.len() > 12 * 1024 * 1024 {
            return Err("too_large");
        }
        if control && self.tick() != before {
            meta["guardFailure"] = json!("input_changed");
        }
        Ok((meta, png))
    }

    fn validate(&self, target: &Json, cursor: Option<Point>) -> Result<()> {
        let expected = target["inputTick"].as_u64().ok_or("input_unavailable")?;
        if self.tick().map(u64::from) != Some(expected) {
            return Err("input_changed");
        }
        let focus = self.guard.focus();
        if focus.window.is_none() || json!(focus.window) != target["window"] {
            return Err("window_changed");
        }
        if json!(focus.keyboard) != target["keyboard"] {
            return Err("keyboard_changed");
        }
        if cursor.is_some() && self.guard.cursor() != cursor {
            return Err("cursor_changed");
        }
        if self.tick().map(u64::from) != Some(expected) {
            return Err("input_changed");
        }
        if now() >= target["expiresAt"].as_u64().unwrap_or(0) {
            return Err("expired");
        }
        Ok(())
    }

    async fn input(&mut self, req: &Json, stop: &CancellationToken) -> Result<Json> {
        let t = &req["target"];
        let kind = req["kind"].as_str().ok_or("invalid")?;
        let id: u64 = parse(&t["id"])?;
        let bounds: Rect = parse(&t["bounds"])?;
        let start = self.guard.cursor().ok_or("cursor_unavailable")?;
        let point = |(x, y)| NormPoint::from_pixel(bounds, x, y).map_err(|_| "outside_display");
        let pinned = matches!(kind, "mouse.click" | "mouse.scroll").then_some(start);
        if pinned.is_some() && position(pinned) != t["cursor"] {
            return Err("cursor_changed");
        }
        let edit = if kind == "mouse.click" && req["button"] == "left" {
            self.guard.edit_at(start)
        } else {
            None
        };
        let (primitive, mut count) = match kind {
            "mouse.move" => (
                Primitive::Move {
                    point: point(as_point(req)?)?,
                },
                0,
            ),
            "mouse.click" => (
                Primitive::Click {
                    point: point(start)?,
                    button: parse(&req["button"])?,
                    count: 1,
                },
                2,
            ),
            "mouse.scroll" => {
                let delta: i32 = parse(&req["steps"])?;
                if !(1..=10).contains(&delta.unsigned_abs()) {
                    return Err("invalid");
                }
                (
                    Primitive::Scroll {
                        target: point(start)?,
                        delta,
                    },
                    delta.unsigned_abs(),
                )
            }
            "key.press" | "text.type" => {
                if t["keyboard"].as_str().unwrap_or("").is_empty() {
                    return Err("keyboard_unavailable");
                }
                if kind == "text.type" {
                    let text = req["text"].as_str().ok_or("invalid")?;
                    let len = text.encode_utf16().count();
                    if !(1..=1000).contains(&len) {
                        return Err("invalid");
                    }
                    (Primitive::Text(text.into()), (len * 2) as u32)
                } else {
                    (
                        Primitive::Key {
                            chord: vec![parse(&req["key"])?],
                        },
                        2,
                    )
                }
            }
            _ => return Err("invalid"),
        };
        #[cfg(target_os = "macos")]
        if matches!(kind, "key.press" | "text.type")
            && !matches!(
                self.desktop.text_entry_evidence().await,
                Ok(TextEntryEvidence::Clear)
            )
        {
            return Err("keyboard_unavailable");
        }
        self.takeover.borrow_and_update();
        self.validate(t, pinned)?;
        if stop.is_cancelled() {
            return Err("session_changed");
        }
        #[cfg(windows)]
        let sent = match &primitive {
            Primitive::Text(s) => Some(windows::keyboard(Some(s), 0)?),
            Primitive::Key { .. } => Some(windows::keyboard(None, parse(&req["keyCode"])?)?),
            _ => None,
        };
        #[cfg(unix)]
        let sent: Option<u32> = None;
        if let Some(n) = sent {
            count = n;
        } else {
            let token = stop.child_token();
            let action = self
                .desktop
                .apply_paced(id, primitive, ActionPacing::Fast, token.clone());
            tokio::pin!(action);
            let receipt = tokio::select! {
                biased;
                _ = self.takeover.changed() => {
                    token.cancel();
                    let _ = action.await;
                    return Err("unconfirmed");
                },
                receipt = &mut action => receipt,
            };
            match receipt {
                Ok(r) if r.observation_id == id => {}
                Err(DesktopError::StaleObservation(_)) => return Err("displays_changed"),
                _ => return Err("unconfirmed"),
            }
        }
        let tick = self.tick();
        let end = self.guard.cursor().ok_or("unconfirmed")?;
        let mut result = json!({"ok":true,"kind":kind,"eventsSent":count,"cursorBefore":position(Some(start)),
            "cursorAfter":position(Some(end)),"inputTick":tick});
        if kind == "mouse.move" {
            if Some(end) != as_point(req).ok() {
                return Err("unconfirmed");
            }
            let mut updated = t.clone();
            updated["inputTick"] = json!(tick);
            result["guardFailure"] = json!(self.validate(&updated, Some(end)).err());
        }
        if let Some(edit) = edit {
            for _ in 0..4 {
                tokio::time::sleep(Duration::from_millis(30)).await;
                if tick.is_none() || tick != self.tick() || self.guard.cursor() != Some(start) {
                    break;
                }
                let focus = self.guard.focus();
                if focus.keyboard.as_ref() == Some(&edit)
                    && self.guard.edit_at(start).as_ref() == Some(&edit)
                    && self.guard.window() == focus.window
                    && tick == self.tick()
                {
                    result["clickedEdit"] =
                        json!({"window":focus.window,"keyboard":edit,"inputTick":tick});
                    break;
                }
            }
        }
        Ok(result)
    }
}

#[tokio::main(worker_threads = 2)]
async fn main() -> io::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!(
            "HexiGrid DeskDive 0.4.2 {} {}",
            std::env::consts::OS,
            std::env::consts::ARCH
        );
        return Ok(());
    }
    // A closed pipe means Stop, takeover, or parent exit. Observe it even
    // during a click so DeskDive can release held buttons and modifiers.
    let stop = CancellationToken::new();
    let closed = stop.clone();
    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let mut line = String::new();
            if !matches!(
                input.by_ref().take(32769).read_line(&mut line),
                Ok(1..=32768)
            ) || !line.ends_with('\n')
                || tx.blocking_send(line).is_err()
            {
                break;
            }
        }
        closed.cancel();
    });
    let mut session = None;
    let mut output = io::stdout().lock();
    while let Some(line) = rx.recv().await {
        if stop.is_cancelled() {
            break;
        }
        let Ok(req) = serde_json::from_str::<Json>(&line) else {
            break;
        };
        let response = match req["kind"].as_str() {
            Some("frame") => match session.get_or_insert_with(Session::start) {
                Ok(s) => s.frame(req["control"] == true).await,
                Err(reason) => Err(*reason),
            },
            Some(_) => match &mut session {
                Some(Ok(s)) => s.input(&req, &stop).await.map(|r| (r, Vec::new())),
                _ => Err("frame_required"),
            },
            None => break,
        };
        let (mut meta, png) =
            response.unwrap_or_else(|reason| (json!({"ok":false,"reason":reason}), Vec::new()));
        meta["size"] = json!(png.len());
        serde_json::to_writer(&mut output, &meta)?;
        output.write_all(b"\n")?;
        output.write_all(&png)?;
        output.flush()?;
    }
    if let Some(Ok(s)) = session {
        let _ = s.desktop.release_all_inputs().await;
    }
    Ok(())
}
