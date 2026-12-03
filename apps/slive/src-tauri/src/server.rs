use crate::site_url::{known_missing_slash, raw_target, resource_path};
use slive_core::Deck;
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const CONTENT_SECURITY_POLICY: &str = "default-src 'self' deck: data: blob:; script-src 'self' deck: 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' deck: 'unsafe-inline'; img-src 'self' deck: data: blob:; font-src 'self' deck: data:; connect-src 'self' deck:;";

pub fn directory_redirect(target: &str, base_path: &str, decks: &[Deck]) -> Option<String> {
    if target
        .bytes()
        .any(|b| !(0x21..=0x7e).contains(&b) || matches!(b, b'\\' | b'#'))
    {
        return None;
    }
    let (path, query) = raw_target(target);
    known_missing_slash(path, base_path, decks).then(|| format!("{path}/{query}"))
}

pub fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|v| v.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "jpg" | "jpeg" => "image/jpeg",
        _ => "application/octet-stream",
    }
}
pub fn serve(
    root: &Path,
    path: &str,
    base_path: &str,
    decks: &[Deck],
    bridge: &str,
) -> Result<(Vec<u8>, &'static str), String> {
    let decoded = resource_path(path, base_path).ok_or("unsupported asset path")?;
    let relative = decoded
        .strip_prefix(base_path)
        .ok_or("asset escaped site base")?;
    if cfg!(windows)
        && relative
            .split('/')
            .any(|part| part.contains(':') || part.ends_with(['.', ' ']))
    {
        return Err("unsupported asset path".into());
    }
    let mut file = root.join(relative);
    let directory_index = is_directory_index(decks);
    if directory_index && path.ends_with('/') {
        file = file.join("index.html");
    } else if !directory_index && !file.is_file() {
        let route = decks
            .iter()
            .find(|deck| {
                let Some((directory, _)) = deck.entry.rsplit_once('/') else {
                    return false;
                };
                path.strip_prefix(directory)
                    .and_then(|tail| tail.strip_prefix('/'))
                    .and_then(|page| page.parse::<usize>().ok())
                    .is_some_and(|page| (1..=deck.click_totals.len()).contains(&page))
            })
            .ok_or("route is not in the fixed registry")?;
        file = root
            .join(
                route
                    .entry
                    .trim_start_matches('/')
                    .rsplit_once('/')
                    .ok_or("invalid legacy entry")?
                    .0,
            )
            .join("index.html");
        if !file.is_file() {
            file = root.join("index.html");
        }
    }
    let file = file.canonicalize().map_err(|e| e.to_string())?;
    if !file.starts_with(root) {
        return Err("asset escaped site root".into());
    }
    let content_type = mime(&file);
    let mut bytes = fs::read(&file).map_err(|e| e.to_string())?;
    if content_type.starts_with("text/html") && !directory_index {
        let original = String::from_utf8(bytes).map_err(|e| e.to_string())?;
        // Legacy builds have no bootstrap. Static builds run their own context and bridge.
        bytes = original
            .replacen(
                "<head>",
                &format!(r#"<head><meta http-equiv="Content-Security-Policy" content="{CONTENT_SECURITY_POLICY}"><script>{bridge}</script>"#),
                1,
            )
            .into_bytes();
    }
    Ok((bytes, content_type))
}
pub fn is_directory_index(decks: &[Deck]) -> bool {
    decks.first().and_then(|deck| deck.routing) == Some(slive_core::DeckRouting::DirectoryIndex)
}

pub fn start_loopback(
    site: PathBuf,
    base_path: String,
    decks: Vec<Deck>,
    bridge: &'static str,
) -> std::io::Result<String> {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    let origin = format!("http://{}", listener.local_addr()?);
    // Fixed read-only site, bound only to loopback. No commands, notes or paths
    // outside the prepared site are reachable over HTTP.
    let directory_index = is_directory_index(&decks);
    for _ in 0..4 {
        let listener = listener.try_clone()?;
        let site = site.clone();
        let decks = decks.clone();
        let base_path = base_path.clone();
        std::thread::spawn(move || {
            for connection in listener.incoming() {
                let Ok(mut stream) = connection else { continue };
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(2)));
                let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(5)));
                let mut request = Vec::new();
                let mut chunk = [0u8; 2048];
                while request.len() < 16384 && !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => request.extend_from_slice(&chunk[..n]),
                    }
                }
                let text = String::from_utf8_lossy(&request);
                let mut parts = text.lines().next().unwrap_or("").split_whitespace();
                let method = parts.next().unwrap_or("");
                let target = parts.next().unwrap_or("");
                let read_only = matches!(method, "GET" | "HEAD");
                if read_only && let Some(location) = directory_redirect(target, &base_path, &decks)
                {
                    let _ = write!(
                        stream,
                        "HTTP/1.1 301 Moved Permanently\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    );
                    continue;
                }
                let (path, _) = raw_target(target);
                let result = if read_only {
                    serve(&site, path, &base_path, &decks, bridge)
                } else {
                    Err("read-only assets".into())
                };
                let (status, body, mime) = match result {
                    Ok((body, mime)) => ("200 OK", body, mime),
                    Err(_) => ("404 Not Found", b"Asset not found".to_vec(), "text/plain"),
                };
                let csp = if directory_index && mime.starts_with("text/html") {
                    format!("Content-Security-Policy: {CONTENT_SECURITY_POLICY}\r\n")
                } else {
                    String::new()
                };
                let header = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n{csp}Cache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                if stream.write_all(header.as_bytes()).is_ok() && method != "HEAD" {
                    let _ = stream.write_all(&body);
                }
            }
        });
    }
    Ok(origin)
}

#[cfg(test)]
mod tests {
    use super::serve;
    use slive_core::Deck;
    use std::fs;
    use tempfile::tempdir;

    fn deck() -> Deck {
        Deck {
            id: "deck-one".into(),
            revision: "r1".into(),
            entry: "/deck-one/index.html".into(),
            click_totals: vec![0, 1],
            routing: None,
            playback: None,
        }
    }

    #[test]
    fn serves_registered_page_routes_and_injects_the_bridge() {
        let temp = tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("deck-one")).unwrap();
        fs::write(
            root.join("deck-one/index.html"),
            "<html><head></head><body>deck</body></html>",
        )
        .unwrap();
        fs::write(root.join("deck-one/app.js"), "window.ready = true").unwrap();

        let (body, mime) = serve(
            &root,
            "/deck-one/2",
            "/",
            &[deck()],
            "window.__nativeSlidevBridge = true;",
        )
        .unwrap();
        let html = String::from_utf8(body).unwrap();
        assert_eq!(mime, "text/html; charset=utf-8");
        assert!(html.contains("Content-Security-Policy"));
        assert!(html.contains("window.__nativeSlidevBridge"));
        assert!(
            String::from_utf8(
                serve(&root, "/deck-one/app.js", "/", &[deck()], "bridge")
                    .unwrap()
                    .0,
            )
            .unwrap()
            .contains("window.ready")
        );
        assert!(serve(&root, "/deck-one/3", "/", &[deck()], "bridge").is_err());
    }

    #[test]
    fn static_documents_serve_physical_index_and_csp_without_legacy_injection() {
        let temp = tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("topic/deep/1")).unwrap();
        fs::create_dir_all(root.join("assets")).unwrap();
        let html = "<html><head><script>window.__slidockStaticEntry = {version: 1}</script><script src='/slides/bootstrap.js'></script></head><body>page-one</body></html>";
        fs::write(root.join("topic/deep/1/index.html"), html).unwrap();
        fs::write(root.join("assets/Group One 音.svg"), "svg").unwrap();
        fs::write(root.join("index.html"), "home").unwrap();
        let decks = vec![Deck {
            id: "topic/deep".into(),
            entry: "/slides/topic/deep/1/".into(),
            routing: Some(slive_core::DeckRouting::DirectoryIndex),
            ..deck()
        }];
        let origin =
            super::start_loopback(root, "/slides/".into(), decks, "LEGACY_BRIDGE").unwrap();
        let client = reqwest::blocking::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(3))
            .build()
            .unwrap();
        let get = |path| client.get(format!("{origin}{path}")).send().unwrap();
        let page = get("/slides/topic/deep/1/");
        assert_eq!(page.status().as_u16(), 200);
        assert_eq!(
            page.headers()["content-security-policy"],
            super::CONTENT_SECURITY_POLICY
        );
        assert_eq!(page.text().unwrap(), html);
        assert_eq!(get("/slides/").text().unwrap(), "home");
        assert_eq!(
            get("/slides/assets/Group%20One%20%E9%9F%B3.svg")
                .text()
                .unwrap(),
            "svg"
        );
        let redirect = get("/slides/topic/deep/1?x=a%2bb&x=a+b");
        assert_eq!(redirect.status().as_u16(), 301);
        assert_eq!(
            redirect.headers()["location"],
            "/slides/topic/deep/1/?x=a%2bb&x=a+b"
        );
        for path in [
            "/slides/topic/deep/2/",
            "/slides/topic/deep/3",
            "/slides2/topic/deep/1/",
            "/slides%2fassets/x.svg",
        ] {
            assert_eq!(get(path).status().as_u16(), 404, "{path}");
        }
    }

    #[test]
    fn rejects_asset_path_traversal() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("site");
        fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();

        for path in [
            "/../outside.html",
            "/%2e%2e/outside.html",
            "/folder\\escape",
        ] {
            assert!(
                serve(&root, path, "/", &[deck()], "bridge").is_err(),
                "{path}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_that_escape_the_site_root() {
        use std::os::unix::fs::symlink;

        let temp = tempdir().unwrap();
        let root = temp.path().join("site");
        let outside = temp.path().join("outside.html");
        fs::create_dir_all(&root).unwrap();
        fs::write(&outside, "outside").unwrap();
        symlink(&outside, root.join("escape.html")).unwrap();
        let root = root.canonicalize().unwrap();
        assert!(serve(&root, "/escape.html", "/", &[deck()], "bridge").is_err());
    }
}
