//! Sparkle 2, the updater of the released macOS app.
//!
//! The framework is loaded at run time from `Contents/Frameworks`: no link
//! flags, no build script. Only builds with `tauri.sparkle.conf.json` have it;
//! in all others `start` returns early and the Tauri updater stays in use.
//!
//! The user driver wraps `SPUStandardUserDriver`. A user at the Mac gets
//! Sparkle's own windows (every call is forwarded). Only while a connected
//! device runs a host update does the driver answer itself: it installs with
//! no window, reports each step (`report_host_update_state`) and waits for
//! that device to confirm the restart.
//!
//! Everything here runs on the main thread, as Sparkle requires. No `RefCell`
//! borrow may be held while a reply block runs: Sparkle can call the driver
//! again from inside it.
//!
//! See `docs/developer/sparkle-migration.md`.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use block2::{Block, RcBlock};
use jean_core::HostInstallPhase as Phase;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
use objc2::{
    define_class, extern_protocol, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_foundation::{NSBundle, NSString};
use tauri::{AppHandle, Emitter, Listener, Manager};

use crate::CoreRuntime;

/// `SPUUserUpdateChoice`
const CHOICE_INSTALL: isize = 1;
const CHOICE_DISMISS: isize = 2;
/// `SPUUserUpdateStageInstalling`: downloaded without a window, installs when
/// the app ends
const STAGE_INSTALLING: isize = 2;
/// `SUNoUpdateError`
const NO_UPDATE_ERROR: isize = 1001;
/// `SUResumeAppcastError`: the waiting installer did not answer the first query
const RESUME_ERROR: isize = 1004;

/// Identifier of the released app, as in `src/lib/app-update.ts`.
const RELEASE_IDENTIFIER: &str = "app.splitkick.desktop";
/// The main window saves its state, then calls `native_update_prepared`.
const PREPARE_EVENT: &str = "native-update:prepare-relaunch";
/// The restart does not wait longer than this for the window.
const PREPARE_TIMEOUT: Duration = Duration::from_secs(5);
/// A remote request with no news from Sparkle for this long has failed.
const REMOTE_STALL: Duration = Duration::from_secs(120);
const REMOTE_STALL_POLL: Duration = Duration::from_secs(15);

type ChoiceReply = RcBlock<dyn Fn(isize)>;
type Action = RcBlock<dyn Fn()>;

static APP: OnceLock<AppHandle> = OnceLock::new();
static ACTIVE: AtomicBool = AtomicBool::new(false);

thread_local! {
    static DRIVER: RefCell<Option<Retained<Driver>>> = const { RefCell::new(None) };
    static UPDATER: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    /// Sparkle's delegate property is weak: this keeps the delegate alive.
    static DELEGATE: RefCell<Option<Retained<UpdaterDelegate>>> = const { RefCell::new(None) };
    /// Continues the relaunch that waits for the UI state save.
    static RELAUNCH: RefCell<Option<Action>> = const { RefCell::new(None) };
}

extern_protocol!(
    #[allow(clippy::missing_safety_doc)]
    #[name = "SPUUserDriver"]
    unsafe trait SPUUserDriver: NSObjectProtocol {}
);

extern_protocol!(
    #[allow(clippy::missing_safety_doc)]
    #[name = "SPUUpdaterDelegate"]
    unsafe trait SPUUpdaterDelegate: NSObjectProtocol {}
);

/// A host update that a connected device asked for.
struct Remote {
    phase: Phase,
    version: Option<String>,
    percent: u64,
    last_news: Instant,
    /// Stops the check or the download.
    cancel: Option<Action>,
    /// Downloaded; the reply waits for the device to confirm the restart.
    ready: Option<ChoiceReply>,
    /// Asked during a silent background check of Sparkle. When that check
    /// ends without an answer, this request starts its own.
    joined: bool,
    /// Checked again after `RESUME_ERROR`; a second error ends the request.
    retried: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Question {
    Found,
    Ready,
}

/// The question a standard window asks the user at the Mac.
struct WindowQuestion {
    kind: Question,
    version: Option<String>,
    reply: ChoiceReply,
    /// Set once it is answered, by the window or by a remote request.
    answered: Rc<Cell<bool>>,
}

pub(crate) struct Ivars {
    standard: Retained<AnyObject>,
    remote: RefCell<Option<Remote>>,
    question: RefCell<Option<WindowQuestion>>,
    /// A standard window shows this session.
    window_open: Cell<bool>,
    /// Version of the update in this session.
    version: RefCell<Option<String>>,
    expected: Cell<u64>,
    received: Cell<u64>,
}

fn error_text(error: &AnyObject) -> String {
    let text: Option<Retained<NSString>> = unsafe { msg_send![error, localizedDescription] };
    text.map(|text| text.to_string()).unwrap_or_default()
}

fn report(phase: Phase, version: Option<String>, message: Option<String>) {
    let Some(app) = APP.get() else { return };
    let Some(core) = app.try_state::<CoreRuntime>() else {
        return;
    };
    // The download reports often; the log needs each phase once.
    if phase != Phase::Downloading || message.is_none() {
        log::info!("Host update: {phase:?} {version:?} {message:?}");
    }
    if let Err(error) = jean_core::report_host_update_state(&core.0, phase, version, message) {
        log::warn!("Failed to report the host update state: {error}");
    }
}

/// Whole tens of percent, so a download sends at most eleven reports.
fn percent_step(received: u64, expected: u64) -> u64 {
    if expected == 0 {
        return 0;
    }
    (received.saturating_mul(10) / expected).min(10) * 10
}

/// Whether macOS asks for an administrator password to replace the app: the
/// app or its folder is not writable, as in Sparkle's own check.
fn needs_admin(bundle: &std::path::Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let writable = |path: &std::path::Path| {
        std::ffi::CString::new(path.as_os_str().as_bytes())
            // SAFETY: a valid C string that lives during the call.
            .is_ok_and(|path| unsafe { libc::access(path.as_ptr(), libc::W_OK) } == 0)
    };
    !writable(bundle) || !bundle.parent().is_some_and(writable)
}

/// Whether this build may update itself. The released app follows its feed; a
/// test build with its own identifier only a feed on this machine, so it never
/// installs a release over itself.
fn updates_allowed(identifier: &str, feed: &str) -> bool {
    identifier == RELEASE_IDENTIFIER && feed.starts_with("https://")
        || feed.starts_with("http://127.0.0.1:")
        || feed.starts_with("http://localhost:")
}

impl Driver {
    fn is_remote(&self) -> bool {
        self.ivars().remote.borrow().is_some()
    }

    /// Records news of the remote request and reports it.
    fn remote_phase(&self, phase: Phase, message: Option<String>) {
        let version = {
            let mut remote = self.ivars().remote.borrow_mut();
            let Some(remote) = remote.as_mut() else {
                return;
            };
            remote.phase = phase;
            remote.last_news = Instant::now();
            remote.version.clone()
        };
        report(phase, version, message);
    }

    fn remote_news(&self) {
        if let Some(remote) = self.ivars().remote.borrow_mut().as_mut() {
            remote.last_news = Instant::now();
        }
    }

    fn set_remote_cancel(&self, cancel: &Block<dyn Fn()>) {
        if let Some(remote) = self.ivars().remote.borrow_mut().as_mut() {
            remote.cancel = Some(cancel.copy());
        }
    }

    /// Ends the remote request: later sessions belong to the user at the Mac.
    fn end_remote(&self, phase: Phase, message: Option<String>) {
        let ended = self.ivars().remote.borrow_mut().take();
        if let Some(remote) = ended {
            report(phase, remote.version, message);
        }
    }

    /// Checks again when this session has ended, once per request.
    fn retry_remote(&self) -> bool {
        self.ivars()
            .remote
            .borrow_mut()
            .as_mut()
            .is_some_and(|remote| {
                remote.joined = !remote.retried;
                !std::mem::replace(&mut remote.retried, true)
            })
    }

    /// The download is done: keep the reply until the device confirms.
    fn hold_ready(&self, reply: ChoiceReply) {
        if let Some(remote) = self.ivars().remote.borrow_mut().as_mut() {
            remote.ready = Some(reply);
            remote.cancel = None;
        }
        self.remote_phase(Phase::Ready, None);
    }

    /// Wraps a reply for the standard window. It fires once, and a remote
    /// request can answer it while the window still waits for a click.
    fn ask_in_window(&self, kind: Question, reply: ChoiceReply) -> ChoiceReply {
        let answered = Rc::new(Cell::new(false));
        *self.ivars().question.borrow_mut() = Some(WindowQuestion {
            kind,
            version: self.ivars().version.borrow().clone(),
            reply: reply.clone(),
            answered: answered.clone(),
        });
        self.ivars().window_open.set(true);
        RcBlock::new(move |choice: isize| {
            if !answered.replace(true) {
                reply.call((choice,));
            }
        })
    }

    /// Takes the open question away from the standard window and closes it.
    fn take_question(&self) -> Option<WindowQuestion> {
        let question = self.ivars().question.borrow_mut().take()?;
        if question.answered.replace(true) {
            return None;
        }
        self.close_window();
        Some(question)
    }

    fn close_window(&self) {
        self.ivars().window_open.set(false);
        let standard = &self.ivars().standard;
        unsafe { msg_send![&**standard, dismissUpdateInstallation] }
    }

    fn show_ready_window(&self, reply: ChoiceReply) {
        let wrapped = self.ask_in_window(Question::Ready, reply);
        let standard = &self.ivars().standard;
        unsafe { msg_send![&**standard, showReadyToInstallAndRelaunch: &*wrapped] }
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SplitkickUserDriver"]
    #[ivars = Ivars]
    pub(crate) struct Driver;

    unsafe impl NSObjectProtocol for Driver {}

    unsafe impl SPUUserDriver for Driver {
        // Not used: SUEnableAutomaticChecks is set in the Info.plist.
        #[unsafe(method(showUpdatePermissionRequest:reply:))]
        fn permission(&self, request: &AnyObject, reply: &Block<dyn Fn(*mut AnyObject)>) {
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showUpdatePermissionRequest: request, reply: reply] }
        }

        #[unsafe(method(showUserInitiatedUpdateCheckWithCancellation:))]
        fn check_started(&self, cancel: &Block<dyn Fn()>) {
            if self.is_remote() {
                self.set_remote_cancel(cancel);
                self.remote_news();
                return;
            }
            self.ivars().window_open.set(true);
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showUserInitiatedUpdateCheckWithCancellation: cancel] }
        }

        #[unsafe(method(showUpdateFoundWithAppcastItem:state:reply:))]
        fn found(&self, item: &AnyObject, state: &AnyObject, reply: &Block<dyn Fn(isize)>) {
            let version: Option<Retained<NSString>> =
                unsafe { msg_send![item, displayVersionString] };
            let version = version.map(|version| version.to_string());
            *self.ivars().version.borrow_mut() = version.clone();
            // "Install" then restarts the app at once: the same question as
            // "ready to install".
            let stage: isize = unsafe { msg_send![state, stage] };
            let is_ready = stage == STAGE_INSTALLING;
            if self.is_remote() {
                if let Some(remote) = self.ivars().remote.borrow_mut().as_mut() {
                    remote.version = version;
                    remote.joined = false;
                    remote.last_news = Instant::now();
                }
                let info_only: Bool = unsafe { msg_send![item, isInformationOnlyUpdate] };
                if info_only.as_bool() {
                    self.end_remote(
                        Phase::Failed,
                        Some("This version must be installed by hand on the host".to_string()),
                    );
                    reply.call((CHOICE_DISMISS,));
                    return;
                }
                if is_ready {
                    self.hold_ready(reply.copy());
                } else {
                    reply.call((CHOICE_INSTALL,));
                }
                return;
            }
            log::info!("Update {version:?} found; Sparkle window shown");
            let kind = if is_ready {
                Question::Ready
            } else {
                Question::Found
            };
            let wrapped = self.ask_in_window(kind, reply.copy());
            let standard = &self.ivars().standard;
            unsafe {
                msg_send![&**standard, showUpdateFoundWithAppcastItem: item, state: state, reply: &*wrapped]
            }
        }

        #[unsafe(method(showUpdateReleaseNotesWithDownloadData:))]
        fn notes(&self, data: &AnyObject) {
            if self.is_remote() {
                return;
            }
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showUpdateReleaseNotesWithDownloadData: data] }
        }

        #[unsafe(method(showUpdateReleaseNotesFailedToDownloadWithError:))]
        fn notes_failed(&self, error: &AnyObject) {
            if self.is_remote() {
                return;
            }
            let standard = &self.ivars().standard;
            unsafe {
                msg_send![&**standard, showUpdateReleaseNotesFailedToDownloadWithError: error]
            }
        }

        #[unsafe(method(showUpdateNotFoundWithError:acknowledgement:))]
        fn not_found(&self, error: &AnyObject, acknowledge: &Block<dyn Fn()>) {
            if self.is_remote() {
                self.end_remote(Phase::Idle, None);
                acknowledge.call(());
                return;
            }
            let standard = &self.ivars().standard;
            unsafe {
                msg_send![&**standard, showUpdateNotFoundWithError: error, acknowledgement: acknowledge]
            }
        }

        #[unsafe(method(showUpdaterError:acknowledgement:))]
        fn failed(&self, error: &AnyObject, acknowledge: &Block<dyn Fn()>) {
            let text = error_text(error);
            log::error!("Sparkle: {text}");
            if self.is_remote() {
                let code: isize = unsafe { msg_send![error, code] };
                if code == RESUME_ERROR && self.retry_remote() {
                    acknowledge.call(());
                    return;
                }
                self.end_remote(Phase::Failed, Some(text));
                acknowledge.call(());
                return;
            }
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showUpdaterError: error, acknowledgement: acknowledge] }
        }

        #[unsafe(method(showDownloadInitiatedWithCancellation:))]
        fn download_started(&self, cancel: &Block<dyn Fn()>) {
            self.ivars().expected.set(0);
            self.ivars().received.set(0);
            if self.is_remote() {
                self.set_remote_cancel(cancel);
                self.remote_phase(Phase::Downloading, None);
                return;
            }
            self.ivars().window_open.set(true);
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showDownloadInitiatedWithCancellation: cancel] }
        }

        #[unsafe(method(showDownloadDidReceiveExpectedContentLength:))]
        fn download_length(&self, length: u64) {
            self.ivars().expected.set(length);
            if self.is_remote() {
                self.remote_news();
                return;
            }
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showDownloadDidReceiveExpectedContentLength: length] }
        }

        #[unsafe(method(showDownloadDidReceiveDataOfLength:))]
        fn download_data(&self, length: u64) {
            let received = self.ivars().received.get().saturating_add(length);
            self.ivars().received.set(received);
            if self.is_remote() {
                self.remote_news();
                let percent = percent_step(received, self.ivars().expected.get());
                let changed = self
                    .ivars()
                    .remote
                    .borrow_mut()
                    .as_mut()
                    .is_some_and(|remote| {
                        std::mem::replace(&mut remote.percent, percent) != percent
                    });
                if changed {
                    self.remote_phase(Phase::Downloading, Some(format!("{percent}%")));
                }
                return;
            }
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showDownloadDidReceiveDataOfLength: length] }
        }

        #[unsafe(method(showDownloadDidStartExtractingUpdate))]
        fn extraction_started(&self) {
            if self.is_remote() {
                if let Some(remote) = self.ivars().remote.borrow_mut().as_mut() {
                    remote.cancel = None;
                }
                self.remote_phase(Phase::Installing, None);
                return;
            }
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showDownloadDidStartExtractingUpdate] }
        }

        #[unsafe(method(showExtractionReceivedProgress:))]
        fn extraction_progress(&self, progress: f64) {
            if self.is_remote() {
                self.remote_news();
                return;
            }
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showExtractionReceivedProgress: progress] }
        }

        #[unsafe(method(showReadyToInstallAndRelaunch:))]
        fn ready(&self, reply: &Block<dyn Fn(isize)>) {
            if self.is_remote() {
                self.hold_ready(reply.copy());
            } else {
                self.show_ready_window(reply.copy());
            }
        }

        #[unsafe(method(showInstallingUpdateWithApplicationTerminated:retryTerminatingApplication:))]
        fn installing(&self, terminated: Bool, retry: &Block<dyn Fn()>) {
            if self.is_remote() {
                return;
            }
            let standard = &self.ivars().standard;
            unsafe {
                msg_send![&**standard, showInstallingUpdateWithApplicationTerminated: terminated, retryTerminatingApplication: retry]
            }
        }

        #[unsafe(method(showUpdateInstalledAndRelaunched:acknowledgement:))]
        fn installed(&self, relaunched: Bool, acknowledge: &Block<dyn Fn()>) {
            if self.is_remote() {
                acknowledge.call(());
                return;
            }
            let standard = &self.ivars().standard;
            unsafe {
                msg_send![&**standard, showUpdateInstalledAndRelaunched: relaunched, acknowledgement: acknowledge]
            }
        }

        // The end of a session, also of a remote one: closes what is open.
        #[unsafe(method(dismissUpdateInstallation))]
        fn dismiss(&self) {
            self.ivars().question.borrow_mut().take();
            self.close_window();
        }

        #[unsafe(method(showUpdateInFocus))]
        fn focus(&self) {
            if self.is_remote() {
                return;
            }
            let standard = &self.ivars().standard;
            unsafe { msg_send![&**standard, showUpdateInFocus] }
        }
    }
);

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SplitkickUpdaterDelegate"]
    pub(crate) struct UpdaterDelegate;

    unsafe impl NSObjectProtocol for UpdaterDelegate {}

    unsafe impl SPUUpdaterDelegate for UpdaterDelegate {
        // The restart ends the webview without a page unload, so the main
        // window saves its state first.
        #[unsafe(method(updater:shouldPostponeRelaunchForUpdate:untilInvokingBlock:))]
        fn postpone_relaunch(
            &self,
            _updater: &AnyObject,
            _item: &AnyObject,
            resume: &Block<dyn Fn()>,
        ) -> Bool {
            let Some(app) = APP.get() else {
                return Bool::NO;
            };
            if app
                .get_window(crate::connection_window::MAIN_WINDOW)
                .is_none()
            {
                return Bool::NO;
            }
            RELAUNCH.with(|slot| *slot.borrow_mut() = Some(resume.copy()));
            if let Err(error) = app.emit(PREPARE_EVENT, ()) {
                log::warn!("Failed to ask the window to save its state: {error}");
            }
            run_later(PREPARE_TIMEOUT, stop_waiting_for_window);
            Bool::YES
        }

        // Sparkle ends the app with a normal quit. It must not ask about
        // running sessions or keep the app in the background.
        #[unsafe(method(updaterWillRelaunchApplication:))]
        fn will_relaunch(&self, _updater: &AnyObject) {
            log::info!("Sparkle restarts the app to install the update");
            crate::background::authorise_relaunch();
        }

        #[unsafe(method(updater:didFinishUpdateCycleForUpdateCheck:error:))]
        fn finished(&self, _updater: &AnyObject, _check: isize, error: Option<&AnyObject>) {
            let Some(driver) = driver() else { return };
            driver.ivars().window_open.set(false);
            driver.ivars().version.borrow_mut().take();
            let joined = match driver.ivars().remote.borrow_mut().as_mut() {
                Some(remote) => std::mem::take(&mut remote.joined),
                None => return,
            };
            if joined {
                // The session still counts as running inside this call.
                run_later(Duration::from_millis(200), start_remote_check);
                return;
            }
            // Every way a remote request can end lands here, so its state
            // never leaks into the next session.
            let code: isize = error.map_or(0, |error| unsafe { msg_send![error, code] });
            if code == NO_UPDATE_ERROR {
                driver.end_remote(Phase::Idle, None);
            } else {
                let text = error
                    .map(error_text)
                    .unwrap_or_else(|| "The update stopped on the host".to_string());
                driver.end_remote(Phase::Failed, Some(text));
            }
        }
    }
);

fn driver() -> Option<Retained<Driver>> {
    DRIVER.with(|driver| driver.borrow().clone())
}

fn updater() -> Option<Retained<AnyObject>> {
    UPDATER.with(|updater| updater.borrow().clone())
}

/// Runs `action` on the main thread after `delay`.
fn run_later(delay: Duration, action: fn()) {
    let Some(app) = APP.get().cloned() else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        let _ = app.run_on_main_thread(action);
    });
}

fn session_in_progress(updater: &AnyObject) -> bool {
    let busy: Bool = unsafe { msg_send![updater, sessionInProgress] };
    busy.as_bool()
}

pub(crate) fn is_active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

/// Loads Sparkle and starts its daily check. Without the framework, on macOS
/// 11 or in a test build the Tauri updater stays in use.
pub(crate) fn start(app: &AppHandle) {
    match load(app) {
        Ok(true) => {
            ACTIVE.store(true, Ordering::SeqCst);
            listen_for_remote_requests(app);
            log::info!("Sparkle checks for updates");
        }
        Ok(false) => {}
        Err(error) => log::warn!("Sparkle is not in use: {error}"),
    }
}

/// `Ok(false)`: this build has no Sparkle.
fn load(app: &AppHandle) -> Result<bool, String> {
    let main = MainThreadMarker::new().ok_or("not on the main thread")?;
    let bundle = NSBundle::mainBundle();
    let Some(folder) = bundle.privateFrameworksPath() else {
        return Ok(false);
    };
    let path = format!("{folder}/Sparkle.framework");
    if !std::path::Path::new(&path).exists() {
        return Ok(false);
    }
    // Sparkle 2.10 needs macOS 12.
    if !objc2::available!(macos = 12.0) {
        return Err("it needs macOS 12".to_string());
    }
    let feed: Option<Retained<AnyObject>> = unsafe {
        msg_send![&*bundle, objectForInfoDictionaryKey: &*NSString::from_str("SUFeedURL")]
    };
    let feed = feed
        .and_then(|feed| feed.downcast::<NSString>().ok())
        .map(|feed| feed.to_string())
        .unwrap_or_default();
    if !updates_allowed(&app.config().identifier, &feed) {
        return Err(format!("this build must not follow the feed {feed:?}"));
    }
    let framework =
        NSBundle::bundleWithPath(&NSString::from_str(&path)).ok_or("the framework is damaged")?;
    if !unsafe { framework.load() } {
        // An ad-hoc signature: library validation refuses the framework.
        return Err("the framework did not load".to_string());
    }
    let (Some(standard_class), Some(updater_class)) = (
        AnyClass::get(c"SPUStandardUserDriver"),
        AnyClass::get(c"SPUUpdater"),
    ) else {
        return Err("its classes are missing".to_string());
    };

    let _ = APP.set(app.clone());
    let none: Option<&AnyObject> = None;
    // SAFETY: -[SPUStandardUserDriver initWithHostBundle:delegate:]
    let standard: Retained<AnyObject> = unsafe {
        let new: Allocated<AnyObject> = msg_send![standard_class, alloc];
        msg_send![new, initWithHostBundle: &*bundle, delegate: none]
    };
    let driver = Driver::alloc(main).set_ivars(Ivars {
        standard,
        remote: RefCell::new(None),
        question: RefCell::new(None),
        window_open: Cell::new(false),
        version: RefCell::new(None),
        expected: Cell::new(0),
        received: Cell::new(0),
    });
    let driver: Retained<Driver> = unsafe { msg_send![super(driver), init] };
    let delegate = UpdaterDelegate::alloc(main).set_ivars(());
    let delegate: Retained<UpdaterDelegate> = unsafe { msg_send![super(delegate), init] };
    // SAFETY: -[SPUUpdater initWithHostBundle:applicationBundle:userDriver:delegate:]
    let updater: Retained<AnyObject> = unsafe {
        let new: Allocated<AnyObject> = msg_send![updater_class, alloc];
        msg_send![new, initWithHostBundle: &*bundle, applicationBundle: &*bundle, userDriver: &*driver, delegate: &*delegate]
    };
    // Stored first: `startUpdater:` can already call the driver.
    DRIVER.with(|slot| *slot.borrow_mut() = Some(driver));
    DELEGATE.with(|slot| *slot.borrow_mut() = Some(delegate));
    let mut error: *mut AnyObject = std::ptr::null_mut();
    let started: Bool =
        unsafe { msg_send![&*updater, startUpdater: &mut error as *mut *mut AnyObject] };
    if !started.as_bool() {
        let text = unsafe { error.as_ref() }.map(error_text);
        return Err(text.unwrap_or_else(|| "it did not start".to_string()));
    }
    UPDATER.with(|slot| *slot.borrow_mut() = Some(updater));
    Ok(true)
}

/// Host updates from Web Access. Rust listens, not the page: they must also
/// work while the app runs with no window (#119).
fn listen_for_remote_requests(app: &AppHandle) {
    let handle = app.clone();
    app.listen("host:install-desktop-update", move |_| {
        let _ = handle.run_on_main_thread(install_for_remote);
    });
    let handle = app.clone();
    app.listen("host:relaunch-after-update", move |_| {
        let _ = handle.run_on_main_thread(relaunch_for_remote);
    });
}

/// "Check for Updates…" from the user at the Mac.
pub(crate) fn check_local() -> bool {
    let (Some(driver), Some(updater)) = (driver(), updater()) else {
        return false;
    };
    if driver.is_remote() {
        let ready = driver
            .ivars()
            .remote
            .borrow_mut()
            .as_mut()
            .and_then(|remote| remote.ready.take());
        let Some(reply) = ready else { return false };
        // Downloaded for a connected device. The user is here: the question
        // moves to a window. The device can still confirm the restart.
        driver.ivars().remote.borrow_mut().take();
        driver.show_ready_window(reply);
        return true;
    }
    // Brings an open update window to the front instead of a second check.
    unsafe { msg_send![&*updater, checkForUpdates] }
    true
}

/// A connected device asked for the update. Nobody may be at the Mac.
fn install_for_remote() {
    let (Some(driver), Some(updater)) = (driver(), updater()) else {
        return;
    };
    let running = driver
        .ivars()
        .remote
        .borrow()
        .as_ref()
        .map(|remote| (remote.phase, remote.version.clone()));
    if let Some((phase, version)) = running {
        // A second request joins the first one.
        report(phase, version, None);
        return;
    }
    let busy = session_in_progress(&updater);
    let window_open = driver.ivars().window_open.get();
    let question = driver.take_question();
    if busy && window_open && question.is_none() {
        report(
            Phase::Failed,
            None,
            Some("The user at the host installs an update now".to_string()),
        );
        return;
    }
    // Sparkle would show a password prompt on the Mac, where nobody may be.
    // After "ready to install" it has the permission already.
    let is_ready = question
        .as_ref()
        .is_some_and(|question| question.kind == Question::Ready);
    if !is_ready
        && needs_admin(std::path::Path::new(
            &NSBundle::mainBundle().bundlePath().to_string(),
        ))
    {
        if let Some(question) = question {
            question.reply.call((CHOICE_DISMISS,));
        }
        report(
            Phase::Failed,
            None,
            Some("This update needs an administrator password. Install it on the host".to_string()),
        );
        return;
    }
    *driver.ivars().remote.borrow_mut() = Some(Remote {
        phase: Phase::Requested,
        version: question
            .as_ref()
            .and_then(|question| question.version.clone()),
        percent: 0,
        last_news: Instant::now(),
        cancel: None,
        ready: None,
        joined: busy && question.is_none(),
        retried: false,
    });
    run_later(REMOTE_STALL_POLL, stop_stalled_remote);
    show_host_notice();
    match question {
        Some(question) if question.kind == Question::Ready => driver.hold_ready(question.reply),
        Some(question) => question.reply.call((CHOICE_INSTALL,)),
        None if !busy => start_remote_check(),
        None => {}
    }
}

fn start_remote_check() {
    let (Some(driver), Some(updater)) = (driver(), updater()) else {
        return;
    };
    if driver.is_remote() {
        unsafe { msg_send![&*updater, checkForUpdates] }
    }
}

/// The connected device confirmed the restart; `apply_server_update` has
/// already reported `restarting`.
fn relaunch_for_remote() {
    let Some(driver) = driver() else { return };
    let ready = driver
        .ivars()
        .remote
        .borrow_mut()
        .as_mut()
        .and_then(|remote| {
            remote.phase = Phase::Restarting;
            remote.last_news = Instant::now();
            remote.ready.take()
        });
    let waiting = ready.or_else(|| {
        let is_ready = driver
            .ivars()
            .question
            .borrow()
            .as_ref()
            .is_some_and(|question| question.kind == Question::Ready);
        is_ready
            .then(|| driver.take_question())
            .flatten()
            .map(|question| question.reply)
    });
    match waiting {
        Some(reply) => reply.call((CHOICE_INSTALL,)),
        None => report(
            Phase::Failed,
            None,
            Some("No downloaded update waits on the host".to_string()),
        ),
    }
}

/// Ends a remote request that hangs. Its state would otherwise stay set, and
/// the next update would install without a question. A finished download has no
/// limit: it waits for the restart, as in the app itself.
fn stop_stalled_remote() {
    let Some(driver) = driver() else { return };
    let cancel = {
        let remote = driver.ivars().remote.borrow();
        let Some(remote) = remote.as_ref() else {
            return;
        };
        if remote.phase == Phase::Ready || remote.last_news.elapsed() < REMOTE_STALL {
            run_later(REMOTE_STALL_POLL, stop_stalled_remote);
            return;
        }
        remote.cancel.clone()
    };
    driver.end_remote(
        Phase::Failed,
        Some("The host made no progress for two minutes".to_string()),
    );
    if let Some(cancel) = cancel {
        cancel.call(());
    }
}

/// Somebody can be at the Mac: say why the app will restart.
fn show_host_notice() {
    let Some(app) = APP.get().cloned() else {
        return;
    };
    let product = app
        .config()
        .product_name
        .clone()
        .unwrap_or_else(|| app.package_info().name.clone());
    tauri::async_runtime::spawn(async move {
        let _ = crate::desktop_commands::send_native_notification(
            app,
            format!("{product} installs an update"),
            Some(
                "A connected device asked for it. The app restarts when the device confirms."
                    .into(),
            ),
            None,
            None,
        )
        .await;
    });
}

/// The main window saved its state: go on with the restart.
pub(crate) fn window_saved() {
    let resume = RELAUNCH.with(|slot| slot.borrow_mut().take());
    if let Some(resume) = resume {
        log::info!("The window saved its state before the update");
        resume.call(());
    }
}

/// The window did not answer in time: restart without its last changes.
fn stop_waiting_for_window() {
    let resume = RELAUNCH.with(|slot| slot.borrow_mut().take());
    if let Some(resume) = resume {
        log::warn!("The window did not save its state in time; the update goes on");
        resume.call(());
    }
}

#[cfg(test)]
mod tests {
    use super::{needs_admin, percent_step, updates_allowed, RELEASE_IDENTIFIER};

    const FEED: &str = "https://splitkick.app/update/appcast.xml";

    #[test]
    fn only_the_released_app_follows_the_release_feed() {
        assert!(updates_allowed(RELEASE_IDENTIFIER, FEED));
        assert!(!updates_allowed("app.splitkick.desktop.dev", FEED));
        assert!(!updates_allowed("app.splitkick.desktop.rel76", FEED));
        assert!(!updates_allowed("com.jean.desktop", FEED));
    }

    #[test]
    fn a_test_build_follows_a_local_feed() {
        let feed = "http://127.0.0.1:18765/appcast.xml";
        assert!(updates_allowed("app.splitkick.desktop.sparkletest", feed));
        assert!(!updates_allowed(
            RELEASE_IDENTIFIER,
            "http://127.0.0.1.example.com/appcast.xml"
        ));
        assert!(!updates_allowed(RELEASE_IDENTIFIER, ""));
    }

    #[test]
    fn an_app_that_the_user_cannot_replace_needs_an_admin() {
        use std::fs::{create_dir, set_permissions, Permissions};
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().expect("tempdir");
        let app = folder.path().join("Splitkick.app");
        create_dir(&app).expect("app");
        assert!(!needs_admin(&app));
        set_permissions(&app, Permissions::from_mode(0o555)).expect("lock the app");
        assert!(needs_admin(&app));
        set_permissions(&app, Permissions::from_mode(0o755)).expect("unlock the app");
        set_permissions(folder.path(), Permissions::from_mode(0o555)).expect("lock the folder");
        assert!(needs_admin(&app));
        set_permissions(folder.path(), Permissions::from_mode(0o755)).expect("unlock");
        assert!(needs_admin(&folder.path().join("missing.app")));
    }

    #[test]
    fn download_progress_moves_in_tens() {
        assert_eq!(percent_step(0, 0), 0);
        assert_eq!(percent_step(9, 100), 0);
        assert_eq!(percent_step(55, 100), 50);
        assert_eq!(percent_step(100, 100), 100);
        assert_eq!(percent_step(500, 100), 100);
    }

    /// The feed and the key that ship are the ones the docs and CI name.
    #[test]
    fn the_shipped_plist_uses_our_feed_and_requires_signatures() {
        let plist = include_str!("../sparkle/Info.plist");
        assert!(plist.contains(FEED));
        for key in ["SUVerifyUpdateBeforeExtraction", "SURequireSignedFeed"] {
            let (_, after) = plist.split_once(key).expect(key);
            assert!(after
                .trim_start_matches("</key>")
                .trim_start()
                .starts_with("<true/>"));
        }
    }
}
