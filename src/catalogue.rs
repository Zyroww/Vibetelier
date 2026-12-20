use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{mpsc, Mutex, OnceLock},
};

const API: &str = "https://api.dofusdu.de/dofus3/v1/fr/items/equipment/search";
const ICONS: &str = "https://api.dofusdu.de/dofus3/v1/img/item/";
const LIMIT: usize = 8;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    item_id: u64,
    name: String,
    icon: String,
}

fn normalized(s: &str) -> String {
    let mut result = String::new();
    for c in s.chars().flat_map(char::to_lowercase) {
        match c {
            'à' | 'â' | 'ä' => result.push('a'),
            'é' | 'è' | 'ê' | 'ë' => result.push('e'),
            'î' | 'ï' => result.push('i'),
            'ô' | 'ö' => result.push('o'),
            'û' | 'ù' | 'ü' => result.push('u'),
            'ç' => result.push('c'),
            'œ' => result.push_str("oe"),
            c if c.is_alphanumeric() => result.push(c),
            _ if !result.ends_with(' ') => result.push(' '),
            _ => {}
        }
    }
    result.trim().to_owned()
}

fn snapshot() -> &'static [(Item, String)] {
    static ITEMS: OnceLock<Vec<(Item, String)>> = OnceLock::new();
    ITEMS.get_or_init(|| {
        let items: Vec<Item> = serde_json::from_str(include_str!("catalogue.fr.json"))
            .expect("catalogue français embarqué invalide");
        items
            .into_iter()
            .map(|item| {
                let key = normalized(&item.name);
                (item, key)
            })
            .collect()
    })
}

fn rank(name: &str, query: &str) -> Option<(u8, usize)> {
    let score = if name == query {
        0
    } else if name.starts_with(query) {
        1
    } else if name.split_whitespace().any(|word| word.starts_with(query)) {
        2
    } else if query.split_whitespace().all(|word| name.contains(word)) {
        3
    } else {
        return None;
    };
    Some((score, name.len()))
}

fn extras(directory: &Path) -> Vec<Item> {
    fs::read(directory.join("catalogue-ajouts.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn remember(items: &[Item], directory: &Path) {
    static LOCK: Mutex<()> = Mutex::new(());
    let Ok(_lock) = LOCK.lock() else { return };
    let mut merged: HashMap<_, _> = extras(directory)
        .into_iter()
        .map(|item| (item.item_id, item))
        .collect();
    for item in items {
        merged.insert(item.item_id, item.clone());
    }
    if let Ok(bytes) = serde_json::to_vec(&merged.into_values().collect::<Vec<_>>()) {
        let tmp = directory.join("catalogue-ajouts.tmp");
        if fs::create_dir_all(directory).is_ok() && fs::write(&tmp, bytes).is_ok() {
            let _ = fs::rename(tmp, directory.join("catalogue-ajouts.json"));
        }
    }
}

fn local_search(query: &str, directory: &Path) -> Vec<Item> {
    let additional = extras(directory);
    let mut matches: Vec<_> = snapshot()
        .iter()
        .filter_map(|(item, key)| rank(key, query).map(|score| (score, item)))
        .chain(
            additional
                .iter()
                .filter_map(|item| rank(&normalized(&item.name), query).map(|score| (score, item))),
        )
        .collect();
    matches.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.name.cmp(&b.1.name)));
    let mut found = Vec::new();
    for (_, item) in matches {
        if !found
            .iter()
            .any(|saved: &Item| saved.item_id == item.item_id)
        {
            found.push(item.clone());
            if found.len() == LIMIT {
                break;
            }
        }
    }
    found
}

fn curl() -> Command {
    let mut cmd = Command::new("curl.exe");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    cmd.args([
        "--disable",
        "--proto",
        "=https",
        "--silent",
        "--show-error",
        "--connect-timeout",
        "2",
        "--max-time",
        "4",
    ]);
    cmd
}

#[derive(Deserialize)]
struct ApiItem {
    ankama_id: u64,
    name: String,
    image_urls: ApiImages,
}
#[derive(Deserialize)]
struct ApiImages {
    icon: Option<String>,
}

const ITEMS_API: &str = "https://api.dofusdu.de/dofus3/v1/fr/items";

#[derive(Deserialize)]
struct RecipeLine {
    item_ankama_id: u64,
    item_subtype: String,
    quantity: u64,
}

#[derive(Deserialize)]
struct EquipmentRecipe {
    recipe: Option<Vec<RecipeLine>>,
}

fn fetch_item<T: serde::de::DeserializeOwned>(category: &str, id: u64) -> Result<T, String> {
    let url = format!("{ITEMS_API}/{category}/{id}");
    let output = curl()
        .args(["--fail", "--max-filesize", "524288", &url])
        .output()
        .map_err(|_| "Impossible de joindre DofusDude.")?;
    if !output.status.success() {
        return Err("DofusDude ne répond pas pour cette recette.".into());
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "Réponse de recette illisible.".into())
}

fn fetch_ingredient(line: RecipeLine) -> Result<(Item, u64), String> {
    let category = match line.item_subtype.as_str() {
        "resources" => "resources",
        "equipment" => "equipment",
        "consumables" => "consumables",
        "quest" => "quest",
        "cosmetics" => "cosmetics",
        "mounts" => "mounts",
        _ => return Err("La recette contient une catégorie inconnue.".into()),
    };
    let data: ApiItem = fetch_item(category, line.item_ankama_id)?;
    let item = Item {
        item_id: data.ankama_id,
        name: data.name,
        icon: data
            .image_urls
            .icon
            .filter(|url| icon_file_name(url).is_some())
            .unwrap_or_default(),
    };
    Ok((item, line.quantity))
}

fn fetch_recipe(id: u64, directory: &Path) -> Result<serde_json::Value, String> {
    let equipment: EquipmentRecipe = fetch_item("equipment", id)?;
    let lines = equipment.recipe.unwrap_or_default();
    if lines.len() > 32 {
        return Err("Cette recette dépasse le nombre de lignes pris en charge.".into());
    }
    let rows = std::thread::scope(|scope| {
        let jobs: Vec<_> = lines
            .into_iter()
            .map(|line| scope.spawn(move || fetch_ingredient(line)))
            .collect();
        jobs.into_iter()
            .map(|job| {
                job.join()
                    .map_err(|_| "Erreur de lecture d’un ingrédient.")?
            })
            .collect::<Result<Vec<_>, _>>()
    })?;
    queue_icons(
        &rows
            .iter()
            .map(|(item, _)| item.clone())
            .collect::<Vec<_>>(),
        directory,
    );
    Ok(serde_json::Value::Array(rows.into_iter().map(|(item, quantity)| {
        serde_json::json!({"itemId":item.item_id,"name":item.name,"quantity":quantity,"icon":item.icon})
    }).collect()))
}

pub fn recipe(id: u64, directory: &Path) -> Result<serde_json::Value, String> {
    let folder = directory.join("recettes");
    let file = folder.join(format!("{id}.json"));
    let cached = fs::read(&file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let fresh = fs::metadata(&file)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age.as_secs() < 86_400);
    if let Some(value) = cached.as_ref().filter(|_| fresh) {
        return Ok(serde_json::Value::clone(value));
    }
    match fetch_recipe(id, directory) {
        Ok(value) => {
            let temp = file.with_extension("tmp");
            if fs::create_dir_all(folder).is_ok() && fs::write(&temp, value.to_string()).is_ok() {
                let _ = fs::rename(temp, file);
            }
            Ok(value)
        }
        Err(error) => cached.ok_or(error),
    }
}

fn online_search(query: &str) -> Result<Vec<Item>, String> {
    let output = curl()
        .args([
            "--get",
            "--data-urlencode",
            &format!("query={query}"),
            "--data-urlencode",
            "limit=8",
            "--max-filesize",
            "524288",
            "--write-out",
            "\n%{http_code}",
            API,
        ])
        .output()
        .map_err(|_| "La recherche en ligne nécessite curl.exe.".to_owned())?;
    let body = String::from_utf8_lossy(&output.stdout);
    let (json, code) = body.rsplit_once('\n').unwrap_or(("", ""));
    if !output.status.success() || !matches!(code, "200" | "404") {
        return Err("Catalogue en ligne indisponible. Tu peux saisir le nom de l’item.".into());
    }
    if code == "404" {
        return Ok(Vec::new());
    }
    let rows: Vec<ApiItem> =
        serde_json::from_str(json).map_err(|_| "Réponse du catalogue illisible.".to_owned())?;
    Ok(rows
        .into_iter()
        .map(|row| Item {
            item_id: row.ankama_id,
            name: row.name,
            icon: row
                .image_urls
                .icon
                .filter(|url| icon_file_name(url).is_some())
                .unwrap_or_default(),
        })
        .collect())
}

/// French equipment names, with a bundled index for immediate offline search.
pub fn search(query: &str, directory: &Path) -> Result<String, String> {
    let key = normalized(query);
    if key.chars().count() < 2 {
        return Ok("[]".into());
    }
    if query.len() > 400 {
        return Err("Nom d’item trop long.".into());
    }
    let mut found = local_search(&key, directory);
    if found.is_empty() {
        found = online_search(query.trim())?;
        if !found.is_empty() {
            remember(&found, directory);
        }
    }
    queue_icons(&found, directory);
    serde_json::to_string(&found).map_err(|err| err.to_string())
}

pub fn icon_url(item_id: u64) -> Option<String> {
    snapshot()
        .iter()
        .find(|(item, _)| item.item_id == item_id)
        .map(|(item, _)| item.icon.clone())
}

pub fn saved_icon_url(item_id: u64, directory: &Path) -> Option<String> {
    icon_url(item_id).or_else(|| {
        extras(directory)
            .into_iter()
            .find(|item| item.item_id == item_id)
            .map(|item| item.icon)
    })
}

fn icon_file_name(url: &str) -> Option<&str> {
    let name = url.strip_prefix(ICONS)?;
    let id = name.strip_suffix("-64.png")?;
    if !id.is_empty() && id.len() <= 16 && id.bytes().all(|b| b.is_ascii_digit()) {
        Some(name)
    } else {
        None
    }
}

type IconJobs = (PathBuf, Vec<String>);
fn queue_icons(items: &[Item], directory: &Path) {
    static QUEUE: OnceLock<mpsc::SyncSender<IconJobs>> = OnceLock::new();
    let sender = QUEUE.get_or_init(|| {
        let (send, receive) = mpsc::sync_channel::<IconJobs>(2);
        std::thread::spawn(move || {
            while let Ok((dir, urls)) = receive.recv() {
                if fs::create_dir_all(&dir).is_err() {
                    continue;
                }
                for url in urls {
                    let Some(name) = icon_file_name(&url) else {
                        continue;
                    };
                    let path = dir.join(name);
                    if path.is_file() {
                        continue;
                    }
                    let output = curl()
                        .args(["--fail", "--max-filesize", "131072", &url])
                        .output();
                    let Ok(output) = output else { break };
                    if !output.status.success() {
                        break;
                    }
                    if output.stdout.starts_with(b"\x89PNG\r\n\x1a\n") {
                        let tmp = path.with_extension("tmp");
                        if fs::write(&tmp, &output.stdout).is_ok() {
                            let _ = fs::rename(tmp, path);
                        }
                    }
                }
            }
        });
        send
    });
    let dir = directory.join("icones");
    let urls: Vec<_> = items
        .iter()
        .filter(|item| icon_file_name(&item.icon).is_some_and(|name| !dir.join(name).is_file()))
        .map(|item| item.icon.clone())
        .collect();
    if !urls.is_empty() {
        let _ = sender.try_send((dir, urls));
    }
}

pub fn icon_src(icon: &str, directory: &Path) -> String {
    let Some(name) = icon_file_name(icon) else {
        return String::new();
    };
    match fs::read(directory.join("icones").join(name)) {
        Ok(bytes) if bytes.len() <= 131072 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") => {
            format!("data:image/png;base64,{}", base64(&bytes))
        }
        _ => icon.to_owned(),
    }
}

pub(crate) fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let bits = u32::from_be_bytes([
            0,
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ]);
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            encoded.push(if i <= chunk.len() {
                DIGITS[((bits >> shift) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn french_snapshot_and_names_are_usable_offline() {
        let found = local_search("coiffe du bouftou", Path::new("unused"));
        assert_eq!(found[0].item_id, 2411);
        assert_eq!(normalized("Épée d’Ha"), "epee d ha");
        assert_eq!(
            icon_url(2411).as_deref().and_then(icon_file_name),
            Some("16041-64.png")
        );
        assert!(snapshot().len() > 4000);
    }
    #[test]
    fn exact_icon_paths_and_base64_padding() {
        assert!(icon_file_name(&format!("{ICONS}../42-64.png")).is_none());
        assert_eq!(base64(b"a"), "YQ==");
        assert_eq!(base64(b"ab"), "YWI=");
        assert_eq!(base64(b"abc"), "YWJj");
    }
}

