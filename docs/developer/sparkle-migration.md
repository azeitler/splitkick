# Sparkle and WinSparkle: plan and findings

**Decided 2026-12-14:** Splitkick changes from the Tauri updater to
[Sparkle](https://sparkle-project.org) 2 on macOS and
[WinSparkle](https://github.com/vslavik/winsparkle) on Windows. Linux keeps no
updater (no fork build uses one). This file is the work list and the findings
of the evaluation (trials on 2026-12-12 with macOS and 2026-12-13 with
Windows 11). Nothing in the app is changed yet.

**Proven** = seen in the trials. **Source** = read in documentation or source
code. **Assumption** = not tested.

## Why

The Tauri updater is not unsafe. Sparkle wins on four points:

- **Recovery after a lost signing key** through a Developer ID signed DMG
  (proven). With the Tauri updater, a lost key strands every user.
- **Installation after the app has ended** (proven). The Tauri updater replaces
  the app while it runs; Splitkick therefore installs only just before the
  restart.
- **A complete update window**: release notes, Skip, Remind Me Later,
  progress, errors (proven).
- **Small downloads**: deltas with fallback to the full archive (proven).
  Splitkick 1.6.6 → 1.7.0 was 5.4 MB as a delta, 36.1 MB in full.

WinSparkle does **not** make Windows updates safer. It gives a finished window
and one key for both systems. It has no key recovery, no signed feed, no
deltas, no channels and no install on quit.

## Hard requirements

- **Remote updates without a click on the host stay.** Today a Web Access
  client updates the host through `apply_server_update` →
  `host:install-desktop-update` → `App.tsx`. The standard Sparkle and
  WinSparkle windows wait for a click, so phase 0 tests this first. **If it
  fails on one system, stop and ask the maintainer before the other phases.**
- **Installed versions keep updating once through `latest.json`.** Keep
  writing `latest.json` (and `app.tar.gz`) with the present updater key in
  every release, pointing to the newest release. Keep that key in the password
  manager. The host update check also reads `latest.json`.
- **macOS 12 becomes the minimum** (Sparkle needs it; `tauri.conf.json`
  permits 10.15). Set `minimumSystemVersion` 12.0 in `tauri.fork.conf.json`.
  Users on an older macOS must get an update answer that they can read.

## Before the start

1. [#180](https://github.com/azeitler/splitkick/issues/180): the Windows
   installer sometimes stops with "Failed to kill" and the app stays closed.
   Fixed in `installer-hooks.nsh` for `/UPDATE`, which WinSparkle passes too.
2. [#181](https://github.com/azeitler/splitkick/issues/181): refuse an older
   version from a changed feed (`requireSignedVersion`). Small; it protects
   users until the change.

## Phase 0: updates without a click on the host (0.5–1 day)

Test with a small test app and throwaway keys:

1. **macOS:** an own `SPUUserDriver` that accepts the update, the download and
   the restart without a window (source, not tested). Use it only for a remote
   request; a user at the Mac gets the standard window.
2. **Windows:** `win_sparkle_check_update_with_ui_and_install` skips the first
   question. Check if the last click ("Install update" after the download)
   also goes away. If not, find another safe way for the app to start the
   installer itself.
3. The host reports progress and errors to the remote client
   (`report_host_update_state`).
4. The Windows UAC prompt ([#152](https://github.com/azeitler/splitkick/issues/152))
   is gone for a per-user install: the installer starts without elevation,
   whoever starts it. An all-users install still needs a click on the host.

## Phase 1: macOS (2–3 days)

1. **Own EdDSA key** for Splitkick (`generate_keys --account splitkick`), in
   the password manager and as a CI secret of this repo only. The maintainer
   creates or approves it. The same key signs the Windows installer.
2. **Bridge** `src-tauri/src/sparkle.rs` (see the appendix), `Sparkle.framework`
   2.10.1 (checked SHA-256, without the XPC services) and the `SU…` keys, all in
   the fork config. Start it only for `app.splitkick.desktop` (the same rule as
   `isUpdateCheckEnabled`), never in dev or test builds. The bridge loads the
   framework at run time, so `tauri dev` needs no special case. Do not use
   `tauri-plugin-sparkle-updater`: it gives the web page 47 commands and cannot
   wait for a save before the restart.
3. **Quit rules:** Sparkle ends the app with the normal quit. `quit_policy.rs`
   can then hide the app or ask because of running sessions and schedules, and
   the update waits. Call `background::authorise_relaunch()` before Sparkle
   restarts the app. This needs an updater delegate
   (`updater:shouldPostponeRelaunchForUpdate:untilInvokingBlock:` or
   `updaterWillRelaunchApplication:`); the bridge below has none.
4. **CI (`preflight.yml`):** sign `Autoupdate`, `Updater.app` and the framework
   before the app (see "Signing trap"); use the notarized DMG as the update
   archive; write and sign `appcast.xml` with `generate_appcast`
   (`--ed-key-file -`, key on standard input); publish it with the release.
   Start without deltas (they need the earlier archives in the same folder).
5. `RELAUNCH_SCRIPT` in `desktop_commands.rs` is then not used for updates.
   Check whether other code needs it before you remove it.

### Configuration

```xml
<key>SUFeedURL</key><string>https://splitkick.app/update/appcast.xml</string>
<key>SUPublicEDKey</key><string>…</string>
<key>SUEnableAutomaticChecks</key><true/>
<key>SUVerifyUpdateBeforeExtraction</key><true/>
<key>SURequireSignedFeed</key><true/>
```

- **Update archive:** the notarized, signed DMG (the same file as the
  download). Key recovery works only with a signed DMG and
  `SUVerifyUpdateBeforeExtraction`.
- **Feed:** `appcast.xml` is a release asset on GitHub; the site redirects to
  it (Sparkle follows redirects, proven). The address stays ours.
- **Version:** Sparkle compares `CFBundleVersion`; Tauri writes the app version
  there. Keep plain `x.y.z`.
- **Signed feed:** a changed feed is refused (proven). This also closes #181 on
  macOS.
- **Privacy:** one GET for the feed (daily) and one for the archive. Sent: IP,
  `User-Agent` (app name and version, Sparkle version), `Accept-Language`. No
  cookies, no ID. Do not set `SUEnableSystemProfiling`. Embed the release notes
  in the feed. Name GitHub as a recipient on the privacy page.

### Signing trap

The Tauri bundler (2.12.1) signs the framework and its XPC services, but not
`Autoupdate` and `Updater.app`. They keep an ad-hoc signature, and `codesign
--verify --deep --strict` still passes (proven). Notarization will refuse this
(assumption). Sign the framework before `tauri build`; the signature stays
(proven):

```bash
rm -rf Sparkle.framework/XPCServices Sparkle.framework/Versions/B/XPCServices   # only sandboxed apps need them
for p in Versions/B/Autoupdate Versions/B/Updater.app ""; do
  codesign -f -o runtime --timestamp -s "$IDENTITY" "Sparkle.framework/$p"
done
```

The certificate must be in the CI keychain before this step. Hardened runtime
needs no extra entitlement when the app and the framework have the same team
(proven). The universal build works (proven).

## Phase 2: Windows (about 2 days)

1. `WinSparkle.dll` (0.9.4, x64, checked SHA-256) through `bundle.resources`;
   load it at run time from the folder of the app (no link step, proven).
2. **Save in `can_shutdown`, then quit at once in `shutdown_request`** (with
   `authorise_relaunch`). Both run outside the main thread. WinSparkle calls
   `shutdown_request` after it started the installer: a test app that saved
   there for 2.5 s ended with "Failed to kill", no update and no running app.
3. Set the automatic check from the app; otherwise WinSparkle asks at the
   second start (proven).
4. **Own feed `appcast-windows.xml`**, HTML release notes (Markdown shows as
   plain text), `sparkle:os="windows"` on each entry and
   `sparkle:installerArguments="/P /R /UPDATE"` (without them the user sees the
   full setup wizard). An entry without `sparkle:os` is for all systems: in the
   test, Windows offered the Mac DMG.
5. **Refuse an older version:** WinSparkle has no signed feed; the test
   replaced 1.1.0 by 1.0.0. In `win_sparkle_set_user_run_installer_callback`,
   read the version of the downloaded installer and refuse it if it is not
   newer (idea, not tested).
6. The installer signed on the Mac with Sparkle's `sign_update` is accepted
   (proven); a wrong or missing signature is refused (proven).

## Phase 3: user interface and migration (1–2 days)

1. Remove the native part of the own update UI: `src/lib/app-update.ts`,
   `UpdateAvailableModal.tsx`, the toasts, the tray entry
   (`set_tray_update_ready`), the native parts of `App.tsx`,
   `WindowToolbar.tsx` and `update-indicators.tsx`, `diagnose_update_check`,
   `tauri-plugin-updater` and its e2e stub. Menu, ⌘K and the sidebar call the
   new updater.
2. **Keep the host update for Web Access** (`useServerUpdateCheck.ts`,
   `server_update/mod.rs`) and the headless feed `server-latest.json`.
3. Keep `latest.json` (see "Hard requirements").
4. Keep the changes small and in own files: upstream also changes `App.tsx`.
   Decide per file whether to remove code or only stop calling it.

Migration is proven: an app with only the Tauri updater (1.0.0) installed a
version with Sparkle (1.1.0) through `latest.json`; symbolic links and the
signature stayed intact; 1.1.0 then installed 1.2.0 through Sparkle.

## Done when

- The present release updates to the new version through `latest.json`, and
  the new version updates to a test version through Sparkle and WinSparkle, on
  macOS and Windows, with throwaway keys and a local feed.
- The update also works while a session runs and while schedules are on.
- A remote client can update the host without a click on the host, and it sees
  progress and errors.
- A wrong key, a changed feed and an older version are refused on both systems.
- 30 updates in the Windows VM under load have no failure.
- A person checked the UAC prompt (#152). The macOS build is notarized.

## Not tested yet

Notarization, admin rights, App Translocation, Intel hardware, macOS 12–26,
installation for all users on Windows, code signing and SmartScreen, a real
x64 Windows machine.

## Appendix: the bridge (as tested)

Crates: `objc2` 0.6, `objc2-foundation` 0.3 (`NSBundle`, `NSString`). Tauri
config: `bundle.macOS.frameworks: ["./Sparkle.framework"]`.

```rust
//! Sparkle 2, loaded at run time from Contents/Frameworks: no link flags, no build script.
//! A build without the framework (`tauri dev`) has no updater. Main thread only.
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{msg_send, MainThreadMarker};
use objc2_foundation::{NSBundle, NSString};
use std::cell::OnceCell;

thread_local!(static CONTROLLER: OnceCell<Retained<AnyObject>> = const { OnceCell::new() });

/// Starts Sparkle and its daily check; false when the app has no Sparkle.framework.
pub fn start(_main: MainThreadMarker) -> bool {
    let Some(dir) = NSBundle::mainBundle().privateFrameworksPath() else { return false };
    let Some(bundle) = NSBundle::bundleWithPath(&NSString::from_str(&format!("{dir}/Sparkle.framework"))) else { return false };
    if !unsafe { bundle.load() } { return false }
    let Some(class) = AnyClass::get(c"SPUStandardUpdaterController") else { return false };
    let none: Option<&AnyObject> = None;
    // SAFETY: -[SPUStandardUpdaterController initWithStartingUpdater:updaterDelegate:userDriverDelegate:]
    let controller: Retained<AnyObject> = unsafe {
        let new: Allocated<AnyObject> = msg_send![class, alloc];
        msg_send![new, initWithStartingUpdater: true, updaterDelegate: none, userDriverDelegate: none]
    };
    CONTROLLER.with(|c| c.set(controller).is_ok())
}

/// Check for Updates…
pub fn check() {
    let none: Option<&AnyObject> = None;
    CONTROLLER.with(|c| if let Some(c) = c.get() { let _: () = unsafe { msg_send![&**c, checkForUpdates: none] }; });
}

/// The switch in the settings; call it only when the user changes it.
pub fn set_automatic(on: bool) {
    CONTROLLER.with(|c| if let Some(c) = c.get() {
        let updater: Retained<AnyObject> = unsafe { msg_send![&**c, updater] };
        let _: () = unsafe { msg_send![&*updater, setAutomaticallyChecksForUpdates: on] };
    });
}
```
