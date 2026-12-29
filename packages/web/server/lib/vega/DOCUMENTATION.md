# Vega module

Vega is a voice assistant that runs inside the OpenChamber server. A client
(desktop, web, iOS) streams its microphone over `/api/vega/ws`; the server
has it recognised and answers aloud, with ElevenLabs first, Google second and
the machine itself last, asks a long-lived Claude session (the manager) what to do, starts agent sessions on this or another OpenChamber host,
and speaks their progress and results back. The client only plays audio and
shows the conversation, the jobs and anything waiting for an answer.

## Ownership

- `runtime.js` owns the WebSocket endpoint and the broker's lifetime. The gate
  is the dictation socket's: opaque origins refused, origin check, UI session
  token or `oc_url_token` when UI auth is on. The path is in both relay
  allowlists (`relay/tunnel-host.js`, `ui-auth/ui-auth.js`).
- `broker.js` owns the conversation: state machine, the single active voice
  client, Gemini tool calls, job events, approvals, sleep and wake. It is the
  only place that decides what is spoken (`injectText`).
- `gemini-live.js` is the raw Gemini Live `BidiGenerateContent` client for
  both endpoints, AI Studio and Vertex AI (`vegaGeminiEndpoint`);
  `fake-gemini-server.js` is a protocol-compatible stand-in used by every test
  and by `scripts/vega-live-probe.mjs` when pointed at it. With
  `script.vertex` it refuses setup the way Vertex does.
- `voice.js` sets up the services that hear and speak and hands them to the
  voice line. `voice-stages.js` keeps the order of one direction (hearing or
  speech): which service is used now, how long a failed one is left alone, and
  the note for the screen. `voice-service.js` sorts a service's error into an
  account problem or a dropped connection, without the key.
- `elevenlabs.js` holds the addresses and single-use codes of ElevenLabs,
  `live-hearing.js` one sentence over a live recognition socket (Scribe or
  Google), `hearing.js` moves a sentence between services, and
  `elevenlabs-voice.js` is the open speech socket. `phone-hearing.js` serves a
  phone that hears by itself. `fake-voice-services.js` stands in for both
  companies in tests.
- `fallback-voice.js` is the voice line: end-of-speech detection,
  the turn decision (`{say, tool}` JSON), paced playback and barge-in.
  `fallback-brain.js` owns the long-lived `anthropic/haiku` session that makes
  the turn decision. `fallback-speech.js` holds the local parts: Turkish
  Whisper sessions from the dictation service, and macOS `say` or Piper
  synthesis to 24 kHz in the voice of the line's language. `runtime.js` wires
  them to the dictation service the server already runs
  (`dictationRuntime.service`).
- `fast-talker.js` owns the "Vega Sohbet" session, a warm session without
  tools that answers a sentence at once or hands it to the brain.
  `reply-stream.js` cuts its text into sentences while it is written and takes
  the `<devret>` block out. `snapshot.js` builds the `DURUM` block it answers
  from.
- `speech-out.js` speaks a line with the service in turn and caches the acknowledgements.
  `gemini-tts.js` makes Google's speech, whole or as a stream of chunks.
- `phone-actions.js` lists everything the brain can do on the owner's phone
  with its approval rule, and is the only place a new ability is declared on the
  server. `phone-bridge.js` carries the calls of the `phone` tool to the phone:
  ids, time limits, choice of phone, cards, undo and the queue.
- `chats.js` owns the chats: `$OPENCHAMBER_DATA_DIR/vega/chats/` with one JSONL
  file per chat, `index.json` (names, the active chat, each one's brain session)
  and `pages/`. It has the interface of the conversation log and passes every
  event on to it. `chat-desk.js` keeps the work cards of each chat and builds what
  a client is told about the chats. `chat-commands.js` reads a said or typed
  wish about them ("yeni sohbet aç"). The broker only moves between them.
- `narrator.js` and `narrator-phrases.js` turn agent events into short Turkish
  lines on fixed thresholds. No model is involved.
- `manager.js`, `manager-prompt.js` and `memory.js` own the manager session,
  its prompts, decision parsing and validation, and the companion-memory read
  and write.
- `hosts.js` reaches OpenChamber hosts, `jobs.js` persists followed jobs,
  `activity.js` turns a job's tool call into a screen line and a card step,
  `job-steps.js` holds the step each job is on, `work-cards.js` keeps the work
  the brain was given as cards with their steps and sub-sessions,
  `nap.js` holds the nap with the lines nobody could hear and the work told during
  it, and writes the sentence said on waking, `nap-notes.js` keeps what the user said during it and writes
  the task with which the brain reads that, `nap-words.js` tells an order to sleep
  or wake from a sentence that only has the word in it,
  `session-list.js` reads the sessions of every host for a client that lists
  them, `session-catalog.js` sends a client every session of every machine and
  what changes in that list, `session-records.js` reads the records behind it,
  `machine-logos.js` finds the logo the owner gave each machine in OpenChamber,
  `session-marks.js` keeps which sessions the owner has looked at from the phone,
  `json-file.js` reads and writes these small files,
  `session-panel.js` opens one session, answers what it waits for, writes
  to it, stops it, names, silences, archives and deletes it, `session-transcript.js` turns its records into the
  messages of a chat, `open-sessions.js` keeps the one each client has open up
  to date, `phone-notices.js` decides what the owner's phone is told
  while the app is closed and `phone-notice-store.js` keeps its settings, muted
  sessions and what was already told, `media.js` finds
  picture and clip paths, resolves them inside the allowed directories and takes the
  files out of a reply, `media-store.js` gives shown and sent files their ids,
  `media-info.js` reads their type, size and length from their first bytes,
  `critical.js` sorts permission requests into `voice`, `conversation` and
  `irreversible` (`classifyPermission`), `approval-audit.js` writes the
  permission audit log, `always-approvals.js` keeps the owner's "always
  approve" rules and `always-approvals-routes.js` serves them to Settings,
  `settings.js` reads the `vega*` settings with defaults. `grounding.js` decides
  whether a user turn asks about the user's own systems, `read-drift.js`
  compares a line Gemini was asked to read with what it said, and
  `conversation-log.js` writes `$OPENCHAMBER_DATA_DIR/vega/conversations/`,
  with the HTML of each page in its `pages/` folder. `pages.js` reads a page out
  of the brain's `openchamber_render` call and checks, masks and budgets it.
  `read-tools.js` owns the read-only tools Gemini calls itself (`list_dir`,
  `read_file`, `search_files`, `git_status`, `service_status`, `open_file`)
  and their path boundary. `openchamber-tools.js` owns the OpenChamber tools
  (sessions, pending questions and permissions, scheduled tasks, settings):
  reads answered at once, writes prepared as actions for the broker's gate.
  `video-review.js` is the client of the video review service on this machine
  (`VEGA_REVIEW_URL`, `http://127.0.0.1:8096`), `video-review-routes.js` serves it
  to the phone and `video-review-notices.js` tells the phone what waits.
  `video-review-sessions.js` ties a video to the session that makes it and passes
  the owner's decision on to that session;
  `fake-review-service.js` stands in for it in tests.
  `turkish-words.js` folds Turkish text into words for matching. `accounts.js`
  reads Claude, Codex and Antigravity accounts with their 5-hour and weekly
  quota on every host (`/api/engines/:engine/accounts`, `/api/quota/:engine`),
  keeps which Claude account Vega's own sessions use per host
  (`$OPENCHAMBER_DATA_DIR/vega/accounts.json`) and prepares the gated switch
  (`POST /api/session/:id/account` for each of Vega's sessions). `vega-home.js`
  keeps one empty "Vega" session per host and project
  (`$OPENCHAMBER_DATA_DIR/vega/homes.json`); every session Vega opens is
  created under it with `parentID`, and an older manager, brain or reader
  session is moved under it once with a `PATCH`. `errors.js`
  turns a failure (quota with its reset time, sign-in, unreachable host,
  timeout, stopped engine, refused permission) into one Turkish sentence and
  reads whether the turn a Vega session just ran failed. Writing and
  sanitizing those settings belongs to the settings registry in
  `packages/ui/src/lib/settings/registry.ts` and `opencode/settings-helpers.js`.

## Client protocol

Text frames are JSON, binary frames are audio: client to server PCM16 LE
16 kHz mono, server to client PCM16 LE 24 kHz.

Client to server: `hello {clientId, platform, capabilities?, device?, origin?}`, `wake {rejoin?}`, `sleep`, `mic {on}`,
`text {text, files?: [id]}`, `utterance {id, text, final, startedAgoMs, nap?}`, `interrupt`,
`approve {jobId, itemId, decision, scope?: 'conversation' | 'today' | 'always', conversationId?, method?}`,
`answer {jobId, itemId, answer, answers?}`, `nap {on, said?, id?}`, `nap.notes.clear`, `grant {conversationId, method}`, `revoke`,
`phone.result`, `phone.undo {id}`,
`chat.new`, `chat.open {id}`, `chat.reset`, `chat.rename {id, name}`,
`chat.archive {id, archived}`.

`hello.origin` is the client's device as the web and desktop clients send it
with a prompt (`../engine/DOCUMENTATION.md`, *Prompt origin*). The iPhone app
sends only `platform` and its name in `device`, which say the same. What Vega
passes on to a session names the device that holds the call (`speaker()` in
`broker.js`); without a call the device stays unknown.
An answer given on a card, in the session panel or from a notification
(`session.reply`) names the device of the client that sent it instead, because
the user wrote it there and Vega only delivered it.

Server to client: `state {state, voiceAvailable, voiceEngine, files, nap: {since, until?} | null, napNotes: true, reason?,
grantAvailable, autoApprove, conversationId?, autoApproveBy?,
autoApproveExpiresInMs?}`, `transcript {role, text, final, id, at, source?, flags?, screen?, page?: {html, images?: [item]}, media?: [item]}`,
`history {lines}` (each line `{id, role, text, final, source?, flags, spoken, at?, screen?, page?, media?}`),
`jobs {jobs}`, `names {names}`, `pending {item}`, `show {jobId, sessionId, hostId}`,
`error {message}`, `audio.flush`,
`activity {id, jobId, hostLabel, kind, label, at}` (kind: read, write,
command, search, web, agent, other, approval; label at most 80 characters),
`job.step {jobId, step: {kind, detail} | null}` (kind: those of `activity`
without approval, and test; detail at most 48 characters, empty for test),
`media {id, jobId, kind: 'image'|'video', url, caption}`. A job in `jobs`
carries its current `step` too, so a client that connects late has it; a client
older than the field keeps showing the status word. A pending permission carries `critical`
(not voice-approvable) and `irreversible` (delete, push to master/main,
deploy, payment: never approved for the conversation), and `approvalType
{kind, tool?, rule?, irreversible}`, what `scope: 'always'` on it would cover;
a client offers "Always approve" only when it is there. A card of the brain's
own call (`jobId: 'vega'`) carries `fields [{label, value}]`, the account, the
people and the content in reading order, with the same in `detail` for older
clients, and `today {recipients}` when "do not ask again today" can be given. `conversationId` goes
only to the client that holds the voice. `voiceEngine` is `gemini` or
`fallback`; a client older than the field ignores it. `voiceStages` says which
service is used: `{hearing: {stage, note} | null, speech: {stage, note}}`, stage
`elevenlabs`, `google` or `local`. `note` is a short Turkish line saying why it is
not the first one, else null; `hearing` is null when hearing stays on the machine.
A Vega or narrator
transcript carries `source` (`gemini`, `manager`, `narrator`, `system`) and
`flags` (`ungrounded`, `ungrounded_weak`, `drift`); both are optional for older servers.
A Vega line with `page` is a page drawn in the conversation and its `text` is the
page's title, so a client that does not know `page` shows the title. The page is
untrusted: a client draws it in the chat's sandboxed frame and ignores its
`sendPrompt` and `submit`. A local picture in it reads `vega-media:<id>`, with its
item in `images`; the client loads it and puts it in as a `data:` URL.
A line with `media` shows files. An item is `{id, kind: 'image' | 'video' | 'audio'
| 'file', name, mime, size, width?, height?, duration?}`: size in bytes, width and
height as shown (after rotation), duration in seconds. The line's `text` is the
caption, or the names joined with `, ` when there is none, so a client that does not
know `media` still says what was shown. No path leaves the server.
A client that draws these lines sends `capabilities: ['media']` and then no longer
gets the older `media` message, which opens a file over the screen.
`state.files` says the server takes files from the user.

Files travel over HTTP, by id (`media-routes.js`, behind the sign-in of `/api`):

- `GET /api/vega/media/:id` streams the file, with `Range`, `HEAD` and an `ETag`
  that changes with the file.
- `POST /api/vega/media {name, size}` answers `{id, offset: 0}`; then
  `PUT /api/vega/media/:id?offset=` with the bytes from there, in as many parts as
  the client likes, answers `{id, offset}` and after the last one `item` too. A part
  that starts elsewhere gets 409 `{code: 'offset', offset}`: go on from there. A new
  part ends an older one of the same file that is still open, because a phone whose
  line dropped is back before the server knows the old connection is dead. The
  finished ids go in `text.files`. At most 200 MB a file. `text.share: true` marks what
  came from a phone's share menu: it does not take the call from the client that has it.
- An error is `{error, code}`: 410 `gone`, 403 `refused` (a key in the text),
  502 `unreachable` (the other machine), 413 `too-large`, 503 `stopped`. A 404 means
  a server older than the route.

Videos of the review service go the same way (`video-review-routes.js`):

- `GET /api/vega/reviews` answers `{waiting, approved, fix, trash, stuck, note_limit}`.
  `stuck` lists work that waits for the owner's help as `{story, title, text}`, with
  an empty `story` when it is about no single video. A
  card has `story`, `title`, `sha` (empty while there is no file), `has_video`,
  `seconds`, `bytes`, `arrived_at`, `turn`, `note`, `at`, `text`, `renewed` and
  `undoable`. `session {hostId, sessionId, title?, hostLabel}` names the session
  it belongs to and is missing when there is none. `question: "publish"` asks
  whether the video goes out, at `publish_at` (Unix seconds) when a time is known;
  without it the owner is asked about the video itself.
- `GET /api/vega/reviews/:story/:sha` streams the MP4, with `Range` and `HEAD`.
- `POST /api/vega/reviews/decision {story, decision, sha, turn, note?, question?}`, with
  `approve`, `fix`, `trash` or `undo`, answers with the new lists. `question` is
  the one the phone showed. The server passes it on and never adds it, so an
  approval from an app that did not ask about publishing carries none. The
  review service leaves such a card in `waiting` with the next `turn`, and its
  session hears nothing.
- An error is `{error, code}`: 403 `phone-only`, 404 `off` (no key file on this
  server), 404 `gone` (the video was replaced), 409 `changed` (read the lists
  again), 400 `refused` (such as a missing note), 502 `unreachable` or
  `unavailable` (the service), 503 `stopped`.

`mic {on: false}` mutes the microphone of the client that holds the voice and
nothing else: the server drops audio that still arrives from it, the sentence
the mute cut off and sentences not yet recognised, and does not go to sleep on
silence until `mic {on: true}` or the next `wake`. Gemini Live cannot take audio
back, so there a second of silence ends the cut sentence instead.
A client coming back after a drop sends `wake {rejoin: true}`, which never
takes the call from another device.
A `transcript` with `final: false` carries the whole text so far under its `id`,
also for the user while they are still speaking. A `user` line that ends with
`final: true` and an empty text is withdrawn: the client removes it.
The local voice line makes these live words by transcribing the unfinished
sentence again every 400 ms of speech, up to three requests at a time, and shows
only the words two successive transcripts agree on, so the text grows without
jumping back. Gemini Live sends its input transcription after the speech ends, so
with that engine the user's line appears in one piece.
A client that recognises speech itself sends `capabilities: ['utterance']` and
`utterance` messages in place of audio. `final: false` carries the live words,
and `startedAgoMs` how long ago the user began to speak. The server alone
decides which earlier sentence it goes on with. A final utterance with an empty
text was noise. Vega's lines then also carry
`turn`, the id of the utterance they answer, and the sources `talker` for the
fast answer and `ack` for the short line that covers a wait. A `vega` line can
be withdrawn as a `user` line can, when the sentence it answers went on before
the line was heard. Without the capability nothing in the protocol changes.
A phone that sends `utterance` can have its sentences recognised better than it
does itself, and then sends those words as the final `utterance`:

- `hearing.token {id}` brings `hearing.token {id, url}`: a ready ElevenLabs
  address with a code that works once, for about 15 minutes. The phone sends its
  sound straight there; the API key stays on the server.
- `hearing.start {id}`, then PCM16 at 16 kHz as binary frames, then
  `hearing.end {id}` brings `hearing.text {id, text}` from Google.
  `hearing.cancel {id}` drops the sentence.
- A failure of either is the same message with `error: {account, reason}`.
  `account` means asking again soon will not help (credit, plan, key).

A client that can check the owner's face sends `capabilities: ['confirm']`. A
spoken yes to a card of the brain then brings `approve.request {itemId}`: the
client runs the check and sends `approve` itself, or nothing.
A server that opens sessions says `sessionPanel: true` in `state`. The client
sends `session.open {hostId, sessionId}` and gets
`session {hostId, sessionId, hostLabel, title, status, updatedAt, lines, pending,
failed?, message?}`. `lines` are the last three replies, `pending` is the same
item the cards show, and `failed` is `unreachable` or `missing` when there is
nothing to show. `session.reply {hostId, sessionId, itemId, ...}` answers it, a
question with `answers` and a permission with `decision`, `method` and `scope`;
one sent for the other kind is refused. The server reads the machine again before
and after an answer, and the `session` it sends back carries
`answer {itemId, result, message?}`: `sent`, `gone` when the session no longer
waits for it, or `failed`. What Vega holds itself is answered by the same code as
its card. A permission it does not hold passes only once, never for today or
always.

A server where a session can also be read as a chat and written to says
`sessions: true` in `state`, next to `sessionPanel`.

- `session.watch {hostId, sessionId}` brings `session` at once and again whenever
  a turn starts or ends, a prompt arrives, a question or permission changes, or
  its machine comes back. A client watches one session at a time;
  `session.unwatch` ends it.
- A watched `session` has the fields above, with empty `lines`, and `project`,
  `hasOlder` and `messages`: the last 30 of both sides, oldest first.
  `{id, role: 'user', at, text, files}` is a prompt with the names of its files.
  `{id, role: 'assistant', at, parts}` is everything the session said until the
  next prompt, as parts `text {text}`, `steps {count, seconds}`,
  `failure {text}` and `stopped`. Its `id` is that of its first record, so it
  stays while the turn grows. A client skips a part it does not know.
- With `failed`, and in the answer to `session.reply`, `messages` is absent and
  the client keeps what it shows. An unreachable machine says so within 5 seconds, and
  its open session is tried again every 10 seconds until it answers.
- `session.send {hostId, sessionId, messageId, text}` writes to the session and
  `session.stop {hostId, sessionId}` ends its turn. Each is answered by
  `session.done {hostId, sessionId, action, messageId?, ok, message?}`. The client
  makes `messageId` in the ascending `msg_` format of OpenChamber's own prompts,
  and after a dropped line sends the same id again until it is `ok`. The agent is
  told the device it was written on.

A server that can also tell an answer while it is written, and what its steps did,
says `sessionLive: true`. A client that sends `session.watch` with `live: true`
gets the following; one that does not gets what is above, unchanged.

- A `steps` part has `steps`, one row per call: `{id, messageId, kind, text,
  status: 'running' | 'done' | 'error', seconds?, hasOutput?, diffs?, child?, note?}`.
  `diffs` is `[{file, additions, deletions, lines, count}]` with the first 12
  lines; `child` is the session the call opened on the same machine. Calls the
  user has no use for have no row and are not counted.
- An `image {name, messageId, n}` part follows the text that names it, and a
  prompt has `images [{n, name}]` next to `files`.
- `session.live {hostId, sessionId, messageId, at, keep, append?, steps?, parts}`
  changes the last message, at most every 100 ms. Its first `keep` parts stay,
  `append` continues the text of the last of these, `steps {count, seconds, keep,
  steps}` replaces its rows after its own first `keep`, and `parts` follow. A
  `messageId` the client does not show last begins a new assistant message. When
  `keep` does not fit what it shows, the client watches again.
- `session.step {hostId, sessionId, messageId, stepId, part: 'output' | 'diff',
  file, from}` is answered with the same keys and `ok`, `text`, `next` (where the
  next page starts, or null) and `command` or `path`; or `ok: false` and
  `message`. An answer is at most 64 KB.
- With `hasOlder`, a session tells `older`: the place where its history goes on.
  `session.older {hostId, sessionId, from}`, with such a place, is answered with
  the messages before it (at most 30 and 512 KB), `hasOlder` and the next
  `older`; or with `ok: false` and `message`.
- `session.image {hostId, sessionId, messageId, n}` is answered with `item`, a
  file as in `media`, or `ok: false` and `message`.

A server whose clients can set a session's model, effort, permission mode and
account, attach files and have messages wait says `sessionComposer: true`
(`session-composer.js`). All of it is kept by the session's own machine, so
OpenChamber shows the same.

- `session.watch` with `composer: true` also brings `session.composer {hostId,
  sessionId, engine, model {providerID, id}, effort? {id, label}, mode? {id,
  label, detail, isRisky}, account? {id, label}, queue [{id, messageId?, text,
  files, isSending}]}` at once and whenever it differs. A choice made in an
  OpenChamber window raises no event that reaches the bridge, so
  `composer-watch.js` reads it again every 4 seconds while the session is open.
- `session.options {hostId, sessionId?, directory?}` is answered with the same
  keys, `ok` and `engines [{id, label, state, defaultMode, defaultEffort?, modes,
  models [{id, providerID, name, efforts}]}]`. The machine's own list decides what
  can be chosen; `composer-words.js` only holds the Turkish words for it.
- `session.accounts {hostId, engine}` is answered with `accounts [{id, label,
  isDefault, isSignedIn?}]`.
- `session.choose {hostId, sessionId, messageId, model?, effort?,
  permissionMode?, accountId?, method?}` changes what it names. A mode with
  `isRisky` needs `method: 'faceid'`, and the bridge refuses it otherwise. A mode
  the machine does not describe counts as risky.
- `session.send` with `waits: true` may have `attachments`, ids of files sent
  through `/api/vega/media`. While a turn runs, or other messages wait, the
  message goes to the machine's queue and `session.done` says `isQueued: true`.
  The queue keeps the `messageId` and sends the message under it, so the same id
  again changes nothing.
- `session.unqueue` and `session.sendNow {hostId, sessionId, messageId, itemId}`
  delete a waiting message, or end the running turn and send it first.

Files go from this server to the session's machine in parts of 4 MB
(`session-attachments.js`) and continue at the byte that machine has after a cut
line. The machine makes the id and the folder; the name only labels the file.

A server that opens sessions for the phone says `sessionCreate: true`
(`session-starter.js`).

- `session.places {hostId}` is answered with `projects [{path, label}]` and
  `model? {providerID, id}`, the one to start with when the phone has no last
  choice. `session.options` with a `directory` also says `isRepository`.
- `session.create {hostId, sessionId, directory, isSeparate?, model, effort?,
  permissionMode?, accountId?, method?}` opens the session and is answered with
  `session.done` and `action: 'create'`. The phone makes the `sessionId`, a UUID,
  and sends it again when it heard nothing. An id the machine already has is
  answered with `ok` and opens nothing, so two taps open one session.
- `directory` has to be one of the machine's projects. `isSeparate` opens the
  session in a new worktree named after the id, which a second try finds again.
- The account has to be signed in. Without an `accountId` the machine's default
  one is checked the same way. The bridge never takes another account, and it
  deletes a session that the machine opened on another account or mode.
- A risky mode needs `method: 'faceid'`, also when it is the machine's default.

A server that lists every session, also the old ones, says `sessionCatalog: true`.

- `sessions.all {have: {hostId: revision}}` starts the list and `sessions.all
  {on: false}` ends it. `have` names the revision of each machine's list the
  client already keeps.
- `sessions.machines {machines: [{id, label, logo}]}` comes first and names every
  machine. Each machine then answers by itself. It comes again, without the lists,
  when a logo changed. `logo` is the owner's choice in OpenChamber as it is stored
  there (`icon:<id>`, `letter`, `dot:<color>`) or `default`.
- `sessions.page {hostId, label, online, readAt, revision, from, total, sessions}`
  is a machine's whole list, newest first, 200 rows at a time. The client shows
  it once it has `total` rows.
- `sessions.change {hostId, label, online, readAt?, revision?, sessions, gone}`
  replaces the rows in `sessions` and removes the ids in `gone`. A machine
  that is away has `online: false`. Without a `revision` this server has never
  read it, and the client keeps the list it stored.
- A row is `{id, title, status, asks?, updatedAt, project, model, engine, parentID?,
  muted?, unread?}` with status `running`, `waiting`, `error` or `done`. `asks` says
  what a waiting session waits for, `approval` or `answer`. The parent may be missing
  from the list. Steps come with `sessions {hosts}` as before.
- `session.rename {title}`, `session.unread`, `session.mute {muted}`,
  `session.archive` and `session.delete {confirmed: true}`, each with `hostId`,
  `sessionId` and `messageId`, are answered by `session.done` with `action`
  `rename`, `unread`, `mute`, `archive` or `delete`. A machine that does not
  answer within 5 seconds gives `ok: false`, and the order is dropped.

In a text that is still open, the last word goes out only as far as it is plain
letters or digits; from the first sign a key or password may go on with
(`sk-`, `gho_`, `://`, `eyJ`) it is held back in every form, so half of a key never
leaves the server.

A client that draws questions sends `capabilities: ['questions']`. After `hello`,
on a change of chat and whenever it changes it gets `question {item}`, what Vega
itself asks in the active chat, or `null`. The item has `jobId: 'vega'`, `kind:
'form'`, `title` (the question) and `detail` (its context, may be empty). It and a
job's pending form carry `questions [{key, title?, text, options: [{value, label,
description?}], multiple, custom, required?, url?, when?: [{key, op, value}]}]`;
`custom` allows an answer of the user's own, and `when` asks a question only after
an earlier answer that is (`eq`) or is not (`neq`) the value. The client answers with
`answers {key: value | [value]}` and the same in words in `answer`, which is all an
older client sends. The line that reads a question out carries `asks: <item id>`, so
the client shows the card instead of it. The answer comes back as a user line with
`reply {id, questions: [{question, answer}]}`. Without the capability the question is
only the line, as before.
A client that draws work sends `capabilities: ['work']`. After `hello` it gets
`work {cards}` and `sessions {hosts}`, then `work.card {card}` at every change of
a card and `sessions {hosts}` when a list changed. A card is `{id, title, status,
startedAt, endedAt?, steps, dropped?}`, with status `queued`, `running`,
`waiting`, `done`, `error` or `stopped`; a step is `{id, text, status, steps?}`
and holds `steps` when it is a sub-session. A sub-session's step, or its card when
it has one of its own, says where it is with `hostId` and `sessionId`. A card with status `withdrawn`
carries only its `id` and is removed. `dropped` counts early steps left out. A
host is `{id, label, logo, online, sessions}` and a session `{id, title, status,
asks?, parentID?, step?, stepKind?, updatedAt}`; `stepKind` is the kind of its step
(`read`, `write`, `command`, `search`, `web`, `agent` or `other`). An unreachable host
is listed with `online: false`. A client without the capability gets none of these messages.
A client that acts on its phone sends `capabilities: ['phone']` and its name in
`hello.device`. After `hello` it gets `phone.cards {cards}`, then `phone.card
{card}` at every change and `phone.call {call: {id, action, parameters,
issuedAt, describe?, approved?}}` for work. It answers `phone.result {id, ok,
done?, time?, data?, card?: {title, detail, fields, undo}, error?: {code,
message}}`. `describe` asks for the words of the approval card and changes
nothing; when the id already ran, the client answers with that result and
`done: true`. `phone.cancel {id}` says nobody waits any more. The error codes
`permission`, `unsupported`, `background`, `unknown`, `invalid` and `ask` have a
meaning here (`phone-bridge.js`), any other is passed on in its own words;
`ask` means the phone found a reason to ask the owner first, such as invited
people. A card is `{id, action, at, title, detail?, state, undo}` with state
`done`, `undone`, `queued`, `failed` or `permission`. An `undo` call has the
card's id in `parameters.id`. A client without the capability gets none of these.

A client that shows several chats sends `capabilities: ['chats']`. After `hello`,
before `history`, and at every change it gets `chats {activeId, chats: [{id, name,
lastLine, usedAt, archived, empty, state}]}`, the most recently used first, with
state `idle`, `running` or `waiting` (for an answer of the user). What happens in
a chat that is not on the screen comes as `chat.notice {chatId, name, kind:
'result' | 'approval', text}`; the line or card itself is there once that chat is
opened. All clients share the active chat. When it changes every one of them,
also without the capability, gets `history`, `work`, `phone.cards` and `jobs`
of the new one, so an older client simply shows the latest chat. A `history`
line with `mark: 'reset'` is the divider of a context reset; its `text` says so
for clients that do not know `mark`.

Claude Code drops a tool call after 60 seconds (measured on 2026-12-23), so the
bridge answers the brain within 45. A change or an open card goes on without it
and leaves a card; a read fails.

`state.phoneNotices` says whether this server can send notices to a phone. A
client that sends `capabilities: ['notices']` then gets `notices {settings,
muted: [{hostId, sessionId}]}` after `hello` and at every change. It changes them
with `notices.set {settings}` (only the keys it names) and `notices.mute {hostId,
sessionId, muted}`, and reports what it shows with `notices.screen {active,
hostId?, sessionId?}`: no session means Vega's own chat, `active: false` a phone
that is locked or in another app. The app registers its APNs token through
`POST /api/push/apns-token` with `app: 'vega'` and a `pushKey`. The `data` inside
the sealed part of a notice has a `kind` and what a tap opens:

| `kind` | More `data` | A tap opens |
| --- | --- | --- |
| `permission`, `question` | `hostId`, `sessionId`, `itemId`, `canReply` | the open request of that session |
| `finished`, `failed`, `started` | `hostId`, `sessionId` | that session |
| `undelivered` | `draft` | Vega's chat with the text ready to send |
| `account` | `hostId` | the accounts |
| `offline` | `hostId` | the machines |
| `several` | none | the session list |
| `agent` | `hostId`, `sessionId` | the session whose agent used its notify tool |
| `review` | `story`, `sha`, and `hostId`, `sessionId` when the video has a session | that video, over its session; the session list in an app that does not know the kind |
| `stuck` | none | the session list |

A page that waits for an answer is a `question` without `itemId`; it can only be
answered in the session.

`at` is the server's clock in milliseconds: when a line was first sent, or
written for a history line. Clients place job cards between lines by it, so
lines and jobs (`startedAt`) are ordered on one clock.

A client that knows the nap sends `capabilities: ['nap']`. While Vega naps,
`state.nap` has the start and, for a timed nap, the end; it is `null` while Vega
is awake and absent on a server without the nap. `state.state` keeps its own
meaning, so a client that ignores `nap` still works. It is `speaking` whenever
Vega says something during the nap, and `question` keeps coming while the owner is
in the call. `nap {on}` starts or ends it from any client. A line written during it carries `napping: true`, live and
in the history. Such a client looks for the order to wake itself. It turns speech
into text on the device and sends no audio meanwhile.

`state.napNotes` says that the server writes down what is said during a nap. Only
then does a client send it: `utterance` with `final: true` and `nap: true`, resent
until the line `said-<id>` comes back. Such an utterance is always a note, also
when it arrives after waking, and `startedAgoMs` puts it at the time it was said.
The line comes back with an empty text when the note was deleted or did not fit.
`nap {on: false, said, id}` carries the waking sentence, and `nap.notes.clear`
deletes the notes. A server without `napNotes` never gets nap speech. A `wake` without `rejoin` from a client that lacks the
capability ends the nap, because its call button is the only one it has.

## Invariants

- A prompt written to a session arrives once: its machine takes a `messageId` once,
  and the 409 `ConflictError` it gives the second time counts as sent. Any other 409
  is a failure.
- A session opened as a chat never touches Vega's own chats: nothing of it reaches the
  brain, the conversation log or the narrator. Vega's hidden brain sessions cannot be
  opened, written to or stopped this way.
- Secrets are masked in both sides of a session's messages before they leave the server.
- A question card comes only from a `<soru>` block of the brain or the fast session
  (`questions.js`) or from the form of a job or of the brain; a question mark in the
  text makes none.
  The first line of the block is the question, `- label | description` lines are its
  options and other lines its context. A question without options stays open.
- `open-questions.js` keeps at most one open question per chat, in the conversation
  log, so it survives a restart. Any answer, spoken, written or tapped, closes it, as do a new
  subject, a context reset and twelve hours. A sentence that already waited behind the work the
  question came from closes it too, once that sentence is answered (`overtaken`). During a nap with the call closed it is held back.
- The brain is told to ask with the block, but an engine may still open a form
  (`AskUserQuestion`). `askBrainForm` shows it as the same card and the answer returns to
  the form, so the brain goes on where it stopped; the narrator says nothing meanwhile.
  A form is held only while the owner is in the talk. At the end of the call, also during a nap, a
  change of chat or new work the brain is stopped, so a form nobody answers never blocks
  it. The card stays, and its answer then starts a turn with the question in it.
- An answer to the fast session that ends up with the brain carries the question and the
  request before it (`withTalkBefore`), since the brain saw neither.
- An app that came back and said nothing yet may answer a question, unless another
  device is in the talk.
- Answering a question approves nothing: a permission keeps its own card and check.
- What a client sends before the broker is attached (its `hello` comes the
  moment the socket opens, while settings are still read) is held and handed
  to the broker in order. A socket that closed meanwhile never reaches it.
- A spoken line reaches the user only through `injectText`. While voice is live
  it is queued and sent as one Gemini turn when the model is silent and the user
  has not spoken for 1.5 s; otherwise it goes to the transcript. The start line
  of a delegated job skips the 1.5 s wait, because Gemini calls `delegate` only
  after the user's turn ended; speech heard after the call brings the wait
  back. While asleep,
  only an outcome, a question or a permission wakes Gemini; a progress,
  milestone or "this will take a while" line goes to the transcript.
- The honesty log counts only claims the model makes on its own. A line the
  broker injected (a manager summary, a narrator line) is a real result and is
  never counted.
- Gemini never answers a question about the user's own machines, projects,
  sessions, files or past work from its own knowledge. `systemQuestionLevel`
  rates a turn `strong` (a host, project, job or the user's past work is
  named, or a system word comes with a sign of ownership or state) or `weak`
  (softer signals only). When a `strong` turn starts to be answered without a
  tool from `GROUNDED_TOOLS`, the broker drops the audio from the first chunk
  on, sends `audio.flush`, marks the line `ungrounded` and, once the turn ends,
  sends a `[SİSTEM]` correction with the question again. A `weak` turn is never
  cut off; it is only marked and logged `ungrounded_weak`. One check per user
  turn; a grounded tool call in the same turn cancels the correction. The read
  tools, `explain_file` and `show_media` are in `GROUNDED_TOOLS`, and the
  correction points a read question at the read tools before `delegate`.
- Every injected line Gemini reads is compared with its transcript; more than
  a quarter of the words added or left out, or a changed number or name, marks
  it `drift`, and the log keeps both texts. A `turnComplete` that arrives before
  any output of an injected line closes Gemini's earlier tool-call turn, not the
  line, and is skipped once.
- The conversation log is one owner-only JSONL file a day, kept 14 days and
  50 MB in all. Before writing, every string in the event, nested tool
  arguments included, is masked: keys known by their shape (Google, OpenAI,
  GitHub, Slack, JWT, AWS), values after secret-sounding names in `k=v`,
  `k: v` and JSON form, `Authorization`/`Bearer`, `--password`/`--token`, a
  glued `-p<password>` and the password in a URL (`postgres://u:p@host`). A
  field named like a secret is hidden whole. The same `maskSecrets`
  (`secret-mask.js`) masks read tool results.
- Once a job asks a question or a permission, the narrator drops its pending
  progress and long-job lines for it: the job is waiting, and those lines
  would talk over the user's answer.
- "The user is speaking" comes from Gemini's input transcription, never from raw
  microphone frames: clients stream silence continuously, so frames would block
  every injection and every sleep.
- `delegate` gets its tool response at once (`{started, request_id}`). A result
  never waits on a pending tool call, because a call id dies with the Gemini
  connection on sleep or reconnect.
- Voice approval is an allow-list (`isVoiceApprovable`). It also needs the item
  to be the one read last, still pending, and a user speech turn after the read.
  A voice approval is always `once`. Anything else answers
  `ekrandan onay gerekiyor` and waits for the screen button.
- The conversation grant (G3): a `conversationId` is made when a wake leaves
  `asleep` and survives Gemini reconnects, goAway and the fallback switch.
  Sleep, the voice turning off for good, the speaking client taking over or
  leaving end it through `endConversation`; the grant also drops the moment
  the speaking client's socket closes, on the `sleep` tool, on `revoke` from
  any client, and after 60 min or 200 approvals. `grant` (or `approve` with
  `scope: 'conversation'`) is taken only from the speaking client, for the
  current conversation, while voice is on, and never on a LAN-exposed server
  without UI auth. The server cannot check Face ID; it trusts the
  authenticated socket as it does for a screen approval. While the grant
  holds, a request that is not `irreversible` is answered `once`; only after
  the host took the reply is it said (one line, later ones within 10 s in one
  line per host, without waking or keeping Gemini awake) and logged. Cards
  already waiting are not approved. A failed reply leaves the card.
- Always approve (G27): `approve` with `scope: 'always'` answers the item and
  saves a rule for its `approvalType` in `$DATA/vega/always-approvals.json`
  (0600). The rule outlives the conversation and holds for every device, until
  `DELETE /api/vega/always-approvals/:id` (Settings › Vega) removes it. The type
  is the kind of write Vega makes (`send_to_session`), or the tool a job asks
  for. An irreversible type also carries `rule`, every reason joined with `+`:
  for a command all classification rules it matched (`delete-rm+git-push-force`),
  for Vega's own writes `delete`, `push`, `deploy`, `payment` and `unattended`
  (the target runs tools without asking). A rule in `critical.js` names the program
  and its action (`deploy-kubectl-delete`), never a family of actions, because
  one "always approve" lets all of its commands through; `git-push-main` and
  `remote` are added when the target is main or another machine. Only the same set of reasons matches,
  so always approving `rm` covers neither a deploy nor `rm x && git push -f`,
  and the ordinary and irreversible forms never cover each other. For an
  ordinary shell command `rule` is the programs it runs (`cd+ls`; also
  `redirect` when it writes a file, `sudo`, and each variable it sets, `PATH=`); a later command is covered when each of its programs
  was always approved. An item has no
  `approvalType`, so no "always approve", when its content is not on the card
  (scripts, playbooks, `$CMD`, inline code), when it pays or sends an HTTP
  DELETE, when it matched the owner's critical
  patterns, and when it denies a permission. If the rule or the reply fails, the
  `error` message carries `itemId` and the item keeps waiting. It is
  checked before the grant, is not counted on it, and is taken under the grant's
  condition: never on a LAN-exposed server without UI auth, where saved rules
  also do not apply. Other waiting requests of the type are answered with it.
  Permission modes: the rule answers what reaches Vega. A session that asks
  nothing (bypass) is unaffected; one that asks through `permission.asked` is
  answered here. A future gate that stops a tool before it runs must ask
  `alwaysApprovals.covers(permissionType(...))` before it opens a card (a null
  type is never covered). An action that would switch a session to bypass must
  not offer "always approve". The clients no longer send `scope:
  'conversation'`; the grant stays for older ones.
- The brain asks before it acts for the owner towards others. Its session is
  guarded (`../engine/DOCUMENTATION.md`, *Guarded sessions*), so a mail, an
  invitation, a delete, a payment, a lock or a bulk change arrives here as
  `permission.asked` with `metadata.guard`. `owner-asks.js` holds it and
  `guard-card.js` words it; the client gets an ordinary `pending` item with
  `jobId: 'vega'`, `critical` and `irreversible`, which every client since the
  first iPhone build can show and answer. A phone action that Vega can take back
  also carries `undoable`, so the card does not call it final. The conversation grant and "always
  approve" never answer it. A spoken no refuses it. A spoken yes asks a client
  with the `confirm` capability for the owner check, and sends any other client
  to the screen. The card outlives a locked phone, a lost line and another
  device taking over, and Vega does not fall asleep meanwhile. Ending the talk,
  half a day without an answer and a server restart refuse it. A phone that comes back may
  answer it unless another device is talking. Any other permission request of
  the brain is refused, as before.
- The phone: the engine tool `phone` is listed only for the brain's session
  (`agent-tool/runtime.js`). A read runs at once. A change runs without a
  question only when the brain says the owner asked for it and the turn began
  with the owner's own words; a turn that a sub-session's report started has no
  such wish. Deletes, links that start work inside an app, records with invited
  people and everything from the sixth change of a turn on always ask. The card
  is the one of a guarded call, so a spoken yes needs the owner check.
- A phone call keeps one id for its whole life, the agent's own call id. The
  phone keeps the ids it ran and gives the first answer back, so a call sent
  again after a lost line runs once. A change whose phone left before it answered
  goes to the queue for that same phone only.
- A change with no phone connected waits in `$DATA/vega/phone-queue.json` (0600)
  for a day, at most 50, and is asked about when a phone connects. Timers,
  contacts and the clipboard do not wait.
- Contacts, location and places reach the server only as the answer to one
  call. The log keeps their cards without `detail`, the audit log only the
  action's name.
- Do not ask again today: `approve` with `scope: 'today'` answers the card and
  saves its scope in `$DATA/vega/today-approvals.json` (0600) until midnight in
  Turkey. `today-approvals.js` computes the scope from the call, never from the
  client: the same host, connector tool, rule and account fields, and for a mail,
  an invitation or a share exactly the same people. There is no scope, so no
  such button and an `error` for a client that sends it anyway, for payments,
  locks, bulk changes, deletes other than a move to the trash, and calls that do
  not name everyone they reach, such as a reply. It is taken under the grant's
  condition, and the audit log gets `today_granted`. The server cannot check
  Face ID: `method` is what the authenticated client says.
- A brain never opens unguarded: when the host does not confirm the flag,
  because its OpenChamber is older, `createBrainSession` fails.
- Activity rows (G4) are screen-only: one per `session.tool.called` of a
  followed job and one per automatic approval. They never reach `injectText`.
- A job's card names its current step (`job-steps.js`), worded by the client in
  its language. A step stays at least 2 s, and 4 s after its tool ended; with
  none, the card says only that the job runs. Of a shell command the step holds
  the program and its subcommand, never the arguments, which may hold a
  password in a form `maskSecrets` does not know.
- The text of a card step and of a listed session's step is one of the fixed
  Turkish lines of `stepText` (`activity.js`). It never holds a command, a path
  or an argument: these lines also show on a locked phone. Titles go through
  `maskSecrets`.
- `work.card` carries the whole card. A client replaces what it has under the
  `id`, so a lost message costs one update and never leaves a card wrong.
- A card opens when a sentence goes to the brain and is saved when it opens and
  closes. A card read back open after a restart is `stopped`: nobody follows
  its session any more.
- A session answers sentences that came during a turn within that turn or the next, and says
  nothing about which. Once it has been idle for 10 s, the cards given before its last
  turn ended close with the outcome of that turn, when the next work comes.
- Work goes on after the call ends. Its card then follows the brain session
  until that session ends, as does work still queued in it.
- `/api/sessions/summary` is read only while a client with `work` is connected,
  and at most every 2 s per host.
- Media (G5) opens from `show_media`, from a picture or clip a job's write
  tool produced (sent after `session.tool.success`), and from paths in a
  tool's output or a finished job's last message. Only this server's files
  open: the path and every allowed directory (the job's directory, this
  server's projects; for `show_media` also the local jobs' directories) are
  resolved through symlinks before the containment check, and the file must
  be a picture or clip by its resolved name. `url` is `/api/fs/raw` with that
  directory; the client adds its URL token. A file on another host is refused
  in v1. A job's file opens once. `show_media` gets `scheduling: 'SILENT'`
  when it opened and the broker says only `Ekranda açtım.`.
- Files in the conversation: the brain shows one with
  `<dosya makine="…" ad="…">path</dosya>` in its reply, a Markdown picture with a
  local path, or `file.open`; a finished job's or sub-session's last message counts
  too. `media-store.js` resolves the path like `read-tools.js` does (the folders Vega
  may read, on any host, never a denied name) and gives it an id; a request resolves
  it again, so a link put in its place later is refused. A text file with a known key
  format in it is refused whole, not masked. An HTML or SVG file becomes a page. A
  file already shown since the user last spoke is not shown again.
- Shown files stay where they are. `vega/media/` keeps the index, what the user sent
  (`in/`) and what the brain made only to show (`out/`, named in its brief): two
  weeks, at most 1 GB, and gone with the conversation's history.
- Files are streamed in both directions, also from another host; only the heads of
  pictures and clips and text files up to 20 MB are read into memory.
- OpenChamber tools (G11) see every session on every host, not only Vega's
  jobs: `/api/sessions/summary` for the list and live state, `/api/form` and
  `/api/permission/request` scoped to the session's directory for what it
  waits on, `session.messages` for its last answer, `projects.list` and
  `schedule.list` for scheduled tasks, `/api/config/settings` for settings.
  Reads are masked and need no approval. A write (`answer_question`,
  `reply_permission`, `send_to_session`, `run_scheduled`, `toggle_scheduled`,
  `change_setting`) runs only through the broker's `authorizeWrite`: with the
  conversation grant at once, counted on the grant and said in one line, or at
  once by an always-approve rule,
  otherwise as an action card (`pending` with `jobId: 'vega'`) that only the
  owner's `approve` for its id and conversation runs, once. No voice tool
  approves it. Approving an irreversible permission of another session asks
  every time and never opens the grant, and so does a message or answer that
  asks a session to delete, push, deploy or pay, or one to a session whose
  permission mode runs tools without asking or cannot be read. Deleting or
  archiving sessions and tasks and creating or editing tasks have no tool;
  `change_setting` takes only appearance, notification and voice keys. A spoken answer is matched to an option by number,
  by label, or by a phrase only one label holds; a field that takes free text
  gets the words otherwise, and nothing is sent until every required field is
  answered.
- Plain reads (G10) never reach the manager: Gemini calls a read tool and says
  its result, about 1.3 s after the user stops. Every host, this one included,
  is read through its own API (`/api/fs/list`, `/api/fs/raw` with a byte
  range, `/api/fs/find-in-files`, `/api/git/status`, `file.open`). A path is
  a full path or starts with a root's name, and must sit inside one of the
  host's roots: its projects, Vega's job directories on it, `vegaVaultDir` on
  this host and `readRoots` from `vega-hosts.json`. Any path segment that
  names a key store or secret file (`.ssh`, `.gnupg`, `.aws`, `gcloud`,
  `Secrets`, `.env*`, `*.env`, `.envrc`, `*.pem`, `id_rsa`, `secrets.*`,
  `voice-keys.json`, `vega-hosts.json`, OpenChamber's key files and its own
  `settings.json`, and the like) is refused, and such entries are left out of
  listings and search results. The roots and the path are checked with their
  symlinks resolved: by this host, or by a remote host's `/api/fs/realpath`;
  a remote server without that route is refused, and the resolved path is the
  one read. A Windows host's roots take `\` or `/` after the root name. A read is at most 6 KB and 40
  lines, the line a byte window cut is dropped, binary files are refused and
  secrets in the text are masked before Gemini sees it. Listings stop at 60
  entries, searches at 30 files, and every list answer carries `count` and
  `truncated`, so the number is never the model's own count.
  `service_status` runs only on this host (`launchctl list` on macOS,
  `systemctl show`/`is-active`/`status` on Linux, system then user, `sc.exe
  query` on Windows); a name that matches nothing answers `known`, the host's
  service names, for one retry. Every result
  goes to the conversation log as `tool_result`, masked. File contents go to
  Gemini; that is the user's choice for the free tier.
- `explain_file` is for a read that needs judgement ("bu log ne diyor"). It
  answers at once and silently like `delegate`; the narrator says a start
  line, the broker reads the file with `read_file` (tail by default) and asks
  the reader, a separate long-lived `anthropic/haiku` session without tools
  (`Vega Okuyucu`, replaced after 10 turns), and injects its answer.
- `$DATA/vega/auto-approvals.jsonl` (0600, rotated at 5 MB, one old file) logs
  `grant`, `revoke`, `expired`, `auto_approved`, `irreversible_blocked`,
  `always_granted`, `always_revoked` and `today_granted`
  with the command or path, secrets masked, never file contents.
- Sessions Vega opens, the manager's included, are created without a prompt,
  switched to an asking permission mode (Claude `manual`, never `dontAsk`) and
  read back before the first prompt is sent. A failed switch sends nothing.
  The same patch marks them `lean`: Claude starts with `--strict-mcp-config`,
  `--setting-sources project`, `--disable-slash-commands` and
  `ENABLE_CLAUDEAI_MCP_SERVERS=false`, so only OpenChamber's tool server and
  the project's own settings load. The user's hooks, skills, plugins, MCP
  servers and permission rules do not apply to these sessions. A manager,
  brain or reader session stored from before lean sessions is replaced once.
- The manager's summary is cut to 400 characters at the last sentence end in
  its second half, otherwise at the last word with `…`.
- The manager runs without tools. The broker refuses any permission request
  from the manager session, gives it companion memory as text, and writes
  memory itself through `beyin.py note-edit` with fixed arguments and no shell.
- Job output reaches the manager inside a `<<<VERI … VERI>>>` block marked as
  data. Its decisions are validated before anything runs: known host, a
  directory inside that host's configured projects, sends only to followed jobs.
- Jobs are written to `$DATA/vega/jobs.json` on every change. After a restart
  or a host stream reconnect the broker reads each running job's status again;
  missed events are not replayed.
- Gemini is connected only while a conversation is live. After
  `vegaSilenceTimeoutSec` without speech it closes, keeps the resumption
  handle and asks the manager to write the conversation to memory.
- The Gemini key never leaves the server and never appears in a message:
  `gemini-live.js` strips it from every error and close reason.
- In enterprise mode voice stays off; typed requests still work.
- `vegaGeminiEndpoint` decides where the live socket goes. `vertex`, the
  default, dials `wss://{vegaVertexRegion}-aiplatform.googleapis.com/...`,
  names the model `projects/{vegaVertexProject}/locations/{region}/publishers/google/models/{model}`
  and sends no `thinkingConfig`. `aistudio` dials `generativelanguage` with
  `models/{model}` and `thinkingLevel: MINIMAL`. Both put the key in `?key=`.
  `vegaVertexProject` has no default: while it is empty on `vertex`, Gemini is
  not dialed and the state's `reason` says so (`auto` talks on the fallback).
  The key is the stored `gemini` voice key, else `GEMINI_VERTEX_API_KEY` on
  Vertex or `GEMINI_API_KEY` on AI Studio.
- The live voice is `vegaVoice` (default `Sulafat`). A TTS catalog name
  (`xx-xx-name`, such as `en-us-enya`) goes out as `Sulafat`, because live
  models close setup on those names. Setup carries no `languageCode`: the
  model follows the user's language and the system text makes Turkish the
  default.
- `vegaEndOfSpeechMs` (300, 500 or 700, default 500) goes out as
  `realtimeInputConfig.automaticActivityDetection` with
  `END_SENSITIVITY_HIGH` on both endpoints.
- The `delegate` tool response carries `scheduling: 'SILENT'`: the narrator
  and the manager speak for a delegated job, and a model reply of its own
  would be cut off by their next line. Other tool responses are spoken.
- The narrator skips its generic "still working" filler while the manager is
  still deciding and once the manager spoke a line for the job; observed
  progress (logs, files) is still narrated.
- Hearing and speech each go through ElevenLabs (`scribe_v3_live`,
  `eleven_v4_turbo`), Google (`gemini-3.5-transcribe-live`, Gemini TTS) and the
  machine itself (Whisper, `say` or Piper), and move independently. A service
  without a key is skipped. After a dropped connection the first one is tried
  again after 15 s, doubling to 5 minutes; after an account problem after
  10 minutes, or at once when the key or the chosen voice changes. The change
  shows only in `voiceStages`; it is never said.
- A sentence is never lost or sent to two services at once: its sound is kept
  until the words are there, and when a service fails the kept sound goes to the
  next one from its beginning. A line that was already partly heard is not
  started again in another voice.
- Nothing is sent during silence. One recognition connection serves one sentence
  and opens at its first sound, because ElevenLabs bills streamed silence.
- On Vertex the live recognition runs inside `vegaVertexProject`. While that is
  empty, Google gets the finished sentence as one request, which is slower.
- `vegaElevenVoice` is the ElevenLabs voice ID; an unusable value becomes the
  default. On a free plan a library voice is refused, and the note says so. The
  key is the stored `elevenlabs` voice key.
- `vegaVoiceEngine: 'fallback'` is for private topics: recognition and speech
  stay on this machine, and a phone is refused both services, so it uses its own
  recognition. `auto` and `gemini` both use the order above, because with a
  brain Gemini Live is not started. The next rule is for a broker without one.
- `vegaVoiceEngine` picks the engine: `gemini` never uses the fallback
  (failures end in text mode as before), `fallback` never connects to
  Gemini, `auto` starts on Gemini when there is a key and moves to the
  fallback on no key, a rate limit (429, `RESOURCE_EXHAUSTED`, quota), a
  credit or permission error, a setup rejection (close 1007 or 1008: unknown
  model or voice, unsupported field, key refused), a failed connect, or
  reconnects running out. A 1007 or 1008 close never triggers a reconnect.
  The move keeps the conversation: buffered microphone audio, queued lines
  and the words of a user turn Gemini never answered go to the fallback.
- The user hears `FALLBACK_SWITCH_LINE` once per broker, before anything
  else the fallback says. Going back to Gemini is silent: after a rate limit
  no sooner than 10 minutes later, otherwise on the next wake.
- Both engines go through the same broker paths: `injectText`, the honesty
  log, tool calls, approvals and sleep. A voice approval on the fallback
  needs a heard user turn the same way, because the fallback reports what
  Whisper heard as `inputTranscript`.
- With a brain (`brain.js`, G23) the local voice no longer decides tools.
  Each heard sentence goes to a Claude brain session as a prompt; the reply
  is read from `session.messages`, sanitised and spoken, and
  an `<ekran>` block goes to the screen only. A cached acknowledgement
  covers the wait: said when speech of 600 ms or more ends, otherwise when
  the words are heard. Queued lines wait until the words of a finished
  utterance are heard, so none of them takes the user's turn; an utterance
  with no words gets `NOT_HEARD_LINE` if it was acknowledged. A clear yes or
  no (`SPOKEN_DECISIONS`) to a permission read aloud is answered through the
  `approve_pending` rules (heard turn, never a critical one); every other
  sentence goes to the brain. A `session.send` from the brain is redirected
  to the main session of its target (`main-session.js`), except for the
  brain's own sub-sessions. When the brain draws a page with
  `openchamber_render`, the page goes into the conversation once the tool
  succeeded (at once with `awaitAnswer`, whose call stays open until the user
  answers by voice or text). Only its title is remembered and nothing of it is
  spoken; HTML written into a reply becomes a page too. An empty or too large
  page becomes one short line. The pages of one `history` message stay under
  600 KB, newest first; an older one keeps its title. Without a chat store
  sleep closes the brain; pages, files and words it still brings are written to the conversation, unspoken, until its run and its
  sub-sessions end (`leftBrains`). The older fallback brain below is removed in G23c.
- The fast session answers only clients with the `utterance` capability while a
  brain is set. It has no tools and answers from the `DURUM` block sent with
  every sentence: machines, Vega's jobs, open sessions, what waits on the
  screen, what the brain is working on and its last result. Everything else it
  hands over in `<devret>`, which goes to the brain and is never shown or
  spoken. A turn that fails or writes nothing for 5 s goes to the brain too; on
  a cold process it may take 20 s. The process is started as soon as such a client
  connects, and a sentence waits for that start. A slow turn is not stopped: it
  finishes unheard, and a sentence said more than 3 s before that goes to the
  brain. Only a turn that has not ended after a minute more is stopped.
- The fast model rewrites the request it hands over, so the brain also gets the
  user's sentence on its own line. That sentence decides when the two differ.
- Of a brain reply only the text after its last tool is spoken and shown. The
  sentences before a tool say what it is about to do, and the card shows that.
- A line whose cloud voice fails goes to the local voice, and back to the cloud
  when the local one cannot speak, for example while its model downloads. A
  part that got no voice is skipped; the parts after it are still spoken.
- For these clients a wait is shown by the state `thinking`, which also lasts while
  the brain works. One `ack` line is said when nothing at all was heard 4 s after the
  sentence ended, or at once when the fast session hands work over without a word of
  its own. A turn has one heard `ack`; one that is withdrawn before its audio
  starts does not count.
- While the brain works for such a client, the narrator says few lines
  (`ownWork`): the step after 10 s when it reads files or logs or connects to a
  machine, once after 25 s that the work goes on and that its result will be told,
  and later a changed step, 30 s or more after the line before it. The promise is
  said once per work (`workId`), also after a nap, a question or a return to its
  chat, and no line says how long the work has taken.
  They wait while the user speaks, while the fast session answers
  and while a permission or question is open. The end of the work, `interrupt` and
  work taken back cancel them; one not heard yet is not said before the answer.
- Handed-over work starts once the answer is heard, or at once when nothing
  announced it. Every sentence from the same client before that joins the one
  before it: the old answer is dropped and all parts are answered as one, on
  screen and in the history. Work that started unannounced is stopped, unless the brain has
  already used a tool; from then on a sentence is a new turn. A yes or no begun after a
  request was read answers that request and does not join.
  A line counts as heard when its audio starts; an `ack` is not an
  answer, so a sentence can still go on after it. A joined sentence keeps the
  start time of its first part, so it can approve only a request that was read
  before the user began to speak.
- A live `utterance` keeps an unanswered turn open: the answer
  is worked out, stays unsaid and its work waits. Clients send it as soon as the
  user speaks again, with an empty text until there are words. A final sentence
  joins the turn, an empty one says the answer that was kept back, and so do
  8 s without a further live message.
- The `Adlar` line of `DURUM` names the models, the names the user listed in
  `vegaKnownNames`, the machines and the projects. Clients with the `utterance`
  capability get the same list as `names` after `hello` and whenever the
  projects are read, for their own recogniser. The
  fast session matches misheard words to it. Only its own answer and the text
  it hands over are corrected. Spoken approvals read the words as recognised.
- A new brain session gets the earlier conversation (`history-context.js`:
  the last summary and the newest lines, masked) once, with the voice brief
  before its first sentence. It is read when the conversation starts, and
  nothing is passed after the history was cleared.
- Main sessions Vega did not open are watched too (`session-watch.js`): one
  that finishes a turn of 20 s or more, fails, or waits for an answer or a
  permission is said in one line, grouped over 4 s. Sub-sessions, Vega's own
  sessions, stopped turns and a manager whose workers still run or wait say
  nothing. A yes said after the line goes to the brain, not to a permission
  read before it.
  The line never wakes Vega or keeps it awake. What happens while it sleeps
  is said after the next wake, with the sessions waiting at that moment.
- The phone gets one notice per event (`phone-notices.js`), and only for what
  needs the owner or ends their work: a permission, a question, a finished,
  failed or cut-off turn, a job that never reached its machine, an account at its
  limit or signed out, and a machine gone for 5 minutes with unfinished work. A
  sub-session that ends is never told, unless Vega follows it as a job. Turns the
  owner stopped and turns a restart will resume are not told either.
- An event only marks a session. The notice is written from the host's session
  list 4 s later (3 s for a request), so a request answered meanwhile, a turn
  that went on or a manager with busy workers sends nothing.
- What was told outlives a restart (`phone-notices.json`, mode 0600). A turn's
  record leaves the disk before its notice goes out: a crash can lose a notice,
  never repeat it. A turn that ended while its host was not heard is told after
  the next connect. Requests already open when a host is first seen are not news.
- Nothing is sent for the session on the phone's screen or for a muted one. An
  open Vega tab on a computer does not hold notices back, unless the owner turned
  `atComputer` off; there a finished turn under 20 s counts as the owner's own chat.
- An agent's notify tool (`agentPhoneNotice`) goes to the phone at once. The
  settings, mutes and screen above do not hold it back: the agent has something
  to say now, and `agentNotifyToolEnabled` turns the whole tool off.
- A video that waits for review is told once per story, `sha` and `turn`
  (`video-review-notices.js`, `review-notices.json`), never while its `sha` is
  empty and not when the owner put it back from the phone. The board is read
  every 30 s while Vega runs. The record is written before the notice leaves and
  has no expiry; a notice no phone took is tried again after 5 minutes. The story
  is in `data` only, because the lock screen shows the sealed words.
- Stuck work on the board (`stuck`, a late video included) is told in the same
  round: one notice for all that is new, with the title and the service's Turkish
  `text` in the sealed words, since the owner has to know which video it is. An
  entry is one `story` and `text`; `detail` changes with every look and does not
  count. It is told once while it stays on the board, and again only after an hour
  away from it. A board that cannot be read counts as no change.
- Only the owner's tap decides about a video. The review routes take a paired
  iPhone's own bearer token and nothing else: the loopback credential of Vega and
  its agents, a browser session, a URL token, another machine's token and a tunnel
  link get 403. The broker is never given the review client, so no spoken yes,
  question card, nap note or notice action can reach it.
- A video belongs to the session its card names, otherwise to the one in
  `$OPENCHAMBER_DATA_DIR/hikaye-review-session.json` (`{hostId, sessionId, title?}`,
  read for every request). `hostId` is the machine's id in `vega-hosts.json`, or
  `local`. Without the file a video has no session and nothing is passed on.
- The review service holds the only record of a decision. Once it accepts one,
  `video-review-sessions.js` writes a user message for the session to
  `review-messages.json` and sends it under one message id until the session has
  it, so it arrives once and in order. It tries again every minute, for 7 days or
  until the session is gone (404). A message that does not arrive never changes
  the decision or the answer to the phone.
- A request to the review service is built from nothing but the key and a checked
  story, `sha`, range and decision. The key is read from
  `$OPENCHAMBER_DATA_DIR/hikaye-review.key` for every request and never logged or
  sent on; without the file there are no reviews. A video is piped, never held in
  memory, and reading stops when the phone leaves.
- Apple sees a fixed sentence per kind and hashed ids. Titles, machine names,
  text and session ids are inside the seal only.
- During a nap no text, file or speech of the user reaches a model, starts work,
  gets a reply or answers a question or permission. It becomes a note with the
  time it was said, in `nap-notes.json` (mode 0600), and a line with `napping`.
  A note is confirmed only once it is on disk, and an id is written once.
- Notes are never dropped to make room. At a million unread characters Vega says
  that nothing more is written, and shows it. Read notes go after 14 days.
- Notes reach the brain once, on waking, as quoted data. It says what it
  understood, starts nothing and asks which of it to do. Only a waking sentence
  such as "Vega uyan, dediklerimi yap" lets it begin, and guarded calls still ask
  the owner. A note counts as read when that turn ends without an error; until
  then it goes along with the next task. Notes over 60,000 characters go as a
  file when the brain is on this machine. Without a brain (the Gemini engine) the
  notes are only shown.
- `nap.notes.clear` removes the notes, their lines on every client and their
  entries in the conversation logs. What the brain has read stays in its session.
- The order to sleep is found by rules in any sentence of an utterance: what
  stands before it is still answered, what follows becomes a note. When the rules
  miss it, the fast model or the brain starts the nap with `<uyu/>`, and a reply
  that promises to be quiet starts it too. The brain can do so only as the answer
  to the latest words.
- Only an order with a name wakes ("Vega uyan", "Vex uyan"); "uyan" alone is a
  note. Vega answers to both names, to sleep and to wake. The same rules are in the
  app (`WakeWord`), with the same test sentences.
- A nap closes only the ears. While the owner is in the call Vega says and shows
  what it would say and show awake: the rest of an answer, an outcome, a reminder, a
  permission, a question, a file, a page. Only the narrator's fillers for a wait
  (`progress`, `milestone`, `long`) stay out, since nobody waits for an answer.
- What is read aloud during a nap is decided by touch, and the line says so
  (`TOUCH_LINE`). A spoken yes or no does not answer it, neither during the nap nor
  after waking, until Vega has read it again.
- With the call closed, a nap does not stop the brain, its sub-sessions or a queued
  handoff. Their lines, files and pages are kept and shown on waking, a line not yet
  said when the owner leaves among them. No model summarizes a job that ends then. A
  card for the owner stays open when the app closes.
- On waking `wakeSummary` says at most two sentences from the work cards and
  the session watch: what waits, what failed or was cut off, then what is done.
  An outcome said aloud during the nap is left out (`told` in `nap.json`); what still
  waits is said again.
  No model writes it. With notes to read it is said first and the brain goes on.
- Only work under way during the nap counts as cut off by a restart. Its card ids are kept in
  `nap.json` (`underWay`). A card that is merely open in the log of a chat says nothing: it may
  be days old.
- A nap lives in `nap.json` (mode 0600) and outlasts a closed app, a lost
  connection and a restart of the server. `sleep` or a lost connection during
  one closes the voice and leaves the brain running. A restart loses files and
  pages waiting to be shown; the lines stay. Clock times are read in the
  server's time zone.
- The fallback runs `say` with an argument list and the text on stdin, never
  through a shell. With `vegaVoiceEngine: 'fallback'` speech never leaves the
  machine; only the transcribed turn goes to the brain session, and the last 10 lines go with it when the
  session is new.
- The brain session is local, runs without tools in an asking permission mode,
  and the broker refuses every permission request it raises, as for the
  manager. It is warmed with one empty turn on the first wake of a server
  process, survives sleep, and is replaced after 20 turns. Its id lives in
  `brain.json`.
- The fallback answers in the user's language and speaks Turkish by default.
  A line with no word that names a language is Turkish and gets
  `vegaFallbackVoice`; an English line gets an installed English `say`
  voice (Samantha, then Daniel, then the first of the locale), or the
  dictation catalog's English model where there is no `say`.

### The list of every session

- One slow or closed machine holds back no other. After 5 seconds without an
  answer a machine counts as away, and its last list stays with the time it was read.
- A failed read never empties a list. Only a successful one removes rows.
- The list has the sessions OpenChamber's own sidebar has: archived sessions and
  the sub-sessions of an archived parent are left out. Vega's own sessions are
  left out too, and a request to change one of them is refused.
- A delete without `confirmed: true` is refused. Archive and delete include the
  sub-sessions.
- Whether a session is silenced is `openchamber.notify` in its metadata, `true` or
  `false`, which OpenChamber shows as well. Where it is absent the phone's own list
  of muted sessions decides, so a mute from an older app keeps working.
- `session-marks.json` (mode 0600) says when the owner last had a session open on
  the phone. A session is unread when its last turn ended later. Turns that
  ended before the file existed count as read.
- Machines are read only while a client shows the list, and again every 60 seconds.

### Chats

- One chat is active for all clients. While a client holds the voice, only that
  client changes it. A change does not end the call: the talk session is opened
  again with the new chat's history and the state stays awake.
- Each chat has its own brain session, kept across sleep and restarts until a
  reset. A changed `vegaBrain` model therefore starts with the next new chat or
  reset. When the host says the session is gone (404, not an unreachable host), a
  new one gets that chat's history and nothing else.
- A new chat gives the brain nothing of another chat. After a reset it gets
  nothing from above the divider, a summary written before it included. The
  permanent memory (`memory.js`) is shared by all chats.
- Work goes on when its chat leaves the screen. Its lines, cards, jobs, media,
  pages and phone cards are written to the chat that started it. Nothing of it
  is spoken in another chat, and its approval is asked and answered only in its
  own chat; elsewhere there is a `chat.notice`.
- There is at most one unused empty chat; `chat.new` returns to it.
- A chat's name comes from the first words of its first request. A name the user
  gave is never replaced.
- Nothing deletes a chat except `clearHistory`, which clears all of them.
  Archiving the active chat opens the latest other one; opening an archived chat
  takes it out of the archive.
- The files in `conversations/` become the chat "Önceki konuşma" the first time
  the chats are opened, when there is no chat file yet. They are copied, not
  moved. A lost or broken `index.json` is rebuilt from the chat files.
- A client gets the newest 200 lines of a chat; the file keeps all of them.
- A sentence that is a wish about the chats and nothing else is obeyed by the
  broker and leaves no line in a chat. Anything longer goes to the brain.

## Decisions

### Why the grounding check is rules and not a model

It runs on the first audio chunk of every answer, so it must take
microseconds and never call out. The rules were tuned on seven labelled sets
written by separate workers (`grounding-corpus.json`, 760 sentences); each new
set was measured before any rule changed for it. Since a wrong cut-off costs a
general answer and a 15–40 s detour, only `strong` interrupts; the last unseen
set called 4% of small talk strong before its own fixes, and missed 2% of
system questions at either level.

### Why the local host is reached over loopback HTTP and not in-process

Opening a restricted session needs the engine's `PATCH /api/session/:id`, and
answers go through the engine's form and permission routes. Calling the local
server like a remote one, with the internal credential, gives one code path
that the tests exercise over real HTTP, at the cost of a loopback round trip.

### Why the manager answers through `session.send` with `wait` and not by polling

The control service already waits for idle and returns the last assistant
message. Reusing it keeps one definition of "the turn finished"; the broker adds
only its own 90 s timeout.

### Why Vega's sessions sit under one "Vega" session per project

Vega's sessions should stay out of the normal list. The sidebar nests a session
under its `parentID`, collapsed, and shows the children's waiting requests on the
collapsed parent, so a running job stays visible. It nests only inside one
project, though, so one group per host would leave jobs in other projects at the
top level; each project gets its own "Vega" session. Sessions are created over
`POST /api/session` rather than the `session.create` control action, because
only the route takes a parent, and a parent given at creation reaches open
windows in the `session.created` event; a later `PATCH` shows only after the
list reloads, so it is used only to move older sessions. Session folders were
the other option, but a folder is scoped by a normalized project root the server
does not hand out, and Vega's own sessions live outside any project. A host that
cannot make the group still runs the session, at the top level. `list_sessions`
returns these sessions as `vega_jobs`, apart from the others, and hides the
group sessions themselves.

### Why switching accounts moves only Vega's sessions

Changing the host's default account would move every session on the machine,
the user's included. Only Vega's sessions move: the manager, brain,
reader and Vega's jobs are bound to the chosen account, and the sessions Vega
opens afterwards start on it. A session still answering cannot change account,
so it finishes on the old one and Vega says how many stayed behind. The switch
is a conversation write: it waits for the grant or a card.

### Why a failed turn is read from the session's outcome record

`session.send` with `wait` returns the newest assistant message that has text.
A turn that fails on quota leaves an empty message, so the call handed back the
previous answer (an old decision) or nothing ("did not understand"). The
newest `idle` record of `GET /api/session/:id/message` carries the outcome and
the provider's error (`You've hit your 5-hour limit · resets 12am`), so the
manager, the brain and the reader read it after every turn and throw that error
instead. A record that cannot be read keeps the answer, so a missing route only
loses the detail.

### Why the narrator is deterministic and not a model

A model writing progress lines adds latency and invents causes. Fixed phrase
pools tied to real events can be tested for honesty (`BANNED_PATTERNS`) and for
repetition. There is no "found it" cluster: v1 cannot tell whether the job found
what was asked, so it never claims to.

### Why handed-over work says one promise and then stays silent

The state `thinking` is only visible, and the user of a voice client often does
not look at the screen: work of a minute or more sounded like a lost connection.
The lines for other jobs were too many for this. "Çalışıyor." and "Yeni bir adıma
geçti." say nothing about the work, so `OWN_WORK_PHRASES` has no such lines. A line
with the time passed every 40 to 90 s was tried and removed: the user found it
tiring. One command of minutes is therefore one promise that the result will be told,
and then silence until a new kind of step or the result.

### Why injection uses `clientContent` with a `realtimeInput.text` fallback

Gemini Live has no "say this" primitive. A quoted line in a complete user turn is
the documented way to make it speak; `VEGA_INJECT_MODE=realtimeText` switches
to `realtimeInput.text` in case the live model handles that better. Both are
covered against the fake server; which one the real model follows is still
unmeasured because the API account has no credit.

### Why Vertex AI is the default endpoint and not AI Studio

A key from a Google Cloud project without billing gets `403 SERVICE_DISABLED`
on AI Studio and works on Vertex AI for free, while the AI Studio key needs
prepaid credit. Vertex is the endpoint that answers for a user with no credit;
AI Studio stays one setting away and keeps its old setup unchanged.

### Why setup on Vertex leaves out `thinkingConfig` and keeps everything else

Measured against Vertex `gemini-3.8-live` on 2026-12-20: `thinkingConfig`
closes setup with 1007 "not allowlisted to customize the thinking level".
Tools with `behavior: NON_BLOCKING`, both transcriptions, `sessionResumption`
(handles arrive as on AI Studio) and `contextWindowCompression` are accepted,
and tool calls have the AI Studio shape. `goAway` has not been seen on Vertex
yet; the client treats it the same on both. Vertex also sends
`generationComplete` before `turnComplete`, which the client ignores.

### Why end of speech waits 500 ms and not the model default

Measured on Vertex with spoken Turkish on 2026-12-20: the default answered
1.8-2.1 s after the user stopped. High sensitivity with 300, 500 and 700 ms
answered in 1.0-1.6 s, the three within noise of each other, and none ended a
turn inside the 0.46-0.64 s pauses of a sentence. 500 ms was the fastest
measured and leaves more room for a thinking pause than 300.

### Why the fallback copies the Gemini session's events and not a second broker path

`createFallbackVoiceSession` emits `inputTranscript`, `outputTranscript`,
`audio`, `turnComplete`, `interrupted` and `toolCall` like `gemini-live.js`.
The broker swaps the session and keeps one implementation of the narrator
queue, approvals, honesty and sleep. A separate path would have to repeat
every one of those rules and drift from them.

### Why the fallback finds the end of speech itself and not with the dictation stream manager

The stream manager cuts long dictations inside pauses after 15 s; a spoken turn
needs its end after about 600 ms of silence. The fallback scores each 100 ms
microphone frame by peak and keeps 300 ms of pre-roll. A live service gets the
utterance while it is spoken; Whisper gets it whole as one segment, which is how
the local sessions decode best.

### Why the words of an utterance pass through `spokenWords`

A peak above the speech threshold can also be a fan, a keyboard or music, and
the engines then write something: Whisper a label such as "[Müzik çalıyor]" or a
subtitle closing line, Gemini "00:00". `spokenWords` empties those, so they
become no user line; a sentence that merely contains such words is kept.

Gemini also writes a lone name from the hints ("MSI" for a keyboard) or "Evet".
Only for such an answer, or another yes or no that could decide a permission, a
second request asks whether anyone spoke. On 2026-12-22 that request caught 13 of
13 noises and lost no yes or no. Asked with every sentence it lost short words
such as "tamam", so the usual prompt stays as it is.

### Why the fallback decides with its own haiku session and not the manager

A turn is "short answer or which tool", the same decision Gemini makes. The
manager is a long-lived Opus session: seconds and quota per turn, and its
history would fill with small talk. `delegate` still goes to the manager.

### Why the brain is a persistent session and not `claude -p` per turn

`generateSmallModelText` starts the CLI for every call. Measured on the
isolated server, a one-shot turn took a median of 2633 ms and a warm session
turn 1088 ms. A warm session still spikes to 6 to 9 seconds about once in
seven turns, which the 15 second timeout covers.

### Why a separate warm session answers first

The brain takes several seconds, because it reads files and runs tools before
it speaks. Most sentences need only the state the broker already holds. A
session without tools answers those while the brain keeps its long context, and
the brain can go on working while the user talks. The answer is spoken sentence
by sentence from the first one written, so the wait is the first sentence and
the first chunk of its speech.

### Why the fast session runs Sonnet by default

It has to understand words the speech recogniser got wrong. Measured on
2026-12-22 with 20 sentences a phone had recognised: given a list with all
names in it, Sonnet recovered 14 of 15 names and Haiku 10. With the list a
server really had, which missed some of the names, Sonnet recovered 12.
`vegaTalkerModel` can select `haiku`. `vegaKnownNames` holds the missing names, up
to 40 of at most 60 characters. It is empty by default and has no settings page.

### Why an unheard answer finishes instead of being stopped

Interrupting a session ends the process behind it, so the next turn starts
cold. Measured on 2026-12-22 with sentences that went on after 300 to 1200 ms:
the median from the second part to the first sound was 3.3 s when the running
answer was interrupted and 1.8 s when it was left to finish unheard. A sentence
without a break took 1.5 s. A small machine needs over 15 s for a cold start,
longer than the brain needs to answer, so a turn that goes on too long is left
to finish as well and the sentence goes to the brain. The next prompt says that the earlier answer was not heard and
its work did not start, because the session remembers it.

### Why the fast session has low effort and is told not to think

A thinking block delays the first word by one to two seconds and cannot be
switched off. Measured on 2026-12-23 with 36 questions a setting on Sonnet: at
medium effort 13 turns thought first, at low effort 9, and with a rule
and a note in every prompt 3. The 90th percentile of the first sentence fell from
1.22 s to 1.03 s, and no setting handed over a question it should have answered.

### Why handed-over work waits until something is heard

A pause inside a sentence can end it for the recogniser. Work started at
once would act on half a sentence, and stopping an agent does not undo what it
did. The wait costs the time to the first sound of the answer.

### Why Whisper keeps its default tail padding

`tailPaddings` 600 made turbo about 0.7 s faster on short clips, but it heard
"Evet onaylıyorum" as "Emet onaylıyorum", and a voice approval depends on that
word. The setting is shared with dictation, so it stays at the default.

### Why plain reads go to Gemini and not to an agent

Measured on 2026-12-20 with the real Vertex model (15 runs a path): a read
tool Gemini calls itself answered in a median of 1.3 s; a warm haiku session
with read tools 3.3 s; Opus directly 6 s; manager, new agent and summary 15 to
40 s, with the agent wandering a folder for a plain `ls`. A model counting a
list got it wrong two times in fifteen, so the tools return `count`.

### Why Vega's own jobs skip the write gate

A job Vega opens runs in a mode that asks before every tool, and each of those
requests already passes the permission gate. Another session may run in a mode
that asks nothing, so a message or an answer sent there acts at once: those
writes wait for the grant or a card. The user can switch a job's session to
such a mode on the screen, so a follow-up message checks the mode again and is
refused once it no longer asks; a spoken answer to a job's question needs the
user to have spoken this turn, as a spoken approval does.

### Why voice changes only appearance, notification and voice settings

Other keys run a program (`terminalShell`, `opencodeBinary`), steer every
session (`responseStyleCustomInstructions`), loosen a guard
(`showDeletionDialog`, approval patterns) or hold a credential. Changing them
by voice would lower the gate the voice is held behind, and the server cannot
check Face ID, so even a card rests on the client. An allowlist keeps a key
added later out of reach until someone decides it is safe.

### Why Vega's Claude sessions are lean

With the user's default setup a tool turn loaded 170k to 1.7M tokens of
settings, skills, hooks and claude.ai connectors: one `ls` took 41 s and
$1.74. Lean, the same turn took 2.2 s. Project settings stay, because a job's
agent works in the project and needs its rules.

### Why the companion vault has no default path and not the author's vault

The design assumed one person's Obsidian vault as the default. That path is
personal and would make every other install read or write a folder it does not
own, so `vegaVaultDir` defaults to empty. Empty means the manager starts
without memory and nothing is written. Memory is read once the setting names a
folder with `🔮 850-Companion/`, and written only when that folder also holds
`beyin.py`. Tests point it at a temporary folder and never at a real vault.

### Why work cards and not the jobs list

`jobs` holds sub-sessions Vega follows. Most work the brain does has none: it
runs tools in its own session, and the only sign of that was the narrator's
spoken line. Turning those turns into jobs would put them into the job store,
its reports and its reminders, and older clients would show them too. Cards
stay beside the jobs and take a job in as an indented step.

### Why the nap is a state of its own and not `asleep`

`asleep` closes the call: the voice, the brain's connection and with it the
reply to a turn still running. Apps already read it as the end of the call and
stop the microphone. The nap needs both to go on, so it is sent beside
`state`, and an app that does not know it sees an ordinary quiet call.

### Why Vega speaks during a nap

The owner uses the nap to choose whether Vega listens, not whether it speaks, so a
nap that held results and questions back hid what the owner was waiting for.
Somebody who wants quiet closes the call. Then the lines are kept and notices go to
the phone.

### Why the Vega server sends every notice and not each machine

The app is paired with one server. A machine that sent its own notices would need
the phone's token and key and could not know what is on the phone's screen, what
is muted, or that Vega already said it aloud. The price is that nothing arrives
while that server is down.

### Why the review routes read the bearer token and not the sign-in of `/api`

The sign-in answers whether a caller may use this server. A browser tab, a
desktop app, another machine's Vega and, without a password, any local program
may, and agents run in those places. A decision about a video belongs to the
owner, so the routes ask which client it is and take only a paired iPhone. A
program that can read the data directory as the server's user can still read the
key and ask the service itself; the routes cannot prevent that.

### Why a chat scope and not a `chatId` parameter

Work outlives the chat it began in: a tool result, a finished job or an approval
arrives minutes after the user moved on, through dozens of functions that write
lines, cards and files. Passing a chat id through all of them would leave the one
that forgets it writing into the wrong chat without an error. `chats.run` puts the
work in an `AsyncLocalStorage` scope, and whatever it starts writes to its own
chat. The price is that something long-lived created inside a scope (the call,
its timers, a socket) would inherit it, so those are started in `desk.outside`.

### Why the whole list is a message of its own

`sessions {hosts}` goes to every client that draws work, at every change, and
has only recent sessions. With hundreds of rows it would cost each of them that
traffic all day. `sessions.all` is asked for by the client that shows the list,
and a client that stored a machine's list gets only what changed. An older app
never asks and sees what it saw before.

### Why a logo is looked up by server id and by name

OpenChamber keeps a logo under `server:<serverId>` or `label:<name>`, and Vega's list of
hosts knows only an id of its own, a name and an address. A machine is asked for its server
id when its event stream opens, so one that is off has only its name. That also finds a
`server:` key, through the name `hostLabels` gives the same key. The logo travels as it is
stored: which ones exist is the client's knowledge, and it draws the default for one it does
not know.

### Why the list is read again every minute

A machine sends `session.archived` and `session.unarchived`, and an older one sends
neither. Reading again shows its archives up to a minute later. It also closes any gap
a dropped event line leaves.

### Why a gateway's error page means away and not a broken answer

MAIN reaches the other machines through nginx, which answers 502, 503 or 504 with an HTML
page when a machine is gone. Read as JSON that was `Unexpected token '<'`, and the machine
still counted as online, because something had answered. Such a status with a body that is
not JSON now marks the machine away, and the log line names the machine and the status. A
503 with JSON comes from the machine itself, so it stays online with its own message.

### Why the event stream has a silence limit and not only a reconnect

A machine that drops off the network closes nothing, and a proxy keeps the line open for
minutes. The engine writes a comment line every 10 seconds, so 25 seconds of silence end the
stream, and a connection attempt gets 10 seconds. The limit starts with the first comment
line, so an engine that sends none is never cut off. A loss is also told when only a request
had found the machine back, otherwise an open session would stay fresh on the phone.

### Why a watched session is read again next to its events

The events of a machine are not repeated after a drop, so a client that built the
chat from them alone would show gaps that nobody notices. Each change makes `open-sessions.js` read the last messages again from the session's own
machine, and the phone replaces what it shows. Changes within 300 ms share one
read. In between, `session-live.js` joins the events to the last reading. Text only
grows and a step only moves on, so of the two the one that knows more of an item
is right, and an event told twice changes nothing. What it cannot place asks for a
new reading. The phone never sees raw events, only what `livePatch` finds
different from the last thing it was sent. The price is that MAIN keeps the open
answer of each watched session, and the open sentence of every running one, in
memory.

### Why the place of older messages is opaque and not a message id

A turn is drawn as one message but is many in the engine, so the first message a phone shows
is not where the page before it ends. `older` therefore carries the server's own place, and
the phone only hands it back. The server keeps nothing per client, and a new engine or page
size needs no new app. Without the token (an older server) the phone says that the earlier
messages are not shown here.
