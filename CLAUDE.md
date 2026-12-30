# CLAUDE.md

Claude Wrapper — a VS Code extension (macOS only) around a copy of Claude-AI's wrapper server
(`/Volumes/Projects/ninebits/claude-ai/server`). The copy is independent now; port fixes by hand.

## Layout

- `extension.js` — the whole extension (plain JS, no build, no npm dependencies): runs the wrapper's
  code in its own process (no server, no port); the activity bar container `claudeWrapper`, titled
  Projects, with one webview view — the projects as its main list, then collapsible sections History,
  Processes, Subagents and MCP Servers (one view, so VS Code draws no sashes between them: the view has its own —
  drag a section's top border, double-click for the default shares, heights remembered; the
  chat of a project opened from the list starts with its latest conversation (openProjectFolder, `opened`
  of `window.CW`), a conversation chosen in the History switches to the Explorer (openFromHistory); rows of two
  or three lines; header toggles for finished entries and all
  projects, their icons showing the state; a click on a process, a subagent or an MCP server opens its details in an editor preview;
  a subagent's details are a tree under a progress bar, as the CLI shows them: a workflow's phases → its agents
  (queued, working, done, failed; from the workflow_progress of its task_progress events) → an agent's steps → a
  step's input and result; an agent's plan items (TodoWrite, TaskCreate/TaskUpdate) → the steps made for each →
  input and result, or its steps right away; the steps come from the agent's transcript (`server/agent-tasks.js`
  stepsOf, a workflow agent's read when its node is opened), opened nodes stay open through the redraws;
  the History's search box looks through what was said in the sessions — this project's or every one's
  (`server/session-index.js`: an index in the data dir, read further as transcripts grow), in English
  too through the Translator, found English lines shown translated; a found place opens in the preview.
  Claude searches the same index with MCP tools (`server/sessions-mcp.js`, server `session-history`:
  search_past_sessions, read_past_session), registered like any MCP server — `claude mcp add --scope
  user`, through a launcher in the global storage kept pointing to the installed version
  (`server/history-mcp.js`, at each start; once removed by the user it stays removed) — so it is in
  every Claude's MCP list, the chats' and a terminal's; the chats allow its read-only tools
  (`--allowedTools`);
  MCP servers come from the chat's running Claude process and are managed there, otherwise the last
  list seen is shown and can be checked); the chat webview `claudeWrapper.chat` in the secondary side
  bar (in VS Code its gear menu has no MCP part — that is the side bar's). While Claude works, the chat's Stop and a
  project switch ask first: stop now, ask Claude to finish (a wrap-up message), or cancel.
- `server/` — the wrapper's code (Node built-ins only), a copy of Claude-AI's server: routes for the
  chat page and the side bar (`server.js`), called in-process through `server/inproc.js`. Run on its
  own (`node server/server.js`, http://127.0.0.1:3000, `.env` from `config/env.example`) it serves the
  page to a browser — handy for working on the page. Left out of the copy: the test API
  (api-gateway), image generation and its MCP bridge, the Cloudflare tunnel, the terminal, the file
  translation, the vendored Monaco/xterm, the built-in Python voice (tts-local) and the Swift speech
  recognition (stt). The chat's voice comes from the VS Code extension TTS / STT Aloud
  (`ninebits.tts-stt-aloud`, its API) when it is installed: its voice, speed and volume; without it
  the page speaks with the system voice. The microphone is its recording and Whisper recognition
  (hidden without the extension, off while its STT is off); it queues the speaker and the microphone
  among the windows, so the chat's phrases wait for their turn, by priority (questions and permission
  requests first, then messages, then thinking; the same inside the chat's queue, voice `PRIORITY`;
  equal ones wait for each other). While the answer to a question or a permission request is listened
  for, the chat says nothing else and keeps the microphone (no turns for other windows); then "Doing
  it" / "Cancelling", and the queue goes on with the phrase the request cut off;
  headphones or speakers come from macOS
  (`system_profiler`, extension.js `defaultAudioOutput`), as the webview gets no device names.
- `server/public/index.html` — the chat page. In the extension it is loaded right into the webview
  (extension.js chatHtml: a CSP with nonces, `window.CW` = { embed: 'vscode', cwd, lang }); there it
  hides everything but the chat column (VS Code has the explorer, editor, terminal) and moves the
  voice/microphone/settings/account buttons into the chat head after the permission mode; its speech and
  its microphone go through the extension to TTS / STT Aloud (extension.js `aloud`). While it
  speaks, a player over the message box goes by phrases, pauses and stops; thinking is read as it
  comes in, sentence by sentence; a speaker on the message or thinking block under the pointer reads
  that one aloud. The user's message that the answers in view belong to, once scrolled out of sight,
  stays over the log's top as one line (`pinned`); a click scrolls back to it, drawing the earlier
  history first when it is further up than the loaded page (`asked` of `/api/history`).
  The page's settings (speech, microphone, translation, the gear menu) are each window's
  own (sessionStorage); a new window starts with the last ones set anywhere. The history of sent
  messages (⌘↑/⌘↓) is each project's own (localStorage by folder), so each window has its own. Whether spoken phrases
  name the project is one setting for all the windows (localStorage, read at each phrase). Remote Control,
  a switch of the gear menu, makes the running Claude process reachable from the Claude app (Code) or
  claude.ai/code (the CLI's control request `remote_control`, turned on at each process's start while
  the switch is on): a line in the log gives its name, address and connection state, and messages
  sent from there show up as the process takes them (what the CLI puts into the conversation itself —
  a background task's end, `<task-notification>` — is one line with its summary). The account Claude
  Code works under is an icon after the settings' (its e-mail, plan and organization under the
  pointer; its menu signs out or, signed out, in); /login and /logout in the chat and two commands of
  the palette do the same, /login also changes the account. It is the CLI's own `claude auth status |
  login | logout` (`server/account.js`, extension.js `account`), one account for the whole Mac, looked
  at again when the window gets the focus; when it has changed, the chat's waiting process ends, so the
  next message starts under the new one. A session begun under another organization's account is
  refused by the CLI until the user agrees (a button under the error, `--allow-account-switch`).
  A click on an image of the chat or of
  the message being written opens it in VS Code's image viewer (a temporary file, extension.js `openImage`).
  With the Translator extension (`ninebits.translator`, its API; extension.js `translator`) a button
  before the speaker's turns translation on:
  Claude's messages and thinking are shown and spoken translated, the original a click away (the
  thinking only for somebody: as it comes in, sentence by sentence, while its block is open or read
  aloud in this window, else when the block is opened, like one from history; a request nobody waits
  for any more is cancelled); the
  user's messages can go to Claude in English. The preferred language (VS Code's or one of the list) is
  chosen in the gear menu (the page's `language`), for the translation and the voice both: a text with
  words of several languages is read in it, by one voice from start to end; a message that has words of
  it isn't translated (words in quotes and code don't count there: Claude's English thinking quotes the
  user).
- `server/public/vscode-shim.js` — loaded first in the webview: the page's channel to the extension
  (`window.cwHost`) and its `fetch('/api/...')` bridge (messages to the extension, the answer streamed
  back), so the page's code works as it does over HTTP.
- `server/public/i18n.js` — the page's UI language: helpers and the Russian and Ukrainian dictionaries.
- `server/public/lang.js` — `textLang`: whether a text has words of a language, by its letters and
  commonest words (no DOM: easy to check with node's `vm`).
- `config/env.example` — settings for the standalone server only.
- `resources/icon.png` — the extension icon, built by `swift scripts/make-icon.swift` from
  `resources/icon-space.svg` (the picture of babylon-editor's and tts-stt-aloud's icons, label CLAUDE).
- `docs/plans/` — plans of complex work, each with its status at the top; a finished one is moved to
  `docs/plans/completed/` and the references to it are changed. Not in the package.
- `npm run pack` — the .vsix (`@vscode/vsce`, a dev dependency).
- `media/codicons/` — VS Code's icon font for the webview views (copied from the dev dependency
  `@vscode/codicons` by `npm run codicons`; CC-BY-4.0), so their icons and twisties match VS Code's trees.

## The wrapper's code in the extension host

VS Code's extension host is shared with other extensions, so the server's code touches nothing
process-wide there: no `.env`, no signal handlers, no `process.env` edits except `NINEBITS_DATA_DIR`
(its data dir: the extension's global storage). claude and what it runs get `cleanEnv()`
(server/processes.js): without `ELECTRON_RUN_AS_NODE`, `VSCODE_*`, `CLAUDECODE` / `CLAUDE_CODE_*` and
the wrapper's own variables. Every window runs its own copy: its chats' claude runs and a process
registry over the shared `<globalStorage>/.run/processes.json` (merged on write). Logs go to the
extension host's log. Once a day a window's start runs `claude update` in the background (not with
`DISABLE_AUTOUPDATER`).

A chat's claude runs outside the window, in a detached holder process of its own
(`server/run-holder.js`, spoken to over a Unix socket through `server/held-run.js`, which looks like a
ChildProcess to `server.js`). A reload of the page or of the window leaves it working: the new page
asks `/api/chat/attach` for its session's run and gets the message being written and the open prompts,
then the live events; the Subagents list gets the run's working agents back from its last task list
(`background_tasks_changed`, kept by the holder). Without any client for three minutes (a window really closed) the holder ends
claude. When the machine slept (a late tick) the holder stops a working claude with SIGSTOP and lets it
go on once the machine is fully awake and the API's host resolves; the page then hides the retries.

The Processes list covers every Claude Code process on the machine, whoever started it: each one
describes itself in `~/.claude/sessions/<pid>.json` (session, folder, name); `server/processes.js`
tracks them and their descendants, and keeps processes left behind by a finished session so they
can be stopped.

## Conventions

- UI language: English by default, Russian or Ukrainian when that is VS Code's display language.
  User-facing strings are English in the code with the translations next to them: the manifest in
  `package.nls.json` / `package.nls.ru.json` / `package.nls.uk.json`, `extension.js` through
  `vscode.l10n.t` with `l10n/bundle.l10n.ru.json` / `.uk.json`, the page through `tl()` / `tn()` with the dictionaries in
  `server/public/i18n.js` (the language comes in `window.CW.lang`; static markup is translated by
  `i18nDom`). Spoken phrases and their project prefixes follow the language of the message, not the
  UI's (`tlIn(lang, …)`, Russian and Ukrainian in the same file; a missing entry falls back to the
  UI's, then English; a language without a dictionary gets English); a phrase with no words of its own
  (a command, a permission request) is in the language chosen in the gear menu, else in that of the
  user's messages. The server's own messages are English; the page translates them with `tlMsg()`.
  A new string needs its Russian and Ukrainian entries in the matching files.
- Code comments and docs in English.
- Files start with a header comment describing their role — keep them current.
- No build step, no runtime npm dependencies.
