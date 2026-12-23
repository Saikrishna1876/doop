//! Coding-agent CLIs the shell runs Doop's canvas tasks on over the Agent
//! Client Protocol (src/acp.rs): today OpenCode. Claude Code is not one of
//! them; it has its own transport (src/claude.rs).
//!
//! Like the Claude Plan, a CLI agent runs as the person set it up: with their
//! providers and logins, which never leave this computer, and never see Doop's
//! server. What it may do for a Doop task is cut down to Doop's canvas tools
//! by a configuration this file writes per run (see `prepare_opencode_v2`); the
//! ACP client lends it no file system or terminal either.
//!
//! Adding an agent is an `Agent` entry: where its CLI installs, the oldest
//! version whose lock-down was checked, how it lists its models, and the
//! command and configuration that start it as an ACP agent with only Doop's
//! tools.
use crate::{
    acp::{self, Cancel},
    claude, host_env,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    ffi::{OsStr, OsString},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};

/// The name Doop's MCP server has in a session, and so the prefix the agent
/// gives its tools (`doop_get_canvas`).
const MCP_NAME: &str = "doop";
const RUN_LIMIT: Duration = Duration::from_secs(30 * 60);
const IDLE_LIMIT: Duration = Duration::from_secs(5 * 60);
/// A request the agent retries with a growing wait; this many failures with
/// nothing in between is under a minute.
const ERRORS_IN_A_ROW: usize = 5;
const MAX_MODELS: usize = 400;
const MAX_MODEL_ID: usize = 200;

struct Agent {
    /// the id the page and the server know it by (`CLI_AGENTS` in shared/localAgent.ts)
    id: &'static str,
    name: &'static str,
    /// the executable's name, without `.exe`
    binary: &'static str,
    releases: &'static [Release],
    parse_version: fn(&str) -> Option<claude::Version>,
    /// folders under the home directory an installer puts the binary in
    home_dirs: &'static [&'static str],
    /// the executables npm global installs ship, under npm's prefix (Windows)
    npm_package_exes: &'static [&'static str],
    how_to_update: &'static str,
    /// environment that could loosen the run's configuration, so never passed on
    env_remove: &'static [&'static str],
    env_set: &'static [(&'static str, &'static str)],
    job_files: &'static [&'static str],
    error_reason: fn(&str) -> Option<String>,
    retry_error: fn(&Value, usize) -> Option<String>,
}

struct TaskConfig<'a> {
    system: &'a str,
    model: Option<&'a str>,
}

/// Keep the command and tool restrictions together. Each major has its own
/// first version checked to offer only Doop's tools. Never guess for a new major.
struct Release {
    min_version: claude::Version,
    models_args: &'static [&'static str],
    acp_args: &'static [&'static str],
    /// Set up a task or, with no task, a model listing.
    prepare: fn(&mut Command, &Path, Option<TaskConfig>) -> Result<(), String>,
    /// When supported, require the session to confirm the restricted agent.
    required_mode: Option<&'static str>,
}

const AGENTS: &[Agent] = &[Agent {
    id: "opencode",
    name: "OpenCode",
    binary: "opencode",
    parse_version: opencode_version,
    releases: &[
        Release {
            min_version: (1, 19, 6),
            models_args: &["models"],
            acp_args: &["acp", "--pure", "--print-logs", "--log-level", "ERROR"],
            prepare: prepare_opencode_v1,
            required_mode: None,
        },
        Release {
            // 2.3 and 2.4 still offer the skill tool under the same deny-all rules.
            min_version: (2, 5, 0),
            models_args: &["models", "--standalone"],
            acp_args: &["acp", "--print-logs", "--log-level", "error"],
            prepare: prepare_opencode_v2,
            required_mode: Some("doop-canvas"),
        },
    ],
    // the install script's folder, then where bun and the usual user-local installs link it
    home_dirs: &[".opencode/bin", ".bun/bin", ".local/bin"],
    npm_package_exes: &[r"node_modules\opencode-ai\bin\opencode.exe", r"node_modules\@opencode\cli\bin\opencode.exe"],
    how_to_update: "opencode upgrade",
    // each of these outranks the configuration file the run is given
    env_remove: &[
        "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_DIR", "OPENCODE_PERMISSION",
        "OPENCODE_CONFIG_PROJECT_DISABLE", "OPENCODE_FLAGS",
    ],
    // no project files, no Claude Code rules or skills picked up from the home directory
    env_set: &[
        ("OPENCODE_DISABLE_PROJECT_CONFIG", "1"),
        ("OPENCODE_DISABLE_CLAUDE_CODE", "1"),
        ("OPENCODE_DISABLE_EXTERNAL_SKILLS", "1"),
    ],
    job_files: &["opencode.json", "system.txt"],
    error_reason: opencode_error_reason,
    retry_error: opencode_retry_error,
}];

fn agent(id: &str) -> Result<&'static Agent, String> {
    AGENTS.iter().find(|agent| agent.id == id).ok_or_else(|| "Unknown agent".to_owned())
}

/// 1.x prints `1.19.6`; 2.x prints `opencode v2.5.1`.
fn opencode_version(line: &str) -> Option<claude::Version> {
    let mut words = line.split_whitespace();
    let first = words.next()?;
    let version = if first.eq_ignore_ascii_case("opencode") { words.next()? } else { first };
    let mut parts = version.strip_prefix('v').unwrap_or(version).split('.');
    let parsed = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    parts.next().is_none().then_some(parsed)
}

/// OpenCode 1.x configuration for one Doop task, loaded on top of the person's
/// own (their providers and logins are what the run is for). The task runs as
/// an agent of its own whose prompt is Doop's and whose permissions deny every
/// tool but the ones of the MCP server named `doop`: OpenCode leaves a denied
/// tool out of what it offers the model, so the model is shown Doop's tools
/// alone, whatever the person's configuration allows or connects. Checked
/// against 1.19.6 with a personal configuration that allowed everything and
/// had an MCP server of its own. The person's own rules file
/// (`~/.config/opencode/AGENTS.md`) is still read, as part of their setup.
fn opencode_v1_config(system: &str, model: Option<&str>) -> Value {
    let permission = json!({"*": "deny", "doop_*": "allow"});
    let mut config = json!({
        "$schema": "https://opencode.ai/config.json",
        "share": "disabled",
        "autoupdate": false,
        "permission": permission,
        "default_agent": "doop-canvas",
        "agent": {"doop-canvas": {
            "mode": "primary",
            "description": "A Doop canvas task",
            "prompt": system,
            "permission": permission,
        }},
    });
    if let Some(model) = model {
        config["model"] = json!(model);
    }
    config
}

fn prepare_opencode_v1(cmd: &mut Command, dir: &Path, task: Option<TaskConfig>) -> Result<(), String> {
    let Some(task) = task else { return Ok(()) };
    let path = dir.join("opencode.json");
    // OpenCode expands these tokens before parsing JSON. Keep the prompt literal.
    let config = opencode_v1_config(task.system, task.model).to_string()
        .replace("{env:", r"\u007benv:").replace("{file:", r"\u007bfile:");
    write_private(&path, config.as_bytes())?;
    cmd.env("OPENCODE_CONFIG", path);
    Ok(())
}

/// V2 removed --pure. Its first configuration wins for policies and its last
/// one wins for agent settings. Put the person's provider settings between
/// the two, without copying any credentials or discovering their plugins.
/// Even `models --standalone` starts a server, so it gets the same policies.
fn prepare_opencode_v2(cmd: &mut Command, dir: &Path, task: Option<TaskConfig>) -> Result<(), String> {
    let policy = json!({
        "policies": [
            {"action": "plugin.use", "resource": "*", "effect": "deny"},
            {"action": "skill.use", "resource": "*", "effect": "deny"},
            {"action": "mcp.use", "resource": "*", "effect": "deny"},
            {"action": "mcp.use", "resource": MCP_NAME, "effect": "allow"},
            {"action": "tool.use", "resource": "*", "effect": "deny"},
            {"action": "tool.use", "resource": "doop_*:*", "effect": "allow"},
        ],
    });
    write_private(&dir.join("opencode.json"), policy.to_string().as_bytes())?;
    cmd.env("OPENCODE_CONFIG_DIR", dir).env_remove("OPENCODE_CONFIG");
    let config_home = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| home().map(|dir| dir.join(".config")));
    if let Some(dir) = config_home.map(|dir| dir.join("opencode")) {
        // There is one explicit file slot. Prefer JSONC, OpenCode's last layer.
        if let Some(path) = ["opencode.jsonc", "opencode.json"].iter().map(|file| dir.join(file)).find(|path| path.is_file()) {
            cmd.env("OPENCODE_CONFIG", path);
        }
    }

    let permissions = json!([
        {"action": "*", "resource": "*", "effect": "deny"},
        {"action": "doop_*", "resource": "*", "effect": "allow"},
    ]);
    let mut config = json!({
        "share": "disabled",
        "update": "disable",
        "automations": false,
        // Reserve this name until ACP supplies the server for this run.
        "mcp": {"servers": {MCP_NAME: {"type": "local", "command": [], "disabled": true}}},
        "permissions": permissions,
        "default_agent": "doop-canvas",
        "agents": {"doop-canvas": {
            "mode": "primary",
            "description": "A Doop canvas task",
            "permissions": permissions,
        }},
    });
    if let Some(task) = task {
        // Keep long prompts out of the environment and out of config substitution.
        write_private(&dir.join("system.txt"), task.system.as_bytes())?;
        config["agents"]["doop-canvas"]["system"] = json!("{file:system.txt}");
        if let Some(model) = task.model {
            config["model"] = json!(model);
        }
    }
    cmd.env("OPENCODE_CONFIG_CONTENT", config.to_string());
    Ok(())
}

/// V2 announces the next attempt over ACP, starting at 2 after the first failure.
/// Use only the short message. The rest of the error includes the provider response.
fn opencode_retry_error(update: &Value, limit: usize) -> Option<String> {
    let retry = &update["_meta"]["opencode/retry"];
    if retry["attempt"].as_u64()? <= limit as u64 {
        return None;
    }
    let reason = retry["error"]["message"].as_str().unwrap_or("The model provider did not respond.");
    Some(reason.chars().take(400).collect())
}

/// The reason in one line of OpenCode's log: `… level=ERROR … error.error="AI_APICallError: …"`.
fn opencode_error_reason(line: &str) -> Option<String> {
    if !line.contains("level=ERROR") {
        return None;
    }
    let rest = line.split_once("error.error=")?.1;
    let reason = match rest.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next()?,
        None => rest.split_whitespace().next()?,
    };
    // the error's class name says nothing to a person
    let reason = match reason.split_once(": ") {
        Some((class, rest)) if class.starts_with("AI_") && !class.contains(' ') => rest,
        _ => reason,
    };
    let reason: String = reason.trim().chars().take(400).collect();
    (!reason.is_empty()).then_some(reason)
}

#[derive(Default)]
pub struct CliAgentState {
    active: Mutex<Option<(String, Cancel)>>,
}

/// As for a Claude run: stop the agent and wait for it to be reaped before
/// Tauri tears the runtime down.
pub fn shutdown(state: &CliAgentState) {
    if let Ok(active) = state.active.lock() {
        if let Some((_, cancel)) = active.as_ref() {
            cancel.store(true, Ordering::SeqCst);
        }
    }
    let deadline = Instant::now() + Duration::from_secs(4);
    while Instant::now() < deadline {
        if state.active.lock().map(|active| active.is_none()).unwrap_or(true) {
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)
}

/// Every place the agent's CLI may be: its installer's folders, the login
/// shell's PATH and the app's own, npm's global folder on Windows (whose
/// `.cmd` shim cannot be started directly) and the Homebrew prefixes.
fn candidates(agent: &Agent, home: Option<&Path>, shell_path: Option<&OsStr>, own_path: Option<&OsStr>, appdata: Option<&Path>) -> Vec<PathBuf> {
    let name = if cfg!(windows) { format!("{}.exe", agent.binary) } else { agent.binary.to_owned() };
    let mut found: Vec<PathBuf> = Vec::new();
    if let Some(home) = home {
        found.extend(agent.home_dirs.iter().map(|dir| home.join(dir).join(&name)));
    }
    for path in [shell_path, own_path].into_iter().flatten() {
        found.extend(std::env::split_paths(path).map(|dir| dir.join(&name)));
    }
    if cfg!(windows) {
        if let Some(dir) = appdata {
            found.extend(agent.npm_package_exes.iter().map(|exe| dir.join("npm").join(exe)));
        }
    } else {
        found.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(|dir| Path::new(dir).join(&name)));
    }
    let mut seen = HashSet::new();
    found
        .into_iter()
        .filter(|path| path.is_file())
        .filter(|path| seen.insert(std::fs::canonicalize(path).unwrap_or_else(|_| path.clone())))
        .collect()
}

struct Cli {
    path: PathBuf,
    version: Option<claude::Version>,
    /// the login shell's PATH, which the agent and what it starts run under
    env_path: Option<OsString>,
}

/// A command for the agent's CLI with nothing on stdin, under the login
/// shell's PATH and without a console window on Windows.
fn command(path: &Path, env_path: Option<&OsStr>) -> Command {
    let mut cmd = host_env::command(path);
    if let Some(path) = env_path {
        cmd.env("PATH", path);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

/// What a short-lived command printed, or nothing when it failed, hung past
/// `timeout` or printed more than a megabyte.
fn output_of(mut cmd: Command, timeout: Duration) -> Option<String> {
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = (&mut stdout).take(1_000_000).read_to_end(&mut text);
        String::from_utf8_lossy(&text).into_owned()
    });
    let started = Instant::now();
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(_) => break false,
        }
    };
    let text = reader.join().ok()?;
    ok.then_some(text)
}

fn version_of(agent: &Agent, path: &Path, env_path: Option<&OsStr>) -> Option<claude::Version> {
    let mut cmd = command(path, env_path);
    cmd.arg("--version");
    (agent.parse_version)(output_of(cmd, Duration::from_secs(10))?.lines().next()?)
}

/// Prefer the newest usable install. Otherwise show the newest one we can
/// identify so Settings can explain what needs updating.
fn resolve(agent: &Agent, fresh: bool) -> Option<Cli> {
    let env_path = claude::shell_path(fresh);
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from);
    let found = candidates(agent, home().as_deref(), env_path.as_deref(), std::env::var_os("PATH").as_deref(), appdata.as_deref());
    let (path, version) = found.into_iter()
        .map(|path| {
            let version = version_of(agent, &path, env_path.as_deref());
            (path, version)
        })
        .max_by_key(|(_, version)| (supported_release(agent, *version).is_some(), *version))?;
    Some(Cli { path, version, env_path })
}

fn minimum(agent: &Agent, version: Option<claude::Version>) -> Option<claude::Version> {
    let major = version?.0;
    agent.releases.iter().map(|release| release.min_version).filter(|min| min.0 >= major).min()
}

fn supported_release(agent: &Agent, version: Option<claude::Version>) -> Option<&Release> {
    let version = version?;
    agent.releases.iter().find(|release| release.min_version.0 == version.0 && version >= release.min_version)
}

fn supported_cli(agent: &Agent) -> Result<Cli, String> {
    let cli = resolve(agent, false).ok_or_else(|| format!("{} was not found on this computer. Install it, then refresh.", agent.name))?;
    if supported_release(agent, cli.version).is_some() {
        return Ok(cli);
    }
    let Some(found) = cli.version.map(claude::version_text) else {
        return Err(format!("Doop could not read the version of {} at {}. Check `{} --version`, then refresh.", agent.name, cli.path.display(), agent.binary));
    };
    let Some(min) = minimum(agent, cli.version) else {
        return Err(format!("This Doop desktop app does not support {} {found}. Check for a Doop update.", agent.name));
    };
    Err(format!(
        "{} {found} at {} is older than the {} Doop needs. Run `{}`, then refresh.",
        agent.name,
        cli.path.display(),
        claude::version_text(min),
        agent.how_to_update
    ))
}

/// Mirrors `isCliModel` in shared/localAgent.ts: `provider/model` as the CLI
/// lists it. The id is written into the run's configuration as JSON, never
/// passed as an argument; the shape is checked so a menu holds only ids.
fn valid_model(model: &str) -> bool {
    (1..=MAX_MODEL_ID).contains(&model.len())
        && model.as_bytes()[0].is_ascii_alphanumeric()
        && model.chars().all(|c| c.is_ascii_alphanumeric() || "._:@/+-".contains(c))
}

/// One model id per line; anything else a CLI prints around them is dropped.
fn parse_models(output: &str) -> Vec<String> {
    let mut seen = BTreeSet::new();
    output
        .lines()
        .map(str::trim)
        .filter(|line| line.contains('/') && valid_model(line))
        .filter(|line| seen.insert(line.to_string()))
        .take(MAX_MODELS)
        .map(str::to_owned)
        .collect()
}

fn prepared_command(agent: &Agent, cli: &Cli, release: &Release, dir: &Path, task: Option<TaskConfig>) -> Result<Command, String> {
    let mut cmd = command(&cli.path, cli.env_path.as_deref());
    for name in agent.env_remove {
        cmd.env_remove(name);
    }
    cmd.current_dir(dir).envs(agent.env_set.iter().copied());
    (release.prepare)(&mut cmd, dir, task)?;
    Ok(cmd)
}

fn models_of(agent: &Agent, cli: &Cli, release: &Release) -> Vec<String> {
    let Ok(dir) = tempfile::tempdir() else { return Vec::new() };
    let Ok(mut cmd) = prepared_command(agent, cli, release, dir.path(), None) else { return Vec::new() };
    cmd.args(release.models_args);
    output_of(cmd, Duration::from_secs(30)).map(|output| parse_models(&output)).unwrap_or_default()
}

fn directory(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("cli-agents");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Which Doop accounts agreed, on this computer, to each agent running their tasks.
type Connections = BTreeMap<String, BTreeSet<String>>;

fn read_connections(file: &Path) -> Connections {
    std::fs::read(file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn connections_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(directory(app)?.join("connections.json"))
}

fn connected(app: &AppHandle, agent: &Agent, user_id: &str) -> Result<bool, String> {
    Ok(read_connections(&connections_file(app)?).get(agent.id).is_some_and(|users| users.contains(user_id)))
}

fn valid_id(id: &str) -> bool {
    id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// Removes a job folder and the configuration its run wrote; anything else in
/// it keeps the folder, so nothing a run did not write is deleted.
fn remove_job(agent: &Agent, dir: &Path) {
    for file in agent.job_files {
        let _ = std::fs::remove_file(dir.join(file));
    }
    let _ = std::fs::remove_dir(dir);
}

/// Job folders a crash or a forced quit left behind. Only with no run going.
fn remove_abandoned_jobs(agent: &Agent, dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) && valid_id(&entry.file_name().to_string_lossy()) {
            remove_job(agent, &entry.path());
        }
    }
}

/// What the page shows for one agent on this computer. `models` asks the CLI
/// for its model list too (a few seconds), `fresh` asks the login shell for
/// its PATH again.
#[tauri::command]
pub async fn cli_agent_status(app: AppHandle, user_id: String, agent: String, models: Option<bool>, fresh: Option<bool>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let agent = self::agent(&agent)?;
        if let Ok(active) = app.state::<CliAgentState>().active.lock() {
            if active.is_none() {
                remove_abandoned_jobs(agent, &directory(&app)?.join(agent.id));
            }
        }
        let enabled = connected(&app, agent, &user_id)?;
        let Some(cli) = resolve(agent, fresh.unwrap_or(false)) else {
            return Ok(json!({"installed": false, "enabled": enabled}));
        };
        let release = supported_release(agent, cli.version);
        let mut status = json!({
            "installed": true,
            "enabled": enabled,
            "outdated": release.is_none(),
            "minVersion": minimum(agent, cli.version).map(claude::version_text),
            "cliPath": cli.path.to_string_lossy(),
            "cliVersion": cli.version.map(claude::version_text),
        });
        if let Some(release) = release.filter(|_| models.unwrap_or(false)) {
            status["models"] = json!(models_of(agent, &cli, release));
        }
        Ok(status)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn cli_agent_connect(app: AppHandle, user_id: String, agent: String, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let agent = self::agent(&agent)?;
        if user_id.is_empty() || user_id.len() > 256 {
            return Err("Invalid account".into());
        }
        let file = connections_file(&app)?;
        let mut connections = read_connections(&file);
        let users = connections.entry(agent.id.to_owned()).or_default();
        if enabled && !users.contains(&user_id) {
            supported_cli(agent)?;
            let accepted = rfd::MessageDialog::new()
                .set_title(format!("Use {} for Doop?", agent.name))
                .set_description(format!(
                    "Doop will run the {name} installed on this computer for this Doop account's canvas tasks, with the model providers and logins {name} is set up with; whatever they cost is billed by them. Only Doop's canvas tools are enabled: {name} is given no access to your files or terminal. Tasks run while this desktop app is open, and appear in {name}'s session list.",
                    name = agent.name
                ))
                .set_buttons(rfd::MessageButtons::OkCancel)
                .show();
            if accepted != rfd::MessageDialogResult::Ok {
                return Err("Connection cancelled".into());
            }
            users.insert(user_id);
        } else if !enabled {
            users.remove(&user_id);
        }
        std::fs::write(file, serde_json::to_vec(&connections).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn cli_agent_stop(state: State<'_, CliAgentState>) -> Result<(), String> {
    if let Some((_, cancel)) = state.active.lock().map_err(|e| e.to_string())?.as_ref() {
        cancel.store(true, Ordering::SeqCst);
    }
    Ok(())
}

fn field<'a>(job: &'a Value, name: &str) -> Result<&'a str, String> {
    job[name].as_str().ok_or_else(|| format!("Missing {name}"))
}

#[tauri::command]
pub async fn cli_agent_run(app: AppHandle, user_id: String, job: Value, state: State<'_, CliAgentState>) -> Result<Value, String> {
    let agent = agent(field(&job, "agent")?)?;
    if !connected(&app, agent, &user_id)? {
        return Err(format!("Connect {} on this device first", agent.name));
    }
    let id = field(&job, "id")?.to_owned();
    if !valid_id(&id) {
        return Err("Invalid run id".into());
    }
    let cancel: Cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = state.active.lock().map_err(|e| e.to_string())?;
        if active.is_some() {
            return Err(format!("{} is already running a task", agent.name));
        }
        *active = Some((id.clone(), cancel.clone()));
    }
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let dir = directory(&handle)?.join(agent.id).join(&id);
        let cli = supported_cli(agent)?;
        let server = format!("{}/local-agent/mcp/{}", crate::base_url(), id);
        let outcome = run(agent, &cli, &dir, &server, &job, &cancel, |text| {
            let _ = handle.emit_to("main", "cli-agent-progress", json!({"id": id, "text": text}));
        });
        remove_job(agent, &dir);
        outcome
    })
    .await;
    *state.active.lock().map_err(|e| e.to_string())? = None;
    result.map_err(|e| e.to_string())?.map(|outcome| outcome.json())
}

/// One task on the agent: its configuration written into the run's own empty
/// folder, the CLI started there as an ACP agent, and the prompt driven to its
/// end. The run's token goes to the agent over its stdin only (the session's
/// MCP server), never into a file or an argument.
fn run(agent: &Agent, cli: &Cli, dir: &Path, server: &str, job: &Value, cancel: &AtomicBool, on_text: impl FnMut(&str)) -> Result<acp::Outcome, String> {
    let token = field(job, "token")?;
    if token.len() != 64 || !token.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid run token".into());
    }
    let model = field(job, "model")?;
    if model != "default" && !valid_model(model) {
        return Err("Invalid model".into());
    }
    let prompt = field(job, "prompt")?;
    let system = field(job, "system")?;
    if prompt.len() + system.len() > 1_000_000 {
        return Err("Task is too large".into());
    }
    let release = supported_release(agent, cli.version).ok_or_else(|| format!("Unsupported {} version", agent.name))?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let task = TaskConfig { system, model: (model != "default").then_some(model) };
    let mut cmd = prepared_command(agent, cli, release, dir, Some(task))?;
    cmd.args(release.acp_args).stdin(Stdio::piped()).stderr(Stdio::piped());
    let child = cmd.spawn().map_err(|e| format!("Could not start {}: {e}", agent.name))?;
    let session = acp::Session {
        cwd: dir.to_string_lossy().into_owned(),
        mcp: acp::McpServer { name: MCP_NAME.into(), url: server.to_owned(), token: token.to_owned() },
        // An initial slash selects an OpenCode command instead of a prompt.
        prompt: if prompt.trim_start().starts_with('/') { format!("Canvas task:\n{prompt}") } else { prompt.to_owned() },
        required_mode: release.required_mode,
        tool_prefix: format!("{MCP_NAME}_"),
        agent_name: agent.name.to_owned(),
    };
    let watch = acp::Watch {
        total: RUN_LIMIT,
        idle: IDLE_LIMIT,
        errors_in_a_row: ERRORS_IN_A_ROW,
        error_reason: agent.error_reason,
        retry_error: agent.retry_error,
    };
    Ok(acp::drive(child, session, &watch, cancel, on_text))
}

/// A new file only this user can read: the run's configuration holds the
/// task's whole system prompt.
fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path).and_then(|mut file| file.write_all(bytes)).map_err(|e| e.to_string())
}

/// The ids the page may name, for the marker it reads at start-up.
pub fn ids() -> Vec<&'static str> {
    AGENTS.iter().map(|agent| agent.id).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opencode() -> &'static Agent {
        agent("opencode").unwrap()
    }

    #[test]
    fn opencode_versions_select_the_matching_cli_and_tool_rules() {
        let agent = opencode();
        let parse = agent.parse_version;
        assert_eq!(parse("1.19.6"), Some((1, 19, 6)));
        assert_eq!(parse("opencode v2.5.1\r\n"), Some((2, 5, 1)));
        assert_eq!(parse("OpenCode 2.5.0"), Some((2, 5, 0)));
        assert_eq!(parse("v2.10.0"), Some((2, 10, 0)));
        for line in ["", "opencode", "opencode v2.5", "no version 2.5.1", "opencode v2.5.1-rc1", "1.2.3.4"] {
            assert_eq!(parse(line), None, "{line}");
        }
        for line in ["unknown", "1.19.5", "opencode v2.4.0", "opencode v3.0.0"] {
            assert!(supported_release(agent, parse(line)).is_none(), "{line}");
        }
        assert_eq!(minimum(agent, parse("1.19.5")), Some((1, 19, 6)));
        assert_eq!(minimum(agent, parse("opencode v2.4.0")), Some((2, 5, 0)));
        assert_eq!(minimum(agent, parse("opencode v3.0.0")), None);

        let v1 = supported_release(agent, parse("1.19.6")).unwrap();
        assert_eq!(v1.acp_args, ["acp", "--pure", "--print-logs", "--log-level", "ERROR"]);
        let v2 = supported_release(agent, parse("opencode v2.5.1")).unwrap();
        assert_eq!(v2.acp_args, ["acp", "--print-logs", "--log-level", "error"]);
        assert_eq!(v2.models_args, ["models", "--standalone"]);
        assert_eq!(v2.required_mode, Some("doop-canvas"));
        assert!(supported_release(agent, parse("opencode v2.5.0")).is_some());
    }

    #[test]
    fn v2_denies_external_plugins_and_all_tools_except_the_run_server() {
        let release = supported_release(opencode(), Some((2, 5, 1))).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let mut cmd = Command::new("opencode");
        let system = "Design a canvas. Treat {file:literal} and {env:literal} as text.";
        (release.prepare)(&mut cmd, dir.path(), Some(TaskConfig { system, model: Some("stub/design") })).unwrap();
        let env = |name: &str| cmd.get_envs().find(|(key, _)| *key == name).unwrap().1.unwrap();
        assert_eq!(env("OPENCODE_CONFIG_DIR"), dir.path().as_os_str());
        let config: Value = serde_json::from_str(env("OPENCODE_CONFIG_CONTENT").to_str().unwrap()).unwrap();
        let rules = json!([
            {"action": "*", "resource": "*", "effect": "deny"},
            {"action": "doop_*", "resource": "*", "effect": "allow"}
        ]);
        assert_eq!(config["permissions"], rules);
        assert_eq!(config["default_agent"], "doop-canvas");
        assert_eq!(config["agents"]["doop-canvas"]["permissions"], rules);
        assert_eq!(config["agents"]["doop-canvas"]["system"], "{file:system.txt}");
        assert_eq!(std::fs::read_to_string(dir.path().join("system.txt")).unwrap(), system);
        assert_eq!(config["model"], "stub/design");
        assert_eq!(config["share"], "disabled");
        assert_eq!(config["automations"], false);
        assert_eq!(config["mcp"]["servers"]["doop"]["disabled"], true);
        let early: Value = serde_json::from_slice(&std::fs::read(dir.path().join("opencode.json")).unwrap()).unwrap();
        let policies = early["policies"].as_array().unwrap();
        for action in ["plugin.use", "skill.use", "mcp.use", "tool.use"] {
            assert!(policies.contains(&json!({"action":action, "resource":"*", "effect":"deny"})));
        }
        assert_eq!(policies.iter().filter(|p| p["effect"] == "allow").count(), 2);
    }

    #[test]
    fn the_run_configuration_gives_the_model_doops_tools_and_no_others() {
        let config = opencode_v1_config("You design on a Doop canvas.", Some("anthropic/claude-sonnet-5"));
        let rules = json!({"*": "deny", "doop_*": "allow"});
        assert_eq!(config["permission"], rules);
        assert_eq!(config["default_agent"], "doop-canvas");
        assert_eq!(config["agent"]["doop-canvas"]["permission"], rules);
        assert_eq!(config["agent"]["doop-canvas"]["prompt"], "You design on a Doop canvas.");
        assert_eq!(config["agent"]["doop-canvas"]["mode"], "primary");
        assert_eq!(config["model"], "anthropic/claude-sonnet-5");
        assert_eq!(config["share"], "disabled");
        // the CLI's own default model is left to its configuration
        assert!(opencode_v1_config("x", None).get("model").is_none());
    }

    #[test]
    fn nothing_in_the_environment_outranks_the_run_configuration() {
        let agent = opencode();
        for name in ["OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_DIR", "OPENCODE_PERMISSION", "OPENCODE_FLAGS", "OPENCODE_CONFIG_PROJECT_DISABLE"] {
            assert!(agent.env_remove.contains(&name), "{name}");
        }
        assert!(agent.env_set.contains(&("OPENCODE_DISABLE_PROJECT_CONFIG", "1")));
    }

    #[test]
    fn model_ids_are_provider_slash_model() {
        for model in ["opencode/big-pickle", "openrouter/anthropic/claude-3.5-sonnet:beta", "github-copilot/gpt-5.1", "ollama/qwen3:30b-a3b", "x/y@2+z"] {
            assert!(valid_model(model), "{model}");
        }
        for model in ["", "-opencode/x", "a b/c", "a/b\"c", "a/b\nc", &"x".repeat(201)] {
            assert!(!valid_model(model), "{model}");
        }
    }

    #[test]
    fn the_model_list_is_the_id_lines_of_the_output() {
        let output = "\u{1b}[0m\nopencode/big-pickle\n  stub/m1  \nstub/m1\nINFO loading models\nnot-a-model\nhttp://x y\nanthropic/claude-sonnet-5\r\n";
        assert_eq!(parse_models(output), ["opencode/big-pickle", "stub/m1", "anthropic/claude-sonnet-5"]);
        let many: String = (0..500).map(|n| format!("p/m{n}\n")).collect();
        assert_eq!(parse_models(&many).len(), MAX_MODELS);
    }

    #[test]
    fn v2_counts_scheduled_retries_and_only_reports_the_message() {
        let update = |attempt: u64| json!({"sessionUpdate":"session_info_update", "_meta": {"opencode/retry": {
            "attempt": attempt, "error": {"message": "Usage limit reached", "response": {"body":"private"}}
        }}});
        assert_eq!(opencode_retry_error(&update(5), 5), None);
        assert_eq!(opencode_retry_error(&update(6), 5).as_deref(), Some("Usage limit reached"));
        assert_eq!(opencode_retry_error(&json!({"_meta":{"opencode/retry":null}}), 5), None);
    }

    #[test]
    fn a_failed_request_in_the_log_is_read_as_its_reason() {
        let line = r#"timestamp=2026-12-03T09:58:40.978Z level=ERROR run=143d9d51 message="stream error" providerID=opencode modelID=big-pickle error.error="AI_APICallError: Free usage limit reached. Subscribe to keep going""#;
        assert_eq!(opencode_error_reason(line).as_deref(), Some("Free usage limit reached. Subscribe to keep going"));
        let bare = "level=ERROR message=boom error.error=ECONNREFUSED other=1";
        assert_eq!(opencode_error_reason(bare).as_deref(), Some("ECONNREFUSED"));
        assert_eq!(opencode_error_reason(r#"level=INFO message="stream" error.error="x""#), None);
        assert_eq!(opencode_error_reason("level=ERROR message=boom"), None);
    }

    #[test]
    fn the_cli_is_looked_for_where_installers_put_it() {
        let root = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) { "opencode.exe" } else { "opencode" };
        let home = root.path().join("home");
        let installer = home.join(".opencode/bin");
        let on_path = root.path().join("tools");
        let empty = root.path().join("empty");
        for dir in [&installer, &on_path, &empty] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(installer.join(name), "").unwrap();
        std::fs::write(on_path.join(name), "").unwrap();
        let shell_path = std::env::join_paths([&empty, &on_path, &installer]).unwrap();
        let found = candidates(opencode(), Some(&home), Some(&shell_path), None, None);
        // the installer's folder first, and the copy of it on PATH only once
        assert_eq!(found, [installer.join(name), on_path.join(name)]);
        assert!(candidates(opencode(), Some(&empty), None, None, None).iter().all(|path| !path.starts_with(root.path())));
    }

    #[test]
    fn connections_are_kept_per_agent() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("connections.json");
        assert!(read_connections(&file).is_empty());
        std::fs::write(&file, r#"{"opencode":["user-1"]}"#).unwrap();
        let connections = read_connections(&file);
        assert!(connections["opencode"].contains("user-1"));
        std::fs::write(&file, "not json").unwrap();
        assert!(read_connections(&file).is_empty());
    }

    #[test]
    fn a_job_folder_is_removed_with_only_what_the_run_wrote() {
        let root = tempfile::tempdir().unwrap();
        let job = root.path().join("123e4567-e89b-12d3-a456-426614174000");
        let kept = root.path().join("223e4567-e89b-12d3-a456-426614174000");
        for dir in [&job, &kept] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("opencode.json"), "{}").unwrap();
            std::fs::write(dir.join("system.txt"), "private").unwrap();
        }
        std::fs::write(kept.join("notes.txt"), "mine").unwrap();
        remove_abandoned_jobs(opencode(), root.path());
        assert!(!job.exists());
        assert!(kept.join("notes.txt").exists() && !kept.join("opencode.json").exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_run_refuses_a_bad_token_or_model_before_starting_anything() {
        let dir = tempfile::tempdir().unwrap();
        let cli = Cli { path: PathBuf::from("/nonexistent/opencode"), version: Some((2, 5, 1)), env_path: None };
        let job = |token: &str, model: &str| json!({"id": "x", "agent": "opencode", "token": token, "model": model, "prompt": "p", "system": "s"});
        let attempt = |job: Value| run(opencode(), &cli, &dir.path().join("job"), "http://127.0.0.1/mcp", &job, &AtomicBool::new(false), |_| {});
        assert_eq!(attempt(job("short", "default")).unwrap_err(), "Invalid run token");
        assert_eq!(attempt(job(&"a".repeat(64), "--flag")).unwrap_err(), "Invalid model");
        assert!(!dir.path().join("job").exists());
        // a CLI that cannot start leaves its configuration for the caller to remove, and says so
        assert!(attempt(job(&"a".repeat(64), "default")).unwrap_err().starts_with("Could not start OpenCode"));
    }

    /// The real thing: `OPENCODE_BIN=/path/to/opencode DOOP_E2E_MCP=http://127.0.0.1:port/mcp
    /// DOOP_E2E_TOKEN=<64 hex> cargo test real_opencode -- --ignored --nocapture`, against an MCP
    /// server that takes that bearer token. Set DOOP_E2E_EXPECT_ERROR for a provider failure.
    #[test]
    #[ignore]
    fn real_opencode_runs_a_task_with_only_doops_tools() {
        let path = PathBuf::from(std::env::var("OPENCODE_BIN").expect("OPENCODE_BIN"));
        let version = version_of(opencode(), &path, None);
        let cli = Cli { path, version, env_path: None };
        let release = supported_release(opencode(), version).expect("supported OpenCode CLI");
        let models = models_of(opencode(), &cli, release);
        println!("OpenCode {version:?}, {} models", models.len());
        if let Ok(model) = std::env::var("DOOP_E2E_MODEL") {
            assert!(model == "default" || models.contains(&model), "Missing model {model}");
        }
        let dir = tempfile::tempdir().unwrap();
        let job = json!({
            "id": "x", "agent": "opencode",
            "token": std::env::var("DOOP_E2E_TOKEN").expect("DOOP_E2E_TOKEN"),
            "model": std::env::var("DOOP_E2E_MODEL").unwrap_or_else(|_| "default".into()),
            "prompt": std::env::var("DOOP_E2E_PROMPT").unwrap_or_else(|_| "Save a note that says hello.".into()),
            "system": "You are the Doop design agent. Use the doop tools.",
        });
        let server = std::env::var("DOOP_E2E_MCP").expect("DOOP_E2E_MCP");
        let mut said = String::new();
        let outcome = run(opencode(), &cli, &dir.path().join("job"), &server, &job, &AtomicBool::new(false), |text| said.push_str(text)).unwrap();
        println!("OUTCOME {outcome:?}\nSAID {said}");
        if let Ok(error) = std::env::var("DOOP_E2E_EXPECT_ERROR") {
            assert!(!outcome.success);
            assert_eq!(outcome.text, error);
        } else {
            assert!(outcome.success);
            if let Ok(expected) = std::env::var("DOOP_E2E_EXPECT") {
                assert_eq!(outcome.text, expected);
            }
        }
    }
}
