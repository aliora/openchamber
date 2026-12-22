# UI Auth Module Documentation

## Purpose
This module owns OpenChamber UI authentication for browser access, including password session auth, WebAuthn passkeys, and trusted-device session handling.

Trusted-device access has one durable credential model: a remote client bearer token stored by `packages/web/server/lib/client-auth/remote-clients.js`. Password, passkey, and Pairing v2 are issuance methods for that credential, not separate credential systems. Issued client tokens are returned once, stored server-side only as hashes, and are later authenticated via `Authorization: Bearer oc_client_...`.

Pairing v2 is implemented by `packages/web/server/lib/client-auth/pairing.js`. It stores short-lived one-time pairing sessions with hashed secrets, exposes create/cancel/redeem routes under `/api/client-auth/pairing/*`, and redeems a valid pairing secret into the same remote client token used by password/passkey trusted-device flows.

## Entrypoints and structure
- `packages/web/server/lib/ui-auth/ui-auth.js`: UI auth controller runtime, cookie/session issuance, rate limiting, and auth route handlers.
- `packages/web/server/lib/ui-auth/ui-passkeys.js`: passkey store and WebAuthn registration/authentication verification helpers.
- `packages/web/server/lib/ui-auth/session-cookie.js`: resolves the session cookie name from a request's `Host` port; shared by session issuance and validation in `ui-auth.js` and notification/session identity extraction in `packages/web/server/lib/security/request-security.js`.
- `packages/web/server/lib/client-auth/remote-clients.js`: trusted-device client token storage, bearer authentication, last-used tracking, and revocation.
- `packages/web/server/lib/client-auth/pairing.js`: short-lived Pairing v2 sessions and one-time secret redemption into trusted-device client tokens.

## Two-factor sign-in (TOTP)
`ui-totp.js` adds an optional second factor to the UI password: a 6-digit RFC 6238 code (SHA-1, 30 s) from Google Authenticator or any TOTP app, built on Node `crypto` only.

- Store: `$OPENCHAMBER_DATA_DIR/ui-totp.json`, mode `0600`, written atomically. It holds the base32 secret, `lastUsedStep` and SHA-256 hashes of 10 one-time recovery codes. It is re-read on each check, so `openchamber auth totp setup|disable` applies to a running server. A store that exists but cannot be parsed keeps the factor on and accepts no code.
- Verification accepts one step of drift either way, compares every candidate with `timingSafeEqual`, and refuses any step at or below `lastUsedStep`, so a code works once. A recovery code is marked used.
- Sign-in: with TOTP on, `POST /auth/session` without `totpCode` answers `401 { error: 'Invalid credentials', totpRequired: true }` without checking the password or spending an attempt. With a code, password and code are checked together and either failure gives the same `401`, counted by the shared login rate limit. The code is only consumed when the password was right.
- Sessions: the JWT carries `mfa`. While TOTP is on, `isSessionValid` accepts only `mfa: true`, so sessions from before it was enabled stop working; the browser that enables it gets a fresh `mfa` cookie. Passkey sign-in issues `mfa: true` (WebAuthn user verification is required).
- Not affected: bearer `oc_client_*` device tokens already issued (paired desktop/mobile apps, relay traffic, host tokens), the internal server credential, and pairing redeem. Issuing a new device token or a pairing session needs a sign-in that passed both factors, or the `desktop-local` client.
- Clients: the web sign-in screen, the desktop remote sign-in and the mobile app's password step show a code field once the server answers `totpRequired`. Desktop SSH instances sign in with the stored password only, so against a server with TOTP on they stop with an explicit two-factor error; add that server with a pairing code instead.
- Management (`requireSessionAuth`, browser session only): `GET /api/auth/totp`, `POST /api/auth/totp/setup { password }`, `POST /api/auth/totp/enable { setupId, code }`, `POST /api/auth/totp/disable { password, code }`, `POST /api/auth/totp/recovery-codes { password, code }`. The pending secret lives in memory for 10 minutes and is written only after the first code matches.

## Session cookie scoping
Browsers key a cookie jar on the host only, never the port (RFC 6265). Two OpenChamber instances reached through the same hostname on different ports therefore shared a single `oc_ui_session` cookie. Logging into the second overwrote the first instance's session cookie (issue #2377). This affects LAN and loopback hosts alike.

`sessionCookieNameForRequest(req, base)` folds the request `Host` port into the cookie name: `oc_ui_session_<port>` when the host carries an explicit port (including a port from `x-forwarded-host`), or the bare `oc_ui_session` when it does not. `localhost:3000` and `localhost:3001` use separate names, just like two ports on one LAN address. Password and browser passkey login both call `issueSession` and receive this cookie. Session validation, clearing, and notification identity extraction use the same resolver; identity extraction does not provide a CSRF token. Bearer-token validation is unchanged.

Compatibility: upgrading renames the cookie for any explicit-port host, so already-signed-in browser sessions must log in once again. No on-disk format changes.

## Internal server credential
The engines run inside this server, so "the OpenCode server" that background runtimes call (scheduled tasks, session assist, message queue, event streams, ...) is this same server on `http://127.0.0.1:<port>`. Those calls carry no browser session, so behind a UI password they used to get `401`.

`internal-credential.js` holds a per-process credential: 32 random bytes generated when the module loads, kept only in memory, never written to disk, the environment, logs, settings or any response. Rotation is a restart.

- Sending: `getOpenCodeAuthHeaders()` (`opencode/auth-state-runtime.js`) adds the `x-openchamber-internal-auth` header only while `isSelfTarget(openCodeBaseUrl, <listening port>)` holds: plain `http` to `127.0.0.1`, `localhost` or `[::1]` on this server's own port. An external OpenCode target never receives it. It does not change `isOpenCodeConnectionSecure()`.
- Accepting: `hasInternalCredential(req)` compares SHA-256 digests with `timingSafeEqual` and also requires the TCP peer (`req.socket.remoteAddress`, never `req.ip` or `X-Forwarded-For`) to be loopback. The secret is the gate; behind a reverse proxy every peer is loopback, so the loopback check only stops a leaked value from being replayed from the LAN when the server listens there directly.
- Scope: `requireAuth` (HTTP and SSE under `/api`, both with a UI password and with `requireClientAuth`) and `ensureSessionToken`, which returns `internal:server` so WebSocket upgrades behave the same. `requireSessionAuth` and `resolveAuthContext` ignore it, so it cannot manage clients or passkeys, reset auth, or mint URL tokens.

## Login lockout (login-lockout.js)

Off by default. `OPENCHAMBER_LOGIN_LOCKOUT_MINUTES=1,5,15,60` replaces the plain rate limit with router-style locks for a server reachable from the internet: `OPENCHAMBER_RATE_LIMIT_MAX_ATTEMPTS` wrong tries in a row lock one client, each further lock uses the next length, and the last one repeats.

- Budget: password, authenticator code, recovery code and passkey attempts of one client (`req.ip`, an IPv6 address by its /64) share it. An attempt is charged before it is checked, so parallel requests cannot exceed it. A sign-in without a code while TOTP is on checks nothing and costs nothing.
- Reset: only a completed sign-in, or 24 hours without an attempt.
- Answers: a wrong try returns `attemptsRemaining`; the one that locks already returns 429 with `retryAfter` (seconds).
- Store: `ui-login-lockout.json` in the data dir (0600), addresses and counters only. It survives a restart. It is re-read on every attempt, so deleting the file or one entry unlocks a running server. While it is damaged or cannot be written, the last known state in memory counts.
- Pairing (`/api/client-auth/pairing/redeem`) keeps its own limit: its secret is 32 random bytes and works once.

## Public exports (ui-auth.js)
- `readSessionTtlMs(raw, unitMs, fallbackMs)`: parses a positive session lifetime from an environment value, else the fallback. Defaults come from `OPENCHAMBER_UI_SESSION_TTL_HOURS` (12) and `OPENCHAMBER_UI_TRUSTED_SESSION_TTL_DAYS` (7, used when the user ticks "trust this device").
- `createUiAuth({ password, cookieName, sessionTtlMs, trustedSessionTtlMs, readSettingsFromDiskMigrated, totpController, loginLockoutController })`: creates UI auth controller with methods:
  - `enabled`
  - `requireAuth(req, res, next)`
  - `handleSessionStatus(req, res)`
  - `handleSessionCreate(req, res)`
  - `handlePasskeyStatus(req, res)`
  - `handlePasskeyRegistrationOptions(req, res)`
  - `handlePasskeyRegistrationVerify(req, res)`
  - `handlePasskeyAuthenticationOptions(req, res)`
  - `handlePasskeyAuthenticationVerify(req, res)`
  - `handlePasskeyList(req, res)`
  - `handlePasskeyRevoke(req, res)`
  - `handlePasskeyRename(req, res)`
  - `handleResetAuth(req, res)`
  - `handleTotpStatus`, `handleTotpSetup`, `handleTotpEnable`, `handleTotpDisable`, `handleTotpRecoveryCodes`
  - `ensureSessionToken(req, res)`
  - `dispose()`

## Public exports (ui-passkeys.js)
- `createUiPasskeys({ passwordBinding, readSettingsFromDiskMigrated, storeFile, rpName, challengeTtlMs })`: creates passkey runtime with methods:
  - `enabled`
  - `getStatus(req)`
  - `listPasskeys(req)`
  - `revokePasskey(req, passkeyId)`
  - `renamePasskey(req, passkeyId, label)`
  - `clearAllPasskeys()`
  - `beginRegistration(req, { label })`
  - `finishRegistration(payload)`
  - `beginAuthentication(req)`
  - `finishAuthentication(payload)`
  - `dispose()`
