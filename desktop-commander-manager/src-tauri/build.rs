use std::path::PathBuf;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

fn main() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let repository_root = manifest_dir.join("../..");
    let package_path = repository_root.join("package.json");
    let package: serde_json::Value = serde_json::from_slice(
        &std::fs::read(&package_path).expect("read Worker package.json for version metadata"),
    ).expect("parse Worker package.json");
    let worker_version = package["version"].as_str().expect("Worker package.json version");
    println!("cargo:rustc-env=DC_WORKER_VERSION={worker_version}");

    let git_commit = Command::new("git")
        .args(["rev-parse", "--short=12", "HEAD"])
        .current_dir(&repository_root)
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=DC_GIT_COMMIT={git_commit}");

    let build_timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .to_string();
    println!("cargo:rustc-env=DC_BUILD_TIMESTAMP={build_timestamp}");

    println!("cargo:rerun-if-changed={}", package_path.display());
    println!("cargo:rerun-if-changed={}", repository_root.join("src/version.ts").display());
    let git_dir = repository_root.join(".git");
    let head_path = git_dir.join("HEAD");
    println!("cargo:rerun-if-changed={}", head_path.display());
    if let Ok(head_contents) = std::fs::read_to_string(&head_path) {
        if let Some(ref_rel) = head_contents.trim().strip_prefix("ref: ") {
            println!("cargo:rerun-if-changed={}", git_dir.join(ref_rel).display());
        }
    }
    let packed_refs = git_dir.join("packed-refs");
    if packed_refs.exists() {
        println!("cargo:rerun-if-changed={}", packed_refs.display());
    }
    // Keep Tauri's resource/config generation in addition to our release metadata.
    tauri_build::build();
}
