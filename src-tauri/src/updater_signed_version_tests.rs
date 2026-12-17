//! The updater refuses an older package from a changed feed (#181).
//!
//! `latest.json` is not signed, only the package is. A changed feed could
//! announce a higher version with the package and signature of an older
//! release. Since 2.12 the plugin compares the announced version with the
//! version in the signature's trusted comment (`tauri build` writes it; every
//! Splitkick release has it). `requireSignedVersion` in `tauri.fork.conf.json`
//! also refuses a signature with no version, which would otherwise skip the
//! check. These tests run the real plugin against a local feed with a
//! throwaway key; the shipped updater section is used as is, only the key and
//! the feed address change.
//!
//! Not on Windows: the mock runtime does not start there (see Cargo.toml).

use std::io::{Read, Write};
use std::net::TcpListener;

use tauri_plugin_updater::{Error, UpdaterExt};

/// Throwaway key pair made for this test; the private half was deleted.
const PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEM2NDREREZBRkNGNEVGMEMKUldRTTcvVDgrdDFFeGtwRU9ZWWFGalNub3NmTm5pcWc0YmhoRmpod1hGRTg0TVArU3pjTTcxNksK";
/// A package as an older release (1.0.0) shipped it.
const OLD_PACKAGE: &[u8] = b"Splitkick 1.0.0 test package (#181)";
/// `tauri signer sign --app-version 1.0.0` of `OLD_PACKAGE` with that key.
const SIGNED_FOR_1_0_0: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRTTcvVDgrdDFFeHZOeWoxNEp6bHErN1ZndHlFcFpRd3JCQzdTbFJtaTZkdkFWUlJzbXJ4aHMxM2RuNXg5Y1NHbkg3N0FiSGpoVWZCSEo1dEJkZXRrRzNQMWVzbk9HV0FBPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NTQxOTgxCWZpbGU6b2xkLXBhY2thZ2UuYmluCXZlcnNpb246MS4wLjAKejhvK0Z5ZlNiWk5kYVVQL0ErVXRTK3dnSDF5eVB2bWU1OWM5OXdqZ21WWklaeDlPR3FoLzhCc2JldEhMZzJGeG1ETGxhd3UwR1NYdXRKMmRYMjEyQnc9PQo=";

/// `tauri signer sign` of `OLD_PACKAGE` without `--app-version`: no version.
const SIGNED_WITHOUT_VERSION: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRTTcvVDgrdDFFeGg2cC9ocTM5OTNlK0FwQjRGbHBVaFVjTmlHTEdBb1E2NWJudHBSVEhRemh5U3UybVBhWHpHYkVNOExmMVUyaStVei9VcWx0Y0VhL29JTUltTWR3dWdNPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NTQyMDM3CWZpbGU6bGVnYWN5CjZGMmlkdnUxRWllNXFUY2twcW4wRHFyT3Jody8xV3Exc2Fic3ZIRmFmbXYwVGFzc05rM1p1UmJTUjZ3UlZ6Mkw5VUhVcTg1MVV3cFp1azJDM28zbEFnPT0K";

/// The `plugins.updater` section that ships in the Splitkick build.
fn shipped_updater_config() -> serde_json::Value {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.fork.conf.json")).unwrap();
    config["plugins"]["updater"].clone()
}

/// Serves `latest.json` (announcing `version` with `signature`) and the old
/// package on a local port until the test ends. Returns the base URL.
fn serve_feed(version: &str, signature: &str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let target = tauri_plugin_updater::target().expect("updater target");
    let feed = serde_json::json!({
        "version": version,
        "platforms": {
            target: { "signature": signature, "url": format!("{base}/package") }
        }
    })
    .to_string();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = [0u8; 4096];
            let read = stream.read(&mut request).unwrap_or(0);
            let request = String::from_utf8_lossy(&request[..read]);
            let body: &[u8] = if request.starts_with("GET /latest.json") {
                feed.as_bytes()
            } else {
                OLD_PACKAGE
            };
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(body);
        }
    });
    base
}

/// Checks the feed with the real plugin and downloads (and so verifies) the
/// package. The app under test is 0.1.0 (the mock context).
fn check_and_download(
    updater: serde_json::Value,
    version: &str,
    signature: &str,
) -> tauri_plugin_updater::Result<()> {
    let base = serve_feed(version, signature);
    let mut updater = updater;
    updater["pubkey"] = PUBKEY.into();
    updater["endpoints"] = serde_json::json!([format!("{base}/latest.json")]);
    updater["dangerousInsecureTransportProtocol"] = true.into();

    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), updater);
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();

    tauri::async_runtime::block_on(async {
        let update = app
            .updater()?
            .check()
            .await?
            .expect("the feed offers an update");
        assert_eq!(update.version, version);
        update.download(|_, _| {}, || {}).await.map(|_| ())
    })
}

#[test]
fn shipped_config_requires_a_signed_version() {
    assert_eq!(shipped_updater_config()["requireSignedVersion"], true);
}

#[test]
fn accepts_a_package_signed_for_the_announced_version() {
    check_and_download(shipped_updater_config(), "1.0.0", SIGNED_FOR_1_0_0).unwrap();
}

#[test]
fn refuses_an_older_package_announced_under_a_higher_version() {
    let error =
        check_and_download(shipped_updater_config(), "9.9.9", SIGNED_FOR_1_0_0).unwrap_err();
    assert!(
        matches!(error, Error::SignedVersionMismatch { ref signed, ref announced }
            if signed == "1.0.0" && announced == "9.9.9"),
        "unexpected error: {error}"
    );
}

#[test]
fn refuses_a_package_whose_signature_has_no_version() {
    let error =
        check_and_download(shipped_updater_config(), "9.9.9", SIGNED_WITHOUT_VERSION).unwrap_err();
    assert!(
        matches!(error, Error::MissingSignedVersion),
        "unexpected error: {error}"
    );
}

/// Without the option the versionless signature gets through: the option is
/// what stops it.
#[test]
fn without_the_option_a_versionless_signature_is_installed() {
    let mut updater = shipped_updater_config();
    updater["requireSignedVersion"] = false.into();
    check_and_download(updater, "9.9.9", SIGNED_WITHOUT_VERSION).unwrap();
}
