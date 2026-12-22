# Server security audit

Scope: `server/crates/server` and `server/crates/storage` at `f1a1ac6`.
Read-only review; no code was changed. Line numbers refer to that commit.

Summary: no critical findings. Two high, three medium, four low.

## Status

All nine findings are resolved: eight fixed, one (6) accepted and documented.
The findings below are kept as written, so they describe the code before the
fixes.

| # | Resolution |
|---|---|
| 1 | Fixed. Per-IP keys use the IPv6 /64, and IPv4-mapped addresses are unwrapped (`http/client_ip.rs`). |
| 2 | Fixed. The client is read from the end of the list, by `TRUSTED_PROXY_COUNT`. |
| 3 | Fixed. `/metrics` needs a bearer token and is a 404 when `METRICS_TOKEN` is unset. |
| 4 | Fixed. Each connection has a budget for all inbound frames, and the typing map is capped. `read.mark` has no throttle of its own: dropping a mark broke receipts, so only the frame budget bounds it. |
| 5 | Fixed. Search has a per-user limit; history, sync, receipts and profiles share another. The limits are looser than suggested: 30/min and 120/min. |
| 6 | Accepted. A lockout lasts only as long as the bucket takes to refill (docs/design.md 11.1). |
| 7 | Fixed. The logged reason is cut to 200 characters. |
| 8 | Fixed. The ban is checked again after the session is created, and the session is ended if it applies. |
| 9 | Fixed. Display names reject invisible and direction-control characters. |

## High

### 1. Per-IP limits are per IPv6 address

`http/auth.rs:88,154,190`, `realtime/send.rs:257`, `realtime/conn_cap.rs:32`

Buckets are keyed on the full client address. One host usually controls a
whole IPv6 /64, which is effectively unlimited addresses, and Cloudflare
passes IPv6 through in `CF-Connecting-IP`. Sign-up, guest, login, send and
the per-IP socket cap can all be bypassed this way.

Fix: build every per-IP key from a normalised address. Keep IPv4 as is,
mask IPv6 to its /64, and unwrap IPv4-mapped IPv6 to IPv4. Add a unit test.

### 2. `X-Forwarded-For` takes the client-controlled entry

`http/client_ip.rs:28`

The first entry of the header is used. With `X-Forwarded-For`, the client
writes the first entries and the proxy appends the real peer at the end.
`docs/deploy.md` §5 tells operators to set `CLIENT_IP_HEADER=X-Forwarded-For`
when Traefik is the edge, so following the docs bypasses every per-IP limit.

Fix: for list headers, take the last entry, or the Nth from the end with a
configured count of trusted proxies. Single-value headers such as
`CF-Connecting-IP` are unaffected.

## Medium

### 3. `/metrics` is public unless the operator blocks it

`http/mod.rs:86`

It is served on the app port to anyone. `docs/deploy.md` §9 asks for a
manual Traefik or WAF rule, so a missed step leaves it open (fails open).
It exposes traffic levels, connection counts and rate-limit rejections.

Fix: serve it on a separate internal listener that Traefik doesn't route,
or require a bearer token from config.

### 4. Most WebSocket frames have no rate limit

`realtime/gateway.rs:254,349-368`, `realtime/mutate.rs:388`

Send, edit, delete and react are limited. The rest are not:

- `read.mark`: a Postgres membership lookup, an `UPDATE` and a publish per
  frame.
- `typing`: a Postgres lookup per new room ID.
- `presence.set`: a Redis script per frame.

Also, `last_typing` grows without bound when a client sends `typing` for
random room IDs, because the entry is added before the membership check.
One socket can keep Postgres busy.

Fix: an in-memory token bucket per connection over all inbound frames
(close with 4008 when it stays exhausted). Record a typing room only after
the membership check passes, or cap the map. Throttle `read.mark` per room
the way `typing` is.

### 5. Expensive REST reads have no limit

`http/search.rs:40`, `http/messages.rs:119,152`, receipts and profiles

Search sorts every match; sync can read up to 100 rooms × 500 messages plus
their change feeds; history, receipts and profiles are unbounded in rate.

Fix: per-user buckets through `rate_limit::enforce`, for example search
10/min and sync or history 30/min.

## Low

### 6. Account lockout through the login bucket

`http/auth.rs:159`

Anyone who knows an email can keep that account's login bucket empty.
Accept and document it, or let IPs that have signed in to the account before
keep a small allowance.

### 7. Unbounded attacker text in logs

`http/auth.rs:325`

The GitHub callback's `error` query value is logged as `reason` with no
length cap. Logs are JSON, so it can't forge lines. Fix: log only known
reasons, or truncate.

### 8. A ban can race an in-flight login

`admin.rs:50-78`, `http/auth.rs` (login)

Login checks `banned_at` before creating the session; a ban that lands in
between leaves the banned user with a fresh session. Fix: check `banned_at`
again after inserting the session, or when a session is refreshed.

### 9. Display names allow invisible direction-control characters

`auth/validate.rs` (`display_name`)

Only control characters are rejected, so format characters such as U+202E
pass and can be used to spoof names. Fix: also reject Unicode format
characters, or render names with `unicode-bidi: isolate`.

## Checked, nothing to fix

- Sessions: 32-byte random tokens, only their hash stored; Redis is checked
  on every request and deleted first on logout and revoke; revoke is scoped
  to the caller; guest sessions end with the account.
- Cookies: `__Host-` prefix and `Secure` over HTTPS, `HttpOnly`,
  `SameSite=Lax`, exact-name parsing.
- CSRF: exact `Origin` match, missing `Origin` rejected on unsafe methods;
  the WebSocket upgrade checks `Origin`, session and subprotocol.
- GitHub sign-in: random `state`, PKCE S256, single-use state via `GETDEL`,
  nonce cookie compared in constant time, no scopes; the access token and
  client secret are never logged.
- SQL injection: every query is a sqlx macro with bound parameters; the only
  dynamic SQL is in the integration test harness.
- CQL injection: prepared statements; `format!` only splices a constant
  column list; maintenance deletes use bound parameters.
- Logging: request spans record the path only, not query strings; internal
  errors are logged server-side and answered generically; no emails, tokens,
  passwords or message content in log fields.
- Rate limiter: atomic Lua script, Redis clock, all-or-nothing across
  buckets, non-positive config rejected, fails closed on Redis errors. The
  socket cap fails open by design (documented).
- Input limits: message content, handles, room names, `req_id`,
  `presence.watch`, profile and sync list sizes, search query length, body
  and frame size limits.
- Security headers: CSP, `frame-ancestors`, `nosniff`, COOP and CORP, HSTS
  over HTTPS.

## Not security

- The CSP's `img-src 'self' data:` blocks GitHub avatar images.
- HSTS `preload` has no effect on a subdomain.
