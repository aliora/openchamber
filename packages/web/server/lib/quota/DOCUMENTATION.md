# Quota Module Documentation

## Purpose
This module fetches the usage limits of the engines' own subscriptions in the web server runtime: Claude Code, Codex and Antigravity. Each provider reads the sign-in its CLI keeps on this machine. Nothing here reads OpenCode's credential store or asks the OpenChamber server for credentials.

Node server entrypoints apply `../network-defaults.js` before serving requests,
including the daemon launched directly through `server/index.js`. Connection
attempts get 5 seconds without changing address-family selection. The VS Code
extension applies the same policy in its own process at activation.

## Entrypoints and structure
- `packages/web/server/lib/quota/index.js`: public entrypoint imported by `packages/web/server/lib/opencode/feature-routes-runtime.js`.
- `packages/web/server/lib/quota/routes.js`: Express route registration (`GET /api/quota/providers`, `GET /api/quota/:providerId`).
- `packages/web/server/lib/quota/providers/index.js`: provider registry, configured-provider list, and provider dispatcher.
- `packages/web/server/lib/quota/providers/claude/`: Claude credential discovery, usage transforms, and rate-limit handling.
- `packages/web/server/lib/quota/providers/codex.js`: Codex credential read and usage mapping.
- `packages/web/server/lib/quota/providers/antigravity.js`: Antigravity usage read from the `agy` CLI.
- `packages/web/server/lib/quota/limit-reset-notice.js`: one notification per account and granted limit reset.
- `packages/web/server/lib/quota/limit-reset-claims.js`: record of limit reset requests that got no clear answer.
- `packages/web/server/lib/quota/providers/claude/limit-reset.js`: spends one Claude limit reset.
- `packages/web/server/lib/quota/limit-reset-terminal.js`: terminal command that opens Claude Code on its reset screen.
- `packages/web/server/lib/quota/utils/`: shared auth, transform, and formatting helpers.

## Supported provider IDs (dispatcher)

These provider IDs are dispatchable via `fetchQuotaForProvider(providerId)` in `packages/web/server/lib/quota/providers/index.js`. Any other ID answers `ok: false`, `configured: false`, `error: Unsupported provider`.

| Provider ID | Display name | Module | Credential |
| --- | --- | --- | --- |
| `claude` | Claude | `providers/claude/` | Claude Code Keychain entry (macOS), `${CLAUDE_CONFIG_DIR:-~/.claude}/.credentials.json`, then `CLAUDE_CODE_OAUTH_TOKEN` |
| `codex` | Codex | `providers/codex.js` | `${CODEX_HOME:-~/.codex}/auth.json` (`tokens.access_token`, `tokens.account_id`) |
| `antigravity` | Antigravity | `providers/antigravity.js` | None read: the `agy` CLI answers for its own sign-in |

## Configured versus failing
A provider is **configured** when its CLI holds a sign-in on this machine. The dispatcher checks that first, through the provider's `isConfigured()`, which may return a promise:

- No sign-in, or a credential read that throws, answers `configured: false` and the provider's `fetchQuota()` never runs. The UI hides such a provider and offers sign-in guidance on its own page.
- A provider with a sign-in whose `fetchQuota()` fails (expired token, HTTP error, network) answers `configured: true`, `ok: false` and an `error`.
- `GET /api/quota/providers` lists the configured IDs. It reads local files only, so it has no failure of its own to report.

## Response contract
All providers return results via shared helpers to preserve API shape:
- Required fields: `providerId`, `providerName`, `ok`, `configured`, `usage`, `fetchedAt`
- Optional fields: `error`, `planLabel`, `limitReset`

Provider modules export `providerId`, `providerName`, `isConfigured()`, and `fetchQuota()`.
`fetchQuota()` returns a quota result with `usage.windows` keyed by window name (for example `5h`, `7d`, `weekly`) and optional per-model `usage.models` data.

## Named account scope

Quota routes resolve the requested `accountId`, or the engine's saved default when omitted, through `EngineAccounts`. For named Claude and Codex profiles, the routes pass `{ accountId, configDir }` to the quota dispatcher so each profile reads its own CLI credentials (`Claude Code-credentials-<sha256(configDir)[:8]>` on macOS Keychain or `<configDir>/.credentials.json` for Claude; `<configDir>/auth.json` for Codex) and keeps its own rate-limit cache and cooldown. Named profiles never fall back to the ambient Keychain entry or `CLAUDE_CODE_OAUTH_TOKEN`. An explicit `accountId=default` selects the ambient CLI sign-in. A broken registry fails the request instead of falling back to another account.

## Credentials are read-only
OpenChamber never writes to a CLI's credential store and never refreshes its OAuth token. Anthropic does not support two live refresh tokens for one client, and Codex rejects a refresh token it has already exchanged, so a refresh here would sign the user out of Claude Code or Codex. Credentials are read fresh per request so a refresh done by the CLI is picked up immediately; the macOS Keychain read (`security find-generic-password`, up to 10 s) runs as a child process the caller awaits, never blocking the event loop, and concurrent callers share the read in flight without caching its result; an expired token yields an explicit "sign in again" error rather than a bare 401. Token contents are never logged, including when a credential file is malformed.

## Claude credential and limit semantics

Claude quota reports the subscription limits Claude Code itself is bound by, read from `GET https://api.anthropic.com/api/oauth/usage?cedar_ember=1`.

- **Credential sources**, in priority order: the macOS Keychain entry `Claude Code-credentials`, then `${CLAUDE_CONFIG_DIR:-~/.claude}/.credentials.json` (the Linux/WSL location), then `CLAUDE_CODE_OAUTH_TOKEN`. The Keychain wins on macOS because the credentials file there is a leftover Claude Code no longer updates. Without any of them the provider is not configured.
- **Limits come from the `limits` array**, keyed by `kind`: `session` maps to the `5h` window, `weekly_all` to `7d`, and `weekly_scoped` to a per-model `7d` window named by `scope.model.display_name`. The legacy `five_hour`/`seven_day` fields are only a fallback; `seven_day_sonnet`/`seven_day_opus` are no longer populated by Anthropic. Unrecognized limit kinds and Anthropic's rotating internal code names (`nimbus_quill`, `tangelo`, ...) are ignored rather than guessed at.
- **Extra usage** is reported as the `extra_usage` window from `spend`, only while `spend.enabled` is true, with a money `valueLabel`.
- **Limit reset**: Anthropic sometimes grants an account an early reset of its limits. The `cedar_ember=1` query adds the grants to the same answer, so reading them costs no extra request. (`skip_spend=1` would drop the extra usage row, so it is not sent.) `toLimitReset` reports `limitReset: { grantId, kind, status, resetsLeft, expiresAt, weeklyResetsAt }` only for `eligible: true` with a grant that has started, has not ended and has `resets_left`. `kind` is what it renews: `full`, `session`, `weekly`, or `fable` for a grant with `gives_back_weekly`. `status` is `ready` only for the `next_grant_id` that is `usable_now`, not paused, outside a cooldown and, with `use_requires_limit`, at a limit; otherwise `needsLimit` or `blocked`. The usage itself never depends on these fields. Anthropic decides per client whether to show a grant and may answer `eligible: false` with reason `surface` although the account has one, so a missing `limitReset` is no proof that there is none. The UI then shows no reset row, because nothing else reports the grant either: the CLI's `get_usage` answers `cedar_ember: null` and its `initialize` command list leaves `/limit-reset` out (2.1.357).
- **Using a limit reset**: `POST /api/quota/claude/limit-reset` with `{ accountId, grantId }` runs only after the user's second confirmation and answers `{ outcome, reason? }`. With one credential it reads the profile (for the organization) and the usage again, so the request cannot reach another account than the token's, and it stops if the confirmed grant is not `ready` any more. Then it sends a single `POST /api/organizations/{organization}/reset_rate_limits` with `{ program, grant_id, request_id }`. It never retries and never follows a redirect: a grant works once.
- **Unclear answers**: only documented results and 401, 403 and 429 count as `refused`. A timeout, another HTTP error or an unknown result is `unconfirmed`, because the reset may be spent. `limit-reset-claims.js` writes the request to `limit-reset-claims.json` in the data directory before it leaves and removes it on a clear answer. While an entry is left, also after a restart, the same grant is reported as `unconfirmed` and no second request is sent, for any profile of that organization. It is resolved once Anthropic lists the grant with fewer resets or not at all. The file holds no token and the organization only as a hash. If it cannot be read or written, nothing is sent.
- **No client impersonation**: other tools see more grants by sending Claude Code's `User-Agent` and `x-app`. OpenChamber does not: a `surface` refusal is Anthropic's decision, and Claude Code itself is the way out.
- **Limit reset in Claude Code**: `GET /api/quota/claude/limit-reset/terminal-command?accountId=` answers `{ command }`, or `null` without an installed Claude Code (`limit-reset-terminal.js`). The command starts the installed CLI with `--prefill '/limit-reset'`, which types the command without sending it. That matters because without a one-time reset the command may use the weekly 5-hour reset with no further question. A named account gets its own `CLAUDE_CONFIG_DIR` and loses ambient credentials, including the ones a shell profile exports; the default account keeps the terminal's environment. Only paths enter the command, quoted, and never a label or token. On Windows it is an encoded PowerShell command, so it does not depend on the terminal's shell.
- **Limit reset notice**: `routes.js` hands every answer with a `limitReset` that is not `unconfirmed` to `limit-reset-notice.js`, which announces it once per account and grant and remembers that in `limit-reset-notices.json` in the data directory, so a restart does not repeat it. It rides on quota reads the UI makes anyway, not on a poll of its own, so a grant is announced when that account's usage is next read. That is mostly while the app is in front, so the notice asks to be shown there too. A notice the rate window refuses is tried again on the next read. VS Code has neither notification delivery nor the request route, so it sends no notice and reports a usable grant as `page`: the row links to the reset page.
- **Rate limiting**: Anthropic returns 429 aggressively. The last successful usage payload is cached in memory and reserved during a cooldown (`Retry-After`, else five minutes, capped at one hour). The cache is keyed by a hash of the access and refresh tokens, so switching accounts drops it instead of showing the previous account's numbers. A changed hash clears the cooldown too, even when no payload was cached yet, so a Claude Code refresh is tried immediately. A credential whose `expiresAt` has already passed is reported as expired before the request and never starts a cooldown.
- **Runtime parity**: Web/Electron and VS Code preserve the last successful Claude values during the same bounded 429 cooldown, and both check the token's expiry before the request, so an expired token reads as an expired session instead of a rate limit. Quota dispatchers also coalesce concurrent refreshes for the same provider in each runtime, while requests for different providers remain parallel.

## Codex credential and limit semantics

Codex quota reads `GET https://chatgpt.com/backend-api/wham/usage` with the ChatGPT sign-in Codex CLI keeps in `${CODEX_HOME:-~/.codex}/auth.json`: `tokens.access_token` as the bearer token and `tokens.account_id` as `ChatGPT-Account-Id`.

- **Not configured** when the file is missing, empty, malformed, holds an API-key login without `tokens`, or when Codex keeps its login in the OS keyring instead of the file. A 401 reports "Codex session expired. Open Codex to sign in again." since only Codex refreshes the token.
- **Windows**: `rate_limit.primary_window` and `secondary_window` are labeled from their duration (`5h`, `weekly`, other durations as `<n>d`/`<n>h`).
- **Credit balance**: `credits.balance` is an OpenAI credit count, not a dollar amount. It is exposed as a plain numeric `credits_balance.valueLabel` under the UI's localized Credits Balance title, without a currency symbol or two-decimal money rounding. Numeric strings are accepted; zero, unlimited, and unavailable balances keep their own handling. The separate business-account `spend_control.individual_limit` window is the `credits` window.
- Keep `providers/codex.js` and `packages/vscode/src/quotaProviders.ts` in sync. The VS Code extension has its own copy of this logic.

## Antigravity limit semantics

Antigravity quota is what `agy` itself reports, read through the CLI rather than any Google endpoint; OpenChamber never reads agy's token files.

- **Configured** when `agy models` lists models (`getAgyAuthStatus` in `engine/antigravity/adapter.js`). A named account runs every command in that account's environment, and its results are cached per account. Without a sign-in no print-mode command runs, since print mode could start a sign-in.
- **Limits** come from `agy -p /usage --output-format json`, a slash command that answers without a model turn (`num_turns` 0, no tokens). Each bucket of each `command.data.groups[]` becomes the window `<group name> · <bucket window>` (`weekly` or `5h`), with `usedPercent` `(1 - remaining_fraction) * 100` and `resetAt` from `reset_time`. A bucket without a numeric fraction is skipped. The UI labels the part after ` · ` like any other window.
- **Credits**: `agy -p /credits --output-format json` gives `remaining_credits`, shown as the `credits_balance` value. A failed credits read leaves it out.
- **Caching**: the sign-in check and a successful result are kept for 60 seconds; a failed read is not cached. Each command has a 20 second limit.
- `packages/vscode/src/quotaProviders.ts` runs the same commands with the agy binary from `~/.local/bin`, `/usr/local/bin` or `%LOCALAPPDATA%\agy\bin`.

## Add a new provider (quick steps)
1. Choose module shape based on complexity:
   - Simple providers: create `packages/web/server/lib/quota/providers/<provider>.js`.
   - Providers with multi-source auth, multiple API calls, or non-trivial transforms: create `packages/web/server/lib/quota/providers/<provider>/` with split modules like Claude (`index.js`, `auth.js`, `transforms.js`).
2. Read the sign-in the provider's own CLI keeps. A missing sign-in is `null`, which reports as not configured; throw only for a failure with a sign-in present.
3. Export `providerId`, `providerName`, `isConfigured`, and `fetchQuota`.
4. Use shared helpers from `packages/web/server/lib/quota/utils/index.js` (`buildResult`, `toUsageWindow`, conversion helpers) to keep payload shape consistent.
5. Register the provider in `packages/web/server/lib/quota/providers/index.js`.
6. Mirror it in `packages/vscode/src/quotaProviders.ts` and in the UI list (`QuotaProviderId` in `packages/ui/src/types/quota.ts`, `QUOTA_PROVIDERS` in `packages/ui/src/lib/quota/providers/index.ts`).
7. Update this file with the provider ID, module path, and credential source.

## Notes for contributors
- Keep provider IDs stable; clients use them directly.
- Avoid adding alias-based dispatch in `fetchQuotaForProvider`; dispatch expects exact provider IDs.
