#![windows_subsystem = "windows"]

mod catalogue;
mod store;

use serde_json::{json, Value};
use std::{
    borrow::Cow,
    cell::RefCell,
    ffi::OsString,
    fs,
    os::windows::{ffi::OsStringExt, fs::OpenOptionsExt},
    path::{Path, PathBuf},
    ptr::null_mut,
    rc::Rc,
    sync::mpsc,
    thread,
};
use tao::{
    dpi::{LogicalSize, PhysicalPosition},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::windows::{
        EventLoopBuilderExtWindows, IconExtWindows, WindowBuilderExtWindows, WindowExtWindows,
    },
    window::{Icon, Window, WindowBuilder},
};
use windows_sys::Win32::UI::{
    Controls::Dialogs::*,
    Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
    },
    WindowsAndMessaging::*,
};
use wry::{http::Response, WebContext, WebView, WebViewBuilder, WebViewExtWindows};

const TITLE: &str = "Le Vibetelier";
const PAGE: &str = "http://atelier.localhost";

enum Signal {
    Message(Value),
    Search(Value),
    Toggle,
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn backup_path(window: &Window, save: bool) -> Result<Option<PathBuf>, String> {
    let mut buffer = vec![0u16; 32768];
    if save {
        let suggested = wide("Le Vibetelier - historique.json");
        buffer[..suggested.len()].copy_from_slice(&suggested);
    }
    let filter = wide("Sauvegardes JSON (*.json)\0*.json\0");
    let extension = wide("json");
    let mut options = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: window.hwnd() as _,
        lpstrFilter: filter.as_ptr(),
        nFilterIndex: 1,
        lpstrFile: buffer.as_mut_ptr(),
        nMaxFile: buffer.len() as u32,
        lpstrDefExt: extension.as_ptr(),
        Flags: OFN_NOCHANGEDIR
            | OFN_PATHMUSTEXIST
            | if save {
                OFN_OVERWRITEPROMPT
            } else {
                OFN_FILEMUSTEXIST
            },
        ..unsafe { std::mem::zeroed() }
    };
    let accepted = unsafe {
        if save {
            GetSaveFileNameW(&mut options)
        } else {
            GetOpenFileNameW(&mut options)
        }
    };
    if accepted == 0 {
        let error = unsafe { CommDlgExtendedError() };
        return if error == 0 {
            Ok(None)
        } else {
            Err(format!(
                "Impossible d’ouvrir le sélecteur de fichiers ({error})."
            ))
        };
    }
    let end = buffer
        .iter()
        .position(|character| *character == 0)
        .unwrap_or(buffer.len());
    Ok(Some(PathBuf::from(OsString::from_wide(&buffer[..end]))))
}

fn post(view: &WebView, message: Value) {
    let data = wide(&message.to_string());
    unsafe {
        if let Ok(core) = view.controller().CoreWebView2() {
            let _ = core.PostWebMessageAsJson(windows_core::PCWSTR(data.as_ptr()));
        }
    }
}

const HOTKEY_IDS: [i32; 2] = [0x560, 0x561];
fn register_hotkey(window: &Window, id: i32, key: char) -> bool {
    unsafe {
        RegisterHotKey(
            window.hwnd() as _,
            id,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            key as u32,
        ) != 0
    }
}

fn hydrate(rows: &mut Value, dir: &Path) {
    if let Some(rows) = rows.as_array_mut() {
        for row in rows {
            if let Some(url) = row["icon"].as_str() {
                row["icon"] = Value::String(catalogue::icon_src(url, dir));
            }
        }
    }
}

fn send_state(view: &WebView, store: &store::Store, dir: &Path) {
    let mut state = store.state();
    hydrate(&mut state["sessions"], dir);
    if let Some(sessions) = state["sessions"].as_array_mut() {
        for session in sessions {
            ingredient_icons(&mut session["ingredients"], dir);
        }
    }
    post(view, state);
}

fn ingredient_icons(rows: &mut Value, dir: &Path) {
    if let Some(rows) = rows.as_array_mut() {
        for row in rows {
            if let Some(icon) = row["icon"].as_str() {
                let display = catalogue::icon_src(icon, dir);
                if display != icon {
                    row["displayIcon"] = json!(display);
                }
            }
        }
    }
}

fn recipes(dir: PathBuf, proxy: EventLoopProxy<Signal>) -> mpsc::Sender<(u64, u64)> {
    let (tx, rx) = mpsc::channel::<(u64, u64)>();
    thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let (id, request) = rx.try_iter().last().unwrap_or(first);
            let message = match catalogue::recipe(id, &dir) {
                Ok(mut items) => {
                    ingredient_icons(&mut items, &dir);
                    json!({"action":"recipe","itemId":id,"request":request,"items":items})
                }
                Err(error) => {
                    json!({"action":"recipe","itemId":id,"request":request,"error":error})
                }
            };
            if proxy.send_event(Signal::Search(message)).is_err() {
                break;
            }
        }
    });
    tx
}

fn searches(dir: PathBuf, proxy: EventLoopProxy<Signal>) -> mpsc::Sender<(String, u64)> {
    let (tx, rx) = mpsc::channel::<(String, u64)>();
    thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let (query, request) = rx.try_iter().last().unwrap_or(first);
            let result = catalogue::search(&query, &dir)
                .and_then(|text| serde_json::from_str::<Value>(&text).map_err(|e| e.to_string()));
            let msg = match result {
                Ok(mut items) => {
                    hydrate(&mut items, &dir);
                    json!({"action":"results","request":request,"items":items})
                }
                Err(e) => json!({"action":"results","request":request,"items":[],"error":e}),
            };
            if proxy.send_event(Signal::Search(msg)).is_err() {
                break;
            }
        }
    });
    tx
}

const MIN_WIDTH: u32 = 325;
const MIN_HEIGHT: u32 = 300;

fn logical_size(window: &Window) -> [u32; 2] {
    let size = window.inner_size().to_logical::<u32>(window.scale_factor());
    [size.width.max(MIN_WIDTH), size.height.max(MIN_HEIGHT)]
}

fn resize(window: &Window, compact: bool, expanded_size: [u32; 2]) {
    let [w, h] = if compact { [340, 44] } else { expanded_size };
    window.set_min_inner_size(Some(if compact {
        LogicalSize::new(340, 44)
    } else {
        LogicalSize::new(MIN_WIDTH, MIN_HEIGHT)
    }));
    window.set_resizable(!compact);
    window.set_inner_size(LogicalSize::new(w, h));
    if let (Ok(p), Some(m)) = (window.outer_position(), window.current_monitor()) {
        let origin = m.position();
        let area = m.size();
        let scale = window.scale_factor();
        let right = (origin.x + area.width as i32 - (f64::from(w) * scale) as i32).max(origin.x);
        let bottom =
            (origin.y + area.height as i32 - (f64::from(h) * scale) as i32 - (48. * scale) as i32)
                .max(origin.y);
        window.set_outer_position(PhysicalPosition::new(
            p.x.clamp(origin.x, right),
            p.y.clamp(origin.y, bottom),
        ));
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let local =
        std::env::var_os("LOCALAPPDATA").ok_or("Dossier d’application Windows introuvable.")?;
    let mut args = std::env::args_os().skip(1);
    let dir = if args.next() == Some(OsString::from("--data-dir")) {
        PathBuf::from(args.next().ok_or("Dossier de données manquant.")?)
    } else {
        PathBuf::from(local).join("AtelierBrisage")
    };
    fs::create_dir_all(&dir)?;
    let _instance = match fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(dir.join("instance.lock"))
    {
        Ok(file) => file,
        Err(e) if e.raw_os_error() == Some(32) => {
            unsafe {
                let hwnd = FindWindowW(std::ptr::null(), wide(TITLE).as_ptr());
                if !hwnd.is_null() {
                    ShowWindow(hwnd, SW_RESTORE);
                    SetForegroundWindow(hwnd);
                }
            }
            return Ok(());
        }
        Err(e) => return Err(e.into()),
    };
    let mut store = store::Store::open(&dir)?;
    let [width, height] = store.window_size();
    let mut expanded_size = [width.clamp(MIN_WIDTH, 8192), height.clamp(MIN_HEIGHT, 8192)];
    let mut compact = false;
    let proxy_for_hotkey = Rc::new(RefCell::new(None::<EventLoopProxy<Signal>>));
    let hook_proxy = Rc::clone(&proxy_for_hotkey);
    let events = EventLoopBuilder::<Signal>::with_user_event()
        .with_msg_hook(move |raw| {
            let message = unsafe { &*raw.cast::<MSG>() };
            if message.message != WM_HOTKEY || !HOTKEY_IDS.contains(&(message.wParam as i32)) {
                return false;
            }
            if let Some(proxy) = hook_proxy.borrow().as_ref() {
                let _ = proxy.send_event(Signal::Toggle);
            }
            true
        })
        .build();
    *proxy_for_hotkey.borrow_mut() = Some(events.create_proxy());
    let window = WindowBuilder::new()
        .with_title(TITLE)
        .with_window_icon(Icon::from_resource(1, None).ok())
        .with_taskbar_icon(Icon::from_resource(1, Some(tao::dpi::PhysicalSize::new(64, 64))).ok())
        .with_decorations(false)
        .with_transparent(true)
        .with_undecorated_shadow(false)
        .with_resizable(true)
        .with_always_on_top(true)
        .with_visible(false)
        .with_min_inner_size(LogicalSize::new(MIN_WIDTH, MIN_HEIGHT))
        .with_inner_size(LogicalSize::new(expanded_size[0], expanded_size[1]))
        .build(&events)?;
    if let Some(m) = window.current_monitor() {
        let p = m.position();
        let width = ((f64::from(expanded_size[0]) + 16.) * window.scale_factor()) as i32;
        window.set_outer_position(PhysicalPosition::new(
            (p.x + m.size().width as i32 - width).max(p.x),
            p.y + 24,
        ));
    }
    let mut context = WebContext::new(Some(dir.join("WebView")));
    let ipc = events.create_proxy();
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_custom_protocol("atelier".into(), |_, req| {
            let (mime,bytes): (&str,&'static [u8]) = match req.uri().path() {
                "/" | "/index.html" => ("text/html; charset=utf-8", include_bytes!("ui/index.html")),
                "/polish.css"=>("text/css",include_bytes!("ui/polish.css")),
                "/recipe-polish.css"=>("text/css",include_bytes!("ui/recipe-polish.css")),
                "/scan.js"=>("text/javascript; charset=utf-8",include_bytes!("ui/scan.js")),
                "/resources.json"=>("application/json",include_bytes!("resources.fr.json")),
                "/catalogue.json"=>("application/json",include_bytes!("catalogue.fr.json")),
                "/atelier.css" => ("text/css; charset=utf-8", include_bytes!("ui/atelier.css")),
                "/app.js" => ("text/javascript; charset=utf-8",include_bytes!("ui/app.js")),
                "/appearance.js" => ("text/javascript; charset=utf-8",include_bytes!("ui/appearance.js")),
                "/concasseur.png" => ("image/png",include_bytes!("ui/concasseur.png")),
                "/style.css" => ("text/css; charset=utf-8",include_bytes!("ui/style.css")),
                "/craft-view.css" => ("text/css; charset=utf-8",include_bytes!("ui/craft-view.css")),
                "/history.css" => ("text/css; charset=utf-8",include_bytes!("ui/history.css")),
                "/result-effects.css" => ("text/css; charset=utf-8",include_bytes!("ui/result-effects.css")),
                "/glass.css" => ("text/css; charset=utf-8",include_bytes!("ui/glass.css")),
                "/fonts/bricolage.woff2" => ("font/woff2", include_bytes!("ui/fonts/bricolage.woff2")),
                "/fonts/atkinson.woff2" => ("font/woff2", include_bytes!("ui/fonts/atkinson.woff2")),
                "/result-effects.js" => ("text/javascript; charset=utf-8",include_bytes!("ui/result-effects.js")),
                _ => return Response::builder().status(404).body(Cow::Borrowed(&[][..])).unwrap()
            };
            Response::builder().header("Content-Type",mime).header("Content-Security-Policy",
                "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self' data: https://api.dofusdu.de; form-action 'none'; base-uri 'none'")
                .body(Cow::Borrowed(bytes)).unwrap()
        })
        .with_url("atelier://localhost/index.html")
        .with_transparent(true)
        .with_navigation_handler(|url| url == format!("{PAGE}/index.html") || url == "atelier://localhost/index.html")
        .with_new_window_req_handler(|_,_| wry::NewWindowResponse::Deny)
        .with_ipc_handler(move |req| {
            if req.uri().host() == Some("atelier.localhost") {
                if let Ok(value) = serde_json::from_str(req.body()) { let _ = ipc.send_event(Signal::Message(value)); }
            }
        }).build(&window)?;
    let search = searches(dir.clone(), events.create_proxy());
    let recipe = recipes(dir.clone(), events.create_proxy());
    let scanner=scan::worker(events.create_proxy());let mut hotkey_slot = 0;
    let mut key_available = register_hotkey(&window, HOTKEY_IDS[hotkey_slot], store.hotkey());
    window.set_visible(true);
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                let size = if compact { expanded_size } else { logical_size(&window) };
                match store.resize_window(size) {
                    Ok(()) => *flow=ControlFlow::Exit,
                    Err(message) => post(&view,json!({"action":"error","message":message})),
                }
            }
            Event::UserEvent(Signal::Search(value)) => post(&view,value),
            Event::UserEvent(Signal::Toggle) => {
                let restore = window.is_minimized();
                window.set_minimized(!restore);
                if restore { window.set_focus(); }
            }
            Event::UserEvent(Signal::Message(mut m)) => {
                let action = m["action"].as_str().unwrap_or("");
                let result = match action {
                    "scan-config"|"scan-test"=>{let _=scanner.send(m.clone());Ok(())},
                    "ready" => {
                        send_state(&view,&store,&dir);
                        post(&view,json!({"action":"hotkey","key":store.hotkey().to_string(),"available":key_available}));
                        Ok(())
                    }
                    "set-hotkey" => {
                        let requested: Option<char> = m["key"].as_str().and_then(|key| key.parse().ok()).filter(|key| store::Store::valid_hotkey(*key));
                        if let Some(key) = requested.filter(|key| *key != store.hotkey() || !key_available) {
                            let next = 1-hotkey_slot;
                            if register_hotkey(&window,HOTKEY_IDS[next],key) {
                                match store.set_hotkey(key) {
                                    Ok(()) => {
                                        if key_available { unsafe { UnregisterHotKey(window.hwnd() as _,HOTKEY_IDS[hotkey_slot]) }; }
                                        hotkey_slot = next;
                                        key_available = true;
                                    }
                                    Err(message) => {
                                        unsafe { UnregisterHotKey(window.hwnd() as _,HOTKEY_IDS[next]) };
                                        post(&view,json!({"action":"error","message":message}));
                                    }
                                }
                            } else { post(&view,json!({"action":"hotkey-conflict","key":key.to_string()})); }
                        }
                        post(&view,json!({"action":"hotkey","key":store.hotkey().to_string(),"available":key_available}));
                        Ok(())
                    }
                    "search" => {
                        let q = m["query"].as_str().unwrap_or("").chars().take(200).collect();
                        let _ = search.send((q,m["request"].as_u64().unwrap_or(0)));
                        Ok(())
                    }
                    "recipe" => {
                        if let Some(id) = m["itemId"].as_u64().filter(|id| *id != 0) {
                            let _ = recipe.send((id, m["request"].as_u64().unwrap_or(0)));
                        }
                        Ok(())
                    }
                    "save" => {
                        let id = m["itemId"].as_u64().unwrap_or(0);
                        if let Some(url) = catalogue::saved_icon_url(id,&dir) { m["icon"] = json!(url); }
                        store.save(&m).map(|_| send_state(&view,&store,&dir))
                    }
                    "clear-history" => {
                        match store.clear_history() {
                            Ok(()) => {
                                send_state(&view,&store,&dir);
                                post(&view,json!({"action":"history-cleared"}));
                            }
                            Err(message) => post(&view,json!({"action":"clear-history-error","message":message})),
                        }
                        Ok(())
                    }
                    "delete-sessions" | "add-sale" => {
                        let result = if action == "delete-sessions" {
                            let ids = m["ids"].as_array()
                                .and_then(|values| values.iter().map(Value::as_str).collect::<Option<Vec<_>>>());
                            match ids {
                                Some(ids) => store.delete_sessions(&ids),
                                None => Err("Sélection de brisages invalide.".into()),
                            }
                        } else { store.add_sale(&m) };
                        match result {
                            Ok(()) => {
                                send_state(&view,&store,&dir);
                                post(&view,json!({"action":"history-action-done","kind":action,"id":m["id"],"ids":m["ids"]}));
                            }
                            Err(message) => post(&view,json!({"action":"history-action-error","message":message})),
                        }
                        Ok(())
                    }
                    "export-backup" | "restore-backup" => {
                        let saving = action == "export-backup";
                        backup_path(&window,saving).and_then(|path| {
                            let Some(path) = path else { return Ok(()) };
                            let message = if saving {
                                store.export_backup(&path)?;
                                "Sauvegarde enregistrée.".into()
                            } else {
                                let count = store.restore_backup(&path)?;
                                send_state(&view,&store,&dir);
                                format!("{count} brisage(s) ajouté(s) depuis la sauvegarde.")
                            };
                            post(&view,json!({"action":"notice","message":message}));
                            Ok(())
                        })
                    }
                    "opacity" => {
                        let value = m["value"].as_u64().unwrap_or(0);
                        store.opacity(value)
                    }
                    "compact" => {
                        let requested = m["value"].as_bool().unwrap_or(false);
                        if requested != compact {
                            if requested { expanded_size = logical_size(&window); }
                            compact = requested;
                            resize(&window, compact, expanded_size);
                        }
                        Ok(())
                    }
                    "resize-to" => {
                        if !compact {
                            let width = m["width"].as_i64().unwrap_or(i64::from(MIN_WIDTH)).clamp(i64::from(MIN_WIDTH),8192);
                            let height = m["height"].as_i64().unwrap_or(i64::from(MIN_HEIGHT)).clamp(i64::from(MIN_HEIGHT),8192);
                            window.set_inner_size(LogicalSize::new(width as u32, height as u32));
                        }
                        Ok(())
                    }
                    "resize-step" => {
                        if !compact {
                            let [w,h] = logical_size(&window);
                            let step = |key| m[key].as_i64().unwrap_or(0).clamp(-1,1) as i32 * 24;
                            let width = w.saturating_add_signed(step("x")).clamp(MIN_WIDTH,8192);
                            let height = h.saturating_add_signed(step("y")).clamp(MIN_HEIGHT,8192);
                            resize(&window,false,[width,height]);
                        }
                        Ok(())
                    }
                    "drag" => { let _=window.drag_window(); Ok(()) }
                    "hide" => { window.set_minimized(true); Ok(()) }
                    "close" => {
                        let size = if compact { expanded_size } else { logical_size(&window) };
                        store.resize_window(size).map(|_| *flow=ControlFlow::Exit)
                    }
                    _ => Ok(())
                };
                if let Err(message) = result { post(&view,json!({"action":"error","message":message})); }
            }
            _ => {}
        }
    })
}

fn main() {
    if let Err(error) = run() {
        unsafe {
            MessageBoxW(
                null_mut(),
                wide(&error.to_string()).as_ptr(),
                wide(TITLE).as_ptr(),
                MB_ICONERROR,
            );
        }
    }
}
mod scan;

