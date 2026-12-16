//! Save this instance's Web Access connection as a 1Password item.
//!
//! Runs the 1Password CLI (`op`) only when the user clicks "Add to 1Password"
//! in Settings → Web Access. The access token goes to `op` as a JSON item
//! template on **stdin**, never on argv (`docs/developer/process-secrets.md`).
//!
//! `op` docs: <https://developer.1password.com/docs/cli/item-create>
//! (`op item create … -` reads a template from stdin),
//! <https://developer.1password.com/docs/cli/item-template-json>
//! (template shape) and
//! <https://developer.1password.com/docs/cli/reference/management-commands/item>
//! (`op item edit <id>` with a piped template, `op item list --tags`).
//!
//! The other direction, "From 1Password" in Remote Connections, lists the
//! Splitkick items (`op item list`, titles only, no secrets) and reads one
//! item only after the user picks it (`op item get <id> --reveal`). The token
//! comes back on `op`'s stdout, never through argv, a log or an error text.
//! `--reveal` shows concealed values since `op` 2.30.0:
//! <https://releases.1password.com/developers/cli/2.30.0/>.
//!
//! Both directions cover every account in `op account list` (#190): one
//! `op item list --account <id>` per account. `--account` takes the account's
//! sign-in address or id
//! (<https://developer.1password.com/docs/cli/use-multiple-accounts>), and
//! `op item list` without `--vault` returns the items of every vault the
//! account can read. An account that fails (locked, signed out) becomes a
//! note; the others still show. A save updates the Splitkick item whose URLs
//! match this instance, in its own account and vault, instead of adding a
//! second one.

use std::ffi::{OsStr, OsString};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

/// Tag on every item Splitkick writes. "Add to 1Password" updates only an
/// item that has this tag and the same title, never an item the user made.
pub const ITEM_TAG: &str = "splitkick";

/// Places a GUI app does not have on its PATH (Homebrew, the .pkg installer).
const FALLBACK_OP_PATHS: &[&str] = &["/opt/homebrew/bin/op", "/usr/local/bin/op"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnePasswordStatus {
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnePasswordSaveResult {
    pub title: String,
    /// True when an earlier Splitkick item for this server was updated.
    pub updated: bool,
    /// Sign-in address of the account written to; `None` when `op` has no
    /// account list (one account, `op`'s default).
    pub account: Option<String>,
    /// Name of the vault written to, when `op` said it.
    pub vault: Option<String>,
    /// Other Splitkick items for this server that were left as they are.
    pub other_matches: usize,
    /// Where the item is now, for the next save.
    #[serde(skip)]
    pub location: SaveLocation,
}

/// Account and vault ids of the item the last save wrote (#190): with several
/// matching items, the next save updates the one there.
#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize, Serialize)]
pub struct SaveLocation {
    pub account: Option<String>,
    pub vault: Option<String>,
}

/// An access URL and the label 1Password shows next to it.
#[derive(Debug, Clone, PartialEq, serde::Deserialize, Serialize)]
pub struct ItemUrl {
    pub label: String,
    pub href: String,
}

/// A Splitkick item in `op item list`: what the picker shows. No secrets.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnePasswordConnectionItem {
    pub id: String,
    pub title: String,
    /// Vault name.
    pub vault: Option<String>,
    pub vault_id: Option<String>,
    /// Account id for `--account`; `None` without an account list.
    pub account: Option<String>,
    /// The account's sign-in address, for the picker row.
    pub account_name: Option<String>,
    /// The item's URLs (no secrets), primary first: the picker marks servers
    /// that are already saved connections. The connect link holds the
    /// primary URL, so it adds nothing to match on.
    pub urls: Vec<String>,
}

/// "From 1Password": the items of every account that answered, and a note
/// per account that did not.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnePasswordConnectionList {
    pub items: Vec<OnePasswordConnectionItem>,
    pub notes: Vec<String>,
}

/// An account in `op account list --format json`.
#[derive(Debug, Clone, PartialEq)]
pub struct Account {
    /// What `--account` gets: the account id, else the sign-in address.
    pub id: String,
    /// Sign-in address, shown to the user.
    pub name: String,
}

/// One item read for "From 1Password": fills the Add connection form.
#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnePasswordConnection {
    /// The instance name from the item title (`Splitkick – <name>`).
    pub name: String,
    /// Primary URL first.
    pub urls: Vec<ItemUrl>,
    /// `None` when the item has no access token (a server without one).
    pub token: Option<String>,
    /// Group, color and icon from the item's connect link (#189); `None` for
    /// an older item without the link, or a link without them.
    pub instance: Option<InstanceStyle>,
}

/// The instance's group, color and icon that a connect link carries (#167).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct InstanceStyle {
    /// `#RRGGBB`.
    pub color: Option<String>,
    pub group: Option<String>,
    /// Lucide icon name in kebab-case.
    pub icon: Option<String>,
}

impl InstanceStyle {
    fn is_empty(&self) -> bool {
        self.color.is_none() && self.group.is_none() && self.icon.is_none()
    }
}

/// Never print the token, also not in a debug log.
impl std::fmt::Debug for OnePasswordConnection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OnePasswordConnection")
            .field("name", &self.name)
            .field("urls", &self.urls)
            .field("token", &self.token.as_ref().map(|_| "<redacted>"))
            .field("instance", &self.instance)
            .finish()
    }
}

/// How long `op` may take, including the Touch ID / unlock prompt.
const OP_TIMEOUT: Duration = Duration::from_secs(120);

fn op_file_name() -> &'static str {
    if cfg!(windows) {
        "op.exe"
    } else {
        "op"
    }
}

/// Find `op` in `path_var` (a PATH value), then in the fixed install paths.
pub fn find_op_in(path_var: Option<&OsStr>, fallbacks: &[&str]) -> Option<PathBuf> {
    let name = op_file_name();
    path_var
        .into_iter()
        .flat_map(std::env::split_paths)
        .map(|dir| dir.join(name))
        .chain(fallbacks.iter().map(PathBuf::from))
        .find(|candidate| candidate.is_file())
}

pub fn find_op() -> Option<PathBuf> {
    let path_var: Option<OsString> = std::env::var_os("PATH");
    find_op_in(path_var.as_deref(), FALLBACK_OP_PATHS)
}

pub fn onepassword_status() -> OnePasswordStatus {
    OnePasswordStatus {
        installed: find_op().is_some(),
    }
}

pub fn item_title(instance_name: &str) -> String {
    format!("{} – {instance_name}", crate::brand::PRODUCT_NAME)
}

/// `RRGGBB` (upper case, no `#`) when `color` is a 6-digit hex color.
fn link_color(color: &str) -> Option<String> {
    let hex = color.trim();
    let hex = hex.strip_prefix('#').unwrap_or(hex);
    (hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| hex.to_ascii_uppercase())
}

/// True for a kebab-case Lucide icon name (`server`, `building-2`).
fn is_icon_name(icon: &str) -> bool {
    !icon.is_empty()
        && icon.split('-').all(|part| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

/// The `splitkick://connect` link that the QR code and "Copy connection link"
/// in Settings → Web Access show. Same rules as `connectionLink()` in
/// `src/lib/remote-connections.ts`; the tests use the same cases.
pub fn connection_link(
    url: &str,
    token: Option<&str>,
    name: &str,
    style: &InstanceStyle,
) -> String {
    let mut link = reqwest::Url::parse("splitkick://connect").expect("static URL");
    {
        let mut query = link.query_pairs_mut();
        query.append_pair("url", url);
        if let Some(token) = token.filter(|token| !token.is_empty()) {
            query.append_pair("token", token);
        }
        if !name.is_empty() {
            query.append_pair("name", name);
        }
        if let Some(color) = style.color.as_deref().and_then(link_color) {
            query.append_pair("color", &color);
        }
        if let Some(group) = style
            .group
            .as_deref()
            .map(str::trim)
            .filter(|g| !g.is_empty())
        {
            query.append_pair("group", group);
        }
        if let Some(icon) = style
            .icon
            .as_deref()
            .map(str::trim)
            .filter(|i| is_icon_name(i))
        {
            query.append_pair("icon", icon);
        }
    }
    // `%20`, not `+`, for a space: iOS `URLComponents` reads `+` literally.
    // A literal `+` is already `%2B`, so every `+` left here is a space.
    link.to_string().replace('+', "%20")
}

/// Group, color and icon of a connect link; `None` when it has none.
fn style_from_link(link: &str) -> Option<InstanceStyle> {
    let link = reqwest::Url::parse(link.trim()).ok()?;
    let mut style = InstanceStyle::default();
    for (key, value) in link.query_pairs() {
        let value = value.trim();
        match key.as_ref() {
            "color" => style.color = link_color(value).map(|hex| format!("#{hex}")),
            "group" if !value.is_empty() => style.group = Some(value.chars().take(40).collect()),
            "icon" if is_icon_name(value) => style.icon = Some(value.to_string()),
            _ => {}
        }
    }
    (!style.is_empty()).then_some(style)
}

/// Field ids of the two connect links on the item (#189).
const CONNECT_LINK_ID: &str = "connectLink";
const CONNECT_LINK_NO_TOKEN_ID: &str = "connectLinkNoToken";

/// The Login item `op` reads on stdin. The token is the concealed `password`
/// field; the first URL is the primary one. "connect link" (concealed, only
/// with a token) and "connect link (no token)" hold the `splitkick://connect`
/// link for the primary URL.
pub fn build_item_template(
    title: &str,
    instance_name: &str,
    urls: &[ItemUrl],
    token: Option<&str>,
    style: &InstanceStyle,
) -> Value {
    let urls: Vec<Value> = urls
        .iter()
        .enumerate()
        .map(|(index, url)| json!({ "label": url.label, "href": url.href, "primary": index == 0 }))
        .collect();
    let mut fields = Vec::new();
    if let Some(token) = token.filter(|token| !token.is_empty()) {
        fields.push(json!({
            "id": "password",
            "type": "CONCEALED",
            "purpose": "PASSWORD",
            "label": "access token",
            "value": token,
        }));
    }
    if let Some(primary) = urls.first() {
        let href = primary["href"].as_str().unwrap_or_default();
        if let Some(token) = token.filter(|token| !token.is_empty()) {
            fields.push(json!({
                "id": CONNECT_LINK_ID,
                "type": "CONCEALED",
                "label": "connect link",
                "value": connection_link(href, Some(token), instance_name, style),
            }));
        }
        fields.push(json!({
            "id": CONNECT_LINK_NO_TOKEN_ID,
            "type": "STRING",
            "label": "connect link (no token)",
            "value": connection_link(href, None, instance_name, style),
        }));
    }
    fields.push(json!({
        "id": "notesPlain",
        "type": "STRING",
        "purpose": "NOTES",
        "label": "notesPlain",
        "value": format!(
            "{} Web Access of \"{instance_name}\". The password is the access token. To connect another {}, use Add server in the Servers tab, then From 1Password, or open the connect link there.",
            crate::brand::PRODUCT_NAME,
            crate::brand::PRODUCT_NAME,
        ),
    }));
    json!({
        "title": title,
        "category": "LOGIN",
        "urls": urls,
        "fields": fields,
    })
}

/// `<a> <b> --account <id> <rest>`: the account flag after the two command
/// words, so a trailing `-` (template on stdin) stays last.
fn scoped(mut args: Vec<String>, account: Option<&str>) -> Vec<String> {
    if let Some(account) = account {
        args.splice(2..2, ["--account".to_string(), account.to_string()]);
    }
    args
}

pub fn list_args(account: Option<&str>) -> Vec<String> {
    scoped(
        ["item", "list", "--tags", ITEM_TAG, "--format", "json"]
            .map(String::from)
            .to_vec(),
        account,
    )
}

pub fn account_list_args() -> Vec<String> {
    ["account", "list", "--format", "json"]
        .map(String::from)
        .to_vec()
}

/// An account id or sign-in address that can never be read as a flag.
pub fn is_valid_account_ref(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !value.starts_with('-')
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

/// The accounts in `op account list`. The JSON keys are not documented;
/// `op` 2 writes `url`, `email`, `user_uuid` and `account_uuid`.
pub fn parse_account_list(list_json: &str) -> Vec<Account> {
    let accounts: Vec<Value> = serde_json::from_str(list_json).unwrap_or_default();
    let text = |account: &Value, key: &str| {
        account
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let mut seen = std::collections::HashSet::new();
    accounts
        .iter()
        .filter_map(|account| {
            let url = text(account, "url");
            let id = text(account, "account_uuid")
                .or_else(|| text(account, "user_uuid"))
                .or_else(|| url.clone())?;
            let name = url.or_else(|| text(account, "email")).unwrap_or(id.clone());
            Some(Account { id, name })
        })
        .filter(|account| is_valid_account_ref(&account.id) && seen.insert(account.id.clone()))
        .collect()
}

/// `op item get <id> --reveal`: the one call that reads a token. `--reveal`
/// is needed for concealed values since `op` 2.30.0. The id comes from
/// `op item list` and is checked first, so it can never be a flag.
pub fn get_args(item_id: &str, account: Option<&str>) -> Vec<String> {
    scoped(
        vec![
            "item".into(),
            "get".into(),
            item_id.into(),
            "--reveal".into(),
            "--format".into(),
            "json".into(),
        ],
        account,
    )
}

/// 1Password item ids are short alphanumeric strings.
pub fn is_valid_item_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

/// `op item create … -`: `-` makes `op` read the template from stdin.
/// `vault_id` adds `--vault <id>` (an id, not a secret); without it `op`
/// uses the account's default vault.
pub fn create_args(account: Option<&str>, vault_id: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = ["item", "create", "--tags", ITEM_TAG, "--format", "json"]
        .map(String::from)
        .to_vec();
    if let Some(id) = vault_id {
        args.extend(["--vault".to_string(), id.to_string()]);
    }
    args.push("-".to_string());
    scoped(args, account)
}

pub fn vault_list_args(account: Option<&str>) -> Vec<String> {
    scoped(
        ["vault", "list", "--format", "json"]
            .map(String::from)
            .to_vec(),
        account,
    )
}

/// A vault in `op vault list --format json`.
#[derive(Debug, Clone, PartialEq)]
pub struct Vault {
    pub id: String,
    pub name: String,
}

/// The vaults in `op vault list` output. Ids that could be read as a flag
/// are skipped.
pub fn parse_vault_list(list_json: &str) -> Vec<Vault> {
    let vaults: Vec<Value> = serde_json::from_str(list_json).unwrap_or_default();
    vaults
        .iter()
        .filter_map(|vault| {
            let id = vault.get("id").and_then(Value::as_str)?;
            let name = vault.get("name").and_then(Value::as_str).unwrap_or(id);
            Some(Vault {
                id: id.to_string(),
                name: name.to_string(),
            })
        })
        .filter(|vault| is_valid_item_id(&vault.id))
        .collect()
}

/// The vault for a new item: the only vault the account can reach, else
/// `None` (the default vault). A guest account has no default vault, so
/// `op item create` fails without `--vault`.
pub fn create_vault(vaults: &[Vault]) -> Option<&str> {
    match vaults {
        [only] => Some(only.id.as_str()),
        _ => None,
    }
}

/// A failed create with several vaults: name them, because the usual cause
/// is an account without a default vault (a guest account).
pub fn create_error_with_vaults(error: String, vaults: &[Vault]) -> String {
    if vaults.len() < 2 {
        return error;
    }
    let names: Vec<&str> = vaults.iter().map(|vault| vault.name.as_str()).collect();
    format!(
        "{error} The 1Password account may have no default vault (a guest account has none). It can reach these vaults: {}. Ask the account owner for a default vault, or save the item by hand in one of them.",
        names.join(", ")
    )
}

/// `op item edit <id>` replaces the item with the template piped on stdin,
/// in the item's own account and vault.
pub fn edit_args(item_id: &str, account: Option<&str>, vault_id: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "item".into(),
        "edit".into(),
        item_id.into(),
        "--tags".into(),
        ITEM_TAG.into(),
        "--format".into(),
        "json".into(),
    ];
    if let Some(id) = vault_id {
        args.extend(["--vault".to_string(), id.to_string()]);
    }
    scoped(args, account)
}

/// `scheme://host[:port]/path` without query, fragment, default port and
/// trailing slash, so `http://Box:80/` and `http://box` are the same server.
/// Same rules as `normalizeServerUrl()` in `src/lib/remote-connections.ts`.
pub fn normalize_server_url(href: &str) -> Option<String> {
    let url = reqwest::Url::parse(href.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let port = url
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    let path = url.path().trim_end_matches('/');
    Some(format!("{}://{host}{port}{path}", url.scheme()))
}

/// The Splitkick items for this server: those with one of `urls`, else
/// (an item without URLs in the list) those with exactly `title`.
pub fn matching_items<'a>(
    items: &'a [OnePasswordConnectionItem],
    urls: &[ItemUrl],
    title: &str,
) -> Vec<&'a OnePasswordConnectionItem> {
    let wanted: Vec<String> = urls
        .iter()
        .filter_map(|url| normalize_server_url(&url.href))
        .collect();
    let by_url: Vec<_> = items
        .iter()
        .filter(|item| {
            item.urls
                .iter()
                .filter_map(|href| normalize_server_url(href))
                .any(|href| wanted.contains(&href))
        })
        .collect();
    if !by_url.is_empty() {
        return by_url;
    }
    items.iter().filter(|item| item.title == title).collect()
}

/// The match to update: the one in the account and vault of the last save,
/// else the first.
pub fn best_match<'a>(
    matches: &[&'a OnePasswordConnectionItem],
    last: Option<&SaveLocation>,
) -> Option<&'a OnePasswordConnectionItem> {
    last.and_then(|last| {
        matches
            .iter()
            .find(|item| item.account == last.account && item.vault_id == last.vault)
    })
    .or(matches.first())
    .copied()
}

/// The Splitkick items in `op item list` output, by title. Reads only ids,
/// titles and vault names.
pub fn parse_item_list(list_json: &str) -> Result<Vec<OnePasswordConnectionItem>, String> {
    let items: Vec<Value> = serde_json::from_str(list_json)
        .map_err(|_| "The 1Password CLI returned a list Splitkick cannot read".to_string())?;
    let mut items: Vec<OnePasswordConnectionItem> = items
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str)?;
            let title = item.get("title").and_then(Value::as_str)?;
            let mut urls: Vec<(bool, String)> = item
                .get("urls")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|url| {
                    let href = url.get("href").and_then(Value::as_str)?.trim();
                    let primary = url.get("primary").and_then(Value::as_bool) == Some(true);
                    (!href.is_empty()).then(|| (primary, href.to_string()))
                })
                .collect();
            urls.sort_by_key(|(primary, _)| !primary);
            let text = |pointer: &str| {
                item.pointer(pointer)
                    .and_then(Value::as_str)
                    .map(str::to_string)
            };
            Some(OnePasswordConnectionItem {
                id: id.to_string(),
                title: title.to_string(),
                vault: text("/vault/name"),
                vault_id: text("/vault/id").filter(|id| is_valid_item_id(id)),
                account: None,
                account_name: None,
                urls: urls.into_iter().map(|(_, href)| href).collect(),
            })
        })
        .filter(|item| is_valid_item_id(&item.id))
        .collect();
    items.sort_by_key(|item| item.title.to_lowercase());
    Ok(items)
}

/// The instance name in an item title made by "Add to 1Password".
pub fn instance_name_from_title(title: &str) -> String {
    let prefix = format!("{} – ", crate::brand::PRODUCT_NAME);
    title
        .strip_prefix(&prefix)
        .unwrap_or(title)
        .trim()
        .to_string()
}

/// `op` writes this instead of a concealed value when `--reveal` is missing.
fn is_reveal_placeholder(value: &str) -> bool {
    value.starts_with("[use 'op item get")
}

/// Read the name, the URLs (primary first) and the token of one item from
/// `op item get --format json`. The token is the concealed `password` field.
/// Errors never hold item content.
pub fn parse_connection_item(item_json: &str) -> Result<OnePasswordConnection, String> {
    let item: Value = serde_json::from_str(item_json)
        .map_err(|_| "The 1Password CLI returned an item Splitkick cannot read".to_string())?;
    let title = item.get("title").and_then(Value::as_str).unwrap_or("");
    let mut urls: Vec<(bool, ItemUrl)> = item
        .get("urls")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|url| {
            let href = url.get("href").and_then(Value::as_str)?.trim();
            if href.is_empty() {
                return None;
            }
            let label = url
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|label| !label.is_empty())
                .unwrap_or("URL");
            let primary = url.get("primary").and_then(Value::as_bool) == Some(true);
            Some((
                primary,
                ItemUrl {
                    label: label.to_string(),
                    href: href.to_string(),
                },
            ))
        })
        .collect();
    if urls.is_empty() {
        return Err(format!(
            "The 1Password item \"{title}\" has no URL. Add it again with Settings → Web Access → Add to 1Password on the other machine."
        ));
    }
    // Stable: the primary URL first, the others in item order.
    urls.sort_by_key(|(primary, _)| !primary);
    let token = item
        .get("fields")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|field| {
            field.get("id").and_then(Value::as_str) == Some("password")
                || field.get("purpose").and_then(Value::as_str) == Some("PASSWORD")
        })
        .and_then(|field| field.get("value").and_then(Value::as_str))
        .filter(|value| !value.is_empty() && !is_reveal_placeholder(value))
        .map(str::to_string);
    // The text link has the same group, color and icon as the concealed one.
    let instance = [CONNECT_LINK_NO_TOKEN_ID, CONNECT_LINK_ID]
        .iter()
        .filter_map(|id| field_value(&item, id))
        .find_map(style_from_link);
    Ok(OnePasswordConnection {
        name: instance_name_from_title(title),
        urls: urls.into_iter().map(|(_, url)| url).collect(),
        token,
        instance,
    })
}

/// The value of the field with `id`, unless empty or hidden by `op`.
fn field_value<'a>(item: &'a Value, id: &str) -> Option<&'a str> {
    item.get("fields")?
        .as_array()?
        .iter()
        .find(|field| field.get("id").and_then(Value::as_str) == Some(id))?
        .get("value")?
        .as_str()
        .filter(|value| !value.is_empty() && !is_reveal_placeholder(value))
}

/// Turn `op`'s stderr into a message for a toast, with a hint for the usual
/// causes: locked or signed-out app integration, a dismissed prompt.
pub fn friendly_op_error(stderr: &str) -> String {
    // `op` writes `[ERROR] 2026/11/23 10:00:00 <message>`.
    let message = stderr
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .unwrap_or("")
        .trim_start_matches("[ERROR]")
        .trim();
    let message = match message.split_once(' ') {
        Some((date, rest)) if date.contains('/') => match rest.split_once(' ') {
            Some((time, rest)) if time.contains(':') => rest.trim(),
            _ => message,
        },
        _ => message,
    };
    let message = if message.is_empty() {
        "1Password CLI failed"
    } else {
        message
    };
    let lower = message.to_lowercase();
    if lower.contains("multiple accounts") || lower.contains("--account") {
        format!(
            "{message}. Several 1Password accounts are set up in the 1Password CLI. Set OP_ACCOUNT for {} to the account that holds the item, or remove the other accounts with `op account forget`.",
            crate::brand::PRODUCT_NAME
        )
    } else if lower.contains("dismissed") || lower.contains("cancel") || lower.contains("denied") {
        format!("Cancelled in 1Password ({message}).")
    } else if lower.contains("sign in")
        || lower.contains("signed in")
        || lower.contains("signin")
        || lower.contains("no account")
        || lower.contains("locked")
        || lower.contains("not currently")
        || lower.contains("connect")
    {
        format!(
            "{message}. Unlock the 1Password app and turn on Settings → Developer → Integrate with 1Password CLI, or run `op signin` in a terminal."
        )
    } else {
        message.to_string()
    }
}

fn run_op(op: &Path, args: &[String], stdin: Option<&[u8]>) -> Result<String, String> {
    run_op_with_timeout(op, args, stdin, OP_TIMEOUT)
}

fn run_op_with_timeout(
    op: &Path,
    args: &[String],
    stdin: Option<&[u8]>,
    timeout: Duration,
) -> Result<String, String> {
    use std::io::Read;
    let mut command = crate::platform::silent_command(op);
    command
        .args(args)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start the 1Password CLI: {e}"))?;
    if let Some(bytes) = stdin {
        let mut pipe = child
            .stdin
            .take()
            .ok_or("Could not open stdin of the 1Password CLI")?;
        pipe.write_all(bytes)
            .map_err(|e| format!("Could not write to the 1Password CLI: {e}"))?;
        // Close stdin so `op` sees the end of the template.
        drop(pipe);
    }
    // Read both pipes on their own threads, so a full pipe cannot block `op`
    // while this thread waits for it to exit.
    let read_pipe = |pipe: Option<Box<dyn std::io::Read + Send>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            bytes
        })
    };
    let stdout = read_pipe(child.stdout.take().map(|p| Box::new(p) as _));
    let stderr = read_pipe(child.stderr.take().map(|p| Box::new(p) as _));
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(
                    "The 1Password CLI did not answer in time. Unlock 1Password and try again."
                        .to_string(),
                );
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(format!("1Password CLI failed: {e}")),
        }
    };
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    if status.success() {
        Ok(String::from_utf8_lossy(&stdout).into_owned())
    } else {
        Err(friendly_op_error(&String::from_utf8_lossy(&stderr)))
    }
}

/// The first sentence of an error, for a one-line note in the picker.
fn first_sentence(error: &str) -> &str {
    error.split_once(". ").map_or(error, |(first, _)| first)
}

/// The accounts in `op account list`; empty when `op` cannot list them
/// (an old `op`, a service account): then every call uses `op`'s default.
fn list_accounts(op: &Path) -> Vec<Account> {
    run_op(op, &account_list_args(), None)
        .map(|out| parse_account_list(&out))
        .unwrap_or_default()
}

/// The Splitkick items of every account. An account that fails becomes a
/// note; only when every account fails is the whole list an error.
pub fn list_all_items(op: &Path) -> Result<(Vec<Account>, OnePasswordConnectionList), String> {
    let accounts = list_accounts(op);
    if accounts.is_empty() {
        let items = parse_item_list(&run_op(op, &list_args(None), None)?)?;
        return Ok((
            accounts,
            OnePasswordConnectionList {
                items,
                notes: vec![],
            },
        ));
    }
    let mut items = Vec::new();
    let mut notes = Vec::new();
    let mut errors = Vec::new();
    for account in &accounts {
        match run_op(op, &list_args(Some(&account.id)), None).and_then(|out| parse_item_list(&out))
        {
            Ok(list) => items.extend(list.into_iter().map(|item| OnePasswordConnectionItem {
                account: Some(account.id.clone()),
                account_name: Some(account.name.clone()),
                ..item
            })),
            Err(error) => {
                notes.push(format!(
                    "Could not read the 1Password account {}: {}.",
                    account.name,
                    first_sentence(&error).trim_end_matches('.')
                ));
                errors.push(error);
            }
        }
    }
    if errors.len() == accounts.len() {
        // Every account failed: the full message with its hint.
        return Err(errors.swap_remove(0));
    }
    items.sort_by_key(|item| (item.title.to_lowercase(), item.account_name.clone()));
    Ok((accounts, OnePasswordConnectionList { items, notes }))
}

/// Update the Splitkick item for this server, in whichever account and vault
/// it is, or create one. Matching by URL means a renamed instance or a
/// regenerated token updates the old item instead of adding a second one.
/// `last` is where the previous save wrote: with several matches, that item
/// wins; a new item goes to that account too.
pub fn save_item(
    op: &Path,
    title: &str,
    urls: &[ItemUrl],
    template: &Value,
    last: Option<&SaveLocation>,
) -> Result<OnePasswordSaveResult, String> {
    let bytes = serde_json::to_vec(template).map_err(|e| e.to_string())?;
    let (accounts, list) = list_all_items(op)?;
    let matches = matching_items(&list.items, urls, title);
    if let Some(item) = best_match(&matches, last) {
        let output = run_op(
            op,
            &edit_args(&item.id, item.account.as_deref(), item.vault_id.as_deref()),
            Some(&edit_template_bytes(template)?),
        )?;
        let written = written_vault(&output);
        return Ok(OnePasswordSaveResult {
            title: title.to_string(),
            updated: true,
            account: item.account_name.clone(),
            vault: item
                .vault
                .clone()
                .or_else(|| written.as_ref().map(|v| v.name.clone())),
            other_matches: matches.len() - 1,
            location: SaveLocation {
                account: item.account.clone(),
                vault: item.vault_id.clone().or(written.map(|v| v.id)),
            },
        });
    }
    // A new item: the account of the last save, else the first one listed.
    let account = last
        .and_then(|last| last.account.as_deref())
        .and_then(|id| accounts.iter().find(|account| account.id == id))
        .or(accounts.first());
    let account_id = account.map(|account| account.id.as_str());
    let vaults = parse_vault_list(&run_op(op, &vault_list_args(account_id), None)?);
    let output = run_op(
        op,
        &create_args(account_id, create_vault(&vaults)),
        Some(&bytes),
    )
    .map_err(|error| create_error_with_vaults(error, &vaults))?;
    let written = written_vault(&output);
    Ok(OnePasswordSaveResult {
        title: title.to_string(),
        updated: false,
        account: account.map(|account| account.name.clone()),
        vault: written.as_ref().map(|vault| vault.name.clone()),
        other_matches: 0,
        location: SaveLocation {
            account: account_id.map(str::to_string),
            vault: written.map(|vault| vault.id),
        },
    })
}

/// The template for `op item edit`: with `updated_at`, which `op` 2 needs.
/// Without it every edit fails with "Item updatedAt must be > 1970-01-01".
/// Any later time passes; `op` does not compare it with the stored item.
fn edit_template_bytes(template: &Value) -> Result<Vec<u8>, String> {
    let mut template = template.clone();
    template["updated_at"] =
        json!(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
    serde_json::to_vec(&template).map_err(|e| e.to_string())
}

/// The vault in `op item create/edit --format json` output.
fn written_vault(output: &str) -> Option<Vault> {
    let item: Value = serde_json::from_str(output).ok()?;
    let id = item.pointer("/vault/id").and_then(Value::as_str)?;
    let name = item
        .pointer("/vault/name")
        .and_then(Value::as_str)
        .unwrap_or(id);
    Some(Vault {
        id: id.to_string(),
        name: name.to_string(),
    })
}

const LAST_SAVE_FILE: &str = "onepassword-last-save.json";

fn last_save_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(LAST_SAVE_FILE))
}

/// Tauri/dispatch command. The UI sends the access URLs it shows; the name and
/// the token are read here, so the token never travels through the frontend.
pub async fn save_web_access_to_onepassword(
    app: AppHandle,
    urls: Vec<ItemUrl>,
) -> Result<OnePasswordSaveResult, String> {
    // A headless server has nobody at the screen to approve the 1Password
    // prompt, and the item would land in the server's vault.
    crate::platform::ensure_native_open_allowed("1Password")?;
    let op = find_op().ok_or("The 1Password CLI (op) is not installed")?;
    let urls: Vec<ItemUrl> = urls
        .into_iter()
        .filter(|url| !url.href.trim().is_empty())
        .collect();
    if urls.is_empty() {
        return Err("Start the HTTP server first: there is no access URL to save".to_string());
    }

    let prefs = crate::load_preferences(app.clone()).await?;
    let status = crate::http_server::server::get_server_status(app.clone()).await;
    let token = prefs
        .http_server_token_required
        .then(|| status.token.or(prefs.http_server_token.clone()))
        .flatten();
    let instance_name = crate::session_backup::device_name(&prefs);
    let style = crate::http_server::server::instance_style(&prefs);
    let title = item_title(&instance_name);
    let template = build_item_template(&title, &instance_name, &urls, token.as_deref(), &style);
    let last_path = last_save_path(&app);

    tokio::task::spawn_blocking(move || {
        let last: Option<SaveLocation> = last_path
            .as_ref()
            .and_then(|path| std::fs::read_to_string(path).ok())
            .and_then(|text| serde_json::from_str(&text).ok());
        let result = save_item(&op, &title, &urls, &template, last.as_ref())?;
        if let Some(path) = last_path {
            // Only ids; a failed write only loses the preference.
            if let Ok(text) = serde_json::to_string(&result.location) {
                let _ = std::fs::write(path, text);
            }
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("1Password task failed: {e}"))?
}

/// List the Splitkick items of every account. Titles and URLs, no secrets.
pub fn list_connection_items(op: &Path) -> Result<OnePasswordConnectionList, String> {
    list_all_items(op).map(|(_, list)| list)
}

/// Read one picked item with `op item get --reveal`, in its account.
pub fn read_connection_item(
    op: &Path,
    item_id: &str,
    account: Option<&str>,
) -> Result<OnePasswordConnection, String> {
    if !is_valid_item_id(item_id) {
        return Err("Not a 1Password item id".to_string());
    }
    if account.is_some_and(|account| !is_valid_account_ref(account)) {
        return Err("Not a 1Password account".to_string());
    }
    parse_connection_item(&run_op(op, &get_args(item_id, account), None)?)
}

/// Tauri/dispatch command for "From 1Password" in Remote Connections. `op`
/// runs on the backend's machine, so the UI offers this only with a local
/// backend; a headless server refuses it.
pub async fn list_onepassword_connections() -> Result<OnePasswordConnectionList, String> {
    crate::platform::ensure_native_open_allowed("1Password")?;
    let op = find_op().ok_or("The 1Password CLI (op) is not installed")?;
    tokio::task::spawn_blocking(move || list_connection_items(&op))
        .await
        .map_err(|e| format!("1Password task failed: {e}"))?
}

/// Tauri/dispatch command: read the item the user picked. The result holds
/// the token for the Add connection form; nothing is saved here.
pub async fn read_onepassword_connection(
    item_id: String,
    account: Option<String>,
) -> Result<OnePasswordConnection, String> {
    crate::platform::ensure_native_open_allowed("1Password")?;
    let op = find_op().ok_or("The 1Password CLI (op) is not installed")?;
    tokio::task::spawn_blocking(move || read_connection_item(&op, &item_id, account.as_deref()))
        .await
        .map_err(|e| format!("1Password task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "SECRET-TOKEN-123";

    fn style() -> InstanceStyle {
        InstanceStyle {
            color: Some("#3b82f6".into()),
            group: Some("Home Office".into()),
            icon: Some("building-2".into()),
        }
    }

    fn field<'a>(template: &'a Value, id: &str) -> Option<&'a Value> {
        template["fields"]
            .as_array()
            .unwrap()
            .iter()
            .find(|field| field["id"] == id)
    }

    // The same cases as `connectionLink()` in src/lib/remote-connections.test.ts.
    #[test]
    fn connection_link_matches_the_typescript_builder() {
        let none = InstanceStyle::default();
        assert_eq!(
            connection_link("http://mac-2:3456", Some("se cret"), "mac-2", &none),
            "splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=se%20cret&name=mac-2"
        );
        let color_group = InstanceStyle {
            color: Some("#3b82f6".into()),
            group: Some("  Home Office ".into()),
            icon: None,
        };
        assert_eq!(
            connection_link("http://mac-2:3456", Some("tok"), "Mac 2", &color_group),
            "splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=tok&name=Mac%202&color=3B82F6&group=Home%20Office"
        );
        let all = InstanceStyle {
            color: Some("#3B82F6".into()),
            group: Some("Office".into()),
            icon: Some("building-2".into()),
        };
        assert_eq!(
            connection_link("http://mac-2:3456", Some("tok"), "Mac 2", &all),
            "splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=tok&name=Mac%202&color=3B82F6&group=Office&icon=building-2"
        );
        let plain = "splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&token=tok&name=Mac%202";
        let invalid = [
            InstanceStyle {
                color: None,
                group: Some("   ".into()),
                icon: None,
            },
            InstanceStyle {
                color: Some("red".into()),
                group: None,
                icon: None,
            },
            InstanceStyle {
                color: None,
                group: None,
                icon: Some("".into()),
            },
            InstanceStyle {
                color: None,
                group: None,
                icon: Some("Server".into()),
            },
            InstanceStyle {
                color: None,
                group: None,
                icon: Some("a b".into()),
            },
            InstanceStyle {
                color: None,
                group: None,
                icon: Some("x--y".into()),
            },
        ];
        for style in &invalid {
            assert_eq!(
                connection_link("http://mac-2:3456", Some("tok"), "Mac 2", style),
                plain
            );
        }
        let plus = connection_link("http://mac-2:3456", Some("a+b"), "C++ box", &none);
        assert!(plus.contains("token=a%2Bb&name=C%2B%2B%20box"), "{plus}");
        // No token: no `token=` at all.
        assert_eq!(
            connection_link("http://mac-2:3456", None, "Mac 2", &none),
            "splitkick://connect?url=http%3A%2F%2Fmac-2%3A3456&name=Mac%202"
        );
    }

    #[test]
    fn template_has_both_connect_links_for_the_primary_url() {
        let template = build_item_template("t", "Mac 1", &urls(), Some(TOKEN), &style());
        let secret = field(&template, "connectLink").unwrap();
        assert_eq!(secret["type"], "CONCEALED");
        assert_eq!(secret["label"], "connect link");
        assert_eq!(
            secret["value"],
            "splitkick://connect?url=http%3A%2F%2F192.168.1.20%3A3456&token=SECRET-TOKEN-123&name=Mac%201&color=3B82F6&group=Home%20Office&icon=building-2"
        );
        let plain = field(&template, "connectLinkNoToken").unwrap();
        assert_eq!(plain["type"], "STRING");
        assert_eq!(plain["label"], "connect link (no token)");
        assert_eq!(
            plain["value"],
            "splitkick://connect?url=http%3A%2F%2F192.168.1.20%3A3456&name=Mac%201&color=3B82F6&group=Home%20Office&icon=building-2"
        );
        // The token is only in the concealed fields.
        for field in template["fields"].as_array().unwrap() {
            if field["value"].as_str().unwrap().contains(TOKEN) {
                assert_eq!(field["type"], "CONCEALED", "{field}");
            }
        }
        let notes = field(&template, "notesPlain").unwrap()["value"]
            .as_str()
            .unwrap();
        assert!(notes.contains("Add server in the Servers tab"), "{notes}");
        assert!(!notes.contains("Remote connections"), "{notes}");
    }

    #[test]
    fn template_without_token_has_only_the_plain_connect_link() {
        let template = build_item_template("t", "Mac 1", &urls(), None, &InstanceStyle::default());
        assert!(field(&template, "connectLink").is_none());
        assert_eq!(
            field(&template, "connectLinkNoToken").unwrap()["value"],
            "splitkick://connect?url=http%3A%2F%2F192.168.1.20%3A3456&name=Mac%201"
        );
    }

    #[test]
    fn item_with_connect_links_gives_group_color_and_icon() {
        let template =
            build_item_template("Splitkick – Mac 1", "Mac 1", &urls(), Some(TOKEN), &style());
        let connection = parse_connection_item(&template.to_string()).unwrap();
        assert_eq!(connection.token.as_deref(), Some(TOKEN));
        assert_eq!(
            connection.instance,
            Some(InstanceStyle {
                color: Some("#3B82F6".into()),
                group: Some("Home Office".into()),
                icon: Some("building-2".into()),
            })
        );
        let json = serde_json::to_value(&connection).unwrap();
        assert_eq!(json["instance"]["color"], "#3B82F6");
        // Only the concealed link (e.g. the text field was deleted) works too.
        let only_secret = format!(
            r#"[{{"id":"connectLink","type":"CONCEALED","value":"splitkick://connect?url=http%3A%2F%2Fh%3A1&token={TOKEN}&group=Lab"}}]"#
        );
        let connection = parse_connection_item(&item_json(TWO_URLS, &only_secret)).unwrap();
        assert_eq!(connection.instance.unwrap().group.as_deref(), Some("Lab"));
    }

    #[test]
    fn older_item_or_link_without_style_has_no_instance() {
        let connection = parse_connection_item(&item_json(TWO_URLS, &token_fields())).unwrap();
        assert_eq!(connection.instance, None);
        let template = build_item_template(
            "t",
            "Mac 1",
            &urls(),
            Some(TOKEN),
            &InstanceStyle::default(),
        );
        assert_eq!(
            parse_connection_item(&template.to_string())
                .unwrap()
                .instance,
            None
        );
    }

    fn urls() -> Vec<ItemUrl> {
        vec![
            ItemUrl {
                label: "Web Access".into(),
                href: "http://192.168.1.20:3456".into(),
            },
            ItemUrl {
                label: "Tailscale".into(),
                href: "https://box.tail1234.ts.net".into(),
            },
        ]
    }

    #[test]
    fn template_holds_token_as_concealed_password_and_urls() {
        let template =
            build_item_template("Splitkick – Mac 1", "Mac 1", &urls(), Some(TOKEN), &style());
        assert_eq!(template["title"], "Splitkick – Mac 1");
        assert_eq!(template["category"], "LOGIN");
        assert_eq!(template["urls"][0]["href"], "http://192.168.1.20:3456");
        assert_eq!(template["urls"][0]["primary"], true);
        assert_eq!(template["urls"][1]["href"], "https://box.tail1234.ts.net");
        assert_eq!(template["urls"][1]["primary"], false);
        let password = &template["fields"][0];
        assert_eq!(password["id"], "password");
        assert_eq!(password["type"], "CONCEALED");
        assert_eq!(password["value"], TOKEN);
    }

    /// The order the Web Access pane sends since the Tailscale fix (#190).
    fn tailscale_first_urls() -> Vec<ItemUrl> {
        [
            ("Tailscale MagicDNS", "http://box.tail1234.ts.net:3456"),
            ("Tailscale IP", "http://100.64.0.1:3456"),
            ("Web Access", "http://192.168.1.20:3456"),
        ]
        .map(|(label, href)| ItemUrl {
            label: label.into(),
            href: href.into(),
        })
        .to_vec()
    }

    #[test]
    fn the_first_url_is_primary_and_in_the_connect_links() {
        let template = build_item_template(
            "t",
            "Mac 1",
            &tailscale_first_urls(),
            Some(TOKEN),
            &InstanceStyle::default(),
        );
        let primary: Vec<_> = template["urls"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|url| url["primary"] == true)
            .map(|url| url["href"].as_str().unwrap())
            .collect();
        assert_eq!(primary, ["http://box.tail1234.ts.net:3456"]);
        assert_eq!(template["urls"].as_array().unwrap().len(), 3);
        let tailnet = "url=http%3A%2F%2Fbox.tail1234.ts.net%3A3456&";
        for id in ["connectLink", "connectLinkNoToken"] {
            let link = field(&template, id).unwrap()["value"].as_str().unwrap();
            assert!(link.contains(tailnet), "{id}: {link}");
        }
    }

    #[test]
    fn items_saved_with_the_ip_first_still_match() {
        // Saved before the fix: the LAN URL primary, the serve URL second.
        let items = [
            summary(
                "old1",
                "Splitkick – Mac 1",
                "A",
                "1",
                &["http://192.168.1.20:3456", "https://box.tail1234.ts.net"],
            ),
            summary(
                "other",
                "Splitkick – Mac 2",
                "A",
                "1",
                &["http://10.0.0.9:3456"],
            ),
        ];
        let found = matching_items(&items, &tailscale_first_urls(), "Splitkick – Renamed");
        assert_eq!(
            found.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
            ["old1"]
        );
    }

    #[test]
    fn template_without_token_has_no_password_field() {
        let template = build_item_template("t", "Mac 1", &urls(), None, &style());
        let fields = template["fields"].as_array().unwrap();
        assert!(fields.iter().all(|field| field["id"] != "password"));
    }

    #[test]
    fn title_uses_product_and_instance_name() {
        assert_eq!(item_title("Mac 1"), "Splitkick – Mac 1");
    }

    #[test]
    fn argv_never_holds_the_token() {
        for args in [
            list_args(None),
            list_args(Some("acc1")),
            account_list_args(),
            vault_list_args(Some("acc1")),
            create_args(None, None),
            create_args(Some("acc1"), Some("v1")),
            edit_args("abc123", Some("acc1"), Some("v1")),
        ] {
            assert!(args.iter().all(|arg| !arg.contains(TOKEN)), "{args:?}");
        }
        assert_eq!(
            create_args(None, None).last().map(String::as_str),
            Some("-")
        );
        assert_eq!(
            create_args(Some("acc1"), Some("v1")),
            [
                "item",
                "create",
                "--account",
                "acc1",
                "--tags",
                "splitkick",
                "--format",
                "json",
                "--vault",
                "v1",
                "-"
            ]
        );
        assert_eq!(
            edit_args("abc123", Some("acc1"), Some("v1")),
            [
                "item",
                "edit",
                "--account",
                "acc1",
                "abc123",
                "--tags",
                "splitkick",
                "--format",
                "json",
                "--vault",
                "v1"
            ]
        );
    }

    fn summary(
        id: &str,
        title: &str,
        account: &str,
        vault: &str,
        urls: &[&str],
    ) -> OnePasswordConnectionItem {
        OnePasswordConnectionItem {
            id: id.into(),
            title: title.into(),
            vault: Some(format!("Vault {vault}")),
            vault_id: Some(format!("v{vault}")),
            account: Some(format!("acc{account}")),
            account_name: Some(format!("account-{account}.1password.com")),
            urls: urls.iter().map(|url| url.to_string()).collect(),
        }
    }

    #[test]
    fn server_urls_are_normalized() {
        assert_eq!(
            normalize_server_url(" HTTP://Box.tail1234.ts.net:80/ ").as_deref(),
            Some("http://box.tail1234.ts.net")
        );
        assert_eq!(
            normalize_server_url("https://box.tail1234.ts.net/app/?token=x#y").as_deref(),
            Some("https://box.tail1234.ts.net/app")
        );
        assert_eq!(
            normalize_server_url("http://192.168.1.20:3456").as_deref(),
            Some("http://192.168.1.20:3456")
        );
        assert_eq!(normalize_server_url("splitkick://connect?url=x"), None);
        assert_eq!(normalize_server_url("not a url"), None);
    }

    #[test]
    fn matches_by_url_then_by_title() {
        let items = [
            summary(
                "a1",
                "Splitkick – Old name",
                "A",
                "1",
                &["https://box.tail1234.ts.net/"],
            ),
            summary(
                "b2",
                "Splitkick – Mac 1",
                "B",
                "2",
                &["http://10.0.0.9:3456"],
            ),
            summary("c3", "Splitkick – Mac 1", "B", "3", &[]),
        ];
        // A URL match wins over the title, also after a rename.
        let found = matching_items(&items, &urls(), "Splitkick – Mac 1");
        assert_eq!(
            found.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
            ["a1"]
        );
        // No URL matches: the title is the fallback.
        let other = [ItemUrl {
            label: "x".into(),
            href: "http://10.9.9.9:1".into(),
        }];
        let found = matching_items(&items, &other, "Splitkick – Mac 1");
        assert_eq!(
            found.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
            ["b2", "c3"]
        );
        assert!(matching_items(&items, &other, "Splitkick – Nope").is_empty());
    }

    #[test]
    fn best_match_prefers_the_last_location() {
        let items = [
            summary("a1", "t", "A", "1", &[]),
            summary("b2", "t", "B", "2", &[]),
        ];
        let matches: Vec<_> = items.iter().collect();
        assert_eq!(best_match(&matches, None).unwrap().id, "a1");
        let last = SaveLocation {
            account: Some("accB".into()),
            vault: Some("v2".into()),
        };
        assert_eq!(best_match(&matches, Some(&last)).unwrap().id, "b2");
        let gone = SaveLocation {
            account: Some("accC".into()),
            vault: None,
        };
        assert_eq!(best_match(&matches, Some(&gone)).unwrap().id, "a1");
        assert!(best_match(&[], Some(&last)).is_none());
    }

    #[test]
    fn account_list_is_parsed() {
        let accounts = parse_account_list(
            r#"[
                {"url":"account-a.1password.com","email":"a@example.com","user_uuid":"UA","account_uuid":"AA"},
                {"url":"account-b.1password.com","user_uuid":"UB"},
                {"email":"c@example.com","account_uuid":"--bad"},
                {"url":"account-a.1password.com","account_uuid":"AA"}
            ]"#,
        );
        assert_eq!(
            accounts,
            vec![
                Account {
                    id: "AA".into(),
                    name: "account-a.1password.com".into()
                },
                Account {
                    id: "UB".into(),
                    name: "account-b.1password.com".into()
                },
            ]
        );
        assert!(parse_account_list("not json").is_empty());
        assert!(is_valid_account_ref("my.1password.com"));
        assert!(!is_valid_account_ref("--help"));
        assert!(!is_valid_account_ref("a b"));
    }

    #[test]
    fn errors_get_a_hint() {
        let locked = friendly_op_error(
            "[ERROR] 2026/11/23 10:00:00 error initializing client: connecting to desktop app: 1Password app is locked\n",
        );
        assert!(locked.starts_with("error initializing client"), "{locked}");
        assert!(locked.contains("Unlock the 1Password app"), "{locked}");
        let dismissed = friendly_op_error(
            "[ERROR] 2026/11/23 10:00:00 authorization prompt dismissed, please try again",
        );
        assert!(
            dismissed.starts_with("Cancelled in 1Password"),
            "{dismissed}"
        );
        assert_eq!(friendly_op_error(""), "1Password CLI failed");
    }

    #[test]
    fn finds_op_on_path_then_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let op = dir.path().join(op_file_name());
        std::fs::write(&op, "").unwrap();
        let path = std::env::join_paths([dir.path()]).unwrap();
        assert_eq!(find_op_in(Some(&path), &[]), Some(op.clone()));
        let empty = tempfile::tempdir().unwrap();
        let path = std::env::join_paths([empty.path()]).unwrap();
        assert_eq!(find_op_in(Some(&path), &[]), None);
        let fallback = op.to_string_lossy().into_owned();
        assert_eq!(
            find_op_in(Some(&path), &[fallback.as_str()]),
            Some(op.clone())
        );
    }

    /// `op` 2.39 rejects an edit template without `updated_at` (#190).
    const EDIT_NEEDS_UPDATED_AT: &str = r#"if [ "$2" = edit ]; then case "$in" in *'"updated_at":"20'*) ;; *) echo '[ERROR] 2026/12/16 10:00:00 unable to process line 1: Validation: (validateVaultItem failed to Validate), Could not validate the item: "[ItemValidator] has found 1 errors, 0 warnings: \nErrors:{1. Item updatedAt must be > 1970-01-01}"' >&2; exit 1 ;; esac; fi"#;

    /// A fake `op` records its argv and stdin; the token must reach stdin only.
    #[cfg(unix)]
    fn fake_op(dir: &Path, list_output: &str) -> PathBuf {
        fake_op_with_vaults(dir, list_output, PRIVATE_AND_SHARED, false)
    }

    const PRIVATE_AND_SHARED: &str =
        r#"[{"id":"vp1","name":"Private"},{"id":"vs2","name":"Shared A"}]"#;

    /// `vaults_output` answers `op vault list`; with `create_fails` the
    /// create exits 1 like `op` without a usable vault.
    #[cfg(unix)]
    fn fake_op_with_vaults(
        dir: &Path,
        list_output: &str,
        vaults_output: &str,
        create_fails: bool,
    ) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let op = dir.join("op");
        let log = dir.join("calls.log");
        let fail = if create_fails {
            "echo '[ERROR] 2026/12/11 10:00:00 vault not found' >&2; exit 1"
        } else {
            "echo '{\"id\":\"new1\"}'"
        };
        let script = format!(
            "#!/bin/sh\necho \"ARGS $*\" >> '{log}'\nif [ \"$1\" = vault ]; then echo '{vaults_output}'; exit 0; fi\nif [ \"$2\" = list ]; then echo '{list_output}'; exit 0; fi\nin=$(cat)\necho \"STDIN $in\" >> '{log}'\n{EDIT_NEEDS_UPDATED_AT}\n{fail}\n",
            log = log.display()
        );
        std::fs::write(&op, script).unwrap();
        std::fs::set_permissions(&op, std::fs::Permissions::from_mode(0o755)).unwrap();
        op
    }

    #[cfg(unix)]
    #[test]
    fn creates_item_with_token_on_stdin_only() {
        let dir = tempfile::tempdir().unwrap();
        let op = fake_op(dir.path(), "[]");
        let title = "Splitkick – Mac 1";
        let template = build_item_template(title, "Mac 1", &urls(), Some(TOKEN), &style());
        let result = save_item(&op, title, &urls(), &template, None).unwrap();
        assert!(!result.updated);
        let log = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
        let args: Vec<&str> = log.lines().filter(|l| l.starts_with("ARGS")).collect();
        assert_eq!(
            args,
            [
                "ARGS account list --format json",
                "ARGS item list --tags splitkick --format json",
                "ARGS vault list --format json",
                "ARGS item create --tags splitkick --format json -"
            ]
        );
        assert!(args.iter().all(|line| !line.contains(TOKEN)));
        let stdin = log.lines().find(|l| l.starts_with("STDIN")).unwrap();
        assert!(stdin.contains(TOKEN), "{stdin}");
    }

    #[cfg(unix)]
    #[test]
    fn creates_item_in_the_only_vault() {
        let dir = tempfile::tempdir().unwrap();
        let op = fake_op_with_vaults(
            dir.path(),
            "[]",
            r#"[{"id":"vs2","name":"Shared A"}]"#,
            false,
        );
        let title = "Splitkick – Mac 1";
        let template = build_item_template(title, "Mac 1", &urls(), Some(TOKEN), &style());
        assert!(
            !save_item(&op, title, &urls(), &template, None)
                .unwrap()
                .updated
        );
        let log = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
        assert!(
            log.contains("ARGS item create --tags splitkick --format json --vault vs2 -\n"),
            "{log}"
        );
        let stdin = log.lines().find(|l| l.starts_with("STDIN")).unwrap();
        assert!(stdin.contains(TOKEN), "{stdin}");
        assert!(
            log.lines()
                .filter(|l| l.starts_with("ARGS"))
                .all(|l| !l.contains(TOKEN)),
            "{log}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn several_vaults_without_default_name_the_vaults() {
        let dir = tempfile::tempdir().unwrap();
        let op = fake_op_with_vaults(
            dir.path(),
            "[]",
            r#"[{"id":"vs2","name":"Shared A"},{"id":"vs3","name":"Shared B"}]"#,
            true,
        );
        let template = build_item_template("t", "Mac 1", &urls(), Some(TOKEN), &style());
        let error = save_item(&op, "t", &urls(), &template, None).unwrap_err();
        assert!(error.starts_with("vault not found"), "{error}");
        assert!(error.contains("no default vault"), "{error}");
        assert!(error.contains("Shared A, Shared B"), "{error}");
        assert!(!error.contains(TOKEN), "{error}");
        let log = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
        assert!(
            log.contains("ARGS item create --tags splitkick --format json -\n"),
            "{log}"
        );
        assert!(!log.contains("--vault"), "{log}");
    }

    #[test]
    fn vault_list_is_parsed_and_one_vault_is_picked() {
        let vaults = parse_vault_list(
            r#"[{"id":"vs2","name":"Shared A","content_version":4},{"id":"--x","name":"Bad"},{"name":"No id"}]"#,
        );
        assert_eq!(
            vaults,
            vec![Vault {
                id: "vs2".into(),
                name: "Shared A".into()
            }]
        );
        assert_eq!(create_vault(&vaults), Some("vs2"));
        assert_eq!(create_vault(&parse_vault_list(PRIVATE_AND_SHARED)), None);
        assert_eq!(create_vault(&parse_vault_list("not json")), None);
        assert_eq!(
            create_error_with_vaults("boom".into(), &vaults),
            "boom",
            "one vault: the error stays as it is"
        );
    }

    #[cfg(unix)]
    #[test]
    fn updates_existing_splitkick_item_with_same_title() {
        let dir = tempfile::tempdir().unwrap();
        let op = fake_op(dir.path(), r#"[{"id":"old9","title":"Splitkick – Mac 1"}]"#);
        let title = "Splitkick – Mac 1";
        let template = build_item_template(title, "Mac 1", &urls(), Some(TOKEN), &style());
        let result = save_item(&op, title, &urls(), &template, None).unwrap();
        assert!(result.updated);
        let log = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
        assert!(
            log.contains("ARGS item edit old9 --tags splitkick --format json\n"),
            "{log}"
        );
        assert!(!log.contains("item create"));
        // An update writes the connect links too.
        let stdin = log.lines().find(|l| l.starts_with("STDIN")).unwrap();
        assert!(stdin.contains("connectLinkNoToken"), "{stdin}");
        assert!(stdin.contains("\"connectLink\""), "{stdin}");
    }

    #[cfg(unix)]
    #[test]
    fn op_failure_becomes_friendly_error() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let op = dir.path().join("op");
        std::fs::write(
            &op,
            "#!/bin/sh\necho '[ERROR] 2026/11/23 10:00:00 You are not currently signed in.' >&2\nexit 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&op, std::fs::Permissions::from_mode(0o755)).unwrap();
        let template = build_item_template("t", "Mac 1", &urls(), Some(TOKEN), &style());
        let error = save_item(&op, "t", &urls(), &template, None).unwrap_err();
        assert!(
            error.starts_with("You are not currently signed in."),
            "{error}"
        );
        assert!(error.contains("op signin"), "{error}");
    }

    // ── From 1Password ──────────────────────────────────────────────────

    const LIST_JSON: &str = r#"[
        {"id":"zz2","title":"Splitkick – Mac 2","vault":{"id":"v1","name":"Private"},"tags":["splitkick"]},
        {"id":"aa1","title":"Splitkick – Mac 1","vault":{"id":"v1","name":"Private"},"tags":["splitkick"],"urls":[{"href":"http://192.168.1.20:3456"},{"primary":true,"href":"https://box.tail1234.ts.net"}]},
        {"id":"--reveal","title":"Bad id"},
        {"title":"No id"}
    ]"#;

    fn item_json(urls: &str, fields: &str) -> String {
        format!(
            r#"{{"id":"aa1","title":"Splitkick – Mac 1","category":"LOGIN","urls":{urls},"fields":{fields}}}"#
        )
    }

    const TWO_URLS: &str = r#"[
        {"label":"Web Access","href":"http://192.168.1.20:3456"},
        {"label":"Tailscale","primary":true,"href":"https://box.tail1234.ts.net"}
    ]"#;

    fn token_fields() -> String {
        format!(
            r#"[{{"id":"password","type":"CONCEALED","purpose":"PASSWORD","label":"access token","value":"{TOKEN}"}},{{"id":"notesPlain","type":"STRING","purpose":"NOTES","value":"x"}}]"#
        )
    }

    #[test]
    fn list_reads_titles_sorted_and_skips_bad_ids() {
        let items = parse_item_list(LIST_JSON).unwrap();
        assert_eq!(
            items,
            vec![
                OnePasswordConnectionItem {
                    id: "aa1".into(),
                    title: "Splitkick – Mac 1".into(),
                    vault: Some("Private".into()),
                    vault_id: Some("v1".into()),
                    account: None,
                    account_name: None,
                    urls: vec![
                        "https://box.tail1234.ts.net".into(),
                        "http://192.168.1.20:3456".into()
                    ],
                },
                OnePasswordConnectionItem {
                    id: "zz2".into(),
                    title: "Splitkick – Mac 2".into(),
                    vault: Some("Private".into()),
                    vault_id: Some("v1".into()),
                    account: None,
                    account_name: None,
                    urls: vec![],
                },
            ]
        );
        assert_eq!(parse_item_list("[]").unwrap(), vec![]);
        assert!(parse_item_list("not json").is_err());
    }

    #[test]
    fn list_args_never_reveal_secrets() {
        let args = list_args(None);
        assert!(!args.iter().any(|arg| arg == "--reveal"), "{args:?}");
        assert_eq!(
            args,
            ["item", "list", "--tags", "splitkick", "--format", "json"]
        );
        assert_eq!(
            list_args(Some("AA")),
            [
                "item",
                "list",
                "--account",
                "AA",
                "--tags",
                "splitkick",
                "--format",
                "json"
            ]
        );
        assert!(get_args("aa1", None).iter().any(|arg| arg == "--reveal"));
    }

    #[test]
    fn item_gives_name_urls_primary_first_and_token() {
        let connection = parse_connection_item(&item_json(TWO_URLS, &token_fields())).unwrap();
        assert_eq!(connection.name, "Mac 1");
        assert_eq!(
            connection
                .urls
                .iter()
                .map(|u| u.href.as_str())
                .collect::<Vec<_>>(),
            ["https://box.tail1234.ts.net", "http://192.168.1.20:3456"]
        );
        assert_eq!(connection.urls[0].label, "Tailscale");
        assert_eq!(connection.token.as_deref(), Some(TOKEN));
    }

    #[test]
    fn item_debug_output_hides_the_token() {
        let connection = parse_connection_item(&item_json(TWO_URLS, &token_fields())).unwrap();
        let debug = format!("{connection:?}");
        assert!(!debug.contains(TOKEN), "{debug}");
        assert!(debug.contains("<redacted>"), "{debug}");
    }

    #[test]
    fn item_token_found_by_purpose_too() {
        let fields =
            format!(r#"[{{"id":"x9","type":"CONCEALED","purpose":"PASSWORD","value":"{TOKEN}"}}]"#);
        let connection = parse_connection_item(&item_json(TWO_URLS, &fields)).unwrap();
        assert_eq!(connection.token.as_deref(), Some(TOKEN));
    }

    #[test]
    fn item_without_token_has_none() {
        let notes = r#"[{"id":"notesPlain","type":"STRING","purpose":"NOTES","value":"x"}]"#;
        assert_eq!(
            parse_connection_item(&item_json(TWO_URLS, notes))
                .unwrap()
                .token,
            None
        );
        // Without --reveal, `op` writes a placeholder instead of the value.
        let hidden = r#"[{"id":"password","type":"CONCEALED","purpose":"PASSWORD","value":"[use 'op item get aa1 --reveal' to reveal]"}]"#;
        assert_eq!(
            parse_connection_item(&item_json(TWO_URLS, hidden))
                .unwrap()
                .token,
            None
        );
        // An item with no fields key at all.
        let bare = r#"{"id":"aa1","title":"Splitkick – Mac 1","urls":[{"href":"http://h:1"}]}"#;
        let connection = parse_connection_item(bare).unwrap();
        assert_eq!(connection.token, None);
        assert_eq!(connection.urls[0].label, "URL");
    }

    #[test]
    fn item_without_url_is_an_error_without_the_token() {
        let error = parse_connection_item(&item_json("[]", &token_fields())).unwrap_err();
        assert!(error.contains("has no URL"), "{error}");
        assert!(!error.contains(TOKEN), "{error}");
        let error =
            parse_connection_item(&item_json(r#"[{"href":"  "}]"#, &token_fields())).unwrap_err();
        assert!(error.contains("has no URL"), "{error}");
        let error = parse_connection_item("not json").unwrap_err();
        assert!(!error.contains("not json"), "{error}");
    }

    #[test]
    fn instance_name_comes_from_the_title() {
        assert_eq!(instance_name_from_title("Splitkick – Mac 1"), "Mac 1");
        assert_eq!(instance_name_from_title("My server"), "My server");
    }

    #[test]
    fn item_ids_are_checked() {
        assert!(is_valid_item_id("abc123XYZ"));
        assert!(!is_valid_item_id(""));
        assert!(!is_valid_item_id("--reveal"));
        assert!(!is_valid_item_id("a b"));
    }

    #[test]
    fn several_accounts_get_a_hint() {
        let error = friendly_op_error(
            "[ERROR] 2026/11/23 10:00:00 multiple accounts found. Use the --account flag or set the OP_ACCOUNT environment variable to specify the account to use",
        );
        assert!(error.contains("Several 1Password accounts"), "{error}");
    }

    /// A fake `op` that answers `item list` and `item get` like the real one
    /// and logs its argv.
    #[cfg(unix)]
    fn fake_reader_op(dir: &Path, list_output: &str, item_output: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let op = dir.join("op");
        std::fs::write(dir.join("list.json"), list_output).unwrap();
        std::fs::write(dir.join("item.json"), item_output).unwrap();
        let script = format!(
            "#!/bin/sh\necho \"ARGS $*\" >> '{d}/calls.log'\nif [ \"$2\" = list ]; then cat '{d}/list.json'; else cat '{d}/item.json'; fi\n",
            d = dir.display()
        );
        std::fs::write(&op, script).unwrap();
        std::fs::set_permissions(&op, std::fs::Permissions::from_mode(0o755)).unwrap();
        op
    }

    #[cfg(unix)]
    #[test]
    fn lists_then_reads_the_picked_item_with_mocked_op() {
        let dir = tempfile::tempdir().unwrap();
        let op = fake_reader_op(dir.path(), LIST_JSON, &item_json(TWO_URLS, &token_fields()));
        let items = list_connection_items(&op).unwrap().items;
        assert_eq!(items.len(), 2);
        let connection = read_connection_item(&op, &items[0].id, None).unwrap();
        assert_eq!(connection.token.as_deref(), Some(TOKEN));
        let log = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
        assert_eq!(
            log.lines().collect::<Vec<_>>(),
            [
                "ARGS account list --format json",
                "ARGS item list --tags splitkick --format json",
                "ARGS item get aa1 --reveal --format json"
            ]
        );
        assert!(read_connection_item(&op, "--help", None).is_err());
        assert!(read_connection_item(&op, "aa1", Some("--help")).is_err());
    }

    // ── Several accounts (#190) ─────────────────────────────────────────

    const ACCOUNTS: &str = r#"[
        {"url":"account-a.1password.com","email":"a@example.com","user_uuid":"UA","account_uuid":"AA"},
        {"url":"account-b.1password.com","email":"b@example.com","user_uuid":"UB","account_uuid":"AB"}
    ]"#;

    /// A fake `op` with accounts: `items-<account>.json` answers `item list
    /// --account <account>`, a `locked-<account>` file makes it fail like a
    /// locked account, `vaults-<account>.json` answers `vault list`. Create
    /// and edit log their stdin.
    #[cfg(unix)]
    fn fake_accounts_op(dir: &Path, files: &[(&str, &str)]) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        for (name, content) in files {
            std::fs::write(dir.join(name), content).unwrap();
        }
        let op = dir.join("op");
        let script = format!(
            r#"#!/bin/sh
D='{d}'
echo "ARGS $*" >> "$D/calls.log"
acct=""
if [ "$3" = --account ]; then acct="$4"; fi
case "$1 $2" in
  "account list") cat "$D/accounts.json" ;;
  "item list")
    if [ -f "$D/locked-$acct" ]; then echo '[ERROR] 2026/12/15 10:00:00 error initializing client: 1Password app is locked' >&2; exit 1; fi
    cat "$D/items-$acct.json" ;;
  "vault list") cat "$D/vaults-$acct.json" ;;
  "item get") cat "$D/item.json" ;;
  *) in=$(cat); echo "STDIN $in" >> "$D/calls.log"
    {EDIT_NEEDS_UPDATED_AT}
    echo '{{"id":"new1","vault":{{"id":"vX","name":"Vault X"}}}}' ;;
esac
"#,
            d = dir.display()
        );
        std::fs::write(&op, script).unwrap();
        std::fs::set_permissions(&op, std::fs::Permissions::from_mode(0o755)).unwrap();
        op
    }

    fn calls(dir: &Path) -> Vec<String> {
        std::fs::read_to_string(dir.join("calls.log"))
            .unwrap()
            .lines()
            .filter(|line| line.starts_with("ARGS"))
            .map(str::to_string)
            .collect()
    }

    fn list_item(id: &str, title: &str, vault: &str, href: &str) -> String {
        format!(
            r#"{{"id":"{id}","title":"{title}","vault":{{"id":"v{vault}","name":"Vault {vault}"}},"urls":[{{"primary":true,"href":"{href}"}}]}}"#
        )
    }

    #[cfg(unix)]
    #[test]
    fn lists_items_of_every_account_and_vault() {
        let dir = tempfile::tempdir().unwrap();
        let a = format!(
            "[{},{}]",
            list_item("a1", "Splitkick – Mac 1", "1", "http://192.168.1.20:3456"),
            list_item("a2", "Splitkick – Mac 3", "2", "http://10.0.0.3:3456")
        );
        let b = format!(
            "[{}]",
            list_item(
                "b1",
                "Splitkick – Mac 2",
                "3",
                "https://box.tail1234.ts.net"
            )
        );
        let op = fake_accounts_op(
            dir.path(),
            &[
                ("accounts.json", ACCOUNTS),
                ("items-AA.json", &a),
                ("items-AB.json", &b),
            ],
        );
        let list = list_connection_items(&op).unwrap();
        assert!(list.notes.is_empty());
        let rows: Vec<(&str, &str, &str)> = list
            .items
            .iter()
            .map(|item| {
                (
                    item.id.as_str(),
                    item.account_name.as_deref().unwrap(),
                    item.vault.as_deref().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            rows,
            [
                ("a1", "account-a.1password.com", "Vault 1"),
                ("b1", "account-b.1password.com", "Vault 3"),
                ("a2", "account-a.1password.com", "Vault 2"),
            ]
        );
        assert_eq!(list.items[1].account.as_deref(), Some("AB"));
        assert_eq!(list.items[1].urls, ["https://box.tail1234.ts.net"]);
        assert_eq!(
            calls(dir.path()),
            [
                "ARGS account list --format json",
                "ARGS item list --account AA --tags splitkick --format json",
                "ARGS item list --account AB --tags splitkick --format json",
            ]
        );
        // The picked item is read in its own account.
        std::fs::write(
            dir.path().join("item.json"),
            item_json(TWO_URLS, &token_fields()),
        )
        .unwrap();
        read_connection_item(&op, "b1", Some("AB")).unwrap();
        assert_eq!(
            calls(dir.path()).last().unwrap(),
            "ARGS item get --account AB b1 --reveal --format json"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_locked_account_becomes_a_note() {
        let dir = tempfile::tempdir().unwrap();
        let a = format!(
            "[{}]",
            list_item("a1", "Splitkick – Mac 1", "1", "http://192.168.1.20:3456")
        );
        let op = fake_accounts_op(
            dir.path(),
            &[
                ("accounts.json", ACCOUNTS),
                ("items-AA.json", &a),
                ("locked-AB", ""),
            ],
        );
        let list = list_connection_items(&op).unwrap();
        assert_eq!(list.items.len(), 1);
        assert_eq!(
            list.notes,
            ["Could not read the 1Password account account-b.1password.com: error initializing client: 1Password app is locked."]
        );
        // Every account locked: the list fails, with the unlock hint.
        std::fs::write(dir.path().join("locked-AA"), "").unwrap();
        let error = list_connection_items(&op).unwrap_err();
        assert!(error.contains("Unlock the 1Password app"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn save_updates_the_matching_item_in_its_account_and_vault() {
        let dir = tempfile::tempdir().unwrap();
        // Same server under an old name in account B, vault 2.
        let b = format!(
            "[{}]",
            list_item(
                "b1",
                "Splitkick – Old name",
                "2",
                "https://box.tail1234.ts.net/"
            )
        );
        let op = fake_accounts_op(
            dir.path(),
            &[
                ("accounts.json", ACCOUNTS),
                ("items-AA.json", "[]"),
                ("items-AB.json", &b),
            ],
        );
        let title = "Splitkick – Mac 1";
        let template = build_item_template(title, "Mac 1", &urls(), Some(TOKEN), &style());
        let result = save_item(&op, title, &urls(), &template, None).unwrap();
        assert!(result.updated);
        assert_eq!(result.account.as_deref(), Some("account-b.1password.com"));
        assert_eq!(result.vault.as_deref(), Some("Vault 2"));
        assert_eq!(result.other_matches, 0);
        assert_eq!(
            result.location,
            SaveLocation {
                account: Some("AB".into()),
                vault: Some("v2".into())
            }
        );
        let args = calls(dir.path());
        assert_eq!(
            args.last().unwrap(),
            "ARGS item edit --account AB b1 --tags splitkick --format json --vault v2"
        );
        assert!(args
            .iter()
            .all(|line| !line.contains("item create") && !line.contains(TOKEN)));
        let log = std::fs::read_to_string(dir.path().join("calls.log")).unwrap();
        let stdin = log.lines().find(|l| l.starts_with("STDIN")).unwrap();
        assert!(stdin.contains(TOKEN) && stdin.contains(title), "{stdin}");
        let json = serde_json::to_value(&result).unwrap();
        assert_eq!(json["otherMatches"], 0);
        assert!(json.get("location").is_none(), "{json}");
    }

    #[cfg(unix)]
    #[test]
    fn several_matches_update_the_one_saved_last() {
        let dir = tempfile::tempdir().unwrap();
        let a = format!(
            "[{}]",
            list_item("a1", "Splitkick – Mac 1", "1", "http://192.168.1.20:3456")
        );
        let b = format!(
            "[{}]",
            list_item(
                "b1",
                "Splitkick – Mac 1",
                "2",
                "https://box.tail1234.ts.net"
            )
        );
        let op = fake_accounts_op(
            dir.path(),
            &[
                ("accounts.json", ACCOUNTS),
                ("items-AA.json", &a),
                ("items-AB.json", &b),
            ],
        );
        let title = "Splitkick – Mac 1";
        let template = build_item_template(title, "Mac 1", &urls(), Some(TOKEN), &style());
        let last = SaveLocation {
            account: Some("AB".into()),
            vault: Some("v2".into()),
        };
        let result = save_item(&op, title, &urls(), &template, Some(&last)).unwrap();
        assert!(result.updated);
        assert_eq!(result.other_matches, 1);
        assert_eq!(result.account.as_deref(), Some("account-b.1password.com"));
        assert!(calls(dir.path())
            .last()
            .unwrap()
            .starts_with("ARGS item edit --account AB b1 "));
        // Without a last location, the first match.
        let result = save_item(&op, title, &urls(), &template, None).unwrap();
        assert_eq!(result.account.as_deref(), Some("account-a.1password.com"));
        assert!(calls(dir.path())
            .last()
            .unwrap()
            .starts_with("ARGS item edit --account AA a1 "));
    }

    #[cfg(unix)]
    #[test]
    fn no_match_creates_in_the_last_account() {
        let dir = tempfile::tempdir().unwrap();
        let other = format!(
            "[{}]",
            list_item("a9", "Splitkick – Other", "1", "http://10.9.9.9:1")
        );
        let op = fake_accounts_op(
            dir.path(),
            &[
                ("accounts.json", ACCOUNTS),
                ("items-AA.json", &other),
                ("items-AB.json", "[]"),
                ("vaults-AA.json", PRIVATE_AND_SHARED),
                ("vaults-AB.json", r#"[{"id":"vX","name":"Vault X"}]"#),
            ],
        );
        let title = "Splitkick – Mac 1";
        let template = build_item_template(title, "Mac 1", &urls(), Some(TOKEN), &style());
        let last = SaveLocation {
            account: Some("AB".into()),
            vault: None,
        };
        let result = save_item(&op, title, &urls(), &template, Some(&last)).unwrap();
        assert!(!result.updated);
        assert_eq!(result.account.as_deref(), Some("account-b.1password.com"));
        assert_eq!(result.vault.as_deref(), Some("Vault X"));
        assert_eq!(result.location.vault.as_deref(), Some("vX"));
        let args = calls(dir.path());
        assert_eq!(
            &args[args.len() - 2..],
            [
                "ARGS vault list --account AB --format json",
                "ARGS item create --account AB --tags splitkick --format json --vault vX -",
            ]
        );
        // No last location: the first account, its default vault (#172).
        let result = save_item(&op, title, &urls(), &template, None).unwrap();
        assert_eq!(result.account.as_deref(), Some("account-a.1password.com"));
        assert_eq!(
            calls(dir.path()).last().unwrap(),
            "ARGS item create --account AA --tags splitkick --format json -"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_hanging_op_times_out() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let op = dir.path().join("op");
        std::fs::write(&op, "#!/bin/sh\nsleep 5\n").unwrap();
        std::fs::set_permissions(&op, std::fs::Permissions::from_mode(0o755)).unwrap();
        let started = Instant::now();
        let error = run_op_with_timeout(&op, &list_args(None), None, Duration::from_millis(200))
            .unwrap_err();
        assert!(error.contains("did not answer in time"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
