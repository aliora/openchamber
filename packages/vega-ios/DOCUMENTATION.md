# Vega for iOS

A native SwiftUI app for talking and writing to Vega. It shows the chats of one paired computer, one at a time. The
server protocol is described in `packages/web/server/lib/vega/DOCUMENTATION.md`.

## Requirements

- iOS 26 and a phone whose on-device dictation supports Turkish.
- Xcode 26 and XcodeGen. The Xcode project and `Info.plist` are generated and ignored by git.

## Build and test

```sh
cd packages/vega-ios
xcodegen
xcodebuild -project Vega.xcodeproj -scheme Vega -destination 'platform=iOS Simulator,name=iPhone 17e' test
```

The signing team is not in the repository. Pass it on the command line with `DEVELOPMENT_TEAM=<team>` for a device build.

The UI test needs a scripted computer, which starts no agent and listens only on this machine:

```sh
bun UITests/scripted-host.ts 3104 <folder> > /tmp/vega-link
TEST_RUNNER_VEGA_PAIRING_LINK="$(cat /tmp/vega-link)" xcodebuild -project Vega.xcodeproj -scheme VegaUITests \
  -destination 'platform=iOS Simulator,name=iPhone 17e' test
```

`testChats` takes its pictures dark or large with `koyu` or `buyuk` in `TEST_RUNNER_VEGA_SHOT_PREFIX`.

The folder holds the sample files of the media scenes; without it they show files that are gone.

`testSessionPanel` answers from the list of sessions, dark or large with the same prefix.
`testSessionList` walks the tabs, the menu, the machines, the search and everything a row can do, and reads the stored
list after a restart.
`testMenuPull` pulls the menu in beside a wide table and a code change. `testCallGoesOn` uses the menu during a call.
`testLongSessionList` scrolls 330 sessions of one machine and 953 of another, dark or at the largest text
with the same prefix.
`testSessionChat` reads, writes to, stops and decides in a session, through a dropped line, with the same prefix.
`testOffline` loses a machine, then the line, restarts without the line, and opens a session from a notice on a slow line.
`testLongSession` scrolls through 1,000 messages to the start and back, and through an answer that fails, with the same prefix.
`testSessionSteps` opens what a session did, its pictures and a sub-session, and follows an answer while it is written.
Every test starts the scripted computer anew with the scene `fresh`, so they can share one.

`testDesk` turns the phone on its side, at the largest text with `buyuk` in the prefix.

`testQuestionCards` shows every kind of question card and what is left of it, dark or large with the same prefix.

`testApprovalCard` also answers Face ID when the scripted computer runs with `VEGA_SIMULATOR=<device id>` and the test with
`TEST_RUNNER_VEGA_FACE_ID=1`. `TEST_RUNNER_VEGA_SHOT_PREFIX` with `koyu` or `buyuk` in it draws the card dark or large.

`testNotices` pairs, turns a notice on, and answers from the banner. It runs when the scripted computer has
`VEGA_SIMULATOR=<device id>` and the test `TEST_RUNNER_VEGA_NOTICES=1`. `simctl` hands over the notices, so Apple's delivery
is tested only on a real phone.

`testReviews` decides about scripted videos, and also follows a notice to one when it runs the way `testNotices` does.
The folder needs one `.mp4`.

Without the link the test is skipped. Its screenshots are attachments in the result bundle.

The scripted computer also shows one state at a time on a connected phone: `curl localhost:3104/scene/work`. The scenes
are listed in the script; `story` plays a whole piece of work from the question to the spoken result.

`scripts/build-machine-icons.ts` writes the machines' icons into the assets, from OpenChamber's own drawings. Run it
when those change.
`scripts/build-page-templates.ts` rebuilds the light and dark documents that hold a page Vega draws.

## Source folders

| Folder | Purpose |
| --- | --- |
| `Sources/App` | App entry and identity |
| `Sources/Pairing` | Pairing link, address types, and the host record in the Keychain |
| `Sources/Connection` | Direct link, encrypted relay link, and reconnecting |
| `Sources/Hearing` | Microphone chunks, sentence boundaries, dictation, the services that hear a sentence, and what a nap keeps on the phone |
| `Sources/Speaking` | Which sound a call uses, the audio session, who may speak when, and playback |
| `Sources/Conversation` | Protocol messages, the transcript, approvals, the videos that wait for the owner, and the conversation state |
| `Sources/Phone` | What Vega asks of the phone: calendar, reminders, alarms, contacts, places, windows and the device |
| `Sources/Push` | Notices from the computer: opening them, this phone's address for them, their buttons, and the line that carries an answer |
| `Push` | The extension that puts the sealed words into a notice before it shows |
| `Sources/Media` | Files from and to the computer: the cache, the streaming player, uploads, and what waits to be sent |
| `Sources/Screens` | SwiftUI views |
| `Sources/Shared` | The live notification's data and buttons, compiled into the app and the extension |
| `Live` | The widget extension (`com.agft.openchamber.live`) that draws the live notification |
| `Share` | The share extension (`com.agft.openchamber.share`) that sends files and text from another app |

## Behaviour

- Dictation runs on the phone and gives the live words, the end of the sentence and the text of last resort. The final
  text comes from the first service that works (`ServiceHearing`, `HearingStages`): ElevenLabs Scribe v3 Live straight
  from the phone, then Google through the computer (`hearing.start`, binary PCM, `hearing.end`), then dictation itself.
  Only one of them gets the sound at a time.
- The phone never holds a service key. The computer gives an address with a single-use code (`hearing.token`), and
  `HearingAddress` keeps the next one ready so that a sentence does not wait for it.
- Every sentence has a connection of its own. Its sound is kept from the first chunk and sent once somebody speaks, so
  the beginning is not lost and silence is not sent.
- A service that fails while the user speaks hands the whole sentence to the next one. After the last word the app waits
  1.2 s for the final text and then sends dictation's. A dropped service rests for 15 s, doubling up to 5 minutes, and
  one with an account problem for 10 minutes. Ayarlar says which service hears and why, only when it is not
  the first. The conversation says it only when there is no voice at all.
- With `voiceStages.hearing` missing or null (an older server, or hearing set to stay local) no sound leaves the phone.
- A sentence ends after 700 ms of silence. The app sends an empty partial `utterance` as soon as the user
  speaks, and the server joins every sentence said before Vega's answer was heard into one turn.
- Speech that dictation cannot read plays `ask-to-repeat.pcm`, a bundled 24 kHz mono recording.
- A call sounds like music (`SoundPlan`): the session is in the default mode, without the voice processor. Bluetooth plays
  in A2DP while the phone's own microphone listens; headphones that support high quality recording use theirs. Only a
  headset that offers nothing but the hands-free profile gets a phone call's sound.
- With headphones, and on phones that offer echo cancelled input, the user can speak over Vega. On the speaker of the
  others, such as iPhone 14, the microphone would hear her, so the two take turns (`TurnTaking`): while she speaks no
  sound reaches dictation or a service, and a tap on the cube, or "Sustur" on the lock screen and the island, stops her.
  VoiceOver says so on the cube. What was said meanwhile is lost.
- A call has no panel. The bar with the three pages is the app's own (`HomeBar`) and lies once over the tab view, so it is
  the same piece on every page, with and without a call. In a call it gets narrower, the cube takes the place of Vega's
  symbol, and the microphone and the end come out of it as round buttons left and right. The row keeps its height and
  place whatever Vega does. The cube tells the state by its colour and movement, and VoiceOver by a word (`CallStatus`).
  On another page a tap on the cube opens Vega's page, and there it silences her. Without a line the cube is a crossed out
  Wi-Fi symbol, and in a nap "Uyandır" stands where the microphone was.
- Everything that a call moves follows one spring (`Animation.call`), and the animation waits for nothing in the call. With
  reduced motion it only fades. Colours in the cube and the wave are eased inside their drawings (`EasedColor`).
- Vega's sound is switched off in "Seçenekler" on her page. A line above the bar then says so, with the way back.
- `VoiceWave` shows the talk above the cube: the level of Vega's voice while she speaks, otherwise the microphone's. It is
  a row of dots in silence, and still and pale with the microphone off, in a nap and without a line. The level changes with
  every piece of sound, so only the wave and `LiveCube` read it, and the bar around them is not drawn again. Nothing
  stands behind the wave, so what scrolls on a page fades out before it (`fadesUnderWave`).
- During a call files are added from "Seçenekler" at the top. What was picked waits above the wave with its send button.
- The microphone opens 0.15 s after her last sample plus the output's latency. For another 0.15 s sound cannot begin a
  sentence, but it is kept as the beginning of one. Within a turn the pauses do not open it, up to 2.5 s.
- iOS does not tell a Bluetooth speaker or a car from headphones. `EchoWatch` compares the microphone with Vega's voice.
  For about the first 3 s of it on such an output Vega cannot be cut off by voice; when it does echo, that output takes
  turns too and keeps its sound. The app remembers it until it is closed.
- When headphones come or go, Vega goes on with the words that were not heard yet.
- `CallAudio` logs mode, ports, rates and echo cancellation at the start of a call and when the route changes
  (subsystem `com.agft.vega`, category `CallAudio`).
- Names in the server's `names` message are given to dictation as context.
- The app tries local addresses first and the relay second.
- A sentence that was not sent before a drop is sent once after reconnecting. The server ignores a repeated id.
- An approval leaves the phone only after Face ID or the passcode, whichever button or spoken yes asked for it. A
  cancelled or failed check sends nothing and leaves the card open. A refusal needs neither.
- Face ID is asked for without checking first whether it is available, because that check can briefly say no. Only a phone
  without a passcode goes on unidentified, and there an irreversible request can only be refused.
- The computer cannot verify Face ID. It gets the word of the paired app in `method`.
- The app sends the `confirm` capability. A spoken yes then comes back as `approve.request` and asks for Face ID. While the
  app is not on screen nothing is asked and the card waits.
- The card offers "do not ask again today" only when the server sent `today`, and names the people it covers. Work that is
  asked every time has no such button. The server enforces both.
- A drawn page runs in a sandboxed frame inside a web view with no stored data. It can report its height and open a
  tapped link.
- The app sends the `questions` capability. What Vega or a job asks is then a card with options to tap; the spoken line of
  the question is hidden while its card waits and once it is answered, so the question stands on the screen once.
- A tap on an option of a single question answers at once. Several questions, or several choices, are sent together.
  Answering works while the question is read out and silences Vega. It never approves anything and asks for no Face ID.
- The app sends the `work` capability. Cards then replace the job rows; with an older server it keeps the rows.
- A card is open while its work goes on or after it failed, and closes to one line when the work is done.
- The app sends the `chats` capability. The computer keeps the chats and says which one is active; the app shows that one
  and asks for a change. With an older server there is one chat, and the bar has no name, list or new-chat button.
- A changed active chat gets a new `Chat`, so nothing half-written comes along and it opens at its end. The first history
  after the start does not count as a change.
- A notice about another chat leads there. One about a result goes away by itself, one about an approval stays until that
  chat is opened or no longer waits.
- The top bar is opaque: text that scrolls under it must not mix with its words.
- A question card taller than the screen opens from its top, not from the end the conversation follows.

- Vega's new lines appear word by word, at the pace of the voice in a call. Lines from the history appear at once.
- The live notification starts and ends with a call. The app updates it locally, without push. It turns stale 90 seconds
  after the last update, so a killed app does not leave a call on the lock screen.
- A step that names a file, a site or a command is not shown on the lock screen (`CallActivity.publicStep`), and
  nothing can be approved there.
- The app sends the `media` capability. A line then carries files by id, never by path. They are fetched in 512 KB ranges
  into `Caches/media` (500 MB, the oldest go first), so a file is never held in memory, also over the relay.
- A video or a sound plays while it is still being fetched. In a call it plays beside the microphone, and nothing is
  dictated while it is audible.
- A picture keeps its place from the first moment: the line carries its size.
- The conversation is a plain `VStack`, not a lazy one: with rows of such different heights the lazy one kept revising its
  estimate and froze the app. Pictures, posters and pages are held only within one screen of what is visible (`nearScreen`).
- A picked file is copied, turned into JPEG when it is HEIC or RAW, and sent in 256 KB parts at once. Sending waits for
  all of them. A dropped upload goes on from what the computer has. With an older server the button is not shown.
- In a call the camera takes only photos, because recording a video would take the microphone.
- The app sends the `nap` capability. A nap closes only Vega's ears: Vega still says what comes up, and the awake cube shows
  while Vega speaks. While Vega naps, dictation goes on in a call, and a sentence that began or ended
  during the nap becomes a note (`NapEar`): its text goes to the server marked `nap`, which writes it down and answers
  nothing. `NapNotes` keeps a note on the disk until its line comes back, so neither a dropped connection nor a restarted
  app loses or doubles one. A server that leaves `napNotes` out of its state gets no notes, and the sentence stays here.
  The order to wake needs one of the two names ("Vega uyan", "Vex uyan"), with the same words as `nap-words.js`. The order, the button in
  the app and the button of the live notification all send `nap` off; the order takes its sentence along, because
  "dediklerimi yap" may stand in it. Outside a call the microphone is closed: nothing is written down and only a button
  or the hour the owner named wakes Vega.
- The chat gathers the notes of a nap under "Uyurken söylediklerin", in the order they were said, the last six and the
  rest behind "Tümünü göster". They don't count toward the 200 lines the chat keeps. The bin deletes all of them, here
  and on the server.
  No service hears a sound during a nap, from the tap on "Uyut" and before the host confirms it: dictation alone listens
  for the order. After a reconnect the services wait until the host has said whether Vega naps.
  What keeps Vega's own voice out of the microphone (`TurnTaking`, `EchoWatch`) works in a nap as in any call, so it becomes
  no note and wakes nobody.
- On its side the phone shows the desk view (`Desk.swift`) over Vega's page: on the left a thin column with the cube,
  the wave and the buttons of the call, or the one that starts it, and in the rest the chat with the cards of what waits
  for a decision. The column fits the lowest iPhone on its side, where the cube gives way. It is always dark, and a tap
  on the cube silences Vega. The other pages, a session, the menu, a sheet and a picture stay upright. With the iPhone's
  own orientation lock on, the phone does not turn at all.
  VoiceOver does not reach the page underneath.
- The screen stays on while the app is in front and a call is open, also in a nap, or the desk view shows. It goes dark as
  usual once the call ends, the app leaves the screen or the phone is unpaired. StandBy, which iOS shows on a locked phone
  that charges, is not the app's: its display follows the iPhone's settings.
- `HomeScreen` holds the three pages, Oturumlar, Vega and Ayarlar from left to right, and opens on Vega. A session is pushed over them, so the tab bar is away inside it.
  The menu lies over everything, also over a session. It holds Vega's chats, what waits, the last five sessions and the ways
  to all of them.
- The menu is pulled only from the very edge, by a recognizer that the scroll views wait for, so a wide table or a code
  change keeps its own sideways scroll. In a sub-session the same pull goes back.
- `SessionDirectory` holds every session of every machine. It asks with `sessions.all` while the page, the menu or a session is open
  and the app is in front, and ends the reading otherwise. It names the revision it has, so a machine sends only what
  changed. With a server that leaves `sessionCatalog` out of its state the list shows the recent sessions of `sessions`, and
  a row offers no changes.
- `SessionStore` keeps the last lists on the disk, written when the line drops and when the app leaves the screen. A
  machine that is away stays dimmed with its last list and the time it was read. Unpairing deletes the file.
- `SessionList` makes one list of all machines: what waits, what runs, today, yesterday, the last seven days, and what is
  older in pieces of 50. The buttons above it leave one machine; the choice is kept, and a single machine has no buttons.
- A sub-session is a row only when it waits or when the search finds it. Its parent says how many run and stays under
  "Çalışıyor" for as long. Finished ones open from the menu of the parent's screen, "Alt oturumlar".
- A row is the title and what the session does. The machine is its picture, which VoiceOver reads as a name; project and
  model are left to the search. The badge on the picture has a shape for every state, so the colour is never alone.
- A machine's picture is the one chosen in OpenChamber (`SessionHost.logo`, an icon, a letter or a dot) and changes with
  the next list. What is missing or not known here, as from an older server, gets OpenChamber's default.
- A rename, a silence, an archive and a delete change the row only after `session.done` says the machine did it. A delete
  asks first and is the only order that carries `confirmed`.
- With a server that leaves `sessions` out, a session of the list opens in a sheet, with its last words and what it waits for. It is answered there with the
  cards of the chat: `SessionPanel` holds an `Approval` of its own, so Face ID and the irreversible kind work alike. The
  server reads the machine again before it takes an answer. The sheet goes back to the list only when it says `sent`; a
  request answered elsewhere is told as such. The pill over the chat opens the session itself when only one waits.
  With a server that leaves out `sessionPanel` too, a tap opens the OpenChamber app.
- With `sessions` in the state, a session opens as a full chat (`SessionChat`), from the list, the menu, the pill, Vega's work
  card or a tapped notice. It never mixes with Vega's chat. The first session has the menu button in place of the way back.
- `session.watch` always says `live`: a server with `sessionLive` then sends the steps as rows and the answer as changes
  (`SessionPatch`) while it is written; an older one sends whole messages with counted steps, which show as a line that does
  not open. A change that does not fit what is shown reads the session again, and so does every reconnect.
- Finished steps are one line and the running ones show the last six. What a step printed or changed opens in a sheet that
  asks for 64 KB at a time (`StepPages`); a picture is asked for when it comes near the screen. A step that started a session
  opens it over the present one: `Conversation.sessions` is that stack, and only its last one is watched.
- Leaving the screen or the app ends the watching at once, also during a call.
- What is written to a session waits in `SessionOutbox`, which outlives the screen but not the app. A message keeps its id
  and goes again after a drop until its machine has it, so it appears once. An answer to a question or a permission is
  never kept for later: it is given to what waits now.
- A drop or an unreachable machine leaves the last messages on the screen with the time they were read.
- Near the start of what is shown, `SessionChat` asks for the messages before it (`session.older`), 30 at a time, with the
  place the server gave and the phone only hands back. They are kept in `ChatChunk`s of 10, stay in memory until the session
  is closed and are never stored. A chunk further than a screen away is only as tall as it was; its messages are drawn again
  when it comes near. A failed read waits for the button, so that a machine in trouble is not asked over and over.
  `PlaceKeeper` moves the scroll place by what came in above, so what is read stays put at rest and in a fling;
  `SessionScrollTests` fails when it does not.
- `StoredChats` keeps the last 30 messages of the last 20 sessions, at most 50 MB, a file each, so that writing one never
  puts the others at risk. The files are protected until the first unlock, as a tapped notice may open one on a locked phone,
  and stay out of the backup. A session opens from its file at once and says how old that is while the machine is asked.
  Unpairing deletes them all; a session that was deleted, or that its machine no longer knows, loses its file.
- Before the server has said what it can do, a session with a stored copy opens as a chat. When the server then turns out to
  be one without `sessions`, the panel takes over.
- Without the line, or with the machine away, the buttons of a question or a permission are off and say so. Nothing decided
  there is kept for later: by then the machine may ask for something else.
- The app asks for permission to show notices at its first launch, before it is paired. iOS puts that question only once:
  later the first section of Ayarlar shows the choice and leads to the iPhone's own settings. A permission that was given
  there registers the phone as soon as the app is back in front.
- The app sends the `notices` capability. When the state says `phoneNotices` and notices are allowed, it registers its
  address with a key of its own at `/api/push/apns-token` on every connection. Apple carries only sealed words: the
  extension opens them, and a notice it cannot open keeps the general sentence. Unpairing takes the address and the key back.
- A tap opens the session, or puts the words of a job that was not delivered back into the field. A tap before the
  connection is there waits for it, until the app leaves the screen.
- Videos of a computer that has some to review wait in `Reviews`. A video stands in the chat of its session with a question
  card under it, from the review server's own words, so it can be watched and decided while the session's machine is away.
  Its session counts once among those that wait. A video without a session gets a row "Video onayı" in the session lists,
  which opens the same cards without a chat. A notice of the kind `review` opens the session with the video over it. After a
  decision the video stays with "Geri al": before the message that told the session, or at the end for a day when that
  message is not there. For that day the session keeps a row, also when its machine is not listed. Only the buttons in
  `ReviewScreen.swift` decide. A decision names the file and its turn and is sent once. When its answer is lost, the lists
  are read again and tell what counts. A page belongs to one file: when a newer one takes its place, the page says so and
  offers it.
- A card with `question: "publish"` asks whether the video goes out, with its planned time on the button "Yayınla". The
  decision carries the question that was on the screen, so an approval without it never means publishing:
  the video goes on waiting, and the card says that the approval did not count.
- "Reddet" and "Yanıtla" work without the app. `NoticeCourier` opens a line of its own, and `NoticeReply` sends the answer
  only while the same request still waits. A permission is never given there: "Aç ve onayla" opens the card, which asks for
  Face ID. When an answer is lost or its arrival is uncertain, "Cevap gitmedi" says so.
- The app tells the host what is on the screen (`notices.screen`), because what the owner looks at needs no notice.
- A nap belongs to the server, so it outlives a dropped connection and a restarted app. With a server that leaves `nap`
  out of its state the app does not offer one.
- A nap in a call keeps the microphone on, and dictation runs whenever somebody near it talks, so
  it uses the battery like a quiet call. Only the network and most of the drawing rest: the cube is drawn
  12 times a second instead of 30. A nap outside a call uses no microphone.
- The share extension reads the paired computer from the shared Keychain group and opens a line of its own. The server
  does not give it the call (`share: true`).
- The app sends the `phone` capability and answers `phone.call`. `PhoneDesk` finds the handler of the action. A handler
  checks the call and returns a `PhonePlan`: the words of the card that asks, and the work. The list of actions is in
  `packages/web/server/lib/vega/phone-actions.js`, and `PhoneTests` fails when an action has no handler. A new ability is a
  definition there and a handler here.
- A change runs once per call id. `PhoneLog` writes the id before the work and the result after it, so a call repeated
  after a drop or a restart gets the first answer.
- A change leaves a card in the conversation, with Undo when it can be taken back. What Undo needs is stored on the phone.
  A repeating event, an event with other people in it and a repeating reminder cannot be put back; the card that asks
  says so.
- Permission is asked when the work first needs it. After a refusal the card leads to Settings.
- An event with other people in it is changed only after the owner said yes, because the phone may tell them. EventKit
  does not say whether a calendar is shared, so an event added to a shared one is seen by the others.
- Alarms and timers use AlarmKit and ring through silent mode. The app lists only its own; the Clock app's cannot be read.
- A call, a message and a mail open the system's window, and the owner sends them there.
- Work that opens a window or asks for a permission needs the app in front. Otherwise the server is told `background`.
- Clipboard text, contacts and the location go to the computer only when asked for. The server does not log them.

## Why X and not Y

- **Why the desk view lies over the chat and does not replace it:** the chat would lose a half-written message and its place
  at every turn. Its cube rests meanwhile.
- **Why the desk view hides the page from VoiceOver in UIKit and not with `accessibilityHidden`:** the modifier left the
  page's buttons within reach, around the navigation stack as well as inside each page. SwiftUI also resets
  `accessibilityElementsHidden` on the stack's own view, so the flag goes on the views UIKit put inside it.
- **Why a bar of our own and not the system's tab bar:** the user asked for one row in a call, with the microphone and the
  end beside the pages. The system draws a `tabViewBottomAccessory` as a second row above its bar. A bar of our own only
  during a call would replace the system's at once, and nothing could turn from one into the other. So it stays outside a
  call too, and does what the system's did: the badge, the tab bar trait and the selected page for VoiceOver, the large
  picture on a long press, staying away while the keyboard is up, and scrolling the shown page to its start when it is
  touched again.
- **Why the delegate allows the turn and `Info.plist` stays portrait:** only Vega's page has something to show sideways.
- **Why one list and not one per machine:** a machine with hundreds of sessions pushed the next one out of reach, and the
  user looks for a session, not for a machine.
- **Why OpenChamber's drawings and not SF Symbols:** the user chose the picture there and looks for the same one here.
- **Why the app brings the drawings and the server sends only their names:** they are drawn at every text size and in both
  themes, also without a line. A choice this app does not know yet shows the default until its next version.
- **Why its own grey and not `.secondary`:** the system's grey stays under 4.5:1 on white.
- **Why the lists are stored when the line drops and not only in the background:** an app closed while it is on the screen
  never reaches the background and opened without its sessions.
- **Why chunks that keep only their height and not a lazy stack:** `LazyVStack` guesses the heights it has not seen, and
  with messages of very different lengths it jumped and froze. A chunk never changes, so its measured height stays true.
- **Why `PlaceKeeper` sets the offset in UIKit and not `defaultScrollAnchor(.bottom, for: .sizeChanges)`:** measured on
  iOS 26.5, that anchor did not hold a place in the middle of the list: every page threw the reader up by its whole
  height. The scroll view's own offset, moved while its new height is set, stays right within a point, and a fling goes on.
