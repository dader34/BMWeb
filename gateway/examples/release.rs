//! The owner's release tool: makes the update key pair and signs the release
//! manifest the gateway reads from the site.
//!
//! - Keep the key file private and out of the repo; only the public key goes in.
//! - Sign from the release's own checkout: the version must match Cargo.toml.
//!
//!   cargo run --example release -- keygen KEY_FILE
//!   cargo run --example release -- pubkey KEY_FILE
//!   cargo run --example release -- sign KEY_FILE VERSION OUT PLATFORM=FILE=URL...

use std::path::Path;

use bmweb_gateway::update::{
    manifest_text, read_manifest, sign, to_hex, Artifact, Verdict, VERSION,
};
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use sha2::{Digest, Sha256};

fn fail(message: impl std::fmt::Display) -> ! {
    eprintln!("{message}");
    std::process::exit(1)
}

fn usage() -> ! {
    fail(
        "usage:\n  release keygen KEY_FILE\n  release pubkey KEY_FILE\n  \
         release sign KEY_FILE VERSION OUT PLATFORM=FILE=URL...\n\
         PLATFORM is e.g. macos-aarch64, macos-x86_64, windows-x86_64, linux-x86_64",
    )
}

/// Reads the key pair from its file.
fn load(path: &str) -> Ed25519KeyPair {
    let bytes = std::fs::read(path).unwrap_or_else(|e| fail(format!("{path}: {e}")));
    Ed25519KeyPair::from_pkcs8(&bytes).unwrap_or_else(|_| fail(format!("{path}: not a key file")))
}

/// Writes a new key pair to a file only this user can read.
fn keygen(path: &str) {
    let doc = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
        .unwrap_or_else(|_| fail("no key could be made"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options
        .open(path)
        .unwrap_or_else(|e| fail(format!("{path}: {e}")));
    std::io::Write::write_all(&mut file, doc.as_ref())
        .unwrap_or_else(|e| fail(format!("{path}: {e}")));
    println!("key written to {path}");
    println!(
        "public key, for PUBLIC_KEY_HEX in gateway/src/update.rs:\n{}",
        to_hex(load(path).public_key().as_ref())
    );
}

/// One platform's download from `PLATFORM=FILE=URL`.
fn artifact(spec: &str) -> (String, Artifact) {
    let mut parts = spec.splitn(3, '=');
    let (Some(platform), Some(file), Some(url)) = (parts.next(), parts.next(), parts.next()) else {
        fail(format!("{spec}: expected PLATFORM=FILE=URL"))
    };
    if !url.starts_with("https://") {
        fail(format!("{url}: the download must be over HTTPS"));
    }
    let bytes = std::fs::read(Path::new(file)).unwrap_or_else(|e| fail(format!("{file}: {e}")));
    let artifact = Artifact {
        url: url.to_string(),
        size: bytes.len() as u64,
        sha256: to_hex(&Sha256::digest(&bytes)),
    };
    (platform.to_string(), artifact)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["keygen", path] => keygen(path),
        ["pubkey", path] => println!("{}", to_hex(load(path).public_key().as_ref())),
        ["sign", path, version, out, specs @ ..] if !specs.is_empty() => {
            if *version != VERSION {
                fail(format!(
                    "version {version} is not this checkout's ({VERSION}): sign from the release's own checkout"
                ));
            }
            let pair = load(path);
            let files: Vec<_> = specs.iter().map(|s| artifact(s)).collect();
            let signed = sign(&pair, &manifest_text(version, &files));
            // read back as a gateway would, for each platform
            let key: [u8; 32] = pair.public_key().as_ref().try_into().expect("32 bytes");
            for (platform, _) in &files {
                match read_manifest(signed.as_bytes(), Some(&key), "0.0.0", platform) {
                    Ok(Verdict::Newer(_)) => {}
                    other => fail(format!(
                        "{platform}: the signed manifest reads as {other:?}"
                    )),
                }
            }
            std::fs::write(out, signed + "\n").unwrap_or_else(|e| fail(format!("{out}: {e}")));
            println!("signed manifest for {version} written to {out}");
        }
        _ => usage(),
    }
}
