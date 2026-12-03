use reqwest::Url;
use slive_core::{Deck, DeckRouting};

#[derive(Debug, PartialEq, Eq)]
pub enum SiteUrlError {
    Invalid,
    Insecure,
}

#[derive(Debug, PartialEq, Eq)]
pub struct RemoteSite {
    pub origin: String,
    pub base_path: String,
}

impl RemoteSite {
    pub fn site_url(&self) -> String {
        format!("{}{}", self.origin, self.base_path)
    }
}

pub fn parse_remote_site_url(input: &str) -> Result<RemoteSite, SiteUrlError> {
    use SiteUrlError::{Insecure, Invalid};

    if input
        .bytes()
        .any(|b| !printable(b) || b"\\%?#@".contains(&b))
    {
        return Err(Invalid);
    }
    let (scheme, rest) = input.split_once("://").ok_or(Invalid)?;
    let scheme = scheme.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https") {
        return Err(Invalid);
    }
    let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let ipv6 = authority.starts_with('[');
    let host_end = if ipv6 {
        authority.find(']').ok_or(Invalid)? + 1
    } else {
        authority.find(':').unwrap_or(authority.len())
    };
    let (host, port) = authority.split_at(host_end);
    if host.is_empty()
        || (!ipv6
            && !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b)))
        || (!port.is_empty()
            && !port.strip_prefix(':').is_some_and(|digits| {
                !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
            }))
    {
        return Err(Invalid);
    }
    let host = host.to_ascii_lowercase();
    if scheme == "http" && !matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]") {
        return Err(Insecure);
    }

    let base_path = if path.ends_with('/') {
        path.to_owned()
    } else {
        format!("{path}/")
    };
    if !canonical_base_path(&base_path) {
        return Err(Invalid);
    }

    let url = Url::parse(input).map_err(|_| Invalid)?;
    if !ipv6 && url.host_str() != Some(host.as_str()) {
        return Err(Invalid);
    }
    Ok(RemoteSite {
        origin: url.origin().ascii_serialization(),
        base_path,
    })
}

pub fn canonical_base_path(path: &str) -> bool {
    path == "/"
        || path
            .strip_prefix('/')
            .and_then(|tail| tail.strip_suffix('/'))
            .is_some_and(|tail| tail.split('/').all(|part| valid_segment(part, b"._~-")))
}

fn valid_segment(segment: &str, punctuation: &[u8]) -> bool {
    !matches!(segment, "" | "." | "..")
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || punctuation.contains(&b))
}

pub(crate) fn native_deck_id(id: &str) -> bool {
    id.split('/').all(|part| valid_segment(part, b"_-"))
}

fn printable(byte: u8) -> bool {
    (0x21..=0x7e).contains(&byte)
}

fn escape(bytes: &[u8]) -> Option<u8> {
    let digit = |b| char::from(b).to_digit(16).map(|digit| digit as u8);
    Some(digit(*bytes.get(1)?)? * 16 + digit(*bytes.get(2)?)?)
}

pub(crate) fn raw_target(target: &str) -> (&str, &str) {
    target
        .find('?')
        .map_or((target, ""), |index| target.split_at(index))
}

/// Raw checks must run before URL normalization or conversion to a filesystem path.
pub fn resource_path(path: &str, base: &str) -> Option<String> {
    if !path.starts_with(base)
        || !path.starts_with('/')
        || path.contains("//")
        || path.bytes().any(|b| !printable(b) || b"\\?#".contains(&b))
        || path.split('/').any(|part| matches!(part, "." | ".."))
    {
        return None;
    }
    let mut decoded = Vec::with_capacity(path.len());
    let mut rest = path.as_bytes();
    while let Some((&first, tail)) = rest.split_first() {
        if first == b'%' {
            let byte = escape(rest)?;
            if byte.is_ascii_control() || b"/\\%".contains(&byte) {
                return None;
            }
            decoded.push(byte);
            rest = &rest[3..];
        } else {
            decoded.push(first);
            rest = tail;
        }
    }
    let decoded = String::from_utf8(decoded).ok()?;
    if !decoded.starts_with(base) || decoded.split('/').any(|part| matches!(part, "." | "..")) {
        return None;
    }
    Some(decoded)
}

pub(crate) fn strip_native_query(query: &str) -> String {
    let Some(tokens) = query.strip_prefix('?') else {
        return String::new();
    };
    let kept: Vec<_> = tokens
        .split('&')
        .filter(|token| {
            let key = token.split_once('=').map_or(*token, |(key, _)| key);
            let mut decoded = Vec::with_capacity(key.len());
            let mut rest = key.as_bytes();
            while let Some((&byte, tail)) = rest.split_first() {
                match byte {
                    b'%' => {
                        let Some(byte) = escape(rest) else {
                            return true;
                        };
                        decoded.push(byte);
                        rest = &rest[3..];
                    }
                    b'+' => {
                        decoded.push(b' ');
                        rest = tail;
                    }
                    _ => {
                        decoded.push(byte);
                        rest = tail;
                    }
                }
            }
            !matches!(
                decoded.as_slice(),
                b"nativeParentOrigin" | b"nativeMount" | b"nativeProtocol"
            )
        })
        .collect();
    if kept.is_empty() {
        String::new()
    } else {
        format!("?{}", kept.join("&"))
    }
}

fn matches_page(path: &str, base: &str, decks: &[Deck], directory_index: bool) -> bool {
    if resource_path(path, base).is_none() {
        return false;
    }
    let path = if directory_index {
        let Some(path) = path.strip_suffix('/') else {
            return false;
        };
        path
    } else {
        path
    };
    let Some((directory, page)) = path.rsplit_once('/') else {
        return false;
    };
    if !page.starts_with(|c: char| ('1'..='9').contains(&c))
        || !page.bytes().all(|b| b.is_ascii_digit())
    {
        return false;
    }
    let Ok(page) = page.parse::<usize>() else {
        return false;
    };
    decks.iter().any(|deck| {
        let entry_directory = deck.entry.trim_end_matches('/').rsplit_once('/');
        entry_directory.is_some_and(|(entry, _)| entry == directory)
            && page <= deck.click_totals.len()
    })
}

pub(crate) fn known_missing_slash(path: &str, base: &str, decks: &[Deck]) -> bool {
    decks.first().and_then(|deck| deck.routing) == Some(DeckRouting::DirectoryIndex)
        && !path.ends_with('/')
        && matches_page(&format!("{path}/"), base, decks, true)
}

pub fn allows_bundled_viewer(url: &Url) -> bool {
    url.as_str() == "about:blank"
        || (matches!(
            (url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
        ) && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/index.html"
            && matches!(url.query(), Some("role=presenter" | "role=audience")))
}

pub fn allows_viewer_navigation(url: &Url, origin: &str, base: &str, decks: &[Deck]) -> bool {
    let same_origin = if origin == "deck://localhost" {
        // Wry uses an HTTP origin for custom protocols on WebView2.
        (url.scheme() == "deck" && url.host_str() == Some("localhost") && url.port().is_none())
            || (cfg!(target_os = "windows")
                && url.origin().ascii_serialization() == "http://deck.localhost")
    } else {
        url.origin().ascii_serialization() == origin
    };
    if !same_origin || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let directory_index =
        decks.first().and_then(|deck| deck.routing) == Some(DeckRouting::DirectoryIndex);
    matches_page(url.path(), base, decks, directory_index)
        || (directory_index && known_missing_slash(url.path(), base, decks))
}

/// The only accepted redirect is an add-slash on a registered document.
/// Compare the raw target before handing it to a URL parser.
pub(crate) fn add_slash_location(
    origin: &str,
    base: &str,
    decks: &[Deck],
    path: &str,
    clean_query: &str,
    location: &str,
) -> bool {
    if !known_missing_slash(path, base, decks)
        || !location
            .bytes()
            .all(|b| printable(b) && b != b'\\' && b != b'#')
        || location.starts_with("//")
    {
        return false;
    }
    let expected = format!("{path}/{clean_query}");
    let (target, _) = raw_target(location);
    if target.starts_with('/') {
        return location == expected;
    }
    if let Some((scheme, rest)) = target.split_once("://") {
        let Some(end) = rest.find('/') else {
            return false;
        };
        let authority_end = scheme.len() + 3 + end;
        return parse_remote_site_url(&location[..authority_end])
            .is_ok_and(|site| site.origin == origin)
            && location[authority_end..] == expected;
    }
    let (_, segment) = path.rsplit_once('/').expect("registered document path");
    location == format!("{segment}/{clean_query}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn matches_frozen_url_corpus() {
        let corpus: Value =
            serde_json::from_str(include_str!("../tests/fixtures/site-url-corpus.json")).unwrap();
        let mut accepted = 0;
        let mut rejected = 0;
        for vector in corpus["vectors"].as_array().unwrap() {
            let parsed = vector["input"]
                .as_str()
                .and_then(|value| parse_remote_site_url(value).ok());
            let actual = match parsed {
                Some(site) => {
                    accepted += 1;
                    json!({"origin":site.origin,"basePath":site.base_path,"siteUrl":site.site_url()})
                }
                None => {
                    rejected += 1;
                    Value::Null
                }
            };
            assert_eq!(actual, vector["expected"], "{}", vector["id"]);
        }
        assert_eq!((accepted, rejected), (14, 52));
    }

    #[test]
    fn navigation_and_redirects_use_the_registered_numeric_routes() {
        let origin = "https://example.com:8443";
        let base = "/slides/";
        let decks = [Deck {
            id: "topic/demo".into(),
            entry: "/slides/topic/demo/1/".into(),
            revision: "r1".into(),
            click_totals: vec![0, 2],
            routing: Some(DeckRouting::DirectoryIndex),
            playback: None,
        }];
        let allowed = |value: &str| {
            allows_viewer_navigation(&Url::parse(value).unwrap(), origin, base, &decks)
        };
        assert!(allowed(&format!("{origin}/slides/topic/demo/2/?clicks=2")));
        assert!(allowed(&format!("{origin}/slides/topic/demo/2")));
        for url in [
            "https://example.com/slides/topic/demo/2/",
            "https://other.test:8443/slides/topic/demo/2/",
            "https://example.com:8443/slides2/topic/demo/2/",
            "https://example.com:8443/slides/topic%2fdemo/2/",
            "https://example.com:8443/slides/topic/demo/3/",
            "https://example.com:8443/slides/topic/demo/01/",
            "https://example.com:8443/slides/topic/demo/1/index.html",
        ] {
            assert!(!allowed(url), "{url}");
        }
        let path = "/slides/topic/demo/1";
        let query = "?x=a%2Bb&x=a+b";
        let valid =
            |location: &str| add_slash_location(origin, base, &decks, path, query, location);
        for value in [
            format!("1/{query}"),
            format!("{path}/{query}"),
            format!("{origin}{path}/{query}"),
        ] {
            assert!(valid(&value), "{value}");
        }
        for value in [
            format!("//example.com:8443{path}/{query}"),
            format!("https://u@example.com:8443{path}/{query}"),
            format!("https://example.com{path}/{query}"),
            format!("{path}/{query}#anchor"),
            format!("/slides/../{path}/{query}"),
            format!("/slides/topic%2Fdemo/1/{query}"),
            format!("{path}//{query}"),
            format!("{path}/?x=a+b&x=a%2Bb"),
        ] {
            assert!(!valid(&value), "{value}");
        }
    }

    #[test]
    fn resources_require_raw_and_decoded_paths_inside_base() {
        for path in [
            "/slides2/a",
            "/%73lides/a",
            "/slides",
            "/slides//a",
            "/slides/../a",
            "/slides/%2e/a",
            "/slides/.%2e/a",
            "/slides/%2Fa",
            "/slides/%5ca",
            "/slides/%252e",
            "/slides/%00",
            "/slides/%7f",
            "/slides/%zz",
            "/slides/%ff",
        ] {
            assert!(resource_path(path, "/slides/").is_none(), "{path}");
        }
        assert_eq!(
            resource_path("/slides/Group%20One/%E9%9F%B3.woff", "/slides/").unwrap(),
            "/slides/Group One/音.woff"
        );
    }
}
