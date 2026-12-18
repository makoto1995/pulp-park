use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
};

fn collect_files(root: &Path, current: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(current) else {
        return;
    };
    let mut items: Vec<_> = entries.filter_map(Result::ok).collect();
    items.sort_by_key(|e| e.file_name());
    for entry in items {
        let path = entry.path();
        if path.is_dir() {
            collect_files(root, &path, out);
        } else if path.is_file() {
            let rel = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            out.push((rel, path));
        }
    }
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());

    let web_dist = manifest_dir.join("../apps/web/dist");
    let root_sources = manifest_dir.join("../../../assets/sources");
    let polyfills_path = manifest_dir.join("../assets/runtime/polyfills.js");
    let root_runtime = manifest_dir.join("../../../assets/runtime/park_runtime.js");

    println!("cargo:rerun-if-changed={}", web_dist.display());
    println!("cargo:rerun-if-changed={}", root_sources.display());
    println!("cargo:rerun-if-changed={}", polyfills_path.display());
    println!("cargo:rerun-if-changed={}", root_runtime.display());

    let mut web_files = Vec::new();
    collect_files(&web_dist, &web_dist, &mut web_files);
    for (_, path) in &web_files {
        println!("cargo:rerun-if-changed={}", path.display());
    }

    let mut source_files = Vec::new();
    if let Ok(entries) = fs::read_dir(&root_sources) {
        let mut items: Vec<_> = entries.filter_map(Result::ok).collect();
        items.sort_by_key(|e| e.file_name());
        for entry in items {
            let path = entry.path();
            if path.is_file() && path.extension().and_then(|s| s.to_str()) == Some("js") {
                println!("cargo:rerun-if-changed={}", path.display());
                let name = entry.file_name().to_string_lossy().to_string();
                source_files.push((name, path));
            }
        }
    }

    let polyfills_src = if polyfills_path.is_file() {
        polyfills_path
    } else {
        root_runtime
    };
    let index_json = root_sources.join("index.json");
    println!("cargo:rerun-if-changed={}", index_json.display());

    let generated = out_dir.join("embedded_assets.rs");
    let mut f = fs::File::create(&generated).expect("create embedded_assets.rs");

    writeln!(
        f,
        "pub const POLYFILLS_JS: &str = include_str!({:?});",
        polyfills_src.canonicalize().unwrap()
    )
    .unwrap();
    writeln!(
        f,
        "pub const SOURCES_INDEX_JSON: &str = include_str!({:?});",
        index_json.canonicalize().unwrap()
    )
    .unwrap();

    writeln!(f, "pub static WEB_DIST: &[(&str, &[u8])] = &[").unwrap();
    for (rel, path) in &web_files {
        writeln!(
            f,
            "    ({:?}, include_bytes!({:?})),",
            rel,
            path.canonicalize().unwrap()
        )
        .unwrap();
    }
    writeln!(f, "];").unwrap();

    writeln!(f, "pub static BUNDLED_SOURCES: &[(&str, &[u8])] = &[").unwrap();
    for (name, path) in &source_files {
        writeln!(
            f,
            "    ({:?}, include_bytes!({:?})),",
            name,
            path.canonicalize().unwrap()
        )
        .unwrap();
    }
    writeln!(f, "];").unwrap();

    tauri_build::build();
}
