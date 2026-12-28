//! OpenStreetMap's tiles under the weather's rain map (RainMap.tsx). Fetched here rather than by the page, so each request carries
//! a User-Agent naming Crest, as OpenStreetMap's tile usage policy asks, and kept in memory for up to a day, so the map shown
//! again, here or in a bar, asks for nothing new.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;

use crate::http::Shared;
use crate::net_error;

const USER_AGENT: &str = concat!("Crest/", env!("CARGO_PKG_VERSION"), " (+https://github.com/andrealo20/crest)");
/// Tiles change slowly; OpenStreetMap asks apps to keep them at least this long.
const KEEP: Duration = Duration::from_secs(24 * 3600);
/// A map is 16 tiles at most (rain.ts `mapTiles`): room for your place and the eight cities (cities.ts) at one radius, a few MB.
const MAX_TILES: usize = 9 * 16;
/// A tile is a few tens of kB; anything far bigger is not one.
const MAX_BYTES: usize = 1 << 20;

static TILES: LazyLock<Mutex<HashMap<(u8, u32, u32), (Instant, String)>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// The tile's address, or None for one OpenStreetMap does not have (the zooms the map uses, inside the world).
fn tile_url(z: u8, x: u32, y: u32) -> Option<String> {
    let n = 1u32 << z.min(31);
    (z <= 19 && x < n && y < n).then(|| format!("https://tile.openstreetmap.org/{z}/{x}/{y}.png"))
}

/// One tile as a data URL for an `<img>`: from memory within KEEP, else from OpenStreetMap.
#[tauri::command]
pub async fn map_tile(z: u8, x: u32, y: u32) -> Result<String, String> {
    let url = tile_url(z, x, y).ok_or("bad-tile")?;
    if let Some((at, data)) = TILES.lock().unwrap().get(&(z, x, y)) {
        if at.elapsed() < KEEP {
            return Ok(data.clone());
        }
    }
    static CLIENT: Shared = Shared::new(|| reqwest::Client::builder().timeout(Duration::from_secs(10)).user_agent(USER_AGENT));
    let client = CLIENT.get().map_err(|_| "failed")?;
    let res = client.get(&url).send().await.map_err(net_error)?;
    if !res.status().is_success() {
        return Err(format!("status-{}", res.status().as_u16()));
    }
    let bytes = res.bytes().await.map_err(net_error)?;
    // A PNG starts with these eight bytes; anything else is not drawn.
    if bytes.len() > MAX_BYTES || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("not-png".into());
    }
    let data = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes));
    let mut tiles = TILES.lock().unwrap();
    if tiles.len() >= MAX_TILES {
        tiles.retain(|_, (at, _)| at.elapsed() < KEEP);
        // Still full: drop the oldest.
        if tiles.len() >= MAX_TILES {
            if let Some(oldest) = tiles.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| *k) {
                tiles.remove(&oldest);
            }
        }
    }
    tiles.insert((z, x, y), (Instant::now(), data.clone()));
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_tiles_inside_the_world_at_osms_zooms_have_an_address() {
        assert_eq!(tile_url(9, 255, 170).as_deref(), Some("https://tile.openstreetmap.org/9/255/170.png"));
        assert_eq!(tile_url(0, 0, 0).as_deref(), Some("https://tile.openstreetmap.org/0/0/0.png"));
        assert!(tile_url(9, 512, 0).is_none() && tile_url(9, 0, 512).is_none());
        assert!(tile_url(20, 0, 0).is_none() && tile_url(255, 0, 0).is_none());
    }

    #[test]
    fn the_user_agent_names_crest_and_its_version() {
        assert!(USER_AGENT.starts_with("Crest/") && USER_AGENT.contains("github.com/andrealo20/crest"));
    }
}
