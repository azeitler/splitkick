//! Graph permissions of sessions. The user (UI commands) always has `manage`.

use tauri::AppHandle;

use super::model::{GraphActor, GraphPermission};
use crate::RoleProfile;

/// MCP `source` for callers that are not a Splitkick session.
pub const ANON_SOURCE: &str = "anon";

pub fn permission_allows(have: GraphPermission, need: GraphPermission) -> bool {
    have >= need
}

pub fn parse_permission(s: &str) -> Result<GraphPermission, String> {
    GraphPermission::parse(s).ok_or_else(|| format!("Unknown graph permission: {s}"))
}

pub fn role_profiles(app: &AppHandle) -> Vec<RoleProfile> {
    crate::load_preferences_sync(app)
        .map(|p| p.role_profiles)
        .unwrap_or_default()
}

pub fn find_role(app: &AppHandle, role_id: &str) -> Option<RoleProfile> {
    role_profiles(app).into_iter().find(|a| a.id == role_id)
}

/// Where a session's effective graph permission comes from (#178).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionSource {
    /// The session's own `graph_permission`.
    Session,
    /// The session's role.
    Role,
    /// A read-only session up the `started_by_session_id` chain.
    Inherited,
    /// Nothing set: `write`.
    Default,
}

/// The fields of a session that decide its graph permission.
#[derive(Debug, Clone, Default)]
pub struct PermissionInputs {
    pub graph_permission: Option<String>,
    pub role_id: Option<String>,
    pub started_by_session_id: Option<String>,
}

/// The session's own level: `graph_permission`, else its role's level.
fn own_level(
    s: &PermissionInputs,
    profiles: &[RoleProfile],
) -> Option<(GraphPermission, PermissionSource)> {
    if let Some(p) = s
        .graph_permission
        .as_deref()
        .and_then(GraphPermission::parse)
    {
        return Some((p, PermissionSource::Session));
    }
    s.role_id
        .as_deref()
        .and_then(|id| profiles.iter().find(|a| a.id == id))
        .and_then(|a| GraphPermission::parse(&a.permission))
        .map(|p| (p, PermissionSource::Role))
}

/// The session's own level, else a read-only restriction of the nearest
/// ancestor that has a level (walks `started_by_session_id`), else `write`.
/// Stops at missing sessions and cycles.
fn resolve(
    session: &PermissionInputs,
    load: impl Fn(&str) -> Option<PermissionInputs>,
    profiles: &[RoleProfile],
) -> (GraphPermission, PermissionSource) {
    if let Some(own) = own_level(session, profiles) {
        return own;
    }
    let mut seen = std::collections::HashSet::new();
    let mut parent_id = session.started_by_session_id.clone();
    while let Some(id) = parent_id {
        if !seen.insert(id.clone()) {
            break;
        }
        let Some(parent) = load(&id) else { break };
        if let Some((level, _)) = own_level(&parent, profiles) {
            if level == GraphPermission::Read {
                return (GraphPermission::Read, PermissionSource::Inherited);
            }
            break;
        }
        parent_id = parent.started_by_session_id;
    }
    (GraphPermission::Write, PermissionSource::Default)
}

fn load_inputs(app: &AppHandle, session_id: &str) -> Option<PermissionInputs> {
    let m = crate::chat::storage::load_metadata(app, session_id).ok()??;
    Some(PermissionInputs {
        graph_permission: m.graph_permission,
        role_id: m.role_id,
        started_by_session_id: m.started_by_session_id,
    })
}

/// Effective graph permission of a session and where it comes from.
/// `anon` and unknown sessions get `read`.
pub fn effective_permission_with_source(
    app: &AppHandle,
    session_id: &str,
) -> (GraphPermission, PermissionSource) {
    if session_id == ANON_SOURCE || session_id.is_empty() {
        return (GraphPermission::Read, PermissionSource::Default);
    }
    let Some(session) = load_inputs(app, session_id) else {
        return (GraphPermission::Read, PermissionSource::Default);
    };
    resolve(&session, |id| load_inputs(app, id), &role_profiles(app))
}

/// Effective graph permission of a session (#178): see
/// `effective_permission_with_source`.
pub fn effective_permission(app: &AppHandle, session_id: &str) -> GraphPermission {
    effective_permission_with_source(app, session_id).0
}

/// The change-log actor for a calling session (`anon` → a session actor named "anon").
pub fn session_actor(app: &AppHandle, session_id: &str) -> GraphActor {
    let metadata = crate::chat::storage::load_metadata(app, session_id)
        .ok()
        .flatten();
    GraphActor::Session {
        session_id: session_id.to_string(),
        session_name: metadata
            .as_ref()
            .map(|m| m.name.clone())
            .unwrap_or_else(|| session_id.to_string()),
        role_id: metadata.and_then(|m| m.role_id),
    }
}

/// A session started from a saved role (#109). UI `create_session`
/// takes it; the agent fills what the caller leaves open.
#[derive(Debug, Clone, Default)]
pub struct SessionRoleStart {
    pub role_id: String,
    /// Any level for this session (#178: no cap). `None` = the role's level.
    pub permission: Option<String>,
    /// Graph refs. `None` = the agent's default serves; `Some(vec![])` = none.
    pub serves: Option<Vec<String>>,
}

/// What a new session takes from its agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleSessionDefaults {
    pub name: String,
    pub backend: Option<String>,
    pub model: Option<String>,
    pub permission: GraphPermission,
    pub serves: Vec<String>,
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

/// Resolve the agent's defaults for a new session, as the agent dialog does:
/// the caller's backend wins; the agent's model applies only with the agent's
/// own backend; the permission may be any level (#178).
pub fn role_session_defaults(
    agent: &RoleProfile,
    start: &SessionRoleStart,
    backend: Option<&str>,
) -> Result<RoleSessionDefaults, String> {
    let permission = parse_permission(start.permission.as_deref().unwrap_or(&agent.permission))?;
    let agent_backend = non_empty(agent.backend.as_deref());
    let backend = non_empty(backend);
    let model = if backend.is_none() || backend == agent_backend {
        non_empty(agent.model.as_deref())
    } else {
        None
    };
    let serves = match &start.serves {
        Some(list) => list
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect(),
        None => non_empty(agent.default_serves.as_deref())
            .into_iter()
            .collect(),
    };
    Ok(RoleSessionDefaults {
        name: agent.name.clone(),
        backend: backend.or(agent_backend),
        model,
        permission,
        serves,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(id: &str, permission: &str) -> RoleProfile {
        RoleProfile {
            id: id.into(),
            name: id.into(),
            color: String::new(),
            persona: String::new(),
            permission: permission.into(),
            backend: None,
            model: None,
            default_serves: None,
        }
    }

    fn start(role_id: &str) -> SessionRoleStart {
        SessionRoleStart {
            role_id: role_id.into(),
            ..Default::default()
        }
    }

    #[test]
    fn agent_defaults_fill_backend_model_permission_and_serves() {
        let mut a = agent("reviewer", "write");
        a.backend = Some("codex".into());
        a.model = Some("gpt-5.5".into());
        a.default_serves = Some("g1#n1".into());
        let d = role_session_defaults(&a, &start("reviewer"), None).unwrap();
        assert_eq!(
            d,
            RoleSessionDefaults {
                name: "reviewer".into(),
                backend: Some("codex".into()),
                model: Some("gpt-5.5".into()),
                permission: GraphPermission::Write,
                serves: vec!["g1#n1".into()],
            }
        );
    }

    #[test]
    fn agent_defaults_respect_caller_choices() {
        let mut a = agent("reviewer", "write");
        a.backend = Some("codex".into());
        a.model = Some("gpt-5.5".into());
        a.default_serves = Some("g1#n1".into());
        let req = SessionRoleStart {
            role_id: "reviewer".into(),
            permission: Some("read".into()),
            serves: Some(vec![]),
        };
        let d = role_session_defaults(&a, &req, Some("claude")).unwrap();
        assert_eq!(d.backend.as_deref(), Some("claude"));
        // The agent's model belongs to its own backend.
        assert_eq!(d.model, None);
        assert_eq!(d.permission, GraphPermission::Read);
        assert!(d.serves.is_empty());
        // Same backend as the agent: its model applies.
        let d = role_session_defaults(&a, &req, Some("codex")).unwrap();
        assert_eq!(d.model.as_deref(), Some("gpt-5.5"));
    }

    #[test]
    fn role_start_may_set_any_level() {
        let a = agent("reader", "read");
        let req = SessionRoleStart {
            role_id: "reader".into(),
            permission: Some("manage".into()),
            serves: None,
        };
        let d = role_session_defaults(&a, &req, None).unwrap();
        assert_eq!(d.permission, GraphPermission::Manage);
        let d = role_session_defaults(&a, &start("reader"), None).unwrap();
        assert_eq!(d.permission, GraphPermission::Read);
        assert_eq!(d.backend, None);
        assert!(d.serves.is_empty());
    }

    fn session(level: Option<&str>, role: Option<&str>, parent: Option<&str>) -> PermissionInputs {
        PermissionInputs {
            graph_permission: level.map(Into::into),
            role_id: role.map(Into::into),
            started_by_session_id: parent.map(Into::into),
        }
    }

    /// Resolve `id` in a set of sessions given as (id, inputs).
    fn resolve_in(
        sessions: &[(&str, PermissionInputs)],
        id: &str,
    ) -> (GraphPermission, PermissionSource) {
        let profiles = vec![agent("writer", "write"), agent("reader", "read")];
        let load = |id: &str| {
            sessions
                .iter()
                .find(|(sid, _)| *sid == id)
                .map(|(_, s)| s.clone())
        };
        resolve(&load(id).unwrap(), load, &profiles)
    }

    use GraphPermission::{Manage, Read, Write};
    use PermissionSource::{Default as Dflt, Inherited, Role, Session};

    #[test]
    fn default_is_write() {
        let s = [("s", session(None, None, None))];
        assert_eq!(resolve_in(&s, "s"), (Write, Dflt));
    }

    #[test]
    fn explicit_level_wins_over_role() {
        let s = [("s", session(Some("manage"), Some("reader"), None))];
        assert_eq!(resolve_in(&s, "s"), (Manage, Session));
    }

    #[test]
    fn role_level_applies_without_explicit_level() {
        let s = [
            ("w", session(None, Some("writer"), None)),
            ("r", session(None, Some("reader"), None)),
            // A deleted role falls through to the default.
            ("gone", session(None, Some("gone"), None)),
        ];
        assert_eq!(resolve_in(&s, "w"), (Write, Role));
        assert_eq!(resolve_in(&s, "r"), (Read, Role));
        assert_eq!(resolve_in(&s, "gone"), (Write, Dflt));
    }

    #[test]
    fn child_may_get_a_level_above_its_parent() {
        let s = [
            ("p", session(Some("read"), None, None)),
            ("c", session(Some("manage"), None, Some("p"))),
        ];
        assert_eq!(resolve_in(&s, "c"), (Manage, Session));
    }

    #[test]
    fn read_only_is_inherited_over_two_levels() {
        let s = [
            ("p", session(Some("read"), None, None)),
            ("c", session(None, None, Some("p"))),
            ("g", session(None, None, Some("c"))),
        ];
        assert_eq!(resolve_in(&s, "c"), (Read, Inherited));
        assert_eq!(resolve_in(&s, "g"), (Read, Inherited));
    }

    #[test]
    fn read_only_role_is_inherited() {
        let s = [
            ("p", session(None, Some("reader"), None)),
            ("c", session(None, None, Some("p"))),
        ];
        assert_eq!(resolve_in(&s, "c"), (Read, Inherited));
    }

    #[test]
    fn explicit_level_on_grandchild_beats_inherited_restriction() {
        let s = [
            ("p", session(Some("read"), None, None)),
            ("c", session(None, None, Some("p"))),
            ("g", session(Some("write"), None, Some("c"))),
        ];
        assert_eq!(resolve_in(&s, "g"), (Write, Session));
    }

    #[test]
    fn higher_parent_level_is_not_inherited() {
        let s = [
            ("p", session(Some("manage"), None, None)),
            ("c", session(None, None, Some("p"))),
        ];
        assert_eq!(resolve_in(&s, "c"), (Write, Dflt));
    }

    #[test]
    fn nearest_ancestor_with_a_level_decides() {
        let s = [
            ("p", session(Some("read"), None, None)),
            ("c", session(Some("write"), None, Some("p"))),
            ("g", session(None, None, Some("c"))),
        ];
        assert_eq!(resolve_in(&s, "g"), (Write, Dflt));
    }

    #[test]
    fn missing_parent_and_cycles_end_at_the_default() {
        let s = [
            ("orphan", session(None, None, Some("deleted"))),
            ("a", session(None, None, Some("b"))),
            ("b", session(None, None, Some("a"))),
        ];
        assert_eq!(resolve_in(&s, "orphan"), (Write, Dflt));
        assert_eq!(resolve_in(&s, "a"), (Write, Dflt));
    }

    #[test]
    fn levels_are_ordered() {
        assert!(permission_allows(
            GraphPermission::Manage,
            GraphPermission::Write
        ));
        assert!(permission_allows(
            GraphPermission::Write,
            GraphPermission::Write
        ));
        assert!(!permission_allows(
            GraphPermission::Read,
            GraphPermission::Write
        ));
    }
}
