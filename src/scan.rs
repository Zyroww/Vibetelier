use serde_json::{json, Value};
use windows::{
    Globalization::Language,
    Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Storage::Streams::DataWriter,
};
type Result<T> = std::result::Result<T, String>;
pub struct Frame {
    w: usize,
    h: usize,
    b: Vec<u8>,
}
#[derive(Clone, Copy, Debug)]
struct Anchor(i32, i32, f32);
impl Frame {
    fn light(&self, x: i32, y: i32) -> u8 {
        if x < 0 || y < 0 || x as usize >= self.w || y as usize >= self.h {
            return 0;
        }
        self.b[(y as usize * self.w + x as usize) * 4]
    }
    // Compare a sparse set of strokes and background pixels at each UI scale.
    fn locate(&self, p: &[u8], s: f32) -> Vec<Anchor> {
        let w = p[0] as usize;
        let t = p[2];
        let mut on = vec![];
        let mut off = vec![];
        for (i, &v) in p[3..].iter().enumerate() {
            let offset = ((i / w) as f32 * s).round() as usize * self.w
                + ((i % w) as f32 * s).round() as usize;
            if v > t + 24 {
                on.push(offset)
            } else if v < t - 32 {
                off.push(offset)
            }
        }
        let mut checks = vec![];
        for i in 0..48 {
            checks.push(on[(i * 31 % 48) * on.len() / 48]);
            checks.push(off[(i * 17 % 48) * off.len() / 48]);
        }
        let mut found = vec![];
        let width = (w as f32 * s).ceil() as usize;
        let height = (p[1] as f32 * s).ceil() as usize;
        for y in 0..self.h.saturating_sub(height) {
            for x in 0..self.w.saturating_sub(width) {
                let j = y * self.w + x;
                let test = |k: usize| (self.b[(j + checks[k]) * 4 + 1] > t) == (k % 2 == 0);
                if !test(0) || !test(1) || (!test(2) && !test(3)) {
                    continue;
                }
                let mut bad = 0;
                for k in 4..96 {
                    if !test(k) {
                        bad += 1;
                        if bad > 14 {
                            break;
                        }
                    }
                }
                if bad <= 14
                    && !found.iter().any(|&Anchor(a, b, _)| {
                        a.abs_diff(x as i32) < 12 && b.abs_diff(y as i32) < 8
                    })
                {
                    found.push(Anchor(x as i32, y as i32, s));
                    if found.len() > 15 {
                        return found;
                    }
                }
            }
        }
        found
    }
}
type Rect = (i32, i32, i32, i32);
impl Anchor {
    fn rect(self, x: i32, y: i32, w: i32, h: i32) -> Rect {
        let d = |n: i32| (n as f32 * self.2).round() as i32;
        (self.0 + d(x), self.1 + d(y), d(w), d(h))
    }
}
fn engine() -> Result<OcrEngine> {
    Language::CreateLanguage(&"fr-FR".into())
        .and_then(|l| OcrEngine::TryCreateFromLanguage(&l))
        .or_else(|_| OcrEngine::TryCreateFromUserProfileLanguages())
        .map_err(|_| "Installer la reconnaissance de texte Windows en français.".into())
}
fn read(
    f: &Frame,
    e: &OcrEngine,
    regions: &[Rect],
    zoom: usize,
) -> windows::core::Result<Vec<String>> {
    // Pack strips into one grayscale page. A separate prefix in the
    // left margin gives isolated digits enough context for Windows OCR.
    let pad = 100 * zoom;
    let w = pad + regions.iter().map(|r| r.2 as usize).max().unwrap() * zoom + 40;
    let step = regions.iter().map(|r| r.3 as usize).max().unwrap() * zoom + 40;
    let h = step * regions.len();
    let mut pixels = vec![255u8; w * h];
    for (i, &(x, y, rw, rh)) in regions.iter().enumerate() {
        if i % 2 == 1 || (rw <= 65 && rh <= 21) {
            let label = include_bytes!("detail.gray");
            for j in 0..17 * zoom {
                for k in 0..82 * zoom {
                    pixels[(i * step + j + 20) * w + k + 20] = 255
                        - label[3 + j / zoom * 86 + k / zoom]
                            .saturating_sub(80)
                            .saturating_mul(2);
                }
            }
        }
        for j in 0..rh as usize * zoom {
            for k in 0..rw as usize * zoom {
                let mut v = f.light(x + (k / zoom) as i32, y + (j / zoom) as i32);
                if rh > 40 && v < 200 {
                    v = 0
                }
                pixels[(i * step + j + 20) * w + k + 20 + pad] =
                    255 - v.saturating_sub(80).saturating_mul(2);
            }
        }
    }
    let writer = DataWriter::new()?;
    writer.WriteBytes(&pixels)?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &writer.DetachBuffer()?,
        BitmapPixelFormat::Gray8,
        w as i32,
        h as i32,
    )?;
    let mut out = vec![String::new(); regions.len()];
    for line in e.RecognizeAsync(&bitmap)?.get()?.Lines()? {
        for word in line.Words()? {
            let r = word.BoundingRect()?;
            if r.X < pad as f32 {
                continue;
            }
            let i = ((r.Y + r.Height / 2.) as usize) / step;
            if let Some(t) = out.get_mut(i) {
                if !t.is_empty() {
                    t.push(' ')
                }
                t.push_str(&word.Text()?.to_string());
            }
        }
    }
    Ok(out)
}
fn scan(f: &Frame, e: &OcrEngine) -> Result<Value> {
    for s in [1., 0.9, 1.1, 0.8, 1.25, 1.5, 0.75, 2.] {
        for (kind, p) in [
            ("detail", &include_bytes!("detail.gray")[..]),
            ("tip", include_bytes!("tip.gray")),
            ("list", include_bytes!("list.gray")),
            ("crush", include_bytes!("crush.gray")),
            ("sale", include_bytes!("sale.gray")),
            ("recipe", include_bytes!("recipe.gray")),
        ] {
            let anchors = f.locate(p, s);
            let Some(&a) = anchors.first() else { continue };
            if anchors.len() != 1 {
                return Err("Plusieurs fenêtres détectées.".into());
            }
            // The purchase popup and the list share a label. Only the popup has
            // a price and a gold symbol immediately to the right of that label.
            let near_gold = |a: Anchor| {
                let (x, y, w, h) = a.rect(92, 0, 96, 18);
                (y..(y + h).min(f.h as i32)).any(|j| {
                    (x..(x + w).min(f.w as i32))
                        .filter(|&k| {
                            let i = (j as usize * f.w + k as usize) * 4;
                            f.b[i] < 85 && f.b[i + 1] > 140 && f.b[i + 2] > 195
                        })
                        .count()
                        >= 5
                })
            };
            let (kind, a) = if kind == "list" && near_gold(a) {
                ("detail", Anchor(a.0, a.1 - s.round() as i32, s))
            } else {
                (kind, a)
            };
            let mut rows = vec![];
            let mut pair = |name, price| {
                rows.push(name);
                rows.push(price);
            };
            match kind {
                "detail" => {
                    pair(a.rect(-2, -46, 326, 22), a.rect(87, -2, 100, 20));
                    for b in f.locate(include_bytes!("buy.gray"), s) {
                        if (b.0 - a.0 - (235. * s) as i32).abs() < 6
                            && b.1 > a.1
                            && b.1 - a.1 < (320. * s) as i32
                        {
                            pair(b.rect(-261, -2, 60, 19), b.rect(-140, -2, 106, 19));
                        }
                    }
                }
                "tip" => {
                    let mut title = None;
                    for dy in (40..(610. * s) as i32).rev() {
                        let b = Anchor(a.0, a.1 - dy, s);
                        let (x, y, w, h) = b.rect(103, 0, 88, 14);
                        let count = |y: i32| (0..w).filter(|k| f.light(x + *k, y) > 204).count();
                        if count(y) > 2
                            && count(y - 1) <= 2
                            && (y..y + h).filter(|&j| count(j) > 7).count() >= (8. * s) as usize
                            && (y..y + h).map(count).sum::<usize>() > (310. * s * s) as usize
                            && (0..w).all(|k| f.light(x + k, y - (6. * s) as i32) < 130)
                        {
                            title = Some(b.rect(101, -3, 264, 20));
                            break;
                        }
                    }
                    pair(title.ok_or("Titre illisible")?, a.rect(87, -2, 104, 19));
                }
                "list" => {
                    for i in 0..8 {
                        let y = (i as f32 * 75.6).round() as i32;
                        pair(a.rect(-327, 18 + y, 201, 52), a.rect(-12, 50 + y, 93, 20));
                    }
                }
                "sale" => {
                    for i in 0..10 {
                        let y = -569 + 56 * i;
                        pair(a.rect(-286, y, 175, 21), a.rect(32, y, 85, 21));
                    }
                }
                "crush" => {
                    pair(a.rect(-147, 86, 227, 21), a.rect(106, 86, 64, 21));
                    let b = *f
                        .locate(include_bytes!("footer.gray"), s)
                        .first()
                        .ok_or("Bilan incomplet")?;
                    // The totals are shared by all rows. Never attach a multi-item
                    // balance to the first equipment in the list.
                    let (x, y, w, h) = a.rect(-145, 119, 222, 496);
                    if (y..y + h).any(|j| (x..x + w).filter(|k| f.light(*k, j) > 200).count() > 12)
                    {
                        return Err(
                            "Bilan de plusieurs objets • saisis les résultats séparément.".into(),
                        );
                    }
                    pair(b.rect(250, -24, 49, 18), b.rect(250, 0, 49, 18));
                }
                _ => pair(a.rect(-113, 42, 324, 20), a.rect(-113, 62, 206, 16)),
            }
            if kind == "sale" {
                for i in 0..10 {
                    rows.push(a.rect(-52, -569 + 56 * i, 56, 21))
                }
            }
            if kind == "tip"
                && f.locate(include_bytes!("lot.gray"), s)
                    .iter()
                    .any(|b| (b.0 - a.0).abs() < 4 && (b.1 - a.1 - (26. * s) as i32).abs() < 4)
            {
                rows.push(a.rect(37, 25, 90, 19));
            }

            // A numeric strip alone is insufficient. Verify the yellow kama sign, and
            // reject clipped prices instead of accepting the trailing digits.
            let mut missing = Vec::new();
            for (i, &(x, y, w, h)) in rows.iter().enumerate() {
                let price = match kind {
                    "tip" => i > 0,
                    "detail" | "list" => i % 2 == 1,
                    "sale" => i < 20 && i % 2 == 1,
                    "crush" => i >= 2,
                    _ => false,
                };
                if !price {
                    continue;
                }
                let trailing = if kind == "tip" || kind == "detail" && i == 1 {
                    0
                } else {
                    w - (3. * s) as i32
                };
                let mut gold = 0;
                for j in y.max(0)..(y + h).min(f.h as i32) {
                    for k in (x + trailing).max(0)..(x + w + (20. * s) as i32).min(f.w as i32) {
                        let idx = (j as usize * f.w + k as usize) * 4;
                        if f.b[idx] < 85 && f.b[idx + 1] > 140 && f.b[idx + 2] > 195 {
                            gold += 1
                        }
                    }
                }
                let clipped = x <= 0
                    || y < 0
                    || ((kind == "list"
                        || kind == "sale"
                        || kind == "crush"
                        || kind == "detail" && i > 1)
                        && (y..y + h).any(|j| f.light(x, j) > 170 || f.light(x - 1, j) > 170));
                if clipped
                    || x + w >= f.w as i32
                    || y + h >= f.h as i32
                    || gold < (20. * s * s) as usize
                {
                    missing.push(i)
                }
            }
            if matches!(kind, "tip" | "detail") && missing.contains(&1) {
                return Err("Prix moyen incomplet.".into());
            }
            if kind == "list" && missing.len() == 8 {
                continue;
            }
            let mut reads = vec![];
            for z in [2, 3, 4] {
                reads.push(read(f, e, &rows, z).map_err(|e| e.to_string())?)
            }
            if kind == "list" {
                for i in (1..rows.len()).step_by(2) {
                    if !missing.contains(&i) && reads.iter().all(|r| r[i].is_empty()) {
                        let (x, y, w, h) = rows[i];
                        if let Some(start) =
                            (0..w).find(|k| (0..h).any(|l| f.light(x + k, y + l) > 175))
                        {
                            for (r, z) in reads.iter_mut().zip([2, 3, 4]) {
                                r[i] = read(f, e, &[(x + start - 2, y, w - start + 3, h)], z)
                                    .map_err(|e| e.to_string())?[0]
                                    .clone();
                            }
                        }
                    }
                }
            }

            for r in &mut reads {
                for &i in &missing {
                    r[i].clear()
                }
            }
            let mut recipe = vec![];
            if kind == "tip" || kind == "recipe" {
                if let Some(b) = f.locate(include_bytes!("recipe.gray"), s).first() {
                    for z in [2, 3, 4] {
                        recipe.push(
                            read(f, e, &[b.rect(-113, 42, 324, 20)], z)
                                .map_err(|e| e.to_string())?[0]
                                .clone(),
                        )
                    }
                }
            }
            // The UI chooses the affected row after matching the active recipe.
            let count = match kind {
                "list" => 8,
                "sale" => 10,
                _ => 1,
            };
            let mut previews = vec![String::new(); count];
            for (line, preview) in previews.iter_mut().enumerate() {
                let index = 2 * line;
                if reads.iter().all(|r| r[index].is_empty()) {
                    continue;
                }
                let name = rows[index];
                let rect = match kind {
                    "detail" => a.rect(-82, -43, 74, 74),
                    "tip" => (a.0, rows[0].1, (96. * s) as i32, (96. * s) as i32),
                    "list" => (
                        name.0 - (44. * s) as i32,
                        name.1 + (23. * s) as i32,
                        (36. * s) as i32,
                        (36. * s) as i32,
                    ),
                    "sale" => (
                        name.0 - (30. * s) as i32,
                        name.1 - (4. * s) as i32,
                        (28. * s) as i32,
                        (28. * s) as i32,
                    ),
                    "crush" => a.rect(-198, 80, 38, 38),
                    _ => a.rect(-176, 48, 54, 54),
                };
                let mut rgb = Vec::with_capacity(48 * 48 * 3);
                for j in 0..48 {
                    for k in 0..48 {
                        let x = rect.0 + (k * rect.2 + rect.2 / 2) / 48;
                        let y = rect.1 + (j * rect.3 + rect.3 / 2) / 48;
                        if x >= 0 && y >= 0 && x < f.w as i32 && y < f.h as i32 {
                            let i = 4 * (y as usize * f.w + x as usize);
                            rgb.extend_from_slice(&[f.b[i + 2], f.b[i + 1], f.b[i]]);
                        }
                    }
                }
                *preview = crate::catalogue::base64(&rgb);
            }
            return Ok(json!({"kind":kind,"reads":reads,"recipe":recipe,"previews":previews}));
        }
    }
    Err("Aucune zone de prix lisible.".into())
}
#[test]
fn scan_frames() {
    assert!(std::process::Command::new("pwsh.exe")
        .args(["-NoProfile", "-File", "tests/prepare.ps1"])
        .status()
        .expect("PowerShell 7")
        .success());
    let e = engine().unwrap();
    for i in [
        1, 2, 6, 9, 7, 10, 3, 8, 4, 12, 13, 14, 15, 17, 18, 19, 20, 22,
    ] {
        let b = std::fs::read(format!("../../work/scan/{i}.raw")).unwrap();
        let f = Frame {
            w: u32::from_le_bytes(b[..4].try_into().unwrap()) as usize,
            h: u32::from_le_bytes(b[4..8].try_into().unwrap()) as usize,
            b: b[8..].to_vec(),
        };

        if i == 6 {
            let mut shifted = Frame {
                w: 1024,
                h: 650,
                b: vec![0; 1024 * 650 * 4],
            };
            for y in 0..400 {
                let start = ((y + 210) * f.w + 490) * 4;
                let dst = ((y + 120) * 1024 + 160) * 4;
                shifted.b[dst..dst + 460 * 4].copy_from_slice(&f.b[start..start + 460 * 4]);
            }
            for scale in [1.25f32, 1.5, 0.9] {
                let mut scaled = Frame {
                    w: (1024. * scale) as usize,
                    h: (650. * scale) as usize,
                    b: vec![],
                };
                for y in 0..scaled.h {
                    for x in 0..scaled.w {
                        let j = 4
                            * ((y as f32 / scale).round() as usize * 1024
                                + (x as f32 / scale).round() as usize);
                        scaled.b.extend_from_slice(&shifted.b[j..j + 4]);
                    }
                }
                let z = scan(&scaled, &e).unwrap();
                assert_eq!(z["kind"], "detail");
                assert_eq!(z["reads"][0][0], "Rune Age");
                assert_eq!(z["reads"][0][1], "124");
                assert_eq!(z["reads"][0][3], "107");
                assert_eq!(z["reads"][0][9], "129 990");
            }
            let moved = scan(&shifted, &e).unwrap();
            assert_eq!(moved["reads"][0][0], "Rune Age");
            assert_eq!(moved["reads"][0][3], "107");
            for y in 225..247 {
                shifted.b[(y * 1024 + 373) * 4..(y * 1024 + 400) * 4].fill(0)
            }
            assert!(scan(&shifted, &e).is_err());
            shifted.b.fill(0);
            assert!(scan(&shifted, &e).is_err());
        }
        let now = std::time::Instant::now();
        let v = scan(&f, &e);
        std::fs::write(
            format!("../../work/scan/{i}.json"),
            v.as_ref().unwrap().to_string(),
        )
        .unwrap();
        println!("{i} {:?}", now.elapsed());
    }
}

use std::{ptr::null_mut, sync::mpsc, time::Duration};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::Threading::*,
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};
fn game() -> Option<HWND> {
    unsafe {
        let hwnd = GetForegroundWindow();
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        path.rsplit('\\')
            .next()?
            .eq_ignore_ascii_case("Dofus.exe")
            .then_some(hwnd)
    }
}
fn capture() -> Result<Frame> {
    unsafe {
        let hwnd = game().ok_or("Place Dofus au premier plan.")?;
        let mut r: RECT = std::mem::zeroed();
        if GetClientRect(hwnd, &mut r) == 0
            || r.right < 300
            || r.bottom < 200
            || r.right > 8192
            || r.bottom > 4320
        {
            return Err("Fenêtre illisible.".into());
        }
        let (w, h) = (r.right, r.bottom);
        let mut origin = POINT { x: 0, y: 0 };
        if ClientToScreen(hwnd, &mut origin) == 0 {
            return Err("Position de Dofus indisponible.".into());
        }
        let dc = GetDC(null_mut());
        if dc.is_null() {
            return Err("Capture impossible.".into());
        }
        let mem = CreateCompatibleDC(dc);
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            ..std::mem::zeroed()
        };
        let mut bits = null_mut();
        let bmp = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        let mut result = Err("Capture impossible.".into());
        if !mem.is_null() && !bmp.is_null() && !bits.is_null() {
            let old = SelectObject(mem, bmp);
            if !old.is_null()
                && GetForegroundWindow() == hwnd
                && BitBlt(mem, 0, 0, w, h, dc, origin.x, origin.y, SRCCOPY) != 0
                && GdiFlush() != 0
                && GetForegroundWindow() == hwnd
            {
                result = Ok(Frame {
                    w: w as usize,
                    h: h as usize,
                    b: std::slice::from_raw_parts(bits as *const u8, (w * h * 4) as usize).to_vec(),
                });
            }
            SelectObject(mem, old);
        }
        DeleteObject(bmp);
        DeleteDC(mem);
        ReleaseDC(null_mut(), dc);
        result
    }
}
pub fn worker(proxy: tao::event_loop::EventLoopProxy<super::Signal>) -> mpsc::Sender<Value> {
    let (tx, rx) = mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let emit = |v| {
            let _ = proxy.send_event(super::Signal::Search(v));
        };
        let mut key = 0;
        let mut held = false;
        let mut test = None;
        let mut ocr = None;
        loop {
            match rx.recv_timeout(Duration::from_millis(if key == 0 && test.is_none() {
                500
            } else {
                18
            })) {
                Ok(m) => {
                    if m["action"] == "scan-test" {
                        test = Some(std::time::Instant::now() + Duration::from_secs(3));
                        continue;
                    }
                    key = match m["key"].as_i64() {
                        Some(k @ (9 | 112..=122)) => k as i32,
                        _ => 0,
                    };
                    if key != 0 {
                        let conflict = unsafe {
                            if RegisterHotKey(null_mut(), 5432, MOD_NOREPEAT, key as u32) != 0 {
                                UnregisterHotKey(null_mut(), 5432);
                                false
                            } else {
                                true
                            }
                        };
                        emit(json!({"action":"scan-key","conflict":conflict}));
                    }
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                _ => {}
            }
            let down = |k| unsafe { GetAsyncKeyState(k) < 0 };
            let pressed = key != 0 && down(key);
            let fire = pressed && !held && ![16, 17, 18, 91, 92].into_iter().any(down);
            held = pressed;
            let trial = test.is_some_and(|t| std::time::Instant::now() >= t);
            if !trial && (test.is_some() || !fire || game().is_none()) {
                continue;
            }
            test = None;
            let now = std::time::Instant::now();
            let result = capture().and_then(|frame| {
                emit(json!({"action":"scanning"}));
                if ocr.is_none() {
                    ocr = Some(engine()?)
                }
                scan(&frame, ocr.as_ref().unwrap())
            });
            let mut msg = result.unwrap_or_else(|error| json!({"error":error}));
            msg["action"] = json!("scan");
            msg["test"] = json!(trial);
            msg["ms"] = json!(now.elapsed().as_millis());
            emit(msg);
        }
    });
    tx
}
