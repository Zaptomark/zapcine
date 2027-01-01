use crate::stremio::normalize_tvmaze_schedule;
use reqwest::Client;
use serde_json::{json, Value};
use std::time::Duration;

const IMDB_GQL: &str = "https://caching.graphql.imdb.com/";
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fn resize_amazon_img(url: &str, width: u32) -> String {
    if url.contains("m.media-amazon.com/images/") && url.ends_with("._V1_.jpg") {
        url.replace("._V1_.jpg", &format!("._V1_UX{width}_.jpg"))
    } else {
        url.to_string()
    }
}

async fn imdb_graphql(client: &Client, query: &str, variables: Value) -> Result<Value, String> {
    let resp = client
        .post(IMDB_GQL)
        .header("User-Agent", UA)
        .header("Origin", "https://www.imdb.com")
        .header("Referer", "https://www.imdb.com/")
        .header("x-imdb-client-name", "imdb-web-next")
        .timeout(Duration::from_secs(8))
        .json(&json!({ "query": query, "variables": variables }))
        .send()
        .await
        .map_err(|e| format!("IMDb bağlantı hatası: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("IMDb HTTP {}", resp.status().as_u16()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

fn parse_extra_kv(extra: Option<&str>) -> Vec<(String, String)> {
    let Some(ex) = extra else { return vec![] };
    ex.split('&')
        .filter_map(|pair| {
            let (k, v) = pair.split_once('=')?;
            let dec = urlencoding::decode(v).ok()?.into_owned();
            Some((k.trim().to_string(), dec))
        })
        .collect()
}

fn map_title_node_to_meta(node: &Value, fallback_type: &str) -> Option<Value> {
    let id = node.get("id").and_then(|v| v.as_str())?;
    let name = node.pointer("/titleText/text").and_then(|v| v.as_str())?;
    let year = node.pointer("/releaseYear/year").and_then(|v| v.as_i64());
    let end_year = node.pointer("/releaseYear/endYear").and_then(|v| v.as_i64());
    let release_info = match (year, end_year) {
        (Some(y), Some(e)) if e > y => format!("{y}–{e}"),
        (Some(y), _) => format!("{y}"),
        _ => String::new(),
    };
    let poster = node
        .pointer("/primaryImage/url")
        .and_then(|v| v.as_str())
        .map(|u| resize_amazon_img(u, 512));
    let rating = node
        .pointer("/ratingsSummary/aggregateRating")
        .and_then(|v| v.as_f64())
        .map(|r| format!("{r:.1}"));
    let genres: Vec<String> = node
        .pointer("/titleGenres/genres")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|g| g.pointer("/genre/text").and_then(|t| t.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let description = node
        .pointer("/plot/plotText/plainText")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let runtime = node
        .pointer("/runtime/seconds")
        .and_then(|v| v.as_u64())
        .filter(|&s| s >= 60)
        .map(|s| format!("{} min", s / 60));

    let raw_type = node.pointer("/titleType/id").and_then(|v| v.as_str()).unwrap_or("");
    let mtype = if raw_type == "tvSeries" || raw_type == "tvMiniSeries" {
        "series"
    } else if raw_type == "movie" || raw_type == "tvMovie" {
        "movie"
    } else {
        fallback_type
    };

    Some(json!({
        "id": id,
        "type": mtype,
        "name": name,
        "poster": poster,
        "releaseInfo": release_info,
        "imdbRating": rating,
        "genres": genres,
        "description": description,
        "runtime": runtime,
    }))
}

/// 100% Independent Catalog Engine powered directly by IMDb GraphQL (zero Stremio/Cinemeta dependency!).
pub async fn fetch_independent_catalog(
    client: &Client,
    media_type: &str,
    catalog_id: &str,
    extra: Option<&str>,
) -> Result<Value, String> {
    let kvs = parse_extra_kv(extra);
    let search_q = kvs.iter().find(|(k, _)| k == "search").map(|(_, v)| v.as_str());
    let genre_q = kvs.iter().find(|(k, _)| k == "genre").map(|(_, v)| v.as_str());

    if let Some(q) = search_q.filter(|s| !s.trim().is_empty()) {
        let (movies, series) = crate::extras::search_imdb_suggestions(client, q).await;
        let list = if media_type == "series" { series } else { movies };
        return Ok(json!({ "metas": list }));
    }

    let type_ids: Vec<&str> = if media_type == "series" {
        vec!["tvSeries", "tvMiniSeries"]
    } else {
        vec!["movie"]
    };

    let is_top_rated = catalog_id.eq_ignore_ascii_case("imdbRating") || catalog_id.eq_ignore_ascii_case("top_rated");
    let (sort_by, sort_order, min_votes) = if is_top_rated {
        ("USER_RATING", "DESC", if media_type == "series" { 60_000 } else { 120_000 })
    } else {
        ("POPULARITY", "ASC", if genre_q.is_some() { 1_500 } else if media_type == "series" { 3_000 } else { 5_000 })
    };

    let genre_clause = if genre_q.is_some() {
        "genreConstraint: { allGenreIds: $genres }"
    } else {
        ""
    };

    let query = format!(
        r#"
        query($types: [String!], $genres: [String!], $minVotes: Int!, $first: Int!) {{
          advancedTitleSearch(
            first: $first
            constraints: {{
              titleTypeConstraint: {{ anyTitleTypeIds: $types }}
              userRatingsConstraint: {{ ratingsCountRange: {{ min: $minVotes }} }}
              {genre_clause}
            }}
            sort: {{ sortBy: {sort_by}, sortOrder: {sort_order} }}
          ) {{
            edges {{
              node {{
                title {{
                  id
                  titleType {{ id }}
                  titleText {{ text }}
                  releaseYear {{ year endYear }}
                  primaryImage {{ url }}
                  ratingsSummary {{ aggregateRating }}
                  titleGenres {{ genres {{ genre {{ text }} }} }}
                  plot {{ plotText {{ plainText }} }}
                  runtime {{ seconds }}
                }}
              }}
            }}
          }}
        }}
        "#
    );

    let vars = json!({
        "types": type_ids,
        "genres": genre_q.map(|g| vec![g]).unwrap_or_default(),
        "minVotes": min_votes,
        "first": 40
    });

    let val = imdb_graphql(client, &query, vars).await?;
    let edges = val
        .pointer("/data/advancedTitleSearch/edges")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let metas: Vec<Value> = edges
        .iter()
        .filter_map(|e| e.pointer("/node/title"))
        .filter_map(|t| map_title_node_to_meta(t, media_type))
        .collect();

    Ok(json!({ "metas": metas }))
}

fn map_tvmaze_episodes_to_videos(clean_id: &str, ep_arr: &[Value]) -> Vec<Value> {
    ep_arr
        .iter()
        .filter_map(|ep| {
            let s = ep.get("season")?.as_i64()?;
            let n = ep.get("number")?.as_i64()?;
            if s <= 0 || n <= 0 {
                return None;
            }
            let ep_name = ep.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let released = ep
                .get("airstamp")
                .or_else(|| ep.get("airdate"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let overview = ep.get("summary").and_then(|v| v.as_str()).unwrap_or("");
            let thumb = ep
                .get("thumbnail")
                .or_else(|| ep.pointer("/image/original"))
                .or_else(|| ep.pointer("/image/medium"))
                .or_else(|| ep.get("image"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty());
            let rating = ep
                .pointer("/rating/average")
                .or_else(|| ep.get("rating"))
                .and_then(|v| v.as_f64())
                .filter(|&r| r > 0.0)
                .map(|r| format!("{r:.1}"));
            Some(json!({
                "id": format!("{clean_id}:{s}:{n}"),
                "season": s,
                "episode": n,
                "number": n,
                "name": ep_name,
                "title": ep_name,
                "overview": overview,
                "released": released,
                "thumbnail": thumb,
                "rating": rating,
                "imdbRating": rating,
            }))
        })
        .collect()
}

/// 100% Independent Full Metadata Engine (IMDb GraphQL + TVMaze Seasons/Episodes — zero Cinemeta!).
pub async fn fetch_independent_meta(
    client: &Client,
    media_type: &str,
    id: &str,
) -> Result<Value, String> {
    let clean_id = id.split(':').next().unwrap_or(id).trim();
    if !clean_id.starts_with("tt") {
        return Err("Desteklenmeyen içerik kimliği".to_string());
    }

    let query = r#"
    query($id: ID!) {
      title(id: $id) {
        id
        titleType { id }
        titleText { text }
        releaseYear { year endYear }
        runtime { seconds }
        ratingsSummary { aggregateRating }
        primaryImage { url }
        plot { plotText { plainText } }
        titleGenres { genres { genre { text } } }
        directors: credits(first: 3, filter: { categories: ["director"] }) {
          edges { node { name { nameText { text } } } }
        }
        cast: credits(first: 10, filter: { categories: ["actor", "actress"] }) {
          edges { node { name { nameText { text } } } }
        }
        images(first: 8, filter: { types: ["still_frame", "publicity"] }) {
          edges { node { url width height } }
        }
        primaryVideos(first: 2) {
          edges { node { id } }
        }
      }
    }
    "#;

    let imdb_fut = imdb_graphql(client, query, json!({ "id": clean_id }));
    let tvm_fut = fetch_tvmaze_embedded(client, clean_id, media_type == "series");

    let (imdb_res, tvm_opt) = tokio::join!(imdb_fut, tvm_fut);
    let imdb_val = imdb_res?;
    let title = imdb_val
        .pointer("/data/title")
        .filter(|v| !v.is_null())
        .ok_or_else(|| "İçerik metadata bilgisi bulunamadı".to_string())?;

    let mut meta = map_title_node_to_meta(title, media_type)
        .ok_or_else(|| "Geçersiz metadata yanıtı".to_string())?;

    let directors: Vec<String> = title
        .pointer("/directors/edges")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|e| e.pointer("/node/name/nameText/text").and_then(|s| s.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let cast: Vec<String> = title
        .pointer("/cast/edges")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|e| e.pointer("/node/name/nameText/text").and_then(|s| s.as_str()).map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    // Pick best widescreen landscape backdrop from IMDb stills
    let backdrop = title
        .pointer("/images/edges")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|e| e.get("node"))
                .find(|n| {
                    let w = n.get("width").and_then(|v| v.as_u64()).unwrap_or(0);
                    let h = n.get("height").and_then(|v| v.as_u64()).unwrap_or(1);
                    w > h && w >= 800
                })
                .or_else(|| arr.first().and_then(|e| e.get("node")))
                .and_then(|n| n.get("url").and_then(|u| u.as_str()))
                .map(|u| resize_amazon_img(u, 1920))
        });

    let has_imdb_video = title
        .pointer("/primaryVideos/edges")
        .and_then(|v| v.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false);

    if let Some(obj) = meta.as_object_mut() {
        obj.insert("director".to_string(), json!(directors));
        obj.insert("cast".to_string(), json!(cast));
        obj.insert(
            "logo".to_string(),
            json!(format!("https://images.metahub.space/logo/medium/{clean_id}/img")),
        );
        if let Some(bg) = backdrop {
            obj.insert("background".to_string(), json!(bg));
        }
        if has_imdb_video {
            obj.insert("trailers".to_string(), json!([{ "source": clean_id, "type": "Trailer" }]));
        }

        // Attach TVMaze seasons + episode list (with HD stills & ratings!) for series
        if let Some(show_json) = tvm_opt {
            if let Some(sched) = normalize_tvmaze_schedule(&show_json) {
                if let Some(st) = sched.status {
                    obj.insert("tvmazeStatus".to_string(), json!(st));
                }
                obj.insert("tvmazeSeasons".to_string(), sched.seasons.clone());
                obj.insert("tvmazeEpisodes".to_string(), sched.episodes.clone());
                if let Some(ep_arr) = sched.episodes.as_array() {
                    let videos = map_tvmaze_episodes_to_videos(clean_id, ep_arr);
                    obj.insert("videos".to_string(), json!(videos));
                }
            }
        }
    }

    Ok(json!({ "meta": meta }))
}

async fn fetch_tvmaze_embedded(client: &Client, imdb_id: &str, is_series: bool) -> Option<Value> {
    if !is_series {
        return None;
    }
    let lookup_url = format!("https://api.tvmaze.com/lookup/shows?imdb={imdb_id}");
    let resp = client
        .get(&lookup_url)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let show: Value = resp.json().await.ok()?;
    let show_id = show.get("id").and_then(|v| v.as_u64())?;
    let detail_url = format!("https://api.tvmaze.com/shows/{show_id}?embed[]=seasons&embed[]=episodes");
    let resp2 = client
        .get(&detail_url)
        .timeout(Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp2.status().is_success() {
        return None;
    }
    resp2.json::<Value>().await.ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_catalog_extra_and_node_mapping() {
        let kvs = parse_extra_kv(Some("genre=Sci-Fi&skip=20"));
        assert_eq!(kvs[0], ("genre".to_string(), "Sci-Fi".to_string()));
        assert_eq!(kvs[1], ("skip".to_string(), "20".to_string()));

        let sample = json!({
            "id": "tt15239678",
            "titleType": { "id": "movie" },
            "titleText": { "text": "Dune: Part Two" },
            "releaseYear": { "year": 2024 },
            "primaryImage": { "url": "https://m.media-amazon.com/images/M/MV5BTEST._V1_.jpg" },
            "ratingsSummary": { "aggregateRating": 8.4 },
            "titleGenres": { "genres": [{ "genre": { "text": "Sci-Fi" } }] },
            "plot": { "plotText": { "plainText": "Paul Atreides unites with the Fremen." } },
            "runtime": { "seconds": 9960 }
        });
        let mapped = map_title_node_to_meta(&sample, "movie").unwrap();
        assert_eq!(mapped["id"], "tt15239678");
        assert_eq!(mapped["name"], "Dune: Part Two");
        assert_eq!(mapped["imdbRating"], "8.4");
        assert_eq!(mapped["runtime"], "166 min");
        assert_eq!(
            mapped["poster"],
            "https://m.media-amazon.com/images/M/MV5BTEST._V1_UX512_.jpg"
        );
    }

    #[test]
    fn test_series_episode_thumbnails_and_ratings_mapping() {
        let raw_show = json!({
            "status": "Running",
            "_embedded": {
                "seasons": [{ "number": 2, "premiereDate": "2024-10-13", "episodeOrder": 20 }],
                "episodes": [
                    {
                        "season": 2,
                        "number": 11,
                        "name": "Shades of Gray",
                        "airdate": "2025-03-02",
                        "airstamp": "2025-03-03T01:00:00+00:00",
                        "rating": { "average": 8.0 },
                        "image": {
                            "medium": "https://static.tvmaze.com/uploads/images/medium_landscape/558/1395418.jpg",
                            "original": "https://static.tvmaze.com/uploads/images/original_untouched/558/1395418.jpg"
                        },
                        "summary": "<p>Colter tracks a missing witness.</p>"
                    }
                ]
            }
        });
        let sched = normalize_tvmaze_schedule(&raw_show).expect("schedule normalized");
        let ep_arr = sched.episodes.as_array().unwrap();
        let videos = map_tvmaze_episodes_to_videos("tt13875494", ep_arr);
        assert_eq!(videos.len(), 1);
        assert_eq!(
            videos[0]["thumbnail"].as_str(),
            Some("https://static.tvmaze.com/uploads/images/original_untouched/558/1395418.jpg")
        );
        assert_eq!(videos[0]["rating"].as_str(), Some("8.0"));
        assert_eq!(videos[0]["imdbRating"].as_str(), Some("8.0"));
    }
}
