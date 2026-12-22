#[tokio::main]
async fn main() {
    // The server has the app's version (src-server/Cargo.toml, which
    // `bun run release:cut` sets with the app's): --version, the
    // `serverVersion` field of /api/auth and the self-update read it.
    // `appVersion` in /api/auth is the version of the web build
    // (jean-build.json); both come from the same release.
    let version = env!("CARGO_PKG_VERSION");
    jean_core::set_app_version(version);
    jean_core::set_release_version(version);
    std::env::set_var("JEAN_HEADLESS", "1");
    if let Err(error) = jean_core::run_server().await {
        eprintln!("Splitkick server failed: {error}");
        std::process::exit(1);
    }
}
