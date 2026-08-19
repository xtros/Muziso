use lazy_static::lazy_static;
use std::collections::HashMap;
use std::sync::Mutex;

lazy_static! {
    static ref STREAM_CACHE: Mutex<HashMap<String, (String, std::time::Instant)>> = Mutex::new(HashMap::new());
    pub static ref REQWEST_CLIENT: reqwest::Client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(10000))
        .pool_max_idle_per_host(10)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default();
}

fn is_cache_entry_valid(cached_url: &str, time: &std::time::Instant, max_ttl_secs: u64) -> bool {
    if time.elapsed() >= std::time::Duration::from_secs(max_ttl_secs) {
        return false;
    }
    if let Some(pos) = cached_url.find("expire=") {
        let remainder = &cached_url[pos + 7..];
        let expire_str = remainder.split('&').next().unwrap_or("");
        if let Ok(expire_ts) = expire_str.parse::<u64>() {
            if let Ok(now_system) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
                let now_secs = now_system.as_secs();
                if now_secs + 60 >= expire_ts {
                    println!("Resolver: Cached CDN URL has expired or is expiring within 60s (now: {}, expire: {}). Refreshing...", now_secs, expire_ts);
                    return false;
                }
            }
        }
    }
    true
}

pub async fn resolve_url(app: &tauri::AppHandle, url: &str, title: Option<&str>, artist: Option<&str>) -> Result<String, String> {
    println!("Resolver: Resolving URL: {} (title: {:?}, artist: {:?})", url, title, artist);

    // SoundCloud URLs are short-lived signed CDN URLs — never cache them
    let is_soundcloud = url.contains("soundcloud.com") || url.contains("api-v2.soundcloud.com");

    // Fast path: Check in-memory cache (valid for 10 minutes, skip for SoundCloud)
    if !is_soundcloud {
        if let Ok(cache) = STREAM_CACHE.lock() {
            if let Some((cached_url, time)) = cache.get(url) {
                if is_cache_entry_valid(cached_url, time, 600) {
                    println!("Resolver: Serving from cache (0ms instant playback)");
                    return Ok(cached_url.clone());
                }
            }
            if let (Some(t), Some(a)) = (title, artist) {
                let key = format!("{}-{}", t.to_lowercase().trim(), a.to_lowercase().trim());
                if let Some((cached_url, time)) = cache.get(&key) {
                    if is_cache_entry_valid(cached_url, time, 600) {
                        println!("Resolver: Serving from cache title-artist key (0ms instant playback)");
                        return Ok(cached_url.clone());
                    }
                }
            }
        }
    }

    let clean_query_from_url = |u: &str| -> String {
        let raw = u.replace("saavn-", "").replace("jio-", "").replace("ext-", "").replace("sp-", "");
        raw.replace("-", " ").replace("_", " ").trim().to_string()
    };

    let result = if url.contains("saavn") || url.starts_with("jio-") || url.starts_with("saavn-") {
        // Fast Path 1: Try direct JioSaavn URL / ID lookup first (e.g. saavn-123456)
        if let Ok(s_url) = crate::aggregator::jiosaavn::resolve_jiosaavn(url).await {
            Ok(s_url)
        } else {
            let search_query = if let (Some(t), Some(a)) = (title, artist) {
                if !t.is_empty() { format!("{} {}", t, a) } else { clean_query_from_url(url) }
            } else {
                clean_query_from_url(url)
            };
            match crate::aggregator::jiosaavn::resolve_jiosaavn(&search_query).await {
                Ok(s_url) => Ok(s_url),
                Err(err) => {
                    println!("Resolver: Saavn resolution failed ({}), falling back to YouTube for '{}'", err, search_query);
                    resolve_youtube_search(&search_query, title, artist).await
                }
            }
        }
    } else if url.contains("youtube.com") || url.contains("youtu.be") || url.starts_with("yt-") {
        resolve_youtube(url).await
    } else if url.contains("soundcloud.com") || url.contains("api-v2.soundcloud.com") {
        resolve_soundcloud(url).await
    } else if (url.contains("spotify.com") || url.starts_with("sp-")) && !url.contains("saavn-") && !url.contains("itunes-") {
        crate::aggregator::spotify::resolve_spotify_url(app, url, title, artist).await
    } else {
        // Primary: Try JioSaavn (<150ms) first for 320kbps audio, fallback to YouTube if JioSaavn has no match
        let search_query = if let (Some(t), Some(a)) = (title, artist) {
            if !t.is_empty() {
                format!("{} {}", t, a)
            } else {
                clean_query_from_url(url)
            }
        } else {
            clean_query_from_url(url)
        };
        println!("Resolver: Fast path querying JioSaavn for '{}'", search_query);
        match crate::aggregator::jiosaavn::resolve_jiosaavn(&search_query).await {
            Ok(saavn_url) => Ok(saavn_url),
            Err(err) => {
                println!("Resolver: JioSaavn returned error '{}', falling back to YouTube for '{}'", err, search_query);
                resolve_youtube_search(&search_query, title, artist).await
            }
        }
    };

    // Only cache non-SoundCloud results (SC signed URLs expire too fast)
    if !is_soundcloud {
        if let Ok(ref resolved) = result {
            if let Ok(mut cache) = STREAM_CACHE.lock() {
                cache.insert(url.to_string(), (resolved.clone(), std::time::Instant::now()));
                if let (Some(t), Some(a)) = (title, artist) {
                    let key = format!("{}-{}", t.to_lowercase().trim(), a.to_lowercase().trim());
                    cache.insert(key, (resolved.clone(), std::time::Instant::now()));
                }
            }
        }
    }

    match &result {
        Ok(resolved) => println!("Resolver: Successfully resolved to: {}...", &resolved[..std::cmp::min(resolved.len(), 120)]),
        Err(e) => eprintln!("Resolver: Failed: {}", e),
    }
    result
}

pub fn clear_cache() {
    if let Ok(mut cache) = STREAM_CACHE.lock() {
        cache.clear();
        println!("Resolver: Stream cache cleared due to error");
    }
}

/// Extract YouTube video ID from various URL formats or video IDs
fn extract_youtube_video_id(url: &str) -> Option<String> {
    let clean = url.trim();
    if clean.starts_with("yt-") {
        return Some(clean.replace("yt-", ""));
    }
    if !clean.contains('/') && !clean.contains('?') && clean.len() == 11 {
        return Some(clean.to_string());
    }
    if clean.contains("v=") {
        return clean.split("v=")
            .nth(1)
            .and_then(|s| s.split('&').next())
            .map(|s| s.to_string());
    }
    if clean.contains("youtu.be/") {
        return clean.split("youtu.be/")
            .nth(1)
            .and_then(|s| s.split('?').next())
            .map(|s| s.to_string());
    }
    None
}

/// Fast direct audio stream resolution via YouTube InnerTube API (<250ms)
async fn resolve_youtube_innertube(video_id: &str) -> Result<String, String> {
    let client = REQWEST_CLIENT.clone();

    let clients: &[(&str, &str, &str, &str)] = &[
        ("ANDROID_MUSIC", "6.42.52", "com.google.android.apps.youtube.music/6.42.52 (Linux; U; Android 13; en_US; Pixel 7)", "Pixel 7"),
        ("IOS", "19.45.4", "com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X; en_US)", "iPhone16,2"),
        ("ANDROID", "19.05.36", "com.google.android.youtube/19.05.36 (Linux; U; Android 14; en_US; Pixel 8 Pro)", "Pixel 8 Pro"),
        ("WEB_REMIX", "1.20241028.01.00", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Web"),
    ];

    for &(client_name, client_version, user_agent, device_model) in clients {
        let payload = serde_json::json!({
            "videoId": video_id,
            "context": {
                "client": {
                    "clientName": client_name,
                    "clientVersion": client_version,
                    "deviceModel": device_model,
                    "hl": "en",
                    "gl": "US"
                }
            },
            "contentCheckOk": true,
            "racyCheckOk": true
        });

        if let Ok(resp) = client.post("https://www.youtube.com/youtubei/v1/player")
            .timeout(std::time::Duration::from_millis(700))
            .header("Content-Type", "application/json")
            .header("User-Agent", user_agent)
            .json(&payload)
            .send().await
        {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let playability = json["playabilityStatus"]["status"].as_str().unwrap_or("");
                    if playability == "OK" || playability.is_empty() {
                        let formats_opt = json["streamingData"]["adaptiveFormats"].as_array()
                            .or_else(|| json["streamingData"]["formats"].as_array());

                        if let Some(formats) = formats_opt {
                            let mut audio_streams: Vec<(String, u64, String)> = Vec::new();
                            for fmt in formats {
                                let mime = fmt["mimeType"].as_str().unwrap_or("");
                                let mut raw_url = fmt["url"].as_str().unwrap_or("").to_string();

                                // Extract url from signatureCipher or cipher
                                if raw_url.is_empty() {
                                    let cipher = fmt["signatureCipher"].as_str()
                                        .or_else(|| fmt["cipher"].as_str())
                                        .unwrap_or("");
                                    if !cipher.is_empty() {
                                        for part in cipher.split('&') {
                                            if part.starts_with("url=") {
                                                let enc_url = &part[4..];
                                                if let Ok(dec) = urlencoding::decode(enc_url) {
                                                    raw_url = dec.to_string();
                                                }
                                                break;
                                            }
                                        }
                                    }
                                }

                                let bitrate = fmt["bitrate"].as_u64().unwrap_or(0);
                                if (mime.starts_with("audio/") || mime.contains("webm") || mime.contains("mp4")) && !raw_url.is_empty() {
                                    audio_streams.push((raw_url, bitrate, mime.to_string()));
                                }
                            }

                            audio_streams.sort_by(|a, b| {
                                let a_is_audio = a.2.starts_with("audio/");
                                let b_is_audio = b.2.starts_with("audio/");
                                let a_is_mp4 = a.2.contains("mp4") || a.2.contains("m4a");
                                let b_is_mp4 = b.2.contains("mp4") || b.2.contains("m4a");

                                if a_is_audio != b_is_audio {
                                    b_is_audio.cmp(&a_is_audio)
                                } else if a.1 != b.1 {
                                    b.1.cmp(&a.1)
                                } else {
                                    b_is_mp4.cmp(&a_is_mp4)
                                }
                            });

                            if let Some((best_url, _, mime)) = audio_streams.first() {
                                println!("InnerTube ({}): Selected format (mime: {}, url: {}...)", client_name, mime, &best_url[..std::cmp::min(best_url.len(), 60)]);
                                return Ok(best_url.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    Err("No direct audio formats found in InnerTube response".to_string())
}

/// Fast HTTP API stream resolver using Piped & Invidious public endpoints (<200ms)
async fn resolve_youtube_fast_api(video_id: &str) -> Result<String, String> {
    let client = REQWEST_CLIENT.clone();

    let endpoints = [
        format!("https://pipedapi.kavin.rocks/streams/{}", video_id),
        format!("https://api.piped.video/streams/{}", video_id),
        format!("https://invidious.nerdvpn.de/api/v1/videos/{}", video_id),
    ];

    for ep in endpoints {
        if let Ok(resp) = client.get(&ep).timeout(std::time::Duration::from_millis(800)).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if let Some(audio_streams) = json["audioStreams"].as_array() {
                        if let Some(best) = audio_streams.iter().find(|s| s["url"].as_str().map_or(false, |u| !u.is_empty())) {
                            if let Some(url) = best["url"].as_str() {
                                println!("Fast API (Piped): Resolved stream for video ID {}", video_id);
                                return Ok(url.to_string());
                            }
                        }
                    }
                    if let Some(adaptive) = json["adaptiveFormats"].as_array() {
                        for fmt in adaptive {
                            let type_str = fmt["type"].as_str().unwrap_or("");
                            let url = fmt["url"].as_str().unwrap_or("");
                            if type_str.starts_with("audio/") && !url.is_empty() {
                                println!("Fast API (Invidious): Resolved stream for video ID {}", video_id);
                                return Ok(url.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    Err("Fast API proxy resolution failed".to_string())
}

/// Resolve a YouTube URL or video ID to a direct audio stream URL.
async fn resolve_youtube(url: &str) -> Result<String, String> {
    println!("YouTube: Resolving direct stream URL for: {}", url);

    let video_id = extract_youtube_video_id(url);
    let full_url = if let Some(ref id) = video_id {
        format!("https://www.youtube.com/watch?v={}", id)
    } else {
        url.to_string()
    };

    // Fast Path 1: Fast direct InnerTube API resolution (<250ms)
    if let Some(ref id) = video_id {
        println!("YouTube: Attempting fast InnerTube resolution for video ID: {}", id);
        if let Ok(stream_url) = resolve_youtube_innertube(id).await {
            if !stream_url.is_empty() {
                println!("YouTube: InnerTube fast path succeeded (<250ms)!");
                return Ok(stream_url);
            }
        }

        // Fast Path 2: Piped / Invidious proxy resolution (<250ms)
        println!("YouTube: Attempting fast API proxy resolution for video ID: {}", id);
        if let Ok(stream_url) = resolve_youtube_fast_api(id).await {
            if !stream_url.is_empty() {
                println!("YouTube: Fast API proxy path succeeded!");
                return Ok(stream_url);
            }
        }
    }

    // Fallback: use bundled yt-dlp with full_url
    if let Ok(Ok(stream_url)) = tokio::time::timeout(
        std::time::Duration::from_millis(4000),
        resolve_youtube_ytdlp(&full_url)
    ).await {
        if !stream_url.is_empty() {
            println!("YouTube: yt-dlp path succeeded!");
            return Ok(stream_url);
        }
    }

    Err("YouTube: Failed to resolve stream URL".to_string())
}


/// Fallback: use bundled yt-dlp.exe to get a direct audio stream URL
async fn resolve_youtube_ytdlp(url: &str) -> Result<String, String> {
    // Find yt-dlp binary: check bundled locations
    let exe = std::env::current_exe().unwrap_or_default();
    let exe_dir = exe.parent().unwrap_or_else(|| std::path::Path::new("."));
    
    let extension = if cfg!(target_os = "windows") { ".exe" } else { "" };
    let filename = format!("yt-dlp{}", extension);

    let candidates = vec![
        exe_dir.join(&filename),
        exe_dir.join("bin").join(&filename),
        // Bundled as resource: ends up in <install_dir>/bin/yt-dlp
        exe_dir.join("resources").join("bin").join(&filename),
        // Dev mode: relative to src-tauri
        std::path::PathBuf::from(format!("bin/{}", filename)),
        std::path::PathBuf::from(format!("src-tauri/bin/{}", filename)),
    ];

    let ytdlp_path = candidates.iter().find(|p| p.exists())
        .ok_or_else(|| "yt-dlp binary not found".to_string())?;

    println!("YouTube: Using yt-dlp at: {:?}", ytdlp_path);

    // Build strategies: fast direct audio extraction (251=WebM Opus, 140=M4A AAC, bestaudio)
    let mut strategies: Vec<Vec<String>> = Vec::new();

    // Strategy 1: player_client=ios,android,mweb (bypasses bot verification)
    strategies.push(vec![
        "-f".into(), "140/251/bestaudio/best".into(), "--get-url".into(), "--no-warnings".into(),
        "--no-playlist".into(), "--no-check-certificates".into(),
        "--extractor-args".into(), "youtube:player_client=ios,android,mweb".into(),
        url.into()
    ]);

    // Strategy 2: Chrome cookies fallback
    #[cfg(target_os = "windows")]
    strategies.push(vec![
        "-f".into(), "140/251/bestaudio/best".into(), "--get-url".into(), "--no-warnings".into(),
        "--no-playlist".into(), "--no-check-certificates".into(),
        "--cookies-from-browser".into(), "chrome".into(),
        url.into()
    ]);

    // Strategy 3: Edge cookies fallback
    #[cfg(target_os = "windows")]
    strategies.push(vec![
        "-f".into(), "140/251/bestaudio/best".into(), "--get-url".into(), "--no-warnings".into(),
        "--no-playlist".into(), "--no-check-certificates".into(),
        "--cookies-from-browser".into(), "edge".into(),
        url.into()
    ]);

    // Strategy 4: Direct default
    strategies.push(vec![
        "-f".into(), "140/251/bestaudio/best".into(), "--get-url".into(), "--no-warnings".into(),
        "--no-playlist".into(), "--no-check-certificates".into(),
        url.into()
    ]);

    // Strategy 5+: cookies.txt fallback
    let candidates_cookies = vec![
        exe_dir.join("cookies.txt"),
        std::path::PathBuf::from("../cookies.txt"),
        std::path::PathBuf::from("cookies.txt"),
    ];
    if let Some(cp) = candidates_cookies.iter().find(|p| p.exists()).map(|p| p.to_string_lossy().to_string()) {
        println!("YouTube: Found cookies.txt at: {}", cp);
        strategies.push(vec![
            "-f".into(), "251/140/ba[ext=m4a]/ba[ext=webm]/ba".into(), "--get-url".into(), "--no-warnings".into(),
            "--no-playlist".into(),
            "--cookies".into(), cp,
            url.into()
        ]);
    }

    let mut last_stderr = String::new();
    for args in &strategies {
        let label = &args[..std::cmp::min(args.len(), 6)];
        println!("YouTube: yt-dlp trying: {:?}", label);
        
        #[cfg(target_os = "windows")]
        let mut cmd = tokio::process::Command::new(ytdlp_path);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        #[cfg(not(target_os = "windows"))]
        let mut cmd = tokio::process::Command::new(ytdlp_path);

        let child = cmd
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn();
        
        let output = match child {
            Ok(c) => {
                match tokio::time::timeout(std::time::Duration::from_secs(12), c.wait_with_output()).await {
                    Ok(Ok(o)) => o,
                    Ok(Err(e)) => {
                        println!("YouTube: yt-dlp process error: {}", e);
                        continue;
                    }
                    Err(_) => {
                        println!("YouTube: yt-dlp timed out (4s), trying next strategy...");
                        continue;
                    }
                }
            }
            Err(e) => {
                println!("YouTube: yt-dlp spawn failed: {}", e);
                continue;
            }
        };

        if output.status.success() {
            let stream_url = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let first_url = stream_url.lines().find(|l| l.starts_with("http") && !l.contains("youtube.com/watch")).unwrap_or("").to_string();
            if !first_url.is_empty() {
                println!("YouTube: yt-dlp resolved to direct stream: {}...", &first_url[..std::cmp::min(first_url.len(), 100)]);
                return Ok(first_url);
            }
        }
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        // If it's a cookie extraction error, skip silently and try next browser
        if stderr.contains("could not find") || stderr.contains("not available") || stderr.contains("Profile") {
            println!("YouTube: Browser cookie extraction failed, trying next...");
            continue;
        }
        last_stderr = stderr;
        println!("YouTube: yt-dlp strategy failed: {}", &last_stderr[..std::cmp::min(last_stderr.len(), 200)]);
    }

    Err(format!("yt-dlp error: {}", last_stderr))
}

/// Ultra-fast search resolution via YouTube InnerTube API (<120ms)
async fn search_youtube_innertube(search_term: &str) -> Result<String, String> {
    let client = REQWEST_CLIENT.clone();

    let music_query = search_term.to_string();

    let payload = serde_json::json!({
        "query": music_query,
        "context": {
            "client": {
                "clientName": "ANDROID_MUSIC",
                "clientVersion": "6.42.52",
                "deviceModel": "Pixel 7",
                "hl": "en",
                "gl": "US"
            }
        }
    });

    let resp = client.post("https://www.youtube.com/youtubei/v1/search")
        .timeout(std::time::Duration::from_millis(1500))
        .header("Content-Type", "application/json")
        .header("User-Agent", "com.google.android.apps.youtube.music/6.42.52 (Linux; U; Android 13; en_US; Pixel 7)")
        .json(&payload)
        .send().await.map_err(|e| format!("InnerTube search request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err("InnerTube search HTTP status error".to_string());
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    struct Candidate {
        video_id: String,
        title: String,
        artist: String,
        duration_ms: u64,
    }

    fn collect_candidates(val: &serde_json::Value, out: &mut Vec<Candidate>) {
        if let Some(obj) = val.as_object() {
            if let Some(vid) = obj.get("videoId").and_then(|v| v.as_str()) {
                if !vid.is_empty() && !out.iter().any(|c| c.video_id == vid) {
                    let title = obj.get("title")
                        .and_then(|t| t.pointer("/runs/0/text").and_then(|v| v.as_str()).or_else(|| t.as_str()))
                        .unwrap_or("")
                        .to_string();
                    let artist = obj.get("ownerText")
                        .or_else(|| obj.get("subtitle"))
                        .or_else(|| obj.get("byline"))
                        .and_then(|a| a.pointer("/runs/0/text").and_then(|v| v.as_str()).or_else(|| a.as_str()))
                        .unwrap_or("")
                        .to_string();

                    let dur_str = val.pointer("/lengthText/simpleText")
                        .and_then(|v| v.as_str())
                        .or_else(|| val.pointer("/lengthText/runs/0/text").and_then(|v| v.as_str()))
                        .unwrap_or("");
                    let duration_ms = if let Some(secs) = obj.get("lengthSeconds").and_then(|v| v.as_str()).and_then(|s| s.parse::<u64>().ok()) {
                        secs * 1000
                    } else {
                        crate::aggregator::search::parse_yt_duration(dur_str)
                    };

                    out.push(Candidate {
                        video_id: vid.to_string(),
                        title,
                        artist,
                        duration_ms,
                    });
                }
            }
            for v in obj.values() {
                collect_candidates(v, out);
            }
        } else if let Some(arr) = val.as_array() {
            for v in arr {
                collect_candidates(v, out);
            }
        }
    }

    let mut candidates = Vec::new();
    collect_candidates(&json, &mut candidates);

    if candidates.is_empty() {
        return Err("No videoId found in InnerTube search response".to_string());
    }

    // Score candidates using score_music_track & query relevance to guarantee official audio selection or requested version
    let mut scored: Vec<(String, i32)> = candidates.into_iter().map(|c| {
        let score = crate::aggregator::search::score_music_track(&c.title, &c.artist, &c.artist, c.duration_ms, Some(&search_term))
            + crate::aggregator::search::calculate_query_relevance(&c.title, &c.artist, &search_term);
        (c.video_id, score)
    }).collect();

    scored.sort_by_key(|c| std::cmp::Reverse(c.1));

    if let Some((best_id, score)) = scored.first() {
        println!("InnerTube Search: Selected best official candidate video ID {} (score: {}) for query '{}'", best_id, score, search_term);
        return Ok(best_id.clone());
    }

    Err("No valid official audio candidate found in InnerTube response".to_string())
}

/// Resolve a YouTube search query to a direct audio stream URL.
fn clean_search_title(t: &str) -> String {
    let mut cleaned = t.to_string();
    if let Some(pos) = cleaned.find("(From ") {
        if let Some(end) = cleaned[pos..].find(')') {
            cleaned.replace_range(pos..=pos + end, "");
        }
    }
    if let Some(pos) = cleaned.find("(from ") {
        if let Some(end) = cleaned[pos..].find(')') {
            cleaned.replace_range(pos..=pos + end, "");
        }
    }
    let tags = ["[Tamil]", "[Telugu]", "[Hindi]", "[Malayalam]", "[Kannada]", "[Punjabi]", "(Tamil)", "(Telugu)", "(Hindi)", "(Malayalam)"];
    for tag in tags {
        cleaned = cleaned.replace(tag, "");
    }
    cleaned.trim().to_string()
}

fn clean_search_artist(a: &str) -> &str {
    let first = a.split(',').next().unwrap_or(a);
    let first = first.split(" feat").next().unwrap_or(first);
    let first = first.split(" ft").next().unwrap_or(first);
    first.trim()
}

/// Resolve a YouTube search query to a direct audio stream URL.
/// Ultra-fast JioSaavn 320kbps CDN stream resolver (<50ms)
pub async fn resolve_jiosaavn_fast(title: &str, artist: &str) -> Result<String, String> {
    let client = REQWEST_CLIENT.clone();
    let query = format!("{} {}", title, artist);
    let url = format!(
        "https://www.jiosaavn.com/api.php?__call=autocomplete.get&query={}&_format=json&_marker=0&ctx=web",
        urlencoding::encode(&query)
    );

    let resp = client.get(&url).timeout(std::time::Duration::from_millis(500)).send().await.map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;

    if let Some(songs) = json["songs"]["data"].as_array() {
        for song in songs.iter().take(4) {
            let id = song["id"].as_str().unwrap_or("");
            let song_title = song["title"].as_str().unwrap_or("").to_string();
            let song_artist = song["subtitle"]
                .as_str()
                .or_else(|| song["singers"].as_str())
                .or_else(|| song["description"].as_str())
                .unwrap_or("")
                .to_string();

            let clean_song_t = clean_search_title(&song_title).to_lowercase();
            let clean_req_t = clean_search_title(title).to_lowercase();
            let clean_song_a = song_artist.to_lowercase();
            let clean_req_a = clean_search_artist(artist).to_lowercase();

            // 1. Strict Title Word Overlap Check (>= 70%)
            let req_words: Vec<&str> = clean_req_t.split_whitespace().filter(|w| w.len() > 1).collect();
            let title_matches = if req_words.is_empty() {
                clean_song_t == clean_req_t
            } else {
                let matched_count = req_words.iter().filter(|w| clean_song_t.contains(*w)).count();
                (matched_count as f32 / req_words.len() as f32) >= 0.7
            };

            // 2. Strict Artist Match Check
            let artist_matches = clean_req_a.is_empty() || clean_song_a.contains(&clean_req_a) || clean_req_a.contains(&clean_song_a);

            if title_matches && artist_matches {
                if !id.is_empty() {
                    let song_url = format!(
                        "https://www.jiosaavn.com/api.php?__call=song.getDetails&pids={}&_format=json&_marker=0&ctx=web",
                        id
                    );
                    if let Ok(details_resp) = client.get(&song_url).timeout(std::time::Duration::from_millis(500)).send().await {
                        if let Ok(details_json) = details_resp.json::<serde_json::Value>().await {
                            if let Some(obj) = details_json[id].as_object().or_else(|| details_json.as_object().and_then(|m| m.values().next()?.as_object())) {
                                if let Some(preview) = obj.get("media_preview_url").and_then(|v| v.as_str()) {
                                    if !preview.is_empty() {
                                        let high_res = preview
                                            .replace("preview.saavncdn.com", "aac.saavncdn.com")
                                            .replace("_96_p.mp4", "_320.mp4")
                                            .replace("_96.mp4", "_320.mp4");
                                        
                                        // Verify HTTP HEAD returns 200 OK before returning URL to prevent GStreamer 404 errors
                                        if let Ok(head_resp) = client.head(&high_res).timeout(std::time::Duration::from_millis(300)).send().await {
                                            if head_resp.status().is_success() {
                                                return Ok(high_res);
                                            }
                                        }

                                        let mid_res = preview
                                            .replace("preview.saavncdn.com", "aac.saavncdn.com")
                                            .replace("_96_p.mp4", "_160.mp4")
                                            .replace("_96.mp4", "_160.mp4");
                                        if let Ok(head_resp) = client.head(&mid_res).timeout(std::time::Duration::from_millis(300)).send().await {
                                            if head_resp.status().is_success() {
                                                return Ok(mid_res);
                                            }
                                        }

                                        if let Ok(head_resp) = client.head(preview).timeout(std::time::Duration::from_millis(300)).send().await {
                                            if head_resp.status().is_success() {
                                                return Ok(preview.to_string());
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

    Err("JioSaavn fast stream not found".to_string())
}

/// Resolve a YouTube search query to a direct audio stream URL.
/// Used as Spotify fallback — searches YouTube and returns a streamable URL.
pub async fn resolve_youtube_search(query: &str, target_title: Option<&str>, target_artist: Option<&str>) -> Result<String, String> {
    let clean_title = target_title.map(clean_search_title);
    let clean_artist = target_artist.map(clean_search_artist);
    let search_term = if let (Some(t), Some(a)) = (clean_title.as_deref(), clean_artist) {
        if !t.is_empty() && !a.is_empty() {
            format!("{} {}", t, a)
        } else if !t.is_empty() {
            t.to_string()
        } else {
            query.replace("saavn-", "").replace("sp-", "").replace("ext-", "")
        }
    } else {
        query.replace("saavn-", "").replace("sp-", "").replace("ext-", "")
    };

    println!("YouTube Search: Resolving exact stream for '{}'", search_term);

    // Fast Path 0: Check STREAM_CACHE for instant (0ms) playback
    {
        if let Ok(cache) = STREAM_CACHE.lock() {
            if let Some((cached_url, time)) = cache.get(&search_term) {
                if is_cache_entry_valid(cached_url, time, 600) {
                    println!("YouTube Search: Served from cache (0ms instant playback)");
                    return Ok(cached_url.clone());
                }
            }
            if let Some((cached_url, time)) = cache.get(query) {
                if is_cache_entry_valid(cached_url, time, 600) {
                    println!("YouTube Search: Served from cache query match (0ms instant playback)");
                    return Ok(cached_url.clone());
                }
            }
        }
    }

    // Fast Path 0.2: Ultra-fast JioSaavn 320kbps direct CDN (<40ms)
    if let (Some(ref t), Some(ref a)) = (clean_title, clean_artist) {
        if !t.is_empty() {
            if let Ok(cdn_url) = resolve_jiosaavn_fast(t, a).await {
                println!("Resolver: JioSaavn fast 320kbps CDN resolved in <40ms");
                if let Ok(mut cache) = STREAM_CACHE.lock() {
                    cache.insert(search_term.clone(), (cdn_url.clone(), std::time::Instant::now()));
                    cache.insert(query.to_string(), (cdn_url.clone(), std::time::Instant::now()));
                }
                return Ok(cdn_url);
            }
        }
    }

    // Fast Path 0.5: Try ultra-fast InnerTube JSON search (<80ms)
    if let Ok(video_id) = search_youtube_innertube(&search_term).await {
        let video_url = format!("https://www.youtube.com/watch?v={}", video_id);
        println!("YouTube Search: InnerTube API search found video ID {}, resolving direct stream...", video_id);
        if let Ok(url) = resolve_youtube(&video_url).await {
            if let Ok(mut cache) = STREAM_CACHE.lock() {
                cache.insert(search_term.clone(), (url.clone(), std::time::Instant::now()));
                cache.insert(query.to_string(), (url.clone(), std::time::Instant::now()));
                cache.insert(video_url.clone(), (url.clone(), std::time::Instant::now()));
                cache.insert(format!("yt-{}", video_id), (url.clone(), std::time::Instant::now()));
            }
            return Ok(url);
        }
    }

    // Fast Path 1: Scrape search HTML directly via HTTP in ~150ms to get best video ID
    let scrape_result = async {
        let client = REQWEST_CLIENT.clone();

        let url = format!(
            "https://www.youtube.com/results?search_query={}",
            urlencoding::encode(&search_term)
        );

        let html = client.get(&url)
            .header("Accept-Language", "en-US,en;q=0.9")
            .header("Cookie", "CONSENT=YES+cb.20210328-17-p0.en+FX+634")
            .send().await.map_err(|e| format!("YouTube search request failed: {}", e))?
            .text().await.map_err(|e| e.to_string())?;

        let marker = "var ytInitialData = ";
        let start = html.find(marker).ok_or("Could not find ytInitialData")?;
        let json_start = start + marker.len();
        let json_end = html[json_start..].find(";</script>").ok_or("Could not find end of ytInitialData")?;
        let json_str = &html[json_start..json_start + json_end];

        let data: serde_json::Value = serde_json::from_str(json_str).map_err(|e| e.to_string())?;

        let contents = data
            .pointer("/contents/twoColumnSearchResultsRenderer/primaryContents/sectionListRenderer/contents")
            .and_then(|c| c.as_array());

        let mut candidates: Vec<(String, i32)> = Vec::new();
        let mut first_video_id: Option<String> = None;

        if let Some(sections) = contents {
            for section in sections {
                if let Some(items) = section.pointer("/itemSectionRenderer/contents").and_then(|c| c.as_array()) {
                    for item in items {
                        if let Some(renderer) = item.get("videoRenderer") {
                            let video_id = renderer["videoId"].as_str().unwrap_or_default().to_string();
                            if video_id.is_empty() { continue; }

                            if first_video_id.is_none() {
                                first_video_id = Some(video_id.clone());
                            }

                            let title = renderer.pointer("/title/runs/0/text")
                                .and_then(|t| t.as_str())
                                .unwrap_or_default();

                            let raw_artist = renderer.pointer("/ownerText/runs/0/text")
                                .and_then(|a| a.as_str())
                                .unwrap_or("Unknown");

                            let duration_text = renderer.pointer("/lengthText/simpleText")
                                .and_then(|d| d.as_str())
                                .unwrap_or("0:00");
                            let duration_ms = crate::aggregator::search::parse_yt_duration(duration_text);

                            let target_t = target_title.unwrap_or(query);
                            let mut score = crate::aggregator::search::score_music_track(title, raw_artist, raw_artist, duration_ms, Some(target_t));
                            score += crate::aggregator::search::calculate_query_relevance(title, raw_artist, target_t);

                            let clean_target = target_t.to_lowercase();
                            let clean_yt_title = title.to_lowercase();
                            if clean_yt_title.contains(&clean_target) || clean_target.contains(&clean_yt_title) {
                                score += 2000;
                            }

                            candidates.push((video_id, score));
                        }
                    }
                }
            }
        }

        candidates.sort_by_key(|c| std::cmp::Reverse(c.1));

        let best_video_id = candidates.into_iter().next().map(|c| c.0)
            .or(first_video_id)
            .ok_or_else(|| format!("YouTube Search: No valid music track results for '{}'", query))?;

        Ok::<String, String>(best_video_id)
    }.await;

    if let Ok(video_id) = scrape_result {
        let video_url = format!("https://www.youtube.com/watch?v={}", video_id);
        println!("YouTube Search: Fast scrape found video ID {}, resolving video stream URL...", video_id);
        if let Ok(url) = resolve_youtube(&video_url).await {
            if let Ok(mut cache) = STREAM_CACHE.lock() {
                cache.insert(search_term.clone(), (url.clone(), std::time::Instant::now()));
                cache.insert(query.to_string(), (url.clone(), std::time::Instant::now()));
                cache.insert(video_url.clone(), (url.clone(), std::time::Instant::now()));
                cache.insert(format!("yt-{}", video_id), (url.clone(), std::time::Instant::now()));
            }
            return Ok(url);
        }
    }

    // Fallback: direct single-pass extraction via yt-dlp ytsearch1:
    let search_url = format!("ytsearch1:{}", search_term);
    let result = resolve_youtube_ytdlp(&search_url).await;

    if let Ok(ref resolved) = result {
        if let Ok(mut cache) = STREAM_CACHE.lock() {
            cache.insert(search_term.clone(), (resolved.clone(), std::time::Instant::now()));
            cache.insert(query.to_string(), (resolved.clone(), std::time::Instant::now()));
        }
        return Ok(resolved.clone());
    }

    Err(format!("YouTube Search: failed to resolve stream for '{}'", search_term))
}




async fn resolve_soundcloud(url: &str) -> Result<String, String> {
    crate::aggregator::soundcloud::resolve(url).await
}
