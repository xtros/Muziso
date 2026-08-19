use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;
use serde_json::Value;

pub async fn resolve_spotify_url(app: &AppHandle, url: &str, opt_title: Option<&str>, opt_artist: Option<&str>) -> Result<String, String> {
    let clean_url = url.trim();
    let track_id = clean_url
        .replace("sp-", "")
        .split("spotify.com/track/")
        .last()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();

    let full_spotify_url = if track_id.starts_with("http") {
        track_id.clone()
    } else {
        format!("https://open.spotify.com/track/{}", track_id)
    };

    println!("Spotify: Resolving track ID: {} (title: {:?}, artist: {:?})", track_id, opt_title, opt_artist);

    // Strategy 1: Ultra-fast JioSaavn 320kbps resolution (<150ms) when title & artist are provided
    if let (Some(t), Some(a)) = (opt_title, opt_artist) {
        if !t.is_empty() {
            let exact_query = format!("{} {}", t, a);
            println!("Spotify Direct: Fast JioSaavn 320kbps query for '{}'", exact_query);
            if let Ok(url) = crate::aggregator::jiosaavn::resolve_jiosaavn(&exact_query).await {
                return Ok(url);
            }
            if let Ok(url) = crate::aggregator::resolver::resolve_youtube_search(&exact_query, Some(t), Some(a)).await {
                return Ok(url);
            }
        }
    }

    // Strategy 2: Fast Public oEmbed metadata resolution (<50ms)
    let oembed_url = format!("https://open.spotify.com/oembed?url=https://open.spotify.com/track/{}", track_id);
    let http_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(600))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .build()
        .unwrap_or_default();

    if let Ok(resp) = http_client.get(&oembed_url).send().await {
        if let Ok(json) = resp.json::<Value>().await {
            let title = json["title"].as_str().unwrap_or("").to_string();
            let artist = json["author_name"].as_str().unwrap_or("").to_string();
            if !title.is_empty() {
                println!("Spotify oEmbed (<50ms): Resolved track '{}' by '{}'", title, artist);
                let exact_query = format!("{} {}", title, artist);
                if let Ok(url) = crate::aggregator::jiosaavn::resolve_jiosaavn(&exact_query).await {
                    return Ok(url);
                }
                return crate::aggregator::resolver::resolve_youtube_search(&exact_query, Some(&title), Some(&artist)).await;
            }
        }
    }

    // Strategy 3: Try spotiflac-cli sidecar for lossless FLAC stream
    let temp_dir = std::env::temp_dir().join("muziso_spotify");
    let _ = std::fs::create_dir_all(&temp_dir);

    if let Ok(cmd) = app.shell().sidecar("spotiflac-cli") {
        let sidecar_command = cmd
            .arg(&full_spotify_url)
            .arg(temp_dir.to_string_lossy().to_string());

        if let Ok(Ok(output)) = tokio::time::timeout(std::time::Duration::from_millis(1000), sidecar_command.output()).await {
            if output.status.success() {
                let output_str = String::from_utf8_lossy(&output.stdout);
                let json_line = output_str.lines().filter(|l| l.trim().starts_with('{')).last().unwrap_or(&output_str);

                if let Ok(parsed) = serde_json::from_str::<Value>(json_line) {
                    if let Some(true) = parsed["success"].as_bool() {
                        if let Some(file_path) = parsed["file"].as_str() {
                            println!("Spotify: Successfully downloaded via spotiflac-cli");
                            return Ok(format!("file:///{}", file_path.replace("\\", "/")));
                        }
                    }
                }
            }
        }
    }

    // Strategy 3: Query Spotify Web API for metadata fallback
    println!("Spotify: Sidecar unavailable. Querying Spotify Web API for track metadata...");
    if let Some(token) = get_spotify_token().await {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(4))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .build()
            .unwrap_or_default();

        let api_url = format!("https://api.spotify.com/v1/tracks/{}", track_id);
        if let Ok(resp) = client.get(&api_url).header("Authorization", format!("Bearer {}", token)).send().await {
            if let Ok(json) = resp.json::<Value>().await {
                let title = json["name"].as_str().unwrap_or("").to_string();
                let artist = json["artists"][0]["name"].as_str().unwrap_or("").to_string();

                if !title.is_empty() {
                    let search_query = format!("{} {}", title, artist);
                    println!("Spotify API Fallback: Resolving audio stream for '{}' via JioSaavn", search_query);
                    if let Ok(url) = crate::aggregator::jiosaavn::resolve_jiosaavn(&search_query).await {
                        return Ok(url);
                    }
                    return crate::aggregator::resolver::resolve_youtube_search(&search_query, Some(&title), Some(&artist)).await;
                }
            }
        }
    }

    // Strategy 4: Try oEmbed metadata fallback
    let oembed_url = format!("https://open.spotify.com/oembed?url=https://open.spotify.com/track/{}", track_id);
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default();

    if let Ok(resp) = client.get(&oembed_url).send().await {
        if let Ok(json) = resp.json::<Value>().await {
            if let Some(title) = json["title"].as_str() {
                if !title.is_empty() {
                    println!("Spotify oEmbed Fallback: Resolving audio stream for '{}' via YouTube search", title);
                    return crate::aggregator::resolver::resolve_youtube_search(title, opt_title, opt_artist).await;
                }
            }
        }
    }

    // Strategy 5: Clean URL text search fallback
    let fallback_term = clean_url.replace("sp-", "").replace("https://open.spotify.com/track/", "").replace('-', " ");
    println!("Spotify Final Fallback: Resolving audio stream for query '{}'", fallback_term);
    crate::aggregator::resolver::resolve_youtube_search(&fallback_term, opt_title, opt_artist).await
}

pub async fn get_spotify_token() -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .ok()?;

    let res = client.get("https://open.spotify.com/get_access_token?reason=transport&productType=web_player")
        .header("Referer", "https://open.spotify.com/")
        .header("Accept", "application/json")
        .header("Sec-Fetch-Dest", "empty")
        .header("Sec-Fetch-Mode", "cors")
        .header("Sec-Fetch-Site", "same-origin")
        .header("App-Platform", "WebPlayer")
        .send().await.ok()?;

    let json: Value = res.json().await.ok()?;
    json["accessToken"].as_str().map(|s| s.to_string())
}

#[tauri::command]
pub async fn fetch_spotify_cover(app: tauri::AppHandle, query: String) -> Result<String, String> {
    fetch_spotify_cover_image(&app, &query).await
        .ok_or_else(|| format!("Could not fetch Spotify cover image for '{}'", query))
}

#[tauri::command]
pub async fn fetch_spotify_artist_image(artist_name: String) -> Result<String, String> {
    let clean = artist_name.trim();
    if clean.is_empty() {
        return Err("Empty artist name".to_string());
    }

    // Strategy 1: Spotify Web API with bearer token
    if let Some(token) = get_spotify_token().await {
        let client = reqwest::Client::new();
        let search_url = format!(
            "https://api.spotify.com/v1/search?q={}&type=artist&limit=5",
            urlencoding::encode(clean)
        );

        if let Ok(res) = client.get(&search_url)
            .header("Authorization", format!("Bearer {}", token))
            .send().await
        {
            if res.status().is_success() {
                if let Ok(json) = res.json::<Value>().await {
                    if let Some(artists) = json["artists"]["items"].as_array() {
                        for artist in artists {
                            let cand_name = artist["name"].as_str().unwrap_or("");
                            if crate::aggregator::search::is_matching_artist(cand_name, clean) {
                                if let Some(images) = artist["images"].as_array() {
                                    if let Some(img) = images.first() {
                                        if let Some(url) = img["url"].as_str() {
                                            println!("Spotify: Found official verified artist portrait for '{}': {}", clean, url);
                                            return Ok(url.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Strategy 2: JioSaavn API fallback (high resolution 500x500 regional & global artist portraits)
    if let Ok(saavn_url) = crate::aggregator::jiosaavn::fetch_jiosaavn_artist_image(clean.to_string()).await {
        println!("JioSaavn: Found artist image for '{}': {}", clean, saavn_url);
        return Ok(saavn_url);
    }

    // Strategy 3: Deezer Public API fallback
    let deezer_url = format!(
        "https://api.deezer.com/search/artist?q={}&limit=5",
        urlencoding::encode(clean)
    );
    let client = reqwest::Client::new();
    if let Ok(res) = client.get(&deezer_url).send().await {
        if res.status().is_success() {
            if let Ok(json) = res.json::<Value>().await {
                if let Some(data) = json["data"].as_array() {
                    for item in data {
                        let cand_name = item["name"].as_str().unwrap_or("");
                        if crate::aggregator::search::is_matching_artist(cand_name, clean) {
                            let pic = item["picture_xl"].as_str()
                                .or_else(|| item["picture_big"].as_str())
                                .or_else(|| item["picture_medium"].as_str());
                            if let Some(url) = pic {
                                println!("Deezer: Found verified artist image for '{}': {}", clean, url);
                                return Ok(url.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    Err(format!("Could not fetch verified artist image for '{}'", clean))
}

#[derive(Serialize)]
pub struct SpotifyArtistDiscography {
    pub artist_id: String,
    pub artist_name: String,
    pub avatar_url: Option<String>,
    pub top_tracks: Vec<crate::aggregator::search::ExternalTrack>,
    pub discography: Vec<crate::aggregator::search::ExternalTrack>,
}

#[tauri::command]
pub async fn fetch_spotify_artist_discography(artist_name: String) -> Result<SpotifyArtistDiscography, String> {
    let clean = artist_name.trim();
    if clean.is_empty() {
        return Err("Empty artist name".to_string());
    }

    let token = get_spotify_token().await
        .ok_or_else(|| "Could not retrieve Spotify token".to_string())?;

    let client = reqwest::Client::new();

    // Step 1: Search artist by name to get artist_id & avatar_url (strict artist match)
    let search_artist_url = format!(
        "https://api.spotify.com/v1/search?q={}&type=artist&limit=5",
        urlencoding::encode(clean)
    );

    let res = client.get(&search_artist_url)
        .header("Authorization", format!("Bearer {}", token))
        .send().await.map_err(|e| e.to_string())?;

    let search_json: Value = res.json().await.map_err(|e| e.to_string())?;

    let mut matched_artist_obj: Option<&Value> = None;
    if let Some(arr) = search_json["artists"]["items"].as_array() {
        for artist in arr {
            let name = artist["name"].as_str().unwrap_or("");
            if crate::aggregator::search::is_matching_artist(name, clean) {
                matched_artist_obj = Some(artist);
                break;
            }
        }
    }

    let artist_obj = matched_artist_obj.ok_or_else(|| format!("Verified Spotify artist not found for '{}'", clean))?;

    let artist_id = artist_obj["id"].as_str().unwrap_or("").to_string();
    let found_name = artist_obj["name"].as_str().unwrap_or(clean).to_string();

    let avatar_url = artist_obj["images"].as_array()
        .and_then(|arr| arr.first())
        .and_then(|img| img["url"].as_str())
        .map(|s| s.to_string());

    if artist_id.is_empty() {
        return Err("Missing Spotify artist ID".to_string());
    }

    // Helper closure to parse Spotify track JSON object to ExternalTrack
    let parse_track = |item: &Value| -> Option<crate::aggregator::search::ExternalTrack> {
        let id = item["id"].as_str()?;
        let title = item["name"].as_str()?;
        let artists_vec: Vec<String> = item["artists"].as_array()?
            .iter().filter_map(|a| a["name"].as_str().map(|s| s.to_string())).collect();
        let artist_str = if artists_vec.is_empty() { found_name.clone() } else { artists_vec.join(", ") };
        let album_str = item["album"]["name"].as_str().unwrap_or("").to_string();
        let artwork_url = item["album"]["images"].as_array()
            .and_then(|arr| arr.first())
            .and_then(|img| img["url"].as_str())
            .unwrap_or("")
            .to_string();
        let duration_ms = item["duration_ms"].as_u64().unwrap_or(0);
        let spotify_url = item["external_urls"]["spotify"].as_str()
            .unwrap_or(&format!("https://open.spotify.com/track/{}", id))
            .to_string();

        Some(crate::aggregator::search::ExternalTrack {
            id: format!("sp-{}", id),
            title: title.to_string(),
            artist: artist_str,
            album: album_str,
            duration_ms,
            artwork_url,
            source: "spotify".to_string(),
            stream_url: Some(spotify_url),
        })
    };

    // Step 2: Fetch Top Tracks via Spotify API across multiple markets (IN, US, GB)
    let mut top_tracks = Vec::new();
    for market in ["IN", "US", "GB"] {
        let top_tracks_url = format!("https://api.spotify.com/v1/artists/{}/top-tracks?market={}", artist_id, market);
        if let Ok(top_res) = client.get(&top_tracks_url)
            .header("Authorization", format!("Bearer {}", token))
            .send().await
        {
            if let Ok(top_json) = top_res.json::<Value>().await {
                if let Some(items) = top_json["tracks"].as_array() {
                    for item in items {
                        if let Some(track) = parse_track(item) {
                            if crate::aggregator::search::is_matching_artist(&track.artist, &found_name) || crate::aggregator::search::is_matching_artist(&track.artist, clean) {
                                if !top_tracks.iter().any(|t: &crate::aggregator::search::ExternalTrack| t.title.to_lowercase() == track.title.to_lowercase()) {
                                    top_tracks.push(track);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Step 3: Fetch Artist Albums & Singles (/v1/artists/{id}/albums) to build complete catalog
    let mut discography_map = std::collections::HashMap::new();

    // Insert top tracks first
    for t in &top_tracks {
        let norm_key = t.title.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
        discography_map.entry(norm_key).or_insert_with(|| t.clone());
    }

    let albums_url = format!("https://api.spotify.com/v1/artists/{}/albums?include_groups=album,single&limit=50", artist_id);
    if let Ok(albums_res) = client.get(&albums_url)
        .header("Authorization", format!("Bearer {}", token))
        .send().await
    {
        if let Ok(albums_json) = albums_res.json::<Value>().await {
            if let Some(album_items) = albums_json["items"].as_array() {
                for album_item in album_items {
                    if let Some(album_id) = album_item["id"].as_str() {
                        let album_tracks_url = format!("https://api.spotify.com/v1/albums/{}/tracks?limit=50", album_id);
                        if let Ok(tr_res) = client.get(&album_tracks_url)
                            .header("Authorization", format!("Bearer {}", token))
                            .send().await
                        {
                            if let Ok(tr_json) = tr_res.json::<Value>().await {
                                if let Some(items) = tr_json["items"].as_array() {
                                    for item in items {
                                        let mut item_clone = item.clone();
                                        if item_clone.get("album").is_none() {
                                            item_clone["album"] = album_item.clone();
                                        }
                                        if let Some(track) = parse_track(&item_clone) {
                                            if crate::aggregator::search::is_matching_artist(&track.artist, &found_name) || crate::aggregator::search::is_matching_artist(&track.artist, clean) {
                                                let norm_key = track.title.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
                                                discography_map.entry(norm_key).or_insert_with(|| track);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Step 4: Broad track search for artist name
    for search_q in [format!("artist:\"{}\"", found_name), found_name.clone()] {
        let search_tracks_url = format!(
            "https://api.spotify.com/v1/search?q={}&type=track&limit=50",
            urlencoding::encode(&search_q)
        );
        if let Ok(disco_res) = client.get(&search_tracks_url)
            .header("Authorization", format!("Bearer {}", token))
            .send().await
        {
            if let Ok(disco_json) = disco_res.json::<Value>().await {
                if let Some(items) = disco_json["tracks"]["items"].as_array() {
                    for item in items {
                        if let Some(track) = parse_track(item) {
                            if crate::aggregator::search::is_matching_artist(&track.artist, &found_name) || crate::aggregator::search::is_matching_artist(&track.artist, clean) {
                                let norm_key = track.title.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
                                discography_map.entry(norm_key).or_insert_with(|| track);
                            }
                        }
                    }
                }
            }
        }
    }

    let discography: Vec<crate::aggregator::search::ExternalTrack> = discography_map.into_values().collect();

    println!("Spotify Artist API: Fetched '{}' with {} top tracks & {} total discography tracks", found_name, top_tracks.len(), discography.len());

    Ok(SpotifyArtistDiscography {
        artist_id,
        artist_name: found_name,
        avatar_url,
        top_tracks,
        discography,
    })
}

pub async fn fetch_spotify_cover_image(app: &AppHandle, query: &str) -> Option<String> {
    let clean_query = query.trim();
    if clean_query.is_empty() {
        return None;
    }

    // Check if query contains a Spotify Track ID or Spotify URL
    let is_spotify_url_or_id = clean_query.contains("spotify.com/track/") || clean_query.starts_with("sp-");
    if is_spotify_url_or_id {
        let track_id = clean_query
            .replace("sp-", "")
            .split("spotify.com/track/")
            .last()
            .unwrap_or("")
            .split('?')
            .next()
            .unwrap_or("")
            .trim()
            .to_string();

        if !track_id.is_empty() {
            let oembed_url = format!("https://open.spotify.com/oembed?url=https://open.spotify.com/track/{}", track_id);
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(3))
                .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
                .build()
                .ok();

            if let Some(client) = client {
                if let Ok(resp) = client.get(&oembed_url).send().await {
                    if let Ok(json) = resp.json::<Value>().await {
                        if let Some(img) = json["thumbnail_url"].as_str() {
                            if !img.is_empty() {
                                println!("Spotify: Resolved cover image via oEmbed: {}", img);
                                return Some(img.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    // Fetch using Spotify Official Web API via anonymous web player token
    if let Some(token) = get_spotify_token().await {
        let search_url = format!("https://api.spotify.com/v1/search?q={}&type=track&limit=1", urlencoding::encode(clean_query));
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .build()
            .ok();

        if let Some(client) = client {
            if let Ok(resp) = client.get(&search_url).header("Authorization", format!("Bearer {}", token)).send().await {
                if let Ok(json) = resp.json::<Value>().await {
                    if let Some(items) = json["tracks"]["items"].as_array() {
                        if let Some(first_item) = items.first() {
                            if let Some(images) = first_item["album"]["images"].as_array() {
                                if let Some(first_img) = images.first() {
                                    if let Some(url) = first_img["url"].as_str() {
                                        if !url.is_empty() {
                                            println!("Spotify: Found cover image via Web API for '{}': {}", clean_query, url);
                                            return Some(url.to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Try spotiflac-cli sidecar search
    use tauri_plugin_shell::ShellExt;
    if let Ok(cmd) = app.shell().sidecar("spotiflac-cli") {
        if let Ok(output) = cmd.args([clean_query, "SEARCH"]).output().await {
            let out_str = String::from_utf8_lossy(&output.stdout);
            if let Some(json_line) = out_str.lines().find(|l| l.trim().starts_with('{')) {
                if let Ok(parsed) = serde_json::from_str::<Value>(json_line) {
                    if parsed["success"].as_bool() == Some(true) {
                        if let Some(tracks) = parsed["tracks"].as_array() {
                            for track in tracks {
                                let cover = track["images"].as_str().or_else(|| track["cover"].as_str()).unwrap_or("");
                                if !cover.is_empty() {
                                    println!("Spotify: Resolved cover image via spotiflac-cli for '{}': {}", clean_query, cover);
                                    return Some(cover.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback 1: Query JioSaavn API for 500x500 high quality cover art (ideal for Indian & global tracks)
    let saavn_url = format!("https://saavn.dev/api/search/songs?query={}&limit=1", urlencoding::encode(clean_query));
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default();

    if let Ok(resp) = client.get(&saavn_url).send().await {
        if let Ok(json) = resp.json::<Value>().await {
            if let Some(results) = json["data"]["results"].as_array() {
                if let Some(first) = results.first() {
                    if let Some(images) = first["image"].as_array() {
                        if let Some(last_img) = images.last() {
                            if let Some(url) = last_img["url"].as_str() {
                                if !url.is_empty() {
                                    println!("JioSaavn: Found 500x500 cover image for '{}': {}", clean_query, url);
                                    return Some(url.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback 2: Query iTunes API for 600x600 high quality cover art
    let itunes_url = format!("https://itunes.apple.com/search?term={}&media=music&limit=1", urlencoding::encode(clean_query));
    if let Ok(resp) = client.get(&itunes_url).send().await {
        if let Ok(json) = resp.json::<Value>().await {
            if let Some(results) = json["results"].as_array() {
                if let Some(first) = results.first() {
                    if let Some(url) = first["artworkUrl100"].as_str() {
                        let high_res = url.replace("100x100bb", "600x600bb");
                        println!("iTunes: Found 600x600 cover image for '{}': {}", clean_query, high_res);
                        return Some(high_res);
                    }
                }
            }
        }
    }

    None
}
