use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashSet, HashMap};
use tauri::AppHandle;


#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct NewsTrack {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub artwork_url: String,
    pub url: String,
    pub source: String,
    pub release_date: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct NewsPlaylist {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub artwork_url: String,
    pub r#type: String, // "playlist" or "album"
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct NewsResponse {
    pub songs: Vec<NewsTrack>,
    pub playlists: Vec<NewsPlaylist>,
}

#[derive(Debug, Clone)]
pub struct TasteProfile {
    pub favorite_artists: Vec<String>,
    pub languages: Vec<String>,
    pub genres: Vec<String>,
}

pub fn analyze_listener_taste(app: &AppHandle, recent_plays: &Option<Vec<String>>) -> TasteProfile {
    let mut artist_counts: HashMap<String, usize> = HashMap::new();
    let mut text_corpus = String::new();

    // 1. Liked tracks analysis
    let liked = crate::offline::get_liked_tracks_sync(app);
    for t in &liked {
        let clean_artist = t.artist.trim().to_string();
        if !clean_artist.is_empty() && clean_artist != "Unknown Artist" {
            *artist_counts.entry(clean_artist.clone()).or_insert(0) += 3;
        }
        text_corpus.push_str(&format!(" {} {} ", t.title, t.artist));
    }

    // 2. Recent plays analysis
    if let Some(ref recent) = recent_plays {
        for rp in recent {
            text_corpus.push_str(&format!(" {} ", rp));
        }
    }

    let corpus_lower = text_corpus.to_lowercase();

    // Extract top artists
    let mut sorted_artists: Vec<_> = artist_counts.into_iter().collect();
    sorted_artists.sort_by(|a, b| b.1.cmp(&a.1));
    let mut favorite_artists: Vec<String> = sorted_artists.into_iter().map(|(art, _)| art).collect();

    if favorite_artists.is_empty() {
        favorite_artists = vec![
            "Anirudh Ravichander".to_string(),
            "The Weeknd".to_string(),
            "A.R. Rahman".to_string(),
            "Jakes Bejoy".to_string(),
            "Taylor Swift".to_string(),
            "Billie Eilish".to_string(),
        ];
    }

    // Language Interests Detection
    let lang_rules = [
        ("Tamil", vec!["anirudh", "rahman", "santhosh narayanan", "yuvan", "harris jayaraj", "ilayaraja", "gv prakash", "hiphop tamizha", "tamil", "kollywood", "sid sriram", "arunraja"]),
        ("Malayalam", vec!["jakes bejoy", "sushin shyam", "hesnam abdul wahab", "shaan rahman", "gopi sundar", "vidyasagar", "malayalam", "mollywood", "job kurian", "fejo"]),
        ("Hindi", vec!["arijit", "pritam", "shreya ghoshal", "badshah", "neha kakkar", "vishal-shekhar", "mithoon", "hindi", "bollywood", "jubin", "tanishk"]),
        ("Telugu", vec!["thaman", "dsp", "devi sri prasad", "keeravani", "telugu", "tollywood", "sid sriram"]),
        ("Punjabi", vec!["karan aujla", "diljit", "ap dhillon", "shubh", "sidhu moose wala", "punjabi", "harnoor"]),
        ("Korean", vec!["bts", "blackpink", "newjeans", "stray kids", "twice", "kpop", "k-pop", "exo", "seventeen"]),
        ("Japanese", vec!["yoasobi", "kenshi yonezu", "lisa", "jpop", "j-pop", "anime", "radwimps"]),
    ];

    let mut languages = Vec::new();
    for (lang, kws) in &lang_rules {
        if kws.iter().any(|kw| corpus_lower.contains(kw)) {
            languages.push(lang.to_string());
        }
    }
    if languages.is_empty() {
        languages.push("Tamil".to_string());
        languages.push("Hindi".to_string());
    }

    // Genre & Style Interests Detection
    let genre_rules = [
        ("Lofi", vec!["lofi", "lo-fi", "chillhop", "study beats", "relaxing"]),
        ("Synthwave", vec!["synthwave", "retrowave", "cyberpunk", "phonk", "drift"]),
        ("Hip Hop", vec!["hiphop", "hip hop", "rap", "trap", "r&b"]),
        ("Acoustic", vec!["acoustic", "unplugged", "guitar", "piano", "indie"]),
        ("EDM", vec!["edm", "remix", "dance", "electronic", "house", "club"]),
        ("Cinematic BGM", vec!["bgm", "ost", "theme", "score", "epic", "soundtrack"]),
    ];

    let mut genres = Vec::new();
    for (genre, kws) in &genre_rules {
        if kws.iter().any(|kw| corpus_lower.contains(kw)) {
            genres.push(genre.to_string());
        }
    }
    if genres.is_empty() {
        genres.push("Cinematic BGM".to_string());
        genres.push("Synthwave".to_string());
    }

    TasteProfile {
        favorite_artists,
        languages,
        genres,
    }
}

#[tauri::command]
pub async fn get_music_news(app: AppHandle, recent_plays: Option<Vec<String>>) -> Result<NewsResponse, String> {
    // 1. Analyze listener's multi-factor taste profile (artists, language interests, genres, styles)
    let taste = analyze_listener_taste(&app, &recent_plays);

    // Try to fetch trending & new releases directly from JioSaavn, personalized to their taste languages and favorite artists
    if let Ok(saavn_data) = fetch_jiosaavn_news(&taste.languages, &taste.favorite_artists).await {
        if !saavn_data.songs.is_empty() || !saavn_data.playlists.is_empty() {
            return Ok(saavn_data);
        }
    }

    let mut tracks = Vec::new();
    let mut seen = HashSet::new();

    // 2. Get Spotify Bearer Token
    let token = crate::aggregator::spotify::get_spotify_token().await;

    if let Some(ref token) = token {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .build()
            .unwrap_or_default();

        let mut artist_tracks = Vec::new();
        let mut language_tracks = Vec::new();
        let mut genre_tracks = Vec::new();
        let mut global_tracks = Vec::new();

        // Step A: Fetch Favorite Artist Tracks (Parallel)
        let artist_futures: Vec<_> = taste.favorite_artists.iter().take(4).map(|artist| {
            let client_clone = client.clone();
            let token_clone = token.clone();
            let search_url = format!(
                "https://api.spotify.com/v1/search?q={}&type=track&limit=4",
                urlencoding::encode(&format!("artist:{}", artist))
            );
            async move {
                let mut res = Vec::new();
                if let Ok(resp) = client_clone.get(&search_url).header("Authorization", format!("Bearer {}", token_clone)).send().await {
                    if let Ok(json) = resp.json::<Value>().await {
                        if let Some(items) = json["tracks"]["items"].as_array() {
                            for item in items {
                                let title = item["name"].as_str().unwrap_or("").to_string();
                                let artist_name = item["artists"][0]["name"].as_str().unwrap_or("").to_string();
                                let artwork = item["album"]["images"].as_array().and_then(|arr| arr.first()).and_then(|i| i["url"].as_str()).unwrap_or("").to_string();
                                let release_date = item["album"]["release_date"].as_str().unwrap_or("2026").to_string();
                                let spotify_url = item["external_urls"]["spotify"].as_str().unwrap_or("").to_string();

                                if !title.is_empty() && !artwork.is_empty() {
                                    res.push(NewsTrack {
                                        id: spotify_url.clone(),
                                        title,
                                        artist: artist_name,
                                        artwork_url: artwork,
                                        url: spotify_url,
                                        source: "jiosaavn".to_string(),
                                        release_date: format!("For You • {}", release_date),
                                    });
                                }
                            }
                        }
                    }
                }
                res
            }
        }).collect();

        // Step B: Fetch Language Interest Tracks (Parallel)
        let lang_futures: Vec<_> = taste.languages.iter().take(3).map(|lang| {
            let client_clone = client.clone();
            let token_clone = token.clone();
            let lang_query = format!("{} hits 2026", lang);
            let search_url = format!(
                "https://api.spotify.com/v1/search?q={}&type=track&limit=5",
                urlencoding::encode(&lang_query)
            );
            let lang_label = lang.clone();
            async move {
                let mut res = Vec::new();
                if let Ok(resp) = client_clone.get(&search_url).header("Authorization", format!("Bearer {}", token_clone)).send().await {
                    if let Ok(json) = resp.json::<Value>().await {
                        if let Some(items) = json["tracks"]["items"].as_array() {
                            for item in items {
                                let title = item["name"].as_str().unwrap_or("").to_string();
                                let artist_name = item["artists"][0]["name"].as_str().unwrap_or("").to_string();
                                let artwork = item["album"]["images"].as_array().and_then(|arr| arr.first()).and_then(|i| i["url"].as_str()).unwrap_or("").to_string();
                                let release_date = item["album"]["release_date"].as_str().unwrap_or("2026").to_string();
                                let spotify_url = item["external_urls"]["spotify"].as_str().unwrap_or("").to_string();

                                if !title.is_empty() && !artwork.is_empty() {
                                    res.push(NewsTrack {
                                        id: spotify_url.clone(),
                                        title,
                                        artist: artist_name,
                                        artwork_url: artwork,
                                        url: spotify_url,
                                        source: "jiosaavn".to_string(),
                                        release_date: format!("{} Hit • {}", lang_label, release_date),
                                    });
                                }
                            }
                        }
                    }
                }
                res
            }
        }).collect();

        // Step C: Fetch Genre & Music Style Tracks (Parallel)
        let genre_futures: Vec<_> = taste.genres.iter().take(3).map(|genre| {
            let client_clone = client.clone();
            let token_clone = token.clone();
            let search_url = format!(
                "https://api.spotify.com/v1/search?q={}&type=track&limit=5",
                urlencoding::encode(&format!("genre:\"{}\"", genre))
            );
            let genre_label = genre.clone();
            async move {
                let mut res = Vec::new();
                if let Ok(resp) = client_clone.get(&search_url).header("Authorization", format!("Bearer {}", token_clone)).send().await {
                    if let Ok(json) = resp.json::<Value>().await {
                        if let Some(items) = json["tracks"]["items"].as_array() {
                            for item in items {
                                let title = item["name"].as_str().unwrap_or("").to_string();
                                let artist_name = item["artists"][0]["name"].as_str().unwrap_or("").to_string();
                                let artwork = item["album"]["images"].as_array().and_then(|arr| arr.first()).and_then(|i| i["url"].as_str()).unwrap_or("").to_string();
                                let release_date = item["album"]["release_date"].as_str().unwrap_or("2026").to_string();
                                let spotify_url = item["external_urls"]["spotify"].as_str().unwrap_or("").to_string();

                                if !title.is_empty() && !artwork.is_empty() {
                                    res.push(NewsTrack {
                                        id: spotify_url.clone(),
                                        title,
                                        artist: artist_name,
                                        artwork_url: artwork,
                                        url: spotify_url,
                                        source: "jiosaavn".to_string(),
                                        release_date: format!("{} • {}", genre_label, release_date),
                                    });
                                }
                            }
                        }
                    }
                }
                res
            }
        }).collect();

        // Step D: Fetch Spotify Global New Releases
        let client_b = client.clone();
        let token_b = token.clone();
        let global_future = async move {
            let mut res = Vec::new();
            let url = "https://api.spotify.com/v1/browse/new-releases?limit=15";
            if let Ok(resp) = client_b.get(url).header("Authorization", format!("Bearer {}", token_b)).send().await {
                if let Ok(json) = resp.json::<Value>().await {
                    if let Some(albums) = json["albums"]["items"].as_array() {
                        for album in albums {
                            let title = album["name"].as_str().unwrap_or("").to_string();
                            let artist_name = album["artists"][0]["name"].as_str().unwrap_or("").to_string();
                            let artwork = album["images"].as_array().and_then(|arr| arr.first()).and_then(|i| i["url"].as_str()).unwrap_or("").to_string();
                            let release_date = album["release_date"].as_str().unwrap_or("2026").to_string();
                            let spotify_url = album["external_urls"]["spotify"].as_str().unwrap_or("").to_string();

                            if !title.is_empty() && !artwork.is_empty() {
                                res.push(NewsTrack {
                                    id: spotify_url.clone(),
                                    title,
                                    artist: artist_name,
                                    artwork_url: artwork,
                                    url: spotify_url,
                                    source: "jiosaavn".to_string(),
                                    release_date: format!("New Release • {}", release_date),
                                });
                            }
                        }
                    }
                }
            }
            res
        };

        // Run ALL requests concurrently in parallel!
        let (artist_res, lang_res, genre_res, global_res) = tokio::join!(
            futures::future::join_all(artist_futures),
            futures::future::join_all(lang_futures),
            futures::future::join_all(genre_futures),
            global_future
        );

        // Deduplicate and gather into category buckets
        for sub in artist_res {
            for track in sub {
                let key = format!("{} - {}", track.title.to_lowercase(), track.artist.to_lowercase());
                if !seen.contains(&key) {
                    seen.insert(key);
                    artist_tracks.push(track);
                }
            }
        }

        for sub in lang_res {
            for track in sub {
                let key = format!("{} - {}", track.title.to_lowercase(), track.artist.to_lowercase());
                if !seen.contains(&key) {
                    seen.insert(key);
                    language_tracks.push(track);
                }
            }
        }

        for sub in genre_res {
            for track in sub {
                let key = format!("{} - {}", track.title.to_lowercase(), track.artist.to_lowercase());
                if !seen.contains(&key) {
                    seen.insert(key);
                    genre_tracks.push(track);
                }
            }
        }

        for track in global_res {
            let key = format!("{} - {}", track.title.to_lowercase(), track.artist.to_lowercase());
            if !seen.contains(&key) {
                seen.insert(key);
                global_tracks.push(track);
            }
        }

        // Interleave categories (Artist Taste -> Language Interest -> Genre Style -> Global Trending)
        let mut ai = 0;
        let mut li = 0;
        let mut gi = 0;
        let mut gl_i = 0;

        while ai < artist_tracks.len() || li < language_tracks.len() || gi < genre_tracks.len() || gl_i < global_tracks.len() {
            if ai < artist_tracks.len() {
                tracks.push(artist_tracks[ai].clone());
                ai += 1;
            }
            if li < language_tracks.len() {
                tracks.push(language_tracks[li].clone());
                li += 1;
            }
            if gi < genre_tracks.len() {
                tracks.push(genre_tracks[gi].clone());
                gi += 1;
            }
            if gl_i < global_tracks.len() {
                tracks.push(global_tracks[gl_i].clone());
                gl_i += 1;
            }
        }
    }

    if tracks.is_empty() {
        tracks = fetch_fallback_news().await;
    }

    Ok(NewsResponse {
        songs: tracks,
        playlists: Vec::new(), // Spotify fallback doesn't fetch playlists yet
    })
}

async fn fetch_fallback_news() -> Vec<NewsTrack> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_default();

    let url = "https://itunes.apple.com/us/rss/topsongs/limit=15/json";
    if let Ok(resp) = client.get(url).send().await {
        if let Ok(json) = resp.json::<Value>().await {
            let mut tracks = Vec::new();
            if let Some(entries) = json["feed"]["entry"].as_array() {
                for entry in entries {
                    let title = entry["im:name"]["label"].as_str().unwrap_or("").to_string();
                    let artist = entry["im:artist"]["label"].as_str().unwrap_or("").to_string();
                    let artwork = entry["im:image"]
                        .as_array()
                        .and_then(|arr| arr.last())
                        .and_then(|img| img["label"].as_str())
                        .unwrap_or("")
                        .to_string();
                    
                    if !title.is_empty() && !artist.is_empty() {
                        tracks.push(NewsTrack {
                            id: format!("saavn-{} {}", title, artist),
                            title,
                            artist,
                            artwork_url: artwork,
                            url: String::new(),
                            source: "jiosaavn".to_string(),
                            release_date: "Trending".to_string(),
                        });
                    }
                }
                if !tracks.is_empty() {
                    return tracks;
                }
            }
        }
    }
    get_hardcoded_news()
}

fn get_hardcoded_news() -> Vec<NewsTrack> {
    vec![
        NewsTrack {
            id: "saavn-Badass Anirudh Ravichander".to_string(),
            title: "Badass (From 'Leo')".to_string(),
            artist: "Anirudh Ravichander".to_string(),
            artwork_url: "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=400".to_string(),
            url: "saavn-Badass Anirudh Ravichander".to_string(),
            source: "jiosaavn".to_string(),
            release_date: "Trending".to_string(),
        },
        NewsTrack {
            id: "saavn-Kaavaalaa Anirudh Ravichander".to_string(),
            title: "Kaavaalaa (From 'Jailer')".to_string(),
            artist: "Anirudh Ravichander, Shilpa Rao".to_string(),
            artwork_url: "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=400".to_string(),
            url: "saavn-Kaavaalaa Anirudh Ravichander".to_string(),
            source: "jiosaavn".to_string(),
            release_date: "Trending".to_string(),
        },
        NewsTrack {
            id: "saavn-Blinding Lights The Weeknd".to_string(),
            title: "Blinding Lights".to_string(),
            artist: "The Weeknd".to_string(),
            artwork_url: "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=400".to_string(),
            url: "saavn-Blinding Lights The Weeknd".to_string(),
            source: "jiosaavn".to_string(),
            release_date: "Trending".to_string(),
        },
        NewsTrack {
            id: "saavn-Shape of You Ed Sheeran".to_string(),
            title: "Shape of You".to_string(),
            artist: "Ed Sheeran".to_string(),
            artwork_url: "https://images.unsplash.com/photo-1501386761578-eac5c94b800a?w=400".to_string(),
            url: "saavn-Shape of You Ed Sheeran".to_string(),
            source: "jiosaavn".to_string(),
            release_date: "Trending".to_string(),
        },
        NewsTrack {
            id: "saavn-Flowers Miley Cyrus".to_string(),
            title: "Flowers".to_string(),
            artist: "Miley Cyrus".to_string(),
            artwork_url: "https://images.unsplash.com/photo-1511379938547-c1f69419868d?w=400".to_string(),
            url: "saavn-Flowers Miley Cyrus".to_string(),
            source: "jiosaavn".to_string(),
            release_date: "Trending".to_string(),
        },
        NewsTrack {
            id: "saavn-Stay The Kid LAROI".to_string(),
            title: "Stay".to_string(),
            artist: "The Kid LAROI, Justin Bieber".to_string(),
            artwork_url: "https://images.unsplash.com/photo-1465847899084-d164df4dedc6?w=400".to_string(),
            url: "saavn-Stay The Kid LAROI".to_string(),
            source: "jiosaavn".to_string(),
            release_date: "Trending".to_string(),
        },
    ]
}

fn clean_dedup_key(title: &str, artist: &str) -> String {
    let version_keywords = [
        "remix", "reprise", "unplugged", "lofi", "lo-fi", "extended", "instrumental",
        "karaoke", "acoustic", "cover", "live", "demo", "edit", "mix", "club",
        "version", "dubbed", "slowed", "reverb", "speed",
        "tamil", "telugu", "hindi", "malayalam", "kannada", "english", "japanese", "korean",
        "ver 2", "v2", "part 2", "pt 2"
    ];

    let mut clean_title_parts = Vec::new();
    let mut current_part = String::new();
    let mut in_tag = false;
    let mut tag_content = String::new();

    for c in title.chars() {
        match c {
            '(' | '[' => {
                if !current_part.trim().is_empty() {
                    clean_title_parts.push(current_part.trim().to_string());
                    current_part.clear();
                }
                in_tag = true;
                tag_content.clear();
            }
            ')' | ']' => {
                if in_tag {
                    let tag_lower = tag_content.to_lowercase();
                    let is_version = version_keywords.iter().any(|&kw| tag_lower.contains(kw));
                    if is_version {
                        clean_title_parts.push(tag_lower);
                    }
                    in_tag = false;
                    tag_content.clear();
                }
            }
            _ => {
                if in_tag {
                    tag_content.push(c);
                } else {
                    current_part.push(c);
                }
            }
        }
    }
    if !current_part.trim().is_empty() {
        clean_title_parts.push(current_part.trim().to_string());
    }

    let norm_title = clean_title_parts.join(" ")
        .to_lowercase()
        .replace("-", " ")
        .replace("_", " ");
    let title_words = norm_title.split_whitespace().collect::<Vec<&str>>().join(" ");
    let primary_artist = artist.split(',').next().unwrap_or(artist).trim().to_lowercase();
    format!("{} - {}", title_words, primary_artist)
}

async fn fetch_jiosaavn_news(languages: &[String], favorite_artists: &[String]) -> Result<NewsResponse, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| e.to_string())?;

    // Personalized regional targeting: Build language string (e.g. tamil,malayalam,english) and inject into JioSaavn's language cookie 'L'
    let mut langs = languages.iter().map(|l| l.to_lowercase()).collect::<Vec<String>>();
    if !langs.contains(&"english".to_string()) {
        langs.push("english".to_string());
    }
    let cookie_val = urlencoding::encode(&langs.join(",")).into_owned();
    let cookie_header = format!("L={}", cookie_val);

    let url = "https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData&api_version=4&_format=json&_marker=0&ctx=web";
    let resp = client.get(url)
        .header("cookie", cookie_header)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let json: Value = resp.json().await.map_err(|e| e.to_string())?;

    let mut tracks = Vec::new();
    let mut playlists = Vec::new();
    let mut seen_keys = HashSet::new();

    let decode = |s: &str| -> String {
        s.replace("&quot;", "\"")
         .replace("&amp;", "&")
         .replace("&#039;", "'")
         .replace("&apos;", "'")
         .replace("&lt;", "<")
         .replace("&gt;", ">")
    };

    if let Some(trending) = json["new_trending"].as_array() {
        for item in trending {
            let item_type = item["type"].as_str().unwrap_or("");
            let title = decode(item["title"].as_str().unwrap_or(""));
            let artwork_raw = item["image"].as_str().unwrap_or("").to_string();
            let artwork = artwork_raw.replace("50x50", "500x500").replace("150x150", "500x500");

            let mut artist_names = Vec::new();
            if let Some(artists) = item["more_info"]["artistMap"]["primary_artists"].as_array() {
                for artist in artists {
                    if let Some(name) = artist["name"].as_str() {
                        artist_names.push(decode(name));
                    }
                }
            } else if let Some(artists) = item["more_info"]["artistMap"]["artists"].as_array() {
                for artist in artists {
                    if let Some(name) = artist["name"].as_str() {
                        artist_names.push(decode(name));
                    }
                }
            }

            let subtitle = if artist_names.is_empty() {
                decode(item["subtitle"].as_str().unwrap_or(""))
            } else {
                artist_names.join(", ")
            };

            if title.is_empty() || artwork.is_empty() {
                continue;
            }

            if item_type == "song" {
                let song_id = item["id"].as_str().unwrap_or("");
                let track_url = if !song_id.is_empty() {
                    format!("saavn-{}", song_id)
                } else {
                    format!("saavn-{} {}", title, subtitle)
                };
                let key = clean_dedup_key(&title, &subtitle);
                if !seen_keys.contains(&key) {
                    seen_keys.insert(key);
                    tracks.push(NewsTrack {
                        id: track_url.clone(),
                        title,
                        artist: subtitle,
                        artwork_url: artwork,
                        url: track_url,
                        source: "jiosaavn".to_string(),
                        release_date: "Trending".to_string(),
                    });
                }
            } else if item_type == "playlist" || item_type == "album" {
                playlists.push(NewsPlaylist {
                    id: item["id"].as_str().unwrap_or("").to_string(),
                    title,
                    subtitle,
                    artwork_url: artwork,
                    r#type: item_type.to_string(),
                });
            }
        }
    }

    if let Some(albums) = json["new_albums"].as_array() {
        for item in albums {
            let title = decode(item["title"].as_str().unwrap_or(""));
            let artwork_raw = item["image"].as_str().unwrap_or("").to_string();
            let artwork = artwork_raw.replace("50x50", "500x500").replace("150x150", "500x500");

            let mut artist_names = Vec::new();
            if let Some(artists) = item["more_info"]["artistMap"]["artists"].as_array() {
                for artist in artists {
                    if let Some(name) = artist["name"].as_str() {
                        artist_names.push(decode(name));
                    }
                }
            }

            let subtitle = if artist_names.is_empty() {
                decode(item["subtitle"].as_str().unwrap_or(""))
            } else {
                artist_names.join(", ")
            };

            if title.is_empty() || artwork.is_empty() {
                continue;
            }

            playlists.push(NewsPlaylist {
                id: item["id"].as_str().unwrap_or("").to_string(),
                title,
                subtitle,
                artwork_url: artwork,
                r#type: "album".to_string(),
            });
        }
    }

    // Supplement with JioSaavn artist track searches for rich personalized recommendations!
    for artist in favorite_artists.iter().take(4) {
        if let Ok(artist_results) = crate::aggregator::jiosaavn::search_jiosaavn_tracks(artist, 0).await {
            for t in artist_results {
                let key = clean_dedup_key(&t.title, &t.artist);
                if !seen_keys.contains(&key) {
                    seen_keys.insert(key);
                    tracks.push(NewsTrack {
                        id: format!("saavn-{}", t.id),
                        title: t.title,
                        artist: t.artist,
                        artwork_url: t.artwork_url,
                        url: format!("saavn-{}", t.id),
                        source: "jiosaavn".to_string(),
                        release_date: format!("For You • {}", artist),
                    });
                }
            }
        }
    }

    Ok(NewsResponse {
        songs: tracks,
        playlists,
    })
}

#[tauri::command]
pub async fn fetch_jiosaavn_playlist(id: String, is_album: bool) -> Result<Vec<NewsTrack>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let url = if is_album {
        format!("https://www.jiosaavn.com/api.php?__call=content.getAlbumDetails&albumid={}&api_version=4&_format=json&_marker=0&ctx=web", id)
    } else {
        format!("https://www.jiosaavn.com/api.php?__call=playlist.getDetails&listid={}&api_version=4&_format=json&_marker=0&ctx=web", id)
    };

    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    let json: Value = resp.json().await.map_err(|e| e.to_string())?;

    let decode = |s: &str| -> String {
        s.replace("&quot;", "\"")
         .replace("&amp;", "&")
         .replace("&#039;", "'")
         .replace("&apos;", "'")
         .replace("&lt;", "<")
         .replace("&gt;", ">")
    };

    let mut tracks = Vec::new();

    let list = if is_album {
        json["list"].as_array()
    } else {
        json["list"].as_array()
    };

    if let Some(items) = list {
        for item in items {
            let title = decode(item["title"].as_str().unwrap_or(""));
            let artwork_raw = item["image"].as_str().unwrap_or("").to_string();
            let artwork = artwork_raw.replace("50x50", "500x500").replace("150x150", "500x500");

            let mut artist_names = Vec::new();
            if let Some(artists) = item["more_info"]["artistMap"]["primary_artists"].as_array() {
                for artist in artists {
                    if let Some(name) = artist["name"].as_str() {
                        artist_names.push(decode(name));
                    }
                }
            } else if let Some(artists) = item["more_info"]["artistMap"]["artists"].as_array() {
                for artist in artists {
                    if let Some(name) = artist["name"].as_str() {
                        artist_names.push(decode(name));
                    }
                }
            }

            let artist = if artist_names.is_empty() {
                decode(item["subtitle"].as_str().unwrap_or(""))
            } else {
                artist_names.join(", ")
            };

            if !title.is_empty() && !artwork.is_empty() {
                let song_id = item["id"].as_str().unwrap_or("");
                let track_url = if !song_id.is_empty() {
                    format!("saavn-{}", song_id)
                } else {
                    format!("saavn-{} {}", title, artist)
                };
                tracks.push(NewsTrack {
                    id: track_url.clone(),
                    title,
                    artist,
                    artwork_url: artwork,
                    url: track_url,
                    source: "jiosaavn".to_string(),
                    release_date: "Playlist Track".to_string(),
                });
            }
        }
    }

    Ok(tracks)
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SaavnArtistDiscography {
    pub artist_name: String,
    pub avatar_url: Option<String>,
    pub top_tracks: Vec<crate::aggregator::search::ExternalTrack>,
    pub all_tracks: Vec<crate::aggregator::search::ExternalTrack>,
}

#[tauri::command]
pub async fn search_external_playlists(query: String) -> Result<Vec<NewsPlaylist>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!(
        "https://www.jiosaavn.com/api.php?__call=autocomplete.get&query={}&_format=json&_marker=0&ctx=web",
        urlencoding::encode(&query)
    );

    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    let json: Value = resp.json().await.map_err(|e| e.to_string())?;

    let decode = |s: &str| -> String {
        s.replace("&quot;", "\"")
         .replace("&amp;", "&")
         .replace("&#039;", "'")
         .replace("&apos;", "'")
         .replace("&lt;", "<")
         .replace("&gt;", ">")
    };

    let mut playlists = Vec::new();

    if let Some(items) = json["playlists"]["data"].as_array() {
        for item in items {
            let title = decode(item["title"].as_str().unwrap_or(""));
            let subtitle = decode(item["description"].as_str().unwrap_or(item["subtitle"].as_str().unwrap_or("")));
            let artwork_raw = item["image"].as_str().unwrap_or("").to_string();
            let artwork = artwork_raw.replace("50x50", "500x500").replace("150x150", "500x500");

            if !title.is_empty() {
                playlists.push(NewsPlaylist {
                    id: item["id"].as_str().unwrap_or("").to_string(),
                    title,
                    subtitle,
                    artwork_url: artwork,
                    r#type: "playlist".to_string(),
                });
            }
        }
    }

    if let Some(items) = json["albums"]["data"].as_array() {
        for item in items {
            let title = decode(item["title"].as_str().unwrap_or(""));
            let subtitle = decode(item["music"].as_str().unwrap_or(item["subtitle"].as_str().unwrap_or("")));
            let artwork_raw = item["image"].as_str().unwrap_or("").to_string();
            let artwork = artwork_raw.replace("50x50", "500x500").replace("150x150", "500x500");

            if !title.is_empty() {
                playlists.push(NewsPlaylist {
                    id: item["id"].as_str().unwrap_or("").to_string(),
                    title,
                    subtitle,
                    artwork_url: artwork,
                    r#type: "album".to_string(),
                });
            }
        }
    }

    Ok(playlists)
}

#[tauri::command]
pub async fn fetch_jiosaavn_artist_discography(artist_name: String) -> Result<SaavnArtistDiscography, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!(
        "https://www.jiosaavn.com/api.php?__call=autocomplete.get&query={}&_format=json&_marker=0&ctx=web",
        urlencoding::encode(&artist_name)
    );

    let resp = client.get(&url).send().await.map_err(|e| e.to_string())?;
    let json: Value = resp.json().await.map_err(|e| e.to_string())?;

    let decode = |s: &str| -> String {
        s.replace("&quot;", "\"")
         .replace("&amp;", "&")
         .replace("&#039;", "'")
         .replace("&apos;", "'")
         .replace("&lt;", "<")
         .replace("&gt;", ">")
    };

    let mut artist_id = String::new();
    let mut avatar_url = None;

    if let Some(artists) = json["artists"]["data"].as_array() {
        for artist in artists {
            if artist_id.is_empty() {
                artist_id = artist["id"].as_str().unwrap_or("").to_string();
            }
            let img = artist["image"].as_str().unwrap_or("").to_string();
            if !crate::aggregator::jiosaavn::is_placeholder_image(&img) {
                avatar_url = Some(img.replace("50x50", "500x500").replace("150x150", "500x500"));
                break;
            }
        }
    }

    // Fallback 1: Try JioSaavn Artist Search API if autocomplete gave no artist_id
    if artist_id.is_empty() {
        let search_url = format!(
            "https://www.jiosaavn.com/api.php?__call=search.getArtistResults&q={}&_format=json&_marker=0&api_version=4",
            urlencoding::encode(&artist_name)
        );
        if let Ok(resp) = client.get(&search_url).send().await {
            if let Ok(json) = resp.json::<Value>().await {
                if let Some(artists) = json["results"].as_array().or_else(|| json["data"].as_array()) {
                    if let Some(first) = artists.first() {
                        artist_id = first["id"].as_str().unwrap_or("").to_string();
                        if avatar_url.is_none() {
                            let img = first["image"].as_str().unwrap_or("").to_string();
                            if !crate::aggregator::jiosaavn::is_placeholder_image(&img) {
                                avatar_url = Some(img.replace("50x50", "500x500").replace("150x150", "500x500"));
                            }
                        }
                    }
                }
            }
        }
    }

    let mut top_tracks = Vec::new();
    let mut all_tracks = Vec::new();
    let mut seen_keys = HashSet::new();

    if !artist_id.is_empty() {
        let details_url = format!(
            "https://www.jiosaavn.com/api.php?__call=artist.getArtistPageDetails&artistId={}&api_version=4&_format=json&_marker=0&ctx=web",
            artist_id
        );
        if let Ok(resp) = client.get(&details_url).send().await {
            if let Ok(details_json) = resp.json::<Value>().await {
                let songs_arr = details_json["topSongs"].as_array()
                    .or_else(|| details_json["songs"].as_array());
                if let Some(top_songs) = songs_arr {
                    for item in top_songs {
                        let title = decode(item["title"].as_str().unwrap_or(""));
                        let artist = decode(item["subtitle"].as_str().unwrap_or(artist_name.as_str()));
                        let album = decode(item["more_info"]["album"].as_str().unwrap_or(""));
                        let duration_ms = item["more_info"]["duration"].as_str().unwrap_or("0").parse::<u64>().unwrap_or(0) * 1000;
                        let artwork_raw = item["image"].as_str()
                            .filter(|s| !s.is_empty())
                            .or_else(|| item["more_info"]["image"].as_str().filter(|s| !s.is_empty()))
                            .or_else(|| item["more_info"]["album_image"].as_str().filter(|s| !s.is_empty()))
                            .or_else(|| item["album_image"].as_str().filter(|s| !s.is_empty()))
                            .unwrap_or("")
                            .to_string();
                        let artwork = artwork_raw.replace("50x50", "500x500").replace("150x150", "500x500");

                        if !title.is_empty() {
                            let key = clean_dedup_key(&title, &artist_name);
                            if seen_keys.insert(key) {
                                let track = crate::aggregator::search::ExternalTrack {
                                    id: item["id"].as_str().unwrap_or("").to_string(),
                                    title,
                                    artist,
                                    album,
                                    artwork_url: artwork,
                                    duration_ms,
                                    source: "saavn".to_string(),
                                    stream_url: None,
                                };
                                top_tracks.push(track.clone());
                                all_tracks.push(track);
                            }
                        }
                    }
                }
            }
        }
    }

    // Fallback 2: Direct track search if discography returned fewer than 20 tracks
    if all_tracks.len() < 20 {
        if let Ok(search_tracks) = crate::aggregator::jiosaavn::search_jiosaavn_tracks(&artist_name, 0).await {
            for t in search_tracks {
                if seen_keys.insert(clean_dedup_key(&t.title, &artist_name)) {
                    top_tracks.push(t.clone());
                    all_tracks.push(t);
                }
            }
        }
    }
    if all_tracks.len() < 20 {
        if let Ok(search_tracks_p2) = crate::aggregator::jiosaavn::search_jiosaavn_tracks(&artist_name, 1).await {
            for t in search_tracks_p2 {
                if seen_keys.insert(clean_dedup_key(&t.title, &artist_name)) {
                    top_tracks.push(t.clone());
                    all_tracks.push(t);
                }
            }
        }
    }

    Ok(SaavnArtistDiscography {
        artist_name,
        avatar_url,
        top_tracks,
        all_tracks,
    })
}

#[tauri::command]
pub async fn fetch_artist_top_hits(
    app: tauri::AppHandle,
    artist_name: String,
    _source: Option<String>,
) -> Result<SaavnArtistDiscography, String> {
    let clean_artist = artist_name.trim();
    if clean_artist.is_empty() {
        return Err("Empty artist name".to_string());
    }

    let mut avatar_url: Option<String> = None;
    let mut top_tracks: Vec<crate::aggregator::search::ExternalTrack> = Vec::new();
    let mut all_tracks: Vec<crate::aggregator::search::ExternalTrack> = Vec::new();

    // Try official Spotify artist discography first for official 640x640 album artwork!
    if let Ok(sp_discog) = crate::aggregator::spotify::fetch_spotify_artist_discography(clean_artist.to_string()).await {
        if !sp_discog.discography.is_empty() {
            avatar_url = sp_discog.avatar_url;
            top_tracks = sp_discog.top_tracks;
            all_tracks = sp_discog.discography;
        }
    }

    // Fallback/Supplement to JioSaavn artist discography if Spotify returns fewer than 20 tracks
    if all_tracks.len() < 20 {
        if let Ok(saavn_res) = fetch_jiosaavn_artist_discography(clean_artist.to_string()).await {
            if avatar_url.is_none() {
                avatar_url = saavn_res.avatar_url;
            }
            if all_tracks.is_empty() {
                top_tracks = saavn_res.top_tracks;
                all_tracks = saavn_res.all_tracks;
            } else {
                let mut seen: HashSet<String> = all_tracks.iter().map(|t| clean_dedup_key(&t.title, clean_artist)).collect();
                for t in saavn_res.all_tracks {
                    if seen.insert(clean_dedup_key(&t.title, clean_artist)) {
                        all_tracks.push(t);
                    }
                }
            }
        }
    }

    // Ultimate fallback: direct JioSaavn track searches across multiple pages if still fewer than 20 tracks
    if all_tracks.len() < 20 {
        let mut seen: HashSet<String> = all_tracks.iter().map(|t| clean_dedup_key(&t.title, clean_artist)).collect();
        for page in 0..2 {
            if let Ok(search_tracks) = crate::aggregator::jiosaavn::search_jiosaavn_tracks(clean_artist, page).await {
                for t in search_tracks {
                    if seen.insert(clean_dedup_key(&t.title, clean_artist)) {
                        if top_tracks.is_empty() {
                            top_tracks.push(t.clone());
                        }
                        all_tracks.push(t);
                    }
                }
            }
            if all_tracks.len() >= 20 {
                break;
            }
        }
    }

    // Ensure avatar_url is populated via JioSaavn if Spotify or initial lookup returned no portrait
    if avatar_url.is_none() || avatar_url.as_ref().map_or(true, |u| crate::aggregator::jiosaavn::is_placeholder_image(u)) {
        if let Ok(saavn_img) = crate::aggregator::jiosaavn::fetch_jiosaavn_artist_image(clean_artist.to_string()).await {
            avatar_url = Some(saavn_img);
        }
    }

    // Enrich any missing artwork with official Spotify album covers
    for t in &mut all_tracks {
        if t.artwork_url.is_empty() {
            if let Some(cover) = crate::aggregator::spotify::fetch_spotify_cover_image(&app, &format!("{} {}", t.title, t.artist)).await {
                t.artwork_url = cover;
            }
        }
    }
    for t in &mut top_tracks {
        if t.artwork_url.is_empty() {
            if let Some(cover) = crate::aggregator::spotify::fetch_spotify_cover_image(&app, &format!("{} {}", t.title, t.artist)).await {
                t.artwork_url = cover;
            }
        }
    }

    Ok(SaavnArtistDiscography {
        artist_name: clean_artist.to_string(),
        avatar_url,
        top_tracks,
        all_tracks,
    })
}
