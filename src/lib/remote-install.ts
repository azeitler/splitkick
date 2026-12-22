/**
 * Installing splitkick-server on another machine over SSH ("Install via SSH"
 * in Remote Connections and in the onboarding). The installer and the server
 * come from the Splitkick release of this app (`remote_install.rs`), and the
 * access token stays out of every process argument list (#105). Set this to
 * false to offer only an existing Web Access URL.
 *
 * Off in the app for now. Since 1.8.0 the server ships on the app release
 * (`splitkick-v<version>`) in the app's version, which is the tag and
 * `--version` that `remote_install.rs` uses, so the paths match. Turn it on
 * once an SSH install of a released server has been tested.
 */
export const REMOTE_INSTALL_ENABLED = false

/**
 * The onboarding's "Local or Remote" step (connect this app to a server
 * elsewhere). Set this to false to go straight to the local setup; remote
 * connections can still be added later in Server connections.
 */
export const REMOTE_SERVER_ENABLED = false
