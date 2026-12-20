use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const FORMAT: u32 = 1;
const MAX_KAMAS: u64 = 9_007_199_254_740_991; // Entier représentable exactement par JavaScript.

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ingredient {
    name: String,
    quantity: u64,
    unit_price: u64,
    #[serde(default = "one")]
    pack_size: u64,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    priced_at: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Sale {
    amount: u64,
    date: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedPrice {
    name: String,
    server: String,
    price: u64,
    pack_size: u64,
    date: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    id: String,
    item_id: u64,
    name: String,
    icon: String,
    cost: u64,
    gain: u64,
    estimated: bool,
    date: u64,
    #[serde(default)]
    ingredients: Vec<Ingredient>,
    #[serde(default)]
    coefficient: Option<f64>,
    #[serde(default)]
    forecast: Option<u64>,
    #[serde(default)]
    valuation_only: bool,
    #[serde(default)]
    received: u64,
    #[serde(default = "one")]
    item_count: u64,
    #[serde(default)]
    server: String,
    #[serde(default)]
    sales: Vec<Sale>,
}

fn one() -> u64 {
    1
}

#[derive(Clone, Serialize, Deserialize)]
struct Archive {
    version: u32,
    opacity: u64,
    sessions: Vec<Session>,
    #[serde(default)]
    window_size: Option<[u32; 2]>,
    #[serde(default)]
    prices: Vec<SavedPrice>,
    #[serde(default)]
    hotkey: Option<char>,
}

#[derive(Serialize, Deserialize)]
struct Backup {
    format: String,
    sessions: Vec<Session>,
    #[serde(default)]
    prices: Vec<SavedPrice>,
}

const BACKUP_FORMAT: &str = "vibetelier-historique-1";
const BACKUP_LIMIT: u64 = 20 * 1024 * 1024;
const MAX_DATE: u64 = 8_640_000_000_000_000;

impl Session {
    fn cash(&self) -> u64 {
        if self.estimated {
            self.received
        } else {
            self.gain
        }
    }
}

pub struct Store {
    directory: PathBuf,
    archive: Archive,
}

fn timestamp() -> Result<u64, String> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "La date du PC doit être postérieure à 1970.".to_owned())?;
    u64::try_from(elapsed.as_millis()).map_err(|_| "Date du PC invalide.".to_owned())
}

fn amount(message: &Value, key: &str, label: &str) -> Result<u64, String> {
    message[key]
        .as_u64()
        .filter(|value| *value <= MAX_KAMAS)
        .ok_or_else(|| format!("{label} doit être un nombre entier positif ou nul en kamas."))
}

fn validate(session: &Session) -> Result<(), String> {
    if session.name.trim().is_empty()
        || session.name.chars().count() > 200
        || session.name.chars().any(char::is_control)
    {
        return Err("Indique un nom d’objet de 1 à 200 caractères.".into());
    }
    if session.cost > MAX_KAMAS || session.gain > MAX_KAMAS {
        return Err("Ce montant dépasse la précision de l’affichage en kamas.".into());
    }
    if session.forecast.is_some_and(|value| value > MAX_KAMAS) {
        return Err("La prévision dépasse le montant pris en charge.".into());
    }
    if session.valuation_only
        && (!session.estimated || session.received != 0 || !session.sales.is_empty())
    {
        return Err("Indique uniquement la valeur nette estimée des runes.".into());
    }
    if !(1..=99999).contains(&session.item_count) {
        return Err("Indique un nombre d’items de 1 à 99 999.".into());
    }
    if (!session.estimated && session.received != 0) || session.received > MAX_KAMAS - session.gain
    {
        return Err("Vérifie les montants encaissés et estimés.".into());
    }
    if session.ingredients.len() > 100 {
        return Err("Le craft peut contenir jusqu’à 100 lignes.".into());
    }
    if session.coefficient.is_some_and(|value| {
        let centi = value * 100.0;
        !(1.0..=4000.0).contains(&value) || (centi - centi.round()).abs() > 0.000_001
    }) {
        return Err("Indique un coefficient de brisage de 1 à 4 000 %.".into());
    }
    if session.date > MAX_DATE
        || session.server.chars().count() > 40
        || session.server.chars().any(char::is_control)
    {
        return Err("Date ou serveur invalide.".into());
    }
    let dated = session.sales.iter().try_fold(0u64, |sum, sale| {
        if sale.date > MAX_DATE || sale.amount == 0 {
            None
        } else {
            sum.checked_add(sale.amount)
        }
    });
    if session.sales.len() > 10000 || dated.is_none_or(|value| value > session.cash()) {
        return Err("Le total encaissé doit couvrir les ventes déjà enregistrées.".into());
    }
    let mut total = 0u128;
    for ingredient in &session.ingredients {
        if ingredient.name.trim().is_empty()
            || ingredient.name.chars().count() > 80
            || ingredient.name.chars().any(char::is_control)
            || !(1..=MAX_KAMAS).contains(&ingredient.quantity)
            || ingredient.unit_price > MAX_KAMAS
            || !(1..=99999).contains(&ingredient.pack_size)
            || (!ingredient.icon.is_empty()
                && !ingredient
                    .icon
                    .starts_with("https://api.dofusdu.de/dofus3/v1/img/item/"))
        {
            return Err("Vérifie le nom, la quantité et le prix des ingrédients.".into());
        }
        let line = u128::from(ingredient.quantity)
            * u128::from(ingredient.unit_price)
            * u128::from(session.item_count);
        total += line.div_ceil(u128::from(ingredient.pack_size));
        if total > u128::from(MAX_KAMAS) {
            return Err("Le total des ingrédients dépasse le montant pris en charge.".into());
        }
    }
    if !session.ingredients.is_empty() && total != u128::from(session.cost) {
        return Err("Le coût du craft doit correspondre au total des ingrédients.".into());
    }
    if !session.icon.is_empty()
        && ![
            "https://",
            "data:image/png;base64,",
            "data:image/webp;base64,",
            "data:image/jpeg;base64,",
        ]
        .iter()
        .any(|prefix| session.icon.starts_with(prefix))
    {
        return Err("Format d’icône non reconnu.".into());
    }
    Ok(())
}

impl Store {
    pub fn open(dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Impossible d’ouvrir le dossier des sessions : {e}"))?;
        let archive: Archive = match File::open(dir.join("sessions.json")) {
            Ok(file) => serde_json::from_reader(BufReader::new(file))
                .map_err(|e| format!("Le fichier de sessions est illisible : {e}"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Archive {
                version: FORMAT,
                opacity: 95,
                sessions: Vec::new(),
                window_size: None,
                prices: Vec::new(),
                hotkey: None,
            },
            Err(e) => return Err(format!("Impossible de lire les sessions : {e}")),
        };
        if archive.version != FORMAT {
            return Err(format!(
                "Version de l’historique non prise en charge : {}.",
                archive.version
            ));
        }
        if !(50..=100).contains(&archive.opacity) {
            return Err("Opacité enregistrée invalide.".into());
        }
        let mut ids = HashSet::new();
        for session in &archive.sessions {
            validate(session)?;
            if session.id.is_empty() || !ids.insert(&session.id) {
                return Err(
                    "Identifiant de session manquant ou dupliqué dans l’historique.".into(),
                );
            }
        }
        let mut archive = archive;
        if archive.prices.is_empty() {
            for session in &archive.sessions {
                for ingredient in &session.ingredients {
                    Self::record_price(&mut archive.prices, session, ingredient);
                }
            }
        }
        Ok(Self {
            directory: dir.to_owned(),
            archive,
        })
    }

    pub fn state(&self) -> Value {
        let sessions: Vec<_> = self
            .archive
            .sessions
            .iter()
            .rev()
            .map(|session| {
                let mut row = json!(session);
                row["profit"] =
                    json!((session.gain + session.received) as i64 - session.cost as i64);
                row
            })
            .collect();
        json!({ "action": "state", "sessions": sessions, "opacity": self.archive.opacity, "prices":self.archive.prices })
    }

    pub fn save(&mut self, message: &Value) -> Result<(), String> {
        let id = message["id"]
            .as_str()
            .ok_or("Identifiant de session invalide.")?;
        let editing = if id.is_empty() {
            None
        } else {
            Some(
                self.archive
                    .sessions
                    .iter()
                    .position(|row| row.id == id)
                    .ok_or("Cette session ne figure plus dans l’historique.")?,
            )
        };
        let (id, date) = match editing {
            Some(index) => (id.to_owned(), self.archive.sessions[index].date),
            None => {
                let date = timestamp()?;
                (format!("{date}-{}", self.archive.sessions.len()), date)
            }
        };
        let mut session = Session {
            id,
            date,
            forecast: match message.get("forecast") {
                Some(value) => serde_json::from_value(value.clone())
                    .map_err(|_| "Prévision de revente invalide.")?,
                None => None,
            },
            valuation_only: message["valuationOnly"].as_bool().unwrap_or(false),
            server: message["server"].as_str().unwrap_or("").trim().to_owned(),
            sales: editing
                .map(|index| self.archive.sessions[index].sales.clone())
                .unwrap_or_default(),
            received: if message.get("received").is_some() {
                amount(message, "received", "Le total déjà encaissé")?
            } else {
                0
            },
            item_count: if message.get("itemCount").is_some() {
                amount(message, "itemCount", "Le nombre d’items")?
            } else {
                1
            },
            coefficient: match message.get("coefficient") {
                Some(value) => serde_json::from_value(value.clone())
                    .map_err(|_| "Coefficient de brisage invalide.")?,
                None => None,
            },
            ingredients: match message.get("ingredients") {
                Some(value) => serde_json::from_value(value.clone())
                    .map_err(|_| "Détail des ingrédients invalide.")?,
                None => Vec::new(),
            },
            item_id: message["itemId"]
                .as_u64()
                .ok_or("Identifiant d’objet invalide.")?,
            name: message["name"]
                .as_str()
                .ok_or("Indique le nom de l’objet.")?
                .trim()
                .to_owned(),
            icon: message["icon"]
                .as_str()
                .ok_or("Icône invalide.")?
                .to_owned(),
            cost: amount(message, "cost", "Le coût du craft")?,
            gain: amount(message, "gain", "Le retour du brisage")?,
            estimated: message["estimated"]
                .as_bool()
                .ok_or("Choisis un statut pour le brisage.")?,
        };
        validate(&session)?;
        let now = timestamp()?;
        let previous = editing
            .map(|index| &self.archive.sessions[index])
            .filter(|previous| previous.server == session.server);
        for ingredient in &mut session.ingredients {
            ingredient.priced_at = Some(
                previous
                    .and_then(|session| {
                        session
                            .ingredients
                            .iter()
                            .find(|row| {
                                row.name == ingredient.name
                                    && row.unit_price == ingredient.unit_price
                                    && row.pack_size == ingredient.pack_size
                            })
                            .map(|row| row.priced_at.unwrap_or(session.date))
                    })
                    .unwrap_or(now),
            );
        }
        let mut archive = self.archive.clone();
        for ingredient in &session.ingredients {
            Self::record_price(&mut archive.prices, &session, ingredient);
        }
        match editing {
            Some(index) => archive.sessions[index] = session,
            None => archive.sessions.push(session),
        }
        self.commit(archive)
    }

    pub fn clear_history(&mut self) -> Result<(), String> {
        if self.archive.sessions.is_empty() {
            return Ok(());
        }
        let mut archive = self.archive.clone();
        archive.sessions.clear();
        self.commit(archive)
    }

    fn record_price(prices: &mut Vec<SavedPrice>, session: &Session, ingredient: &Ingredient) {
        Self::merge_price(
            prices,
            SavedPrice {
                name: ingredient.name.clone(),
                server: session.server.clone(),
                price: ingredient.unit_price,
                pack_size: ingredient.pack_size,
                date: ingredient.priced_at.unwrap_or(session.date),
            },
        );
    }

    fn merge_price(prices: &mut Vec<SavedPrice>, price: SavedPrice) {
        let key = (price.name.to_lowercase(), price.server.to_lowercase());
        if let Some(old) = prices
            .iter_mut()
            .find(|old| (old.name.to_lowercase(), old.server.to_lowercase()) == key)
        {
            if old.date <= price.date {
                *old = price;
            }
        } else {
            prices.push(price);
        }
    }

    pub fn delete_sessions(&mut self, ids: &[&str]) -> Result<(), String> {
        let ids: HashSet<_> = ids.iter().copied().collect();
        if ids.is_empty() || ids.contains("") {
            return Err("Sélectionne au moins un brisage.".into());
        }
        let mut archive = self.archive.clone();
        let before = archive.sessions.len();
        archive.sessions.retain(|session| !ids.contains(session.id.as_str()));
        if before - archive.sessions.len() != ids.len() {
            return Err("La sélection contient un brisage qui a déjà été supprimé.".into());
        }
        self.commit(archive)
    }

    pub fn add_sale(&mut self, message: &Value) -> Result<(), String> {
        let mut archive = self.archive.clone();
        let session = archive
            .sessions
            .iter_mut()
            .find(|session| Some(session.id.as_str()) == message["id"].as_str())
            .ok_or("Ce brisage ne figure plus dans l’historique.")?;
        if !session.estimated {
            return Err("Ce brisage est déjà entièrement encaissé.".into());
        }
        let amount = amount(message, "amount", "Le montant de la vente")?;
        if amount == 0 {
            return Err("La vente doit être supérieure à zéro.".into());
        }
        let date = message["date"].as_u64().ok_or("Date de vente invalide.")?;
        let total = session
            .cash()
            .checked_add(amount)
            .ok_or("Montant trop élevé.")?;
        let remaining = self::amount(message, "remaining", "La revente restante")?;
        session.sales.push(Sale { amount, date });
        session.estimated = remaining != 0;
        session.gain = if session.estimated { remaining } else { total };
        session.received = if session.estimated { total } else { 0 };
        validate(session)?;
        self.commit(archive)
    }

    pub fn export_backup(&self, path: &Path) -> Result<(), String> {
        let current = self.directory.join("sessions.json");
        if current
            .canonicalize()
            .ok()
            .zip(path.canonicalize().ok())
            .is_some_and(|(active, destination)| active == destination)
            || current == path
        {
            return Err("Choisis un autre fichier que l’historique actif.".into());
        }
        let backup = Backup {
            format: BACKUP_FORMAT.into(),
            sessions: self.archive.sessions.clone(),
            prices: self.archive.prices.clone(),
        };
        let bytes = serde_json::to_vec_pretty(&backup).map_err(|error| error.to_string())?;
        fs::write(path, bytes)
            .map_err(|error| format!("Impossible d’enregistrer la sauvegarde : {error}"))
    }

    pub fn restore_backup(&mut self, path: &Path) -> Result<usize, String> {
        let file = File::open(path).map_err(|error| error.to_string())?;
        let mut bytes = Vec::new();
        file.take(BACKUP_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        if bytes.len() as u64 > BACKUP_LIMIT {
            return Err("Cette sauvegarde dépasse 20 Mo.".into());
        }
        let backup: Backup = serde_json::from_slice(&bytes)
            .map_err(|_| "Ce fichier n’est pas une sauvegarde lisible du Vibetelier.")?;
        if backup.format != BACKUP_FORMAT {
            return Err("Ce format de sauvegarde n’est pas pris en charge.".into());
        }
        let mut archive = self.archive.clone();
        let mut ids: HashSet<_> = archive
            .sessions
            .iter()
            .map(|session| session.id.clone())
            .collect();
        let mut restored = 0;
        for session in backup.sessions {
            validate(&session)?;
            if session.id.is_empty() {
                return Err("Un identifiant de brisage manque dans la sauvegarde.".into());
            }
            if ids.insert(session.id.clone()) {
                archive.sessions.push(session);
                restored += 1;
            }
        }
        for price in backup.prices {
            if price.date > MAX_DATE
                || price.price > MAX_KAMAS
                || !(1..=99999).contains(&price.pack_size)
                || price.name.trim().is_empty()
                || price.name.chars().count() > 80
                || price.server.chars().count() > 40
                || price.name.chars().any(char::is_control)
                || price.server.chars().any(char::is_control)
            {
                return Err("Un prix enregistré est invalide.".into());
            }
            Self::merge_price(&mut archive.prices, price);
        }
        self.commit(archive)?;
        Ok(restored)
    }

    pub fn opacity(&mut self, value: u64) -> Result<(), String> {
        if !(50..=100).contains(&value) {
            return Err("L’opacité doit être comprise entre 50 et 100 %.".into());
        }
        if value == self.archive.opacity {
            return Ok(());
        }
        let mut archive = self.archive.clone();
        archive.opacity = value;
        self.commit(archive)
    }

    pub fn hotkey(&self) -> char {
        self.archive
            .hotkey
            .filter(|key| Self::valid_hotkey(*key))
            .unwrap_or('B')
    }

    pub fn valid_hotkey(key: char) -> bool {
        matches!(key, 'B' | 'J' | 'K' | 'U')
    }

    pub fn set_hotkey(&mut self, key: char) -> Result<(), String> {
        if !Self::valid_hotkey(key) {
            return Err("Raccourci invalide.".into());
        }
        if self.hotkey() == key {
            return Ok(());
        }
        let mut archive = self.archive.clone();
        archive.hotkey = Some(key);
        self.commit(archive)
    }

    pub fn window_size(&self) -> [u32; 2] {
        self.archive.window_size.unwrap_or([420, 540])
    }

    pub fn resize_window(&mut self, size: [u32; 2]) -> Result<(), String> {
        if self.window_size() == size {
            return Ok(());
        }
        let mut archive = self.archive.clone();
        archive.window_size = Some(size);
        self.commit(archive)
    }

    fn commit(&mut self, archive: Archive) -> Result<(), String> {
        // The host holds a single-instance lock. Keep the staging file on the same
        // volume so rename replaces the entire previous snapshot in one operation.
        let temporary = self.directory.join("sessions.json.tmp");
        let result = (|| -> Result<(), Box<dyn std::error::Error>> {
            let mut writer = BufWriter::new(File::create(&temporary)?);
            serde_json::to_writer(&mut writer, &archive)?;
            writer.flush()?;
            writer.get_ref().sync_all()?;
            drop(writer);
            fs::rename(&temporary, self.directory.join("sessions.json"))?;
            Ok(())
        })();
        result.map_err(|e| format!("Échec de la sauvegarde des sessions : {e}"))?;
        self.archive = archive;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "atelier-brisage-test-{}-{}-{}",
                std::process::id(),
                timestamp().unwrap(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample() -> Value {
        json!({"id":"","itemId":2411,"name":"Coiffe du Bouftou","icon":"",
               "cost":320000,"gain":470000,"estimated":true})
    }

    #[test]
    fn valuation_records_keep_the_forecast_and_decimal_coefficient() {
        let dir = Scratch::new();
        let mut store = Store::open(&dir.0).unwrap();
        let mut item = sample();
        item["valuationOnly"] = json!(true);
        item["forecast"] = json!(410000);
        item["coefficient"] = json!(74.97);
        store.save(&item).unwrap();
        let saved = Store::open(&dir.0).unwrap().state();
        assert_eq!(saved["sessions"][0]["forecast"], 410000);
        assert_eq!(saved["sessions"][0]["coefficient"], 74.97);
        assert_eq!(saved["sessions"][0]["profit"], 150000);
        assert_eq!(saved["sessions"][0]["valuationOnly"], true);
        item["coefficient"] = json!(74.975);
        assert!(store.save(&item).is_err());
        item["coefficient"] = json!(75);
        item["received"] = json!(1);
        assert!(store.save(&item).is_err());
    }

    #[test]
    fn batch_deletion_is_atomic_and_keeps_unselected_sessions() {
        let dir = Scratch::new();
        let mut store = Store::open(&dir.0).unwrap();
        for _ in 0..3 {
            store.save(&sample()).unwrap();
        }
        let before = store.state();
        let sessions = before["sessions"].as_array().unwrap();
        let first = sessions[0]["id"].as_str().unwrap();
        let last = sessions[2]["id"].as_str().unwrap();
        assert!(store.delete_sessions(&[first, "missing"]).is_err());
        assert_eq!(store.state()["sessions"], before["sessions"]);
        store.delete_sessions(&[first, last]).unwrap();
        let after = Store::open(&dir.0).unwrap().state();
        assert_eq!(after["sessions"], json!([sessions[1]]));
    }

    #[test]
    fn backup_round_trip_preserves_sales_prices_and_unrelated_sessions() {
        let dir = Scratch::new();
        let mut store = Store::open(&dir.0).unwrap();
        let mut item = sample();
        item["cost"] = json!(153);
        item["server"] = json!("Draconiros");
        item["ingredients"] =
            json!([{"name":"Cuir","quantity":1,"unitPrice":15250,"packSize":100}]);
        store.save(&item).unwrap();
        let session = store.state()["sessions"][0].clone();
        store
            .add_sale(&json!({"id":session["id"],"amount":100,"remaining":50,"date":100}))
            .unwrap();
        let path = dir.0.join("sauvegarde.json");
        store.export_backup(&path).unwrap();
        assert_eq!(store.restore_backup(&path).unwrap(), 0);
        store
            .delete_sessions(&[session["id"].as_str().unwrap()])
            .unwrap();
        assert_eq!(store.state()["sessions"].as_array().unwrap().len(), 0);
        assert_eq!(store.state()["prices"][0]["packSize"], 100);
        store.save(&sample()).unwrap();
        assert_eq!(store.restore_backup(&path).unwrap(), 1);
        let saved = Store::open(&dir.0).unwrap().state();
        assert_eq!(saved["sessions"].as_array().unwrap().len(), 2);
        let restored = saved["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == session["id"])
            .unwrap();
        assert_eq!(restored["received"], 100);
        assert_eq!(restored["gain"], 50);
        assert_eq!(restored["sales"][0]["date"], 100);
    }

    #[test]
    fn legacy_sessions_open_and_accept_a_partial_sale_and_lot_cost() {
        let dir = Scratch::new();
        let mut old = sample();
        old["id"] = json!("legacy");
        old["date"] = json!(1);
        fs::write(
            dir.0.join("sessions.json"),
            json!({
                "version":1,"opacity":95,"sessions":[old]
            })
            .to_string(),
        )
        .unwrap();

        let mut store = Store::open(&dir.0).unwrap();
        let mut entry = store.state()["sessions"][0].clone();
        assert_eq!(entry["received"], 0);
        assert_eq!(entry["itemCount"], 1);
        entry["received"] = json!(160000);
        entry["itemCount"] = json!(3);
        entry["ingredients"] = json!([{"name":"Corne","quantity":4,"unitPrice":80000}]);
        assert!(store.save(&entry).is_err());
        entry["cost"] = json!(960000);
        store.save(&entry).unwrap();
        let saved = Store::open(&dir.0).unwrap().state();
        assert_eq!(saved["sessions"][0]["received"], 160000);
        assert_eq!(saved["sessions"][0]["itemCount"], 3);
    }

    #[test]
    fn history_reopens_and_edit_keeps_identity_date_and_order() {
        let dir = Scratch::new();
        let mut store = Store::open(&dir.0).unwrap();
        store.save(&sample()).unwrap();
        let mut first = store.state()["sessions"][0].clone();
        assert_eq!(first["profit"], 150000);
        store.save(&sample()).unwrap();
        first["estimated"] = json!(false);
        first["gain"] = json!(250000);
        store.save(&first).unwrap();
        store.opacity(78).unwrap();
        let saved = Store::open(&dir.0).unwrap().state();
        assert_eq!(saved["opacity"], 78);
        let list = saved["sessions"].as_array().unwrap();
        assert_eq!(list.len(), 2);
        assert_ne!(list[0]["id"], list[1]["id"]);
        assert_eq!(list[1]["id"], first["id"]);
        assert_eq!(list[1]["date"], first["date"]);
        assert_eq!(list[1]["estimated"], false);
        assert_eq!(list[1]["profit"], -70000);
    }

    #[test]
    fn invalid_input_and_failed_save_preserve_last_good_state() {
        let dir = Scratch::new();
        let mut store = Store::open(&dir.0).unwrap();
        store.save(&sample()).unwrap();
        let original = store.state();
        for (key, value) in [
            ("name", json!("  ")),
            ("cost", json!(-1)),
            ("cost", json!(1.5)),
            ("gain", json!(MAX_KAMAS + 1)),
            ("id", json!("unknown")),
        ] {
            let mut bad = sample();
            bad[key] = value;
            assert!(store.save(&bad).is_err());
        }
        assert!(store.opacity(10).is_err());
        fs::create_dir(dir.0.join("sessions.json.tmp")).unwrap();
        assert!(store.save(&sample()).is_err());
        assert_eq!(store.state(), original);
        assert_eq!(Store::open(&dir.0).unwrap().state(), original);
    }

    #[test]
    fn broken_history_is_never_overwritten_at_startup() {
        let dir = Scratch::new();
        let path = dir.0.join("sessions.json");
        fs::write(&path, b"incomplete").unwrap();
        assert!(Store::open(&dir.0).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"incomplete");
    }
}
