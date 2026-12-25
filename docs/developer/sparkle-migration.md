# Sparkle and WinSparkle: plan and findings

**Decided 2026-12-14:** Splitkick changes from the Tauri updater to
[Sparkle](https://sparkle-project.org) 2 on macOS and
[WinSparkle](https://github.com/vslavik/winsparkle) on Windows. Linux keeps no
updater (no fork build uses one). This file is the work list and the findings
of the evaluation (trials on 2026-12-12 with macOS and 2026-12-13 with
Windows 11). Phase 1 (macOS) is built and ships with 1.8.0.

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
- **macOS 12 becomes the minimum in Phase 3, not before** (Sparkle needs it;
  `tauri.conf.json` permits 10.15). Users on an older macOS must get an update
  answer that they can read, and `latest.json` cannot name a minimum version:
  released versions would install a build that macOS 11 refuses to open. In
  Phase 1 an app on macOS 11 keeps the Tauri updater, so nobody is cut off.

## Before the start

1. [#180](https://github.com/azeitler/splitkick/issues/180): the Windows
   installer sometimes stops with "Failed to kill" and the app stays closed.
   Fixed in `installer-hooks.nsh` for `/UPDATE`, which WinSparkle passes too.
2. [#181](https://github.com/azeitler/splitkick/issues/181): refuse an older
   version from a changed feed (`requireSignedVersion`). Small; it protects
   users until the change.

## Phase 0: updates without a click on the host (0.5–1 day)

**Done 2026-12-21: pass on macOS and Windows.** See
[Phase 0 results](#phase-0-results-2026-12-21).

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

## Phase 0 results (2026-12-21)

**Result: pass on both systems.** A remote client updated the host without a
click on the host and without a UAC prompt, and it saw the progress and the
errors. The Splitkick app, CI and release config are not changed.

| Point                                | macOS, Sparkle 2.10.1                                | Windows 11, WinSparkle 0.9.4                    |
| ------------------------------------ | ---------------------------------------------------- | ----------------------------------------------- |
| 1, 2: remote update without a click  | Pass (proven)                                        | Pass (proven)                                   |
| 3: progress and errors to the client | Pass: phases, bytes, extraction, error text (proven) | Pass with limits: phases only, no text (proven) |
| 4: UAC for a per-user install        | –                                                    | Pass: no prompt (proven)                        |

**Test setup.** A small Tauri 2.12.3 test app (not Splitkick) with a
throwaway Ed25519 key (made with OpenSSL, not in the Keychain) and a feed on
127.0.0.1. A local HTTP endpoint in the app plays the Web Access client:
`POST /update` (with `?hold=1` it stops at `ready`), `POST /restart`,
`GET /state`. The state uses the phases of `HostInstallPhase` and is written
to a file, so the new version reports the result after the restart. Nobody
touched the host during a test. The test app stays local and unversioned in
`tmp/sparkle-phase0/` on the Mac where the test ran (keys, builds, scripts).

### macOS

The test app has an own `SPUUserDriver` in Rust (`objc2` 0.6.5
`define_class!`, `block2` 0.6.2). It wraps `SPUStandardUserDriver` and
forwards each call, except while a remote request runs. The updater is
`-[SPUUpdater initWithHostBundle:applicationBundle:userDriver:delegate:]` and
`startUpdater:`. Info.plist as in "Configuration", with
`SUEnableAutomaticChecks` false. The archive was a zip, not a DMG.
References: [SPUUserDriver](https://sparkle-project.org/documentation/api-reference/Protocols/SPUUserDriver.html),
[SPUUpdater](https://www.sparkle-project.org/documentation/api-reference/Classes/SPUUpdater.html),
[custom user interfaces](https://sparkle-project.org/documentation/custom-user-interfaces/).

Proven:

- **Remote update 1.0.0 → 1.1.0** in 3 s: check, download, extraction,
  restart. Only the app's own window was on the screen (window list read at
  each phase). 1.1.0 runs, its signature is valid.
- **Stop at `ready`** (1.1.0 → 1.2.0): the driver keeps the reply block of
  `showReadyToInstallAndRelaunch:`. The host waited 105 s, then restarted on
  `POST /restart`. This is the flow of today.
- **Progress:** download bytes in steps of about 10 % (7.4 MB at 1.3 MB/s),
  then the extraction fraction.
- **Errors with Sparkle's text:** no update ("You're up to date!"), feed not
  reachable, wrong archive signature, changed feed. The app stays at its
  version; no window stays open.
- **A user at the Mac** gets the standard window ("A new version … is
  available", Skip, Install).
- **Remote request while that window waits:** `checkForUpdates` does nothing
  while a session runs (source: `SPUUpdater.h`, `sessionInProgress`); the
  request stopped at `requested` (proven). Fix in the test app: the driver
  keeps the reply that the window waits on, wrapped so that it fires once. A
  remote request closes the window (`dismissUpdateInstallation`) and answers
  Install. Proven with "update found" (1.4.0 → 1.5.0); not tested at "ready to
  install".
- **Protocol check:** the objc2 debug build compares each method with the
  protocol (encodings, required methods) when it registers the class. Passed.
- **Signing:** an ad-hoc build with hardened runtime cannot load
  `Sparkle.framework` (library validation needs the same team). With the
  Developer ID (local, not notarized) and the framework signed as in "Signing
  trap", it loads.

Found by accident: the app was quit while a remote request still waited. The
remote flag stayed set, so the driver answered the next session itself; Sparkle
downloaded and waited to install on quit. Phase 1 must give a remote request a
time limit and clear the flag when a session ends (error, no update, dismiss).

### Windows

The test app has the same NSIS setup as Splitkick (`installMode: both`, a copy
of `installer-hooks.nsh`, manifest `asInvoker`) and loads `WinSparkle.dll`
(x64, SHA-256 equal to GitHub's digest `6037df37…c976`) at run time. Feed:
`appcast-windows.xml` with `sparkle:os="windows"` and
`sparkle:installerArguments="/P /R /UPDATE"`, signed with the throwaway key
(Node `crypto` Ed25519, the same format as `sign_update`). VM as in
[windows-vm-testing.md](windows-vm-testing.md): Windows 11 ARM64, x64 app
under emulation; the signed-in user is in Administrators, UAC is on.
References: [winsparkle.h 0.9.4](https://github.com/vslavik/winsparkle/blob/v0.9.4/include/winsparkle.h),
[ui.cpp 0.9.4](https://github.com/vslavik/winsparkle/blob/v0.9.4/src/ui.cpp),
[basic setup](https://github.com/vslavik/winsparkle/wiki/Basic-Setup).

- **No last click (point 2).** Source: in `ui.cpp`, with "install
  automatically", `StateUpdateDownloaded` calls `OnRunInstaller` itself; the
  installer starts through `ShellExecuteEx` without `runas`. Proven: with
  `win_sparkle_check_update_with_ui_and_install`, 1.0.0 → 1.1.0 in 15 s. The
  WinSparkle progress window and the passive NSIS progress showed; no input;
  the installer started the app again (`/R`). Callback order:
  `did_find_update` → `can_shutdown` → `user_run_installer` →
  `shutdown_request`.
- **Stop at `ready`:** `can_shutdown` (not on the main thread) waits until the
  remote client confirms (proven, 1.1.0 → 1.2.0). The plan says to save in
  `can_shutdown`; both fit.
- **Remote request while the standard window waits:** WinSparkle uses its open
  window and installs (proven, 1.2.0 → 1.3.0). No extra code.
- **Progress and errors (point 3), with limits.** WinSparkle has no download
  progress callback, and its error callback has no arguments (source:
  `winsparkle.h`). The host can report: requested, downloading, ready,
  restarting, the new version, and "failed" without a reason. A wrong
  signature is refused (proven). WinSparkle's error window stays on the host
  until somebody closes it or the next check closes it (proven).
- **UAC (point 4).** Proven: in 3 updates, `consent.exe` never ran (checked
  about every 250 ms). The silent first install (`/S /CURRENTUSER`) ended with
  exit code 0 and nobody answered a prompt. All built installers have `asInvoker`. A standard user account was
  not tested; the manifest makes that the same case (source).
- **Installer detection.** Proven: the first test app was named
  "UpdaterPhase0" and got a UAC prompt when it started. Windows asks for
  elevation for an exe without `requestedExecutionLevel` whose name or version
  info has "update", "setup" or "install", and the Tauri exe manifest has no
  `requestedExecutionLevel`. `Splitkick.exe` does not match (assumption from
  the rule). Never give a helper exe such a name, or add `asInvoker` to the app
  manifest.

### Risks for Phase 1 and 2

1. **Sparkle says a driver "must present a user interface"** and is "not used
   in a way that eliminates UI" (source: custom user interfaces). It works in
   2.10.1 (proven), but it is not a promised use. Pin the version, repeat this
   test with each Sparkle update, and show a notice on the host.
2. **Take-over of a waiting standard window** uses the kept reply blocks. Test
   it at "ready to install" too.
3. **Time limit and reset of a remote request** (see "Found by accident").
4. **Only Developer ID builds load Sparkle.** Local builds without it have no
   updater; the bridge returns false.
5. **An update that needs admin rights** (app owned by root, standard account)
   shows a password prompt on the Mac (source: custom user interfaces), and
   an all-users install on Windows asks for elevation. A remote update then
   cannot finish (assumption: the same as today).
6. **Windows reports less:** Web Access must show progress without a
   percentage and a general error ("see the host").

**Recommendation: go** for Phase 1, with the risks above in its work list.

## Phase 1: macOS

**Built 2026-12-22, first release: 1.8.0.** See
[Phase 1 results](#phase-1-results-2026-12-22).

1. **Own EdDSA key** (`generate_keys --account splitkick`), created
   2026-12-22. Public key: `SUPublicEDKey` in `src-tauri/sparkle/Info.plist`.
   The private key is in the password manager and in the CI secret
   `SPLITKICK_SPARKLE_PRIVATE_KEY`. The same key signs the Windows installer.
2. **Bridge** `src-tauri/src/sparkle.rs`. It loads the framework at run time.
   `updates_allowed` lets only `app.splitkick.desktop` follow the release feed;
   another identifier may follow only a feed on this machine. We do not use
   `tauri-plugin-sparkle-updater`: it gives the web page 47 commands and cannot
   wait for a save before the restart.
3. **Own overlay** `src-tauri/tauri.sparkle.conf.json` (framework and `SU…`
   keys), not the fork overlay: a local build has no Developer ID, so it could
   not load the framework. Without the overlay the app keeps the Tauri updater.
4. **Quit rules and save:** the updater delegate asks the main window to write
   its UI state (`native-update:prepare-relaunch`, at most 5 s) and calls
   `background::authorise_relaunch()`. The wait for starting messages (#183) is
   in `shutdown_runtime`, so an install on quit has it too.
5. **Frontend:** `src/lib/native-updater.ts`. Where Sparkle runs, the automatic
   check, "Check for Updates…" and the host update go to it, and the Tauri
   updater stays quiet. Nothing of the old update UI is removed (Phase 3).
6. **CI (`preflight.yml`):** `scripts/sparkle-framework.sh` (pinned SHA-256,
   signs the framework), then `scripts/sparkle-appcast.mjs` writes
   `appcast.xml` for the stapled DMG and checks both signatures with the public
   key of the app. No deltas (they need the earlier archives).
7. `RELAUNCH_SCRIPT` in `desktop_commands.rs` stays: the restart for Full Disk
   Access uses it too.

The risks of Phase 0 and what covers them:

| Risk                                        | In Phase 1                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A driver without a window is not promised   | Version and SHA-256 are pinned; the host shows a notification. Repeat the test per version   |
| Take-over at "ready to install"             | Built and proven                                                                             |
| A remote request that never ends            | Limit of 2 minutes without news; the end of each session clears the request                  |
| A build without Developer ID has no Sparkle | It keeps the Tauri updater                                                                   |
| An update that needs admin rights           | A remote request fails at once with a clear text; a user at the Mac gets the password prompt |

### Before the first release with Sparkle

Done 2026-12-22:

- The private key is in the password manager (copy compared) and in the CI
  secret `SPLITKICK_SPARKLE_PRIVATE_KEY`. The secret switches Sparkle on:
  without it a build keeps the Tauri updater and publishes no `appcast.xml`.
- `https://splitkick.app/update/appcast.xml` redirects (307) to `appcast.xml` of
  the newest release. It is a 404 until the first release with Sparkle.

**Only CI can prove these.** Push `main` **without a new version** first (dry
run: it builds, signs, notarizes and writes the feed, but publishes nothing):

1. The app is notarized with the framework in it ("Signature status:
   notarized").
2. "Write the Sparkle feed" passes. It is the first use of the real key; the
   script checks both signatures with the public key in the app.
3. The build still makes `Splitkick-aarch64.app.tar.gz` and its `.sig`.

Only then cut the release. After it, on a Mac with the released app:

4. 1.7.9 → 1.8.0 through `latest.json`, still with the old update toast.
5. `https://splitkick.app/update/appcast.xml` answers with the feed of 1.8.0.
6. 1.8.0 → the next release through Sparkle, in the window and from Web Access.

Then **keep the secret**: a release without `appcast.xml` gives every app with
Sparkle a 404 until the next release that has one.

## Phase 1 results (2026-12-22)

Splitkick test builds 9.0.1 to 9.0.4 (debug, own identifier, own data folder,
throwaway key, local feed, Developer ID, **not notarized**, DMG archives of
65 MB). A script played the Web Access client over the WebSocket. All proven:

- **Remote update** without a click: percent in tens, `installing`, `ready`,
  restart after the confirmation. The host was back on the new version within
  10 s.
- **User at the Mac:** "Check for Updates…" opens Sparkle's window; its Install
  Update downloads and shows Install and Relaunch.
- **Take-over:** a remote request takes over a window at "update found" and at
  "ready to install". The other way round, "Check for Updates…" on the host
  moves a remote update at `ready` into a window.
- **Running session and schedule:** the update from the window restarted the app
  at once, with no question. The session kept running and its answer arrived
  after the restart. A remote request is refused while a session runs (as
  before).
- **No main window** (app in the background): the remote restart works.
- **Errors for the client:** no update, changed feed, damaged DMG, a feed that
  hangs (60 s, Sparkle's own limit). An installer that hangs ends after 2
  minutes; later the update shows as a window to the user at the Mac.
- `sparkle-framework.sh` signs from a temporary keychain and restores the search
  list (tested with a self-signed certificate, which its team check refuses).

### Second run (2026-12-22, release profile)

Test builds with LTO, throwaway keys for both updaters and
`SUEnableAutomaticChecks` on. Version 1.7.9 was built from the release commit.
All proven:

- **1.7.9 → 1.8.0 through `latest.json`**, written by
  `scripts/updater-manifest.mjs`: the Tauri updater installs the package with
  the framework in it. Symlinks and signature stay intact, and Sparkle does its
  first check right after the restart.
- **State save with an open browser pane:** the log says "The window saved its
  state before the update" in the same second, for a remote update and for one
  from the window. "The window did not save its state in time" is the 5 s limit.
- **Automatic check:** shows the window with Skip This Version, Remind Me Later
  and Install Update. A remote request takes it over.
- **"Automatically download and install updates in the future"** (a checkbox in
  that window): the update installs without a window when the app quits. A
  remote request finds it prepared and goes to `ready`. Before the fix of this
  run it restarted the host without the confirmation.
- **Admin rights:** with a read-only parent folder a remote request fails at once
  and starts no installer; after the folder is writable the next one works.

Found: after a silent installation Sparkle's waiting installer sometimes does
not answer the first query ("Failed to resume installing update.", seen from
33 s on). The second query works. A remote request repeats the check once; a
user at the Mac sees the error and selects "Check for Updates…" again.

Not tested: the password prompt itself, and the CI-only list above.

### Repeat the test

Build two versions with a config layer that sets another `productName`,
`mainBinaryName`, `identifier` (`app.splitkick.desktop.<name>`), deep-link
scheme, `infoPlist` (local `SUFeedURL`, throwaway `SUPublicEDKey`,
`NSAllowsLocalNetworking`) and updater endpoint:

```bash
export APPLE_SIGNING_IDENTITY="Developer ID Application: …"
scripts/sparkle-framework.sh
bun run tauri build --debug --bundles app,dmg -c src-tauri/tauri.fork.conf.json \
  -c src-tauri/tauri.sparkle.conf.json -c test.conf.json -c '{"version":"9.0.1"}'
VERSION=9.0.2 DOWNLOAD_PREFIX=http://127.0.0.1:18765/ SPARKLE_PLIST=test.plist \
  SPLITKICK_SPARKLE_PRIVATE_KEY="$(cat throwaway.key)" \
  node scripts/sparkle-appcast.mjs Test-9.0.2.dmg feed/appcast.xml
```

Never test with the identifier or the scheme of the released app. A debug build
needs `LSEnvironment` with `RUST_MIN_STACK` 33554432 in the test plist.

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

`scripts/sparkle-framework.sh` does this. Hardened runtime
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

## Appendix: the simple bridge of the trials

The app uses `src-tauri/src/sparkle.rs` instead (own user driver).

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
