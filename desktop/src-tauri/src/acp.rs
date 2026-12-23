//! A client for the Agent Client Protocol (ACP, agentclientprotocol.com): how
//! the shell drives a coding agent's CLI that is not Claude Code (which keeps
//! its own, tighter transport in claude.rs). The agent is started as a child
//! process and spoken to in newline-delimited JSON-RPC 2.0 over its stdin and
//! stdout: `initialize`, `session/new` (which hands it Doop's MCP server, the
//! run's token in a header), one `session/prompt`, and the `session/update`
//! notifications it streams until that prompt answers with a stop reason.
//!
//! The client offers the agent nothing of this computer: no file system and no
//! terminal capability, and every permission the agent asks for is refused.
//! Which tools the agent has at all is its own configuration, written per
//! agent in cli_agents.rs; this file only checks, as a second line, that no
//! tool other than Doop's ran to completion.
//!
//! Written against the protocol by hand rather than on the `agent-client-protocol`
//! crate: the client side of one prompt is a few messages, the crate is async
//! over its own traits, and the shell's other CLI transport is blocking threads.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    process::{Child, ChildStdin},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{channel, sync_channel, RecvTimeoutError, Sender, SyncSender},
        Arc,
    },
    time::{Duration, Instant},
};

/// The protocol's only major version so far.
const PROTOCOL_VERSION: u64 = 1;
const INITIALIZE: u64 = 1;
const NEW_SESSION: u64 = 2;
const PROMPT: u64 = 3;

/// One line of agent output; a tool result with an image in it is the big case.
const MAX_LINE_BYTES: usize = 8_000_000;
/// The closing text sent on with the result.
const MAX_TEXT_CHARS: usize = 100_000;
/// One progress event to the page.
const MAX_PROGRESS_CHARS: usize = 2_000;
/// How long a stopped agent gets to answer its prompt as cancelled.
const CANCEL_GRACE: Duration = Duration::from_secs(3);

/// The MCP server a session is given: Doop's, for one run.
pub struct McpServer {
    pub name: String,
    pub url: String,
    pub token: String,
}

/// What one prompt is run with.
pub struct Session {
    /// the folder the agent is told it works in; an empty one of the run's own
    pub cwd: String,
    pub mcp: McpServer,
    pub prompt: String,
    /// A restricted agent the CLI must confirm before it receives the prompt.
    pub required_mode: Option<&'static str>,
    /// what the agent prefixes this server's tool names with (`doop_` for a
    /// server named `doop`); a tool call that completes under any other name
    /// ends the run
    pub tool_prefix: String,
    /// the agent's name in what a person reads ("OpenCode")
    pub agent_name: String,
}

/// How long a run may take, and how the agent's own log is read.
pub struct Watch {
    pub total: Duration,
    /// no output of any kind for this long: the agent hung
    pub idle: Duration,
    /// this many error lines on stderr with no update between them: the agent
    /// is retrying a request that keeps failing (a quota, a dead key)
    pub errors_in_a_row: usize,
    /// the reason in one stderr line, when the line reports a failed request
    pub error_reason: fn(&str) -> Option<String>,
    /// Some agents report repeated failures in a session update instead of stderr.
    pub retry_error: fn(&Value, usize) -> Option<String>,
}

/// How a run ended, as the page sends it on to the server.
#[derive(Debug, PartialEq)]
pub struct Outcome {
    pub success: bool,
    pub text: String,
    pub limit_reached: bool,
}

impl Outcome {
    fn failed(text: impl Into<String>) -> Self {
        Outcome { success: false, text: text.into(), limit_reached: false }
    }

    pub fn json(&self) -> Value {
        json!({"success": self.success, "text": self.text, "limitReached": self.limit_reached})
    }
}

/// One side of the conversation, without the process: messages in, messages
/// out, and the outcome once there is one.
pub struct Conversation {
    session: Session,
    session_id: Option<String>,
    /// the agent's words since its last tool call: its closing message
    text: String,
    /// each tool call's name, as first announced
    tools: HashMap<String, String>,
    outcome: Option<Outcome>,
}

impl Conversation {
    pub fn new(session: Session) -> Self {
        Conversation { session, session_id: None, text: String::new(), tools: HashMap::new(), outcome: None }
    }

    /// The first message: the client says who it is and that it lends the agent nothing.
    pub fn open(&self) -> Value {
        request(INITIALIZE, "initialize", json!({
            "protocolVersion": PROTOCOL_VERSION,
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
            "clientInfo": {"name": "doop", "title": "Doop", "version": env!("CARGO_PKG_VERSION")},
        }))
    }

    #[cfg(test)]
    fn outcome(&self) -> Option<&Outcome> {
        self.outcome.as_ref()
    }

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    /// Takes one message from the agent; answers with what to send back and
    /// the text to show as progress.
    pub fn receive(&mut self, message: &Value) -> (Vec<Value>, Option<String>) {
        let method = message["method"].as_str();
        let id = &message["id"];
        match (method, id.is_null()) {
            (Some(method), false) => (vec![self.answer(method, id, &message["params"])], None),
            (Some("session/update"), true) => (vec![], self.update(&message["params"]["update"])),
            (Some(_), true) => (vec![], None),
            (None, _) => (self.response(message).into_iter().collect(), None),
        }
    }

    /// The agent asked the client for something. It is allowed nothing but the
    /// tools its own configuration gives it, so a permission is refused, and
    /// anything else is a method this client does not have.
    fn answer(&self, method: &str, id: &Value, params: &Value) -> Value {
        if method != "session/request_permission" {
            return json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}});
        }
        let reject = params["options"].as_array().and_then(|options| {
            options.iter().find(|option| option["kind"].as_str().is_some_and(|kind| kind.starts_with("reject")))
        });
        let outcome = match reject.and_then(|option| option["optionId"].as_str()) {
            Some(option) => json!({"outcome": "selected", "optionId": option}),
            None => json!({"outcome": "cancelled"}),
        };
        json!({"jsonrpc": "2.0", "id": id, "result": {"outcome": outcome}})
    }

    fn update(&mut self, update: &Value) -> Option<String> {
        match update["sessionUpdate"].as_str()? {
            "agent_message_chunk" => {
                let text = update["content"]["text"].as_str()?;
                if self.text.chars().count() < MAX_TEXT_CHARS {
                    self.text.push_str(text);
                }
                Some(text.chars().take(MAX_PROGRESS_CHARS).collect())
            }
            "tool_call" => {
                // What the agent said before a tool call was not its last word.
                self.text.clear();
                let id = update["toolCallId"].as_str()?;
                // Newer agents supply a stable name separately from the display title.
                let name = update["name"].as_str().or_else(|| update["title"].as_str()).unwrap_or_default();
                self.tools.insert(id.to_owned(), name.to_owned());
                self.check_tool(id, update);
                None
            }
            "tool_call_update" => {
                self.check_tool(update["toolCallId"].as_str()?, update);
                None
            }
            _ => None,
        }
    }

    /// A tool that ran and is not one of Doop's. The agent's configuration
    /// should have kept it from the model entirely; a call the agent refused
    /// (the model named a tool it was never offered) ends `failed` and is fine.
    fn check_tool(&mut self, id: &str, update: &Value) {
        if update["status"] != "completed" {
            return;
        }
        let name = self.tools.get(id).map(String::as_str).unwrap_or_default();
        if name.starts_with(&self.session.tool_prefix) {
            return;
        }
        let shown: String = name.chars().take(80).collect();
        self.outcome = Some(Outcome::failed(format!(
            "{} ran a tool that is not one of Doop's ({shown}), so the run was stopped. Update {} and retry.",
            self.session.agent_name, self.session.agent_name
        )));
    }

    fn response(&mut self, message: &Value) -> Option<Value> {
        let id = message["id"].as_u64()?;
        if let Some(error) = message.get("error").filter(|error| !error.is_null()) {
            self.outcome = Some(Outcome::failed(self.error_text(id, error)));
            return None;
        }
        let result = &message["result"];
        match id {
            INITIALIZE => self.initialized(result),
            NEW_SESSION => self.session_opened(result),
            PROMPT => {
                self.outcome = Some(self.stopped(result["stopReason"].as_str().unwrap_or_default()));
                None
            }
            _ => None,
        }
    }

    fn initialized(&mut self, result: &Value) -> Option<Value> {
        let name = &self.session.agent_name;
        if result["protocolVersion"].as_u64() != Some(PROTOCOL_VERSION) {
            self.outcome = Some(Outcome::failed(format!(
                "{name} speaks a version of the Agent Client Protocol this Doop app does not. Update both and retry."
            )));
            return None;
        }
        if result["agentCapabilities"]["mcpCapabilities"]["http"] != true {
            self.outcome = Some(Outcome::failed(format!(
                "{name} cannot reach Doop's tools: it does not connect to HTTP MCP servers. Update it and retry."
            )));
            return None;
        }
        let mcp = &self.session.mcp;
        Some(request(NEW_SESSION, "session/new", json!({
            "cwd": self.session.cwd,
            "mcpServers": [{
                "type": "http",
                "name": mcp.name,
                "url": mcp.url,
                "headers": [{"name": "Authorization", "value": format!("Bearer {}", mcp.token)}],
            }],
        })))
    }

    fn session_opened(&mut self, result: &Value) -> Option<Value> {
        let Some(id) = result["sessionId"].as_str() else {
            self.outcome = Some(Outcome::failed(format!("{} did not start a session.", self.session.agent_name)));
            return None;
        };
        if let Some(mode) = self.session.required_mode {
            let active = result["configOptions"].as_array()
                .and_then(|options| options.iter().find(|option| option["id"] == "mode"))
                .and_then(|option| option["currentValue"].as_str());
            if active != Some(mode) {
                self.outcome = Some(Outcome::failed(format!(
                    "{} did not confirm Doop's restricted agent. Check its configuration, then retry.", self.session.agent_name
                )));
                return None;
            }
        }
        self.session_id = Some(id.to_owned());
        Some(request(PROMPT, "session/prompt", json!({
            "sessionId": id,
            "prompt": [{"type": "text", "text": self.session.prompt}],
        })))
    }

    fn stopped(&self, reason: &str) -> Outcome {
        let name = &self.session.agent_name;
        let said = self.text.trim();
        match reason {
            "end_turn" => Outcome {
                success: true,
                text: if said.is_empty() { format!("{name} finished without a closing message.") } else { said.to_owned() },
                limit_reached: false,
            },
            "max_turn_requests" => Outcome {
                success: false,
                text: if said.is_empty() { format!("{name} reached its limit of model requests for one task.") } else { said.to_owned() },
                limit_reached: true,
            },
            "max_tokens" => Outcome::failed(format!("The model ran out of output tokens before {name} finished. Retry, or pick a model with a larger output limit.")),
            "refusal" => Outcome::failed("The model declined this request."),
            "cancelled" => Outcome::failed("Task stopped."),
            other => Outcome::failed(format!("{name} stopped without saying why ({}).", other.chars().take(40).collect::<String>())),
        }
    }

    /// A JSON-RPC error in the agent's words, with what to do about a sign-in.
    fn error_text(&self, id: u64, error: &Value) -> String {
        let name = &self.session.agent_name;
        let message = error["message"].as_str().unwrap_or_default();
        let message = message.strip_prefix("Internal error: ").unwrap_or(message).trim();
        let message: String = message.chars().take(2_000).collect();
        if error["code"] == -32000 {
            return format!("{name} is not signed in to a model provider. Sign in from a terminal, then retry.");
        }
        match (id, message.is_empty()) {
            (_, true) => format!("{name} failed without a reason. Run it in a terminal to check it works, then retry."),
            (INITIALIZE | NEW_SESSION, false) => format!("{name} could not start a session: {message}"),
            (_, false) => message,
        }
    }
}

fn request(id: u64, method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
}

enum Event {
    Line(String),
    Stderr(String),
    /// stdout closed, or could not be read
    Closed(Option<String>),
}

/// Bounded even when the agent never ends a line.
fn read_line(reader: &mut impl BufRead, limit: usize) -> Result<Option<String>, String> {
    let mut line = Vec::new();
    loop {
        let buffer = reader.fill_buf().map_err(|e| format!("Could not read the agent's output: {e}"))?;
        if buffer.is_empty() {
            if line.is_empty() {
                return Ok(None);
            }
            break;
        }
        let newline = buffer.iter().position(|b| *b == b'\n');
        let count = newline.unwrap_or(buffer.len());
        if line.len() + count > limit {
            return Err("The agent's output exceeded the line limit. The run was stopped; retry with a smaller tool result.".into());
        }
        line.extend_from_slice(&buffer[..count]);
        reader.consume(count + usize::from(newline.is_some()));
        if newline.is_some() {
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            break;
        }
    }
    Ok(Some(String::from_utf8_lossy(&line).into_owned()))
}

fn pump(source: impl Read + Send + 'static, limit: usize, sender: SyncSender<Event>, stderr: bool) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(source);
        loop {
            let event = match read_line(&mut reader, limit) {
                Ok(Some(line)) if stderr => Event::Stderr(line),
                Ok(Some(line)) => Event::Line(line),
                // stderr ending says nothing about the run
                Ok(None) | Err(_) if stderr => break,
                Ok(None) => Event::Closed(None),
                Err(error) => Event::Closed(Some(error)),
            };
            let closed = matches!(event, Event::Closed(_));
            if sender.send(event).is_err() || closed {
                break;
            }
        }
    });
}

/// The agent's input, written from a thread of its own. A write to an agent
/// that has stopped reading blocks once the pipe is full, and a prompt is
/// larger than a pipe; the loop that watches the stop flag and the clocks must
/// never wait on one. Ending the process breaks the pipe, which ends the thread.
fn writer(mut stdin: ChildStdin, events: SyncSender<Event>) -> Sender<String> {
    let (sender, lines) = channel::<String>();
    std::thread::spawn(move || {
        for line in lines {
            if let Err(error) = stdin.write_all(line.as_bytes()).and_then(|()| stdin.flush()) {
                let _ = events.send(Event::Closed(Some(format!("Could not reach the agent: {error}"))));
                break;
            }
        }
    });
    sender
}

/// Queues a message for the agent; never blocks.
fn send(stdin: &Sender<String>, message: &Value) -> Result<(), String> {
    let mut line = message.to_string();
    line.push('\n');
    stdin.send(line).map_err(|_| "Could not reach the agent".to_string())
}

/// Runs one prompt on an agent already started with piped stdin, stdout and
/// stderr, and ends the process whatever happens. `on_text` gets the agent's
/// words as they arrive.
pub fn drive(
    mut child: Child,
    session: Session,
    watch: &Watch,
    cancel: &AtomicBool,
    mut on_text: impl FnMut(&str),
) -> Outcome {
    let name = session.agent_name.clone();
    let outcome = converse(&mut child, session, watch, cancel, &mut on_text)
        .unwrap_or_else(|error| Outcome::failed(format!("{name}: {error}")));
    let _ = child.kill();
    let _ = child.wait();
    outcome
}

fn converse(
    child: &mut Child,
    session: Session,
    watch: &Watch,
    cancel: &AtomicBool,
    on_text: &mut impl FnMut(&str),
) -> Result<Outcome, String> {
    let name = session.agent_name.clone();
    let (sender, receiver) = sync_channel(64);
    let stdin = writer(child.stdin.take().ok_or("its input is missing")?, sender.clone());
    pump(child.stdout.take().ok_or("its output is missing")?, MAX_LINE_BYTES, sender.clone(), false);
    if let Some(stderr) = child.stderr.take() {
        pump(stderr, 64_000, sender, true);
    }
    let mut conversation = Conversation::new(session);
    send(&stdin, &conversation.open())?;
    let started = Instant::now();
    let mut heard = Instant::now();
    let mut errors: Vec<String> = Vec::new();
    let mut stopping: Option<Instant> = None;
    loop {
        if let Some(outcome) = conversation.outcome.take() {
            return Ok(outcome);
        }
        if let Some(since) = stopping {
            if since.elapsed() > CANCEL_GRACE {
                return Ok(Outcome::failed("Task stopped."));
            }
        } else if cancel.load(Ordering::SeqCst) {
            stopping = Some(Instant::now());
            if let Some(id) = conversation.session_id() {
                let _ = send(&stdin, &json!({"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": id}}));
            }
        } else if started.elapsed() > watch.total {
            return Ok(Outcome {
                success: false,
                text: format!("{name} ran past the time one task may take."),
                limit_reached: true,
            });
        } else if heard.elapsed() > watch.idle {
            return Ok(Outcome::failed(gave_up(&name, errors.last(), "stopped responding")));
        } else if errors.len() >= watch.errors_in_a_row {
            return Ok(Outcome::failed(gave_up(&name, errors.last(), "kept failing")));
        }
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(Event::Line(line)) => {
                heard = Instant::now();
                // Anything that is not a JSON-RPC message is the agent talking to itself.
                let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
                if message["method"] == "session/update" {
                    if let Some(reason) = (watch.retry_error)(&message["params"]["update"], watch.errors_in_a_row) {
                        return Ok(Outcome::failed(gave_up(&name, Some(&reason), "kept failing")));
                    }
                    errors.clear();
                }
                let (replies, progress) = conversation.receive(&message);
                for reply in replies {
                    send(&stdin, &reply)?;
                }
                if let Some(text) = progress {
                    on_text(&text);
                }
            }
            Ok(Event::Stderr(line)) => {
                if let Some(reason) = (watch.error_reason)(&line) {
                    errors.push(reason);
                }
            }
            Ok(Event::Closed(error)) => {
                // A stop the agent answered by exiting is still a stop.
                if stopping.is_some() {
                    return Ok(Outcome::failed("Task stopped."));
                }
                return Ok(Outcome::failed(match error {
                    Some(error) => error,
                    None => gave_up(&name, errors.last(), "exited before the task was done"),
                }));
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                return Ok(Outcome::failed(gave_up(&name, errors.last(), "exited before the task was done")));
            }
        }
    }
}

fn gave_up(name: &str, reason: Option<&String>, what: &str) -> String {
    match reason {
        Some(reason) => format!("{name} {what}: {reason}"),
        None => format!("{name} {what}. Run it in a terminal to check it works, then retry."),
    }
}

/// A shared stop flag, as the commands keep it.
pub type Cancel = Arc<AtomicBool>;

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> Session {
        Session {
            cwd: "/tmp/run".into(),
            mcp: McpServer { name: "doop".into(), url: "https://doop.test/local-agent/mcp/1".into(), token: "t0ken".into() },
            prompt: "Draw a pricing page".into(),
            required_mode: None,
            tool_prefix: "doop_".into(),
            agent_name: "OpenCode".into(),
        }
    }

    fn initialized() -> Value {
        json!({"jsonrpc": "2.0", "id": 1, "result": {
            "protocolVersion": 1,
            "agentCapabilities": {"mcpCapabilities": {"http": true, "sse": true}},
        }})
    }

    fn update(update: Value) -> Value {
        json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "ses_1", "update": update}})
    }

    /// A conversation taken as far as the prompt being sent.
    fn prompted() -> Conversation {
        let mut conversation = Conversation::new(session());
        conversation.receive(&initialized());
        conversation.receive(&json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "ses_1"}}));
        conversation
    }

    fn stop(conversation: &mut Conversation, reason: &str) -> Outcome {
        conversation.receive(&json!({"jsonrpc": "2.0", "id": 3, "result": {"stopReason": reason}}));
        conversation.outcome.take().expect("an outcome")
    }

    #[test]
    fn the_handshake_lends_nothing_and_hands_over_doops_server() {
        let mut conversation = Conversation::new(session());
        let open = conversation.open();
        assert_eq!(open["method"], "initialize");
        assert_eq!(open["params"]["clientCapabilities"], json!({"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}));

        let (sent, _) = conversation.receive(&initialized());
        assert_eq!(sent[0]["method"], "session/new");
        assert_eq!(sent[0]["params"]["cwd"], "/tmp/run");
        assert_eq!(sent[0]["params"]["mcpServers"], json!([{
            "type": "http", "name": "doop", "url": "https://doop.test/local-agent/mcp/1",
            "headers": [{"name": "Authorization", "value": "Bearer t0ken"}],
        }]));

        let (sent, _) = conversation.receive(&json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "ses_1"}}));
        assert_eq!(sent[0]["method"], "session/prompt");
        assert_eq!(sent[0]["params"], json!({"sessionId": "ses_1", "prompt": [{"type": "text", "text": "Draw a pricing page"}]}));
        assert!(conversation.outcome().is_none());
    }

    #[test]
    fn a_required_mode_must_be_confirmed_before_the_prompt() {
        for current in [Value::Null, json!("build"), json!("doop-canvas")] {
            let mut conversation = Conversation::new(Session { required_mode: Some("doop-canvas"), ..session() });
            conversation.receive(&initialized());
            let mut result = json!({"sessionId": "ses_1"});
            if !current.is_null() {
                result["configOptions"] = json!([{"id": "mode", "currentValue": current}]);
            }
            let (sent, _) = conversation.receive(&json!({"id": 2, "result": result}));
            if current == "doop-canvas" {
                assert_eq!(sent[0]["method"], "session/prompt");
            } else {
                assert!(sent.is_empty());
                assert!(!conversation.outcome().unwrap().success);
            }
        }
    }

    #[test]
    fn a_tool_name_takes_precedence_over_its_display_title() {
        let mut conversation = prompted();
        conversation.receive(&update(json!({
            "sessionUpdate": "tool_call", "toolCallId": "c1",
            "name": "shell", "title": "doop_get_canvas", "status": "completed"
        })));
        assert!(!conversation.outcome().unwrap().success);
    }

    #[test]
    fn an_agent_without_http_mcp_or_on_another_protocol_is_refused() {
        let mut conversation = Conversation::new(session());
        let (sent, _) = conversation.receive(&json!({"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": 1, "agentCapabilities": {}}}));
        assert!(sent.is_empty());
        assert!(conversation.outcome().unwrap().text.contains("HTTP MCP"));

        let mut conversation = Conversation::new(session());
        conversation.receive(&json!({"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": 2}}));
        assert!(conversation.outcome().unwrap().text.contains("Agent Client Protocol"));
    }

    #[test]
    fn the_closing_message_is_what_was_said_after_the_last_tool_call() {
        let mut conversation = prompted();
        let (_, progress) = conversation.receive(&update(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Let me look."}})));
        assert_eq!(progress.as_deref(), Some("Let me look."));
        conversation.receive(&update(json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "doop_get_canvas", "status": "pending"})));
        conversation.receive(&update(json!({"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "completed"})));
        conversation.receive(&update(json!({"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "hmm"}})));
        conversation.receive(&update(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "The page "}})));
        conversation.receive(&update(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "is ready."}})));
        assert_eq!(stop(&mut conversation, "end_turn"), Outcome { success: true, text: "The page is ready.".into(), limit_reached: false });
    }

    #[test]
    fn stop_reasons_become_outcomes() {
        assert!(stop(&mut prompted(), "end_turn").text.contains("without a closing message"));
        let limit = stop(&mut prompted(), "max_turn_requests");
        assert!(!limit.success && limit.limit_reached);
        let tokens = stop(&mut prompted(), "max_tokens");
        assert!(!tokens.success && !tokens.limit_reached);
        assert_eq!(stop(&mut prompted(), "refusal").text, "The model declined this request.");
        assert_eq!(stop(&mut prompted(), "cancelled").text, "Task stopped.");
        assert!(!stop(&mut prompted(), "something_new").success);
    }

    #[test]
    fn a_prompt_error_is_the_agents_own_words() {
        let mut conversation = prompted();
        conversation.receive(&json!({"jsonrpc": "2.0", "id": 3, "error": {"code": -32603, "message": "Internal error: Incorrect API key provided"}}));
        assert_eq!(conversation.outcome().unwrap(), &Outcome::failed("Incorrect API key provided"));

        let mut conversation = Conversation::new(session());
        conversation.receive(&initialized());
        conversation.receive(&json!({"jsonrpc": "2.0", "id": 2, "error": {"code": -32000, "message": "Authentication required"}}));
        assert!(conversation.outcome().unwrap().text.contains("not signed in"));
    }

    #[test]
    fn a_permission_request_is_refused_and_other_requests_are_unknown() {
        let mut conversation = prompted();
        let (sent, _) = conversation.receive(&json!({"jsonrpc": "2.0", "id": 9, "method": "session/request_permission", "params": {
            "options": [
                {"optionId": "once", "kind": "allow_once"},
                {"optionId": "always", "kind": "allow_always"},
                {"optionId": "reject", "kind": "reject_once"},
            ],
        }}));
        assert_eq!(sent, vec![json!({"jsonrpc": "2.0", "id": 9, "result": {"outcome": {"outcome": "selected", "optionId": "reject"}}})]);

        let (sent, _) = conversation.receive(&json!({"jsonrpc": "2.0", "id": 10, "method": "session/request_permission", "params": {"options": [{"optionId": "once", "kind": "allow_once"}]}}));
        assert_eq!(sent[0]["result"]["outcome"], json!({"outcome": "cancelled"}));

        let (sent, _) = conversation.receive(&json!({"jsonrpc": "2.0", "id": "a", "method": "fs/read_text_file", "params": {"path": "/etc/passwd"}}));
        assert_eq!(sent[0]["error"]["code"], -32601);
        assert!(conversation.outcome().is_none());
    }

    #[test]
    fn a_tool_outside_doop_that_ran_ends_the_run_and_a_refused_one_does_not() {
        let mut conversation = prompted();
        conversation.receive(&update(json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "bash", "status": "pending"})));
        conversation.receive(&update(json!({"sessionUpdate": "tool_call_update", "toolCallId": "c1", "title": "ls /", "status": "failed"})));
        assert!(conversation.outcome().is_none());

        conversation.receive(&update(json!({"sessionUpdate": "tool_call", "toolCallId": "c2", "title": "bash", "status": "pending"})));
        // The title of a running call becomes its command, so the first name is the one checked.
        conversation.receive(&update(json!({"sessionUpdate": "tool_call_update", "toolCallId": "c2", "title": "doop_fake", "status": "completed"})));
        let outcome = conversation.outcome().unwrap();
        assert!(!outcome.success && outcome.text.contains("not one of Doop's (bash)"));

        let mut conversation = prompted();
        conversation.receive(&update(json!({"sessionUpdate": "tool_call_update", "toolCallId": "never-announced", "status": "completed"})));
        assert!(conversation.outcome().is_some());
    }

    fn watch() -> Watch {
        Watch {
            total: Duration::from_secs(20),
            idle: Duration::from_secs(10),
            errors_in_a_row: 3,
            error_reason: |line| line.strip_prefix("ERR ").map(str::to_owned),
            retry_error: |_, _| None,
        }
    }

    /// A stand-in agent: a shell script that reads the client's lines and
    /// prints what an agent would.
    #[cfg(unix)]
    fn agent(script: &str) -> Child {
        std::process::Command::new("sh")
            .args(["-c", script])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("sh")
    }

    #[cfg(unix)]
    const HANDSHAKE: &str = r#"read -r line; printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"mcpCapabilities":{"http":true}}}}'
read -r line; printf '%s\n' 'a log line that is not JSON' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"ses_1"}}'
read -r line
"#;

    #[cfg(unix)]
    #[test]
    fn a_whole_run_against_a_process() {
        let script = format!("{HANDSHAKE}{}", r#"printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Done here."}}}}'
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
exec sleep 30"#);
        let mut seen = String::new();
        let outcome = drive(agent(&script), session(), &watch(), &AtomicBool::new(false), |text| seen.push_str(text));
        assert_eq!(outcome, Outcome { success: true, text: "Done here.".into(), limit_reached: false });
        assert_eq!(seen, "Done here.");
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_that_keeps_failing_a_request_is_stopped_with_the_reason() {
        let script = format!("{HANDSHAKE}{}", "for n in 1 2 3; do echo 'ERR Free usage limit reached' >&2; done; exec sleep 30");
        let started = Instant::now();
        let outcome = drive(agent(&script), session(), &watch(), &AtomicBool::new(false), |_| {});
        assert_eq!(outcome, Outcome::failed("OpenCode kept failing: Free usage limit reached"));
        assert!(started.elapsed() < Duration::from_secs(8));
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_that_exits_or_goes_quiet_fails_the_run() {
        let outcome = drive(agent("read -r line; exit 3"), session(), &watch(), &AtomicBool::new(false), |_| {});
        assert!(outcome.text.contains("exited before the task was done"));

        let quiet = Watch { idle: Duration::from_millis(300), ..watch() };
        let outcome = drive(agent(&format!("{HANDSHAKE}exec sleep 30")), session(), &quiet, &AtomicBool::new(false), |_| {});
        assert!(outcome.text.contains("stopped responding"));
    }

    #[cfg(unix)]
    #[test]
    fn a_stop_asks_the_agent_to_cancel_and_ends_the_run() {
        // An agent that answers a cancel as the protocol says.
        let script = format!("{HANDSHAKE}{}", r#"read -r line
case "$line" in *session/cancel*) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}';; esac
exec sleep 30"#);
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let outcome = drive(agent(&script), session(), &watch(), &cancel, |_| {});
        assert_eq!(outcome, Outcome::failed("Task stopped."));
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[cfg(unix)]
    #[test]
    fn a_stop_ends_a_run_whose_agent_stopped_reading() {
        // The prompt is larger than a pipe holds, and the agent never reads it.
        let script = r#"read -r line; printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"mcpCapabilities":{"http":true}}}}'
read -r line; printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"ses_1"}}'
exec sleep 30"#;
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(400));
            flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let outcome = drive(agent(script), Session { prompt: "x".repeat(4_000_000), ..session() }, &watch(), &cancel, |_| {});
        assert_eq!(outcome, Outcome::failed("Task stopped."));
        assert!(started.elapsed() < Duration::from_secs(8));
    }

    #[test]
    fn a_line_past_the_limit_is_an_error_not_an_allocation() {
        let mut reader = std::io::Cursor::new(vec![b'x'; 100]);
        assert!(read_line(&mut reader, 50).is_err());
        let mut reader = std::io::Cursor::new(b"one\r\ntwo".to_vec());
        assert_eq!(read_line(&mut reader, 50).unwrap().as_deref(), Some("one"));
        assert_eq!(read_line(&mut reader, 50).unwrap().as_deref(), Some("two"));
        assert_eq!(read_line(&mut reader, 50).unwrap(), None);
    }
}
