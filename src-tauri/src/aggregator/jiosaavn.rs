use serde_json::Value;
use urlencoding::encode;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;

const IP: [usize; 64] = [
    58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
    62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
    57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
    61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];

const FP: [usize; 64] = [
    40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
    38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
    36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
    34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];

const PC1: [usize; 56] = [
    57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
    10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
    63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
    14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];

const PC2: [usize; 48] = [
    14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10,
    23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
    41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48,
    44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];

const SHIFTS: [u32; 16] = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

const E: [usize; 48] = [
    32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9,
    8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17,
    16, 17, 18, 19, 20, 21, 20, 21, 22, 23, 24, 25,
    24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];

const P: [usize; 32] = [
    16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
    2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];

const S_BOXES: [[[u8; 16]; 4]; 8] = [
    [
        [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7],
        [0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8],
        [4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0],
        [15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
    ],
    [
        [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10],
        [3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5],
        [0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15],
        [13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
    ],
    [
        [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8],
        [13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1],
        [13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7],
        [1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
    ],
    [
        [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15],
        [13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9],
        [10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4],
        [3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
    ],
    [
        [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9],
        [14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6],
        [4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14],
        [11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
    ],
    [
        [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11],
        [10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8],
        [9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6],
        [4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
    ],
    [
        [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1],
        [13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6],
        [1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2],
        [6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
    ],
    [
        [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7],
        [1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2],
        [7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8],
        [2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11],
    ],
];

fn permute_64(input: u64, table: &[usize]) -> u64 {
    let mut res = 0u64;
    for (i, &pos) in table.iter().enumerate() {
        let bit = (input >> (64 - pos)) & 1;
        res |= bit << (63 - i);
    }
    res
}

fn generate_subkeys(key_bytes: &[u8; 8]) -> [u64; 16] {
    let mut k64 = 0u64;
    for &b in key_bytes {
        k64 = (k64 << 8) | (b as u64);
    }

    let permuted = permute_64(k64, &PC1);
    let mut c = (permuted >> 36) as u32 & 0x0FFF_FFFF;
    let mut d = (permuted >> 8) as u32 & 0x0FFF_FFFF;

    let mut subkeys = [0u64; 16];

    for i in 0..16 {
        let shift = SHIFTS[i];
        c = ((c << shift) | (c >> (28 - shift))) & 0x0FFF_FFFF;
        d = ((d << shift) | (d >> (28 - shift))) & 0x0FFF_FFFF;

        let combined = ((c as u64) << 28) | (d as u64);
        let mut subkey = 0u64;
        for (j, &pos) in PC2.iter().enumerate() {
            let bit = (combined >> (56 - pos)) & 1;
            subkey |= bit << (47 - j);
        }
        subkeys[i] = subkey;
    }

    subkeys
}

fn des_decrypt_block(block: u64, subkeys: &[u64; 16]) -> u64 {
    let permuted = permute_64(block, &IP);
    let mut l = (permuted >> 32) as u32;
    let mut r = (permuted & 0xFFFF_FFFF) as u32;

    for i in (0..16).rev() {
        let subkey = subkeys[i];
        let mut e_r = 0u64;
        for (j, &pos) in E.iter().enumerate() {
            let bit = ((r as u64) >> (32 - pos)) & 1;
            e_r |= bit << (47 - j);
        }

        let xored = e_r ^ subkey;
        let mut s_out = 0u32;

        for s in 0..8 {
            let chunk = ((xored >> (42 - s * 6)) & 0x3F) as u8;
            let row = ((chunk & 0x20) >> 4) | (chunk & 1);
            let col = (chunk >> 1) & 0x0F;
            let val = S_BOXES[s][row as usize][col as usize];
            s_out = (s_out << 4) | (val as u32);
        }

        let mut p_out = 0u32;
        for (j, &pos) in P.iter().enumerate() {
            let bit = (s_out >> (32 - pos)) & 1;
            p_out |= bit << (31 - j);
        }

        let next_r = l ^ p_out;
        l = r;
        r = next_r;
    }

    let combined = ((r as u64) << 32) | (l as u64);
    permute_64(combined, &FP)
}

/// Decrypt JioSaavn's DES-ECB encrypted_media_url using cipher key "38346591"
pub fn decrypt_des_ecb(encrypted_base64: &str) -> Result<String, String> {
    let bytes = BASE64.decode(encrypted_base64.trim()).map_err(|e| e.to_string())?;
    if bytes.len() % 8 != 0 || bytes.is_empty() {
        return Err("Invalid payload length".to_string());
    }

    let key_bytes = b"38346591";
    let subkeys = generate_subkeys(key_bytes);
    let mut decrypted_bytes = Vec::with_capacity(bytes.len());

    for chunk in bytes.chunks_exact(8) {
        let mut block = 0u64;
        for &b in chunk {
            block = (block << 8) | (b as u64);
        }
        let dec_block = des_decrypt_block(block, &subkeys);
        decrypted_bytes.extend_from_slice(&dec_block.to_be_bytes());
    }

    // PKCS7 unpad
    if let Some(&pad_len) = decrypted_bytes.last() {
        let p = pad_len as usize;
        if p > 0 && p <= 8 && decrypted_bytes.len() >= p {
            decrypted_bytes.truncate(decrypted_bytes.len() - p);
        }
    }

    String::from_utf8(decrypted_bytes).map_err(|e| e.to_string())
}

/// Clean up HTML entities in strings from JioSaavn API responses
fn clean_html_entities(text: &str) -> String {
    text.replace("&quot;", "\"")
        .replace("&amp;", "&")
        .replace("&#039;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

/// Convert preview / low quality Saavn URLs to high quality 320kbps CDN stream URLs
pub fn convert_to_high_quality_url(url: &str) -> String {
    let mut stream_url = url.trim().to_string();

    // Replace preview host with high quality AAC host
    stream_url = stream_url.replace("preview.saavncdn.com", "aac.saavncdn.com");
    stream_url = stream_url.replace("v.saavncdn.com", "aac.saavncdn.com");

    // Replace quality tags with 320kbps
    if stream_url.contains("_96_p.mp4") {
        stream_url = stream_url.replace("_96_p.mp4", "_320.mp4");
    } else if stream_url.contains("_96.mp4") {
        stream_url = stream_url.replace("_96.mp4", "_320.mp4");
    } else if stream_url.contains("_160.mp4") {
        stream_url = stream_url.replace("_160.mp4", "_320.mp4");
    } else if stream_url.contains("_96.m4a") {
        stream_url = stream_url.replace("_96.m4a", "_320.m4a");
    } else if stream_url.contains("_160.m4a") {
        stream_url = stream_url.replace("_160.m4a", "_320.m4a");
    } else if stream_url.contains("_p.mp4") {
        stream_url = stream_url.replace("_p.mp4", ".mp4");
    }

    stream_url
}

/// Extract string value checking both top-level and more_info child object
fn get_field_str<'a>(song: &'a Value, key: &str) -> Option<&'a str> {
    song[key]
        .as_str()
        .or_else(|| song["more_info"][key].as_str())
}

/// Fast JioSaavn Stream Resolver (<150ms)
fn sanitize_saavn_query(query: &str) -> String {
    let raw = query
        .replace("saavn-", "")
        .replace("jio-", "")
        .replace("sp-", "")
        .replace("ext-", "");

    let mut cleaned = String::new();
    let mut depth_paren = 0;
    let mut depth_bracket = 0;
    for c in raw.chars() {
        match c {
            '(' => depth_paren += 1,
            ')' => if depth_paren > 0 { depth_paren -= 1; },
            '[' => depth_bracket += 1,
            ']' => if depth_bracket > 0 { depth_bracket -= 1; },
            _ => {
                if depth_paren == 0 && depth_bracket == 0 {
                    cleaned.push(c);
                }
            }
        }
    }

    let mut result = cleaned.replace("-", " ").replace("_", " ");
    if let Some(pos) = result.find(',') {
        result.truncate(pos);
    }

    result.split_whitespace().collect::<Vec<&str>>().join(" ")
}

/// Resolves a track query (title + artist) to a direct high-quality (320kbps) audio CDN URL
pub async fn resolve_jiosaavn(query: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(2500))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default();

    // Strategy 0: Direct Song ID details API lookup if query is a JioSaavn song ID (e.g. saavn-123456 or 123456)
    let raw_id = query.replace("saavn-", "").replace("jio-", "").trim().to_string();
    if !raw_id.is_empty() && (raw_id.chars().all(|c| c.is_ascii_digit()) || raw_id.len() == 8 || raw_id.len() == 12) {
        println!("JioSaavn Resolver: Direct Song ID details lookup for '{}'", raw_id);
        let id_url = format!(
            "https://www.jiosaavn.com/api.php?__call=song.getDetails&_format=json&_marker=0&api_version=4&pids={}",
            encode(&raw_id)
        );
        if let Ok(resp) = client.get(&id_url).send().await {
            if let Ok(json) = resp.json::<Value>().await {
                let song_obj = json.get(&raw_id).or_else(|| json["songs"].as_array().and_then(|arr| arr.first()));
                if let Some(song) = song_obj {
                    if let Some(encrypted) = get_field_str(song, "encrypted_media_url") {
                        if !encrypted.is_empty() {
                            if let Ok(decrypted) = decrypt_des_ecb(encrypted) {
                                let hq_url = convert_to_high_quality_url(&decrypted);
                                println!("JioSaavn Resolver: ID Lookup 320kbps URL: {}", hq_url);
                                return Ok(hq_url);
                            }
                        }
                    }
                    if let Some(preview) = get_field_str(song, "media_preview_url") {
                        if !preview.is_empty() {
                            return Ok(convert_to_high_quality_url(preview));
                        }
                    }
                    if let Some(media) = get_field_str(song, "media_url") {
                        if !media.is_empty() {
                            return Ok(convert_to_high_quality_url(media));
                        }
                    }
                }
            }
        }
    }

    let clean_query = sanitize_saavn_query(query);

    if clean_query.is_empty() {
        return Err("Empty JioSaavn query".to_string());
    }

    println!("JioSaavn Resolver: Searching for '{}' (raw: '{}')", clean_query, query);

    // Helper to query JioSaavn API
    let try_query = |q: &str| {
        let client_clone = client.clone();
        let q_str = q.to_string();
        async move {
            let search_url = format!(
                "https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&p=1&n=5&q={}",
                encode(&q_str)
            );

            if let Ok(resp) = client_clone.get(&search_url).send().await {
                if let Ok(json) = resp.json::<Value>().await {
                    let results = json["results"].as_array().or_else(|| json["data"].as_array());
                    if let Some(songs) = results {
                        for song in songs {
                            if let Some(encrypted) = get_field_str(song, "encrypted_media_url") {
                                if !encrypted.is_empty() {
                                    if let Ok(decrypted) = decrypt_des_ecb(encrypted) {
                                        let hq_url = convert_to_high_quality_url(&decrypted);
                                        return Ok(hq_url);
                                    }
                                }
                            }
                            if let Some(preview) = get_field_str(song, "media_preview_url") {
                                if !preview.is_empty() {
                                    return Ok(convert_to_high_quality_url(preview));
                                }
                            }
                            if let Some(media) = get_field_str(song, "media_url") {
                                if !media.is_empty() {
                                    return Ok(convert_to_high_quality_url(media));
                                }
                            }
                        }
                    }
                }
            }

            // Strategy 2: Autocomplete endpoint fallback
            let auto_url = format!(
                "https://www.jiosaavn.com/api.php?__call=autocomplete.get&_format=json&_marker=0&api_version=4&query={}",
                encode(&q_str)
            );

            if let Ok(resp) = client_clone.get(&auto_url).send().await {
                if let Ok(json) = resp.json::<Value>().await {
                    if let Some(songs) = json["songs"]["data"].as_array() {
                        if let Some(first_song) = songs.first() {
                            if let Some(encrypted) = get_field_str(first_song, "encrypted_media_url") {
                                if !encrypted.is_empty() {
                                    if let Ok(decrypted) = decrypt_des_ecb(encrypted) {
                                        return Ok(convert_to_high_quality_url(&decrypted));
                                    }
                                }
                            }
                            if let Some(preview) = get_field_str(first_song, "media_preview_url") {
                                if !preview.is_empty() {
                                    return Ok(convert_to_high_quality_url(preview));
                                }
                            }
                        }
                    }
                }
            }
            Err::<String, String>("No match".to_string())
        }
    };

    // First attempt: Sanitized query (e.g. "Alaakaa Loova Sal Abhyankkar")
    if let Ok(url) = try_query(&clean_query).await {
        println!("JioSaavn Resolver: Resolved 320kbps URL via sanitized query '{}'", clean_query);
        return Ok(url);
    }

    // Second attempt: Title only (e.g. "Alaakaa Loova")
    let words: Vec<&str> = clean_query.split_whitespace().collect();
    if words.len() > 1 {
        let title_only = words[0..std::cmp::min(2, words.len())].join(" ");
        println!("JioSaavn Resolver: Retrying title-only query '{}'", title_only);
        if let Ok(url) = try_query(&title_only).await {
            return Ok(url);
        }
    }

    Err(format!("No JioSaavn stream found for query '{}'", clean_query))
}

/// Search JioSaavn tracks for external search integration (<120ms response)
pub async fn search_jiosaavn_tracks(query: &str, page: u32) -> Result<Vec<crate::aggregator::search::ExternalTrack>, String> {
    let clean_query = query.trim();
    if clean_query.is_empty() {
        return Ok(Vec::new());
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(2500))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .build()
        .unwrap_or_default();

    let p = page + 1;
    let search_url = format!(
        "https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&p={}&n=20&q={}",
        p,
        encode(clean_query)
    );

    let resp = client.get(&search_url).send().await.map_err(|e| e.to_string())?;
    let json: Value = resp.json().await.map_err(|e| e.to_string())?;

    let mut tracks = Vec::new();
    let results = json["results"].as_array().or_else(|| json["data"].as_array());

    if let Some(songs) = results {
        for song in songs {
            let id = song["id"].as_str().unwrap_or("").to_string();
            let raw_title = get_field_str(song, "title").or_else(|| get_field_str(song, "song")).unwrap_or("");
            let title = clean_html_entities(raw_title);

            let raw_artist = get_field_str(song, "singers")
                .or_else(|| get_field_str(song, "primary_artists"))
                .or_else(|| song["more_info"]["music"].as_str())
                .unwrap_or("JioSaavn Artist");
            let artist = clean_html_entities(raw_artist);

            let album = clean_html_entities(get_field_str(song, "album").unwrap_or(""));
            let duration_secs = get_field_str(song, "duration").and_then(|d| d.parse::<u64>().ok()).unwrap_or(0);
            let raw_image = get_field_str(song, "image").unwrap_or("");
            let artwork_url = raw_image.replace("150x150", "500x500").replace("50x50", "500x500");

            let mut stream_url = None;
            if let Some(encrypted) = get_field_str(song, "encrypted_media_url") {
                if !encrypted.is_empty() {
                    if let Ok(decrypted) = decrypt_des_ecb(encrypted) {
                        stream_url = Some(convert_to_high_quality_url(&decrypted));
                    }
                }
            }
            if stream_url.is_none() {
                if let Some(preview) = get_field_str(song, "media_preview_url") {
                    if !preview.is_empty() {
                        stream_url = Some(convert_to_high_quality_url(preview));
                    }
                }
            }

            if !id.is_empty() && !title.is_empty() {
                tracks.push(crate::aggregator::search::ExternalTrack {
                    id: format!("saavn-{}", id),
                    title,
                    artist,
                    album,
                    duration_ms: duration_secs * 1000,
                    artwork_url,
                    source: "jiosaavn".to_string(),
                    stream_url,
                });
            }
        }
    }

    Ok(tracks)
}

pub fn is_placeholder_image(url: &str) -> bool {
    if url.is_empty() {
        return true;
    }
    let lower = url.to_lowercase();
    lower.contains("default_artist")
        || lower.contains("static-assets")
        || lower.contains("film_camera")
        || lower.contains("placeholder")
        || lower.contains("default_avatar")
        || lower.contains("blank")
        || lower.contains("artist-default")
}

#[tauri::command]
pub async fn fetch_jiosaavn_artist_image(artist_name: String) -> Result<String, String> {
    let clean = artist_name.trim();
    if clean.is_empty() {
        return Err("Empty artist name".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(3000))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .build()
        .unwrap_or_default();

    // Strategy 1: Autocomplete API
    let auto_url = format!(
        "https://www.jiosaavn.com/api.php?__call=autocomplete.get&query={}&_format=json&_marker=0&ctx=web",
        encode(clean)
    );

    if let Ok(resp) = client.get(&auto_url).send().await {
        if let Ok(json) = resp.json::<Value>().await {
            if let Some(artists) = json["artists"]["data"].as_array() {
                for item in artists {
                    let cand_name = item["name"].as_str().unwrap_or("");
                    let raw_img = item["image"].as_str().unwrap_or("");
                    if !is_placeholder_image(raw_img) {
                        let hd_img = raw_img.replace("150x150", "500x500").replace("50x50", "500x500");
                        if crate::aggregator::search::is_matching_artist(cand_name, clean) || cand_name.to_lowercase().contains(&clean.to_lowercase()) || clean.to_lowercase().contains(&cand_name.to_lowercase()) {
                            println!("JioSaavn: Found artist image for '{}' via autocomplete: {}", clean, hd_img);
                            return Ok(hd_img);
                        }
                    }
                }
                // Fallback: If no strict name match but first item has valid image
                if let Some(first) = artists.first() {
                    let raw_img = first["image"].as_str().unwrap_or("");
                    if !is_placeholder_image(raw_img) {
                        let hd_img = raw_img.replace("150x150", "500x500").replace("50x50", "500x500");
                        println!("JioSaavn: Found first candidate artist image for '{}': {}", clean, hd_img);
                        return Ok(hd_img);
                    }
                }
            }
        }
    }

    // Strategy 2: JioSaavn Artist Search API
    let search_url = format!(
        "https://www.jiosaavn.com/api.php?__call=search.getArtistResults&q={}&_format=json&_marker=0&api_version=4",
        encode(clean)
    );

    if let Ok(resp) = client.get(&search_url).send().await {
        if let Ok(json) = resp.json::<Value>().await {
            let results = json["results"].as_array().or_else(|| json["data"].as_array());
            if let Some(artists) = results {
                for item in artists {
                    let cand_name = item["name"].as_str().unwrap_or("");
                    let raw_img = item["image"].as_str().unwrap_or("");
                    if !is_placeholder_image(raw_img) {
                        let hd_img = raw_img.replace("150x150", "500x500").replace("50x50", "500x500");
                        if crate::aggregator::search::is_matching_artist(cand_name, clean) || cand_name.to_lowercase().contains(&clean.to_lowercase()) {
                            println!("JioSaavn: Found artist image for '{}' via search: {}", clean, hd_img);
                            return Ok(hd_img);
                        }
                    }
                }
            }
        }
    }

    // Strategy 3: Track search fallback (Extract high-res artwork from artist's top song)
    if let Ok(tracks) = search_jiosaavn_tracks(clean, 0).await {
        for t in tracks {
            if !t.artwork_url.is_empty() && !is_placeholder_image(&t.artwork_url) {
                if crate::aggregator::search::is_matching_artist(&t.artist, clean) || t.artist.to_lowercase().contains(&clean.to_lowercase()) {
                    println!("JioSaavn: Using top song artwork as artist fallback for '{}': {}", clean, t.artwork_url);
                    return Ok(t.artwork_url);
                }
            }
        }
    }

    Err(format!("No JioSaavn artist image found for '{}'", clean))
}

