# Vega for iOS

A native SwiftUI app for talking and writing to Vega. It has one conversation with one paired computer. The server
protocol is described in `packages/web/server/lib/vega/DOCUMENTATION.md`.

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
bun UITests/scripted-host.ts 3104 > /tmp/vega-link
TEST_RUNNER_VEGA_PAIRING_LINK="$(cat /tmp/vega-link)" xcodebuild -project Vega.xcodeproj -scheme VegaUITests \
  -destination 'platform=iOS Simulator,name=iPhone 17e' test
```

Without the link the test is skipped. Its screenshots are attachments in the result bundle.

`scripts/build-page-templates.ts` rebuilds the light and dark documents that hold a page Vega draws.

## Source folders

| Folder | Purpose |
| --- | --- |
| `Sources/App` | App entry and identity |
| `Sources/Pairing` | Pairing link, address types, and the host record in the Keychain |
| `Sources/Connection` | Direct link, encrypted relay link, and reconnecting |
| `Sources/Hearing` | Microphone chunks, sentence boundaries, and dictation |
| `Sources/Speaking` | Audio session, echo cancellation, and playback |
| `Sources/Conversation` | Protocol messages, the transcript, approvals, and the conversation state |
| `Sources/Screens` | SwiftUI views |

## Behaviour

- Dictation runs on the phone. Only text goes to the computer. There is no fallback to the server.
- A sentence ends after 700 ms of silence. The app sends an empty partial `utterance` as soon as the user
  speaks, and the server joins every sentence said before Vega's answer was heard into one turn.
- Speech that dictation cannot read plays `ask-to-repeat.pcm`, a bundled 24 kHz mono recording.
- Names in the server's `names` message are given to dictation as context.
- The app tries local addresses first and the relay second.
- A sentence that was not sent before a drop is sent once after reconnecting. The server ignores a repeated id.
- Every irreversible request asks for Face ID or the passcode. It cannot be approved by voice or approved for good.
- A drawn page runs in a sandboxed frame inside a web view with no stored data. It can report its height and open a
  tapped link.
