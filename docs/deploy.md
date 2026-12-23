# Deploying to Dokploy (chat.jmistry.com)

The whole app ships as **one image** (`deploy/Dockerfile`): the Rust server plus
the built web client, which the server serves from `STATIC_DIR`. Dokploy builds
it, runs the stack in `deploy/dokploy.compose.yaml`, and puts its own Traefik in
front for TLS and routing. The live deployment is **https://chat.jmistry.com**,
redeployed automatically on every push to `main` that passes CI.

This guide is the end-to-end runbook: DNS, the GitHub OAuth app, the Dokploy
Compose application, environment variables, the security model, verifying a
deploy, and day-two operations.

---

## 1. Architecture in one picture

```
                         Cloudflare (DNS + optional proxy, TLS)
                                      │  CF-Connecting-IP: <real client ip>
                                      ▼
                        Dokploy Traefik  (TLS termination, routing)
                                      │  ┌───────────────┐
                           round-robin│  │  no sticky     │
                            /readyz hc │  │  sessions      │
                      ┌───────────────┴──┴───────┐
                      ▼                           ▼
                 server (replica 1)          server (replica 2)   :8080  (expose only)
                      │        │        │
            ┌─────────┘        │        └──────────┐
            ▼                  ▼                   ▼
        Postgres            Redis               ScyllaDB
      (rooms/users)   (sessions, pub/sub,     (message history,
                       rate limits, idemp.)     bucketed by room)
```

- **Nothing publishes a host port.** Every service is reachable only over the
  compose network; the sole ingress is Dokploy's Traefik. This is what makes the
  client-IP trust model safe (§5).
- **Two stateless server replicas.** Any instance serves any request. A
  redeploy replaces both together, so the site is briefly down (§7).

---

## 2. Prerequisites

1. **Dokploy host** — the project's is 8 cores / 32 GB RAM.
2. **DNS** — an `A`/`AAAA` (or Cloudflare proxied) record for
   `chat.jmistry.com` pointing at the Dokploy host.
3. **GitHub OAuth app** (optional, enables "Sign in with GitHub"):
   - Homepage URL: `https://chat.jmistry.com`
   - Authorization callback URL:
     `https://chat.jmistry.com/api/auth/github/callback`
   - Copy the **Client ID** and generate a **Client secret**.

---

## 3. Create the Dokploy application

1. In Dokploy, create a **Compose** application from this repository.
2. Set the **Compose path** to `deploy/dokploy.compose.yaml`.
3. Set the environment variables from §4.
4. Add a **Domain**: host `chat.jmistry.com`, service **`server`**, port
   **8080**, HTTPS on (Let's Encrypt), and **sticky sessions OFF** — any replica
   can serve any request and the design depends on it (docs/design.md §2).
5. **Deploy after CI**: turn **auto-deploy on** and set the **trigger type to
   "On Tag"**. Then copy the application's deploy webhook URL into a GitHub
   Actions secret named `DOKPLOY_WEBHOOK_URL`. The `deploy` job in
   `.github/workflows/ci.yml` calls it once every other job has passed.
   - "On Tag" makes Dokploy ignore plain pushes, which would deploy without
     waiting for the tests. Pushing a git tag does still deploy directly.
   - Auto-deploy has to stay on: when it is off, Dokploy refuses the webhook
     too.
   - To check it, push to `main` and watch the site: it should restart once,
     after CI finishes. A restart while CI is still running means Dokploy is
     still deploying on push: reload its page to see that "On Tag" was saved,
     and look for a second application that uses this repository.
   - The URL lets anyone who has it start a deploy, so treat it as a secret.
6. Deploy. The `migrate` service runs the Postgres and Scylla migrations once
   and exits; the two `server` replicas start only after it succeeds.

---

## 4. Environment variables

Set secrets in Dokploy's env editor; never commit them.

| Variable | Required | Value for chat.jmistry.com |
|---|---|---|
| `PUBLIC_URL` | **yes** | `https://chat.jmistry.com` — the origin browsers load. Drives the GitHub redirect, the default allowed origin, **HSTS and `Secure` `__Host-` cookies** (they turn on automatically because it is `https://`). |
| `POSTGRES_PASSWORD` | **yes** | a long random secret. |
| `ALLOWED_ORIGINS` | no | defaults to `PUBLIC_URL`. Comma-separated list only if the app is reached from more than one origin. |
| `CLIENT_IP_HEADER` | no | defaults to `CF-Connecting-IP`. If you do **not** proxy through Cloudflare, set this to the header Traefik forwards the real client IP in (e.g. `X-Forwarded-For`). See §5 — getting this wrong breaks the per-IP rate limits. |
| `TRUSTED_PROXY_COUNT` | no | defaults to `1`. Only matters when `CLIENT_IP_HEADER` is a list such as `X-Forwarded-For` (§5). |
| `METRICS_TOKEN` | no | bearer token for `/metrics`. Unset, the endpoint is a 404 (§6). |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | no | from §2.3. Set **both or neither**. |
| `SCYLLA_SMP` / `SCYLLA_MEMORY` | no | shards / memory for Scylla (default `2` / `4G`). Raise to fit the host. |
| `SCYLLA_REPLICATION_FACTOR` | no | `1` for a single Scylla node. |
| `RUST_LOG` | no | log filter; default `info`. |

`PUBLIC_URL` being `https://` is the single switch that puts the whole app into
"production security" mode: HSTS is emitted, cookies become `__Host-`-prefixed
and `Secure`, and the CSP upgrades insecure requests. There is no separate flag
to forget.

---

## 5. The client-IP trust model (read before changing ingress)

The per-IP rate limits (sign-up, guest, login, sends) and the per-IP socket cap
read the client IP from `CLIENT_IP_HEADER`. The server trusts that header — which
is safe **only** because port 8080 is not reachable except through the proxy.
Nothing in the compose publishes a host port, so the only path in is Traefik,
which sets the header to the true peer address.

**Do not** publish 8080 to the host or the internet, and **do not** point the
domain at the server without a proxy in between. Either would let a client send
a forged header and bypass every per-IP limit (docs/design.md §11.1).

Pick the header and the proxy count to match your ingress:

- **Cloudflare in front of Dokploy** (the default): keep
  `CLIENT_IP_HEADER=CF-Connecting-IP`. It is a single-value header Cloudflare
  sets, so `TRUSTED_PROXY_COUNT` doesn't matter (leave it at 1).
- **Traefik is the edge**: set `CLIENT_IP_HEADER=X-Forwarded-For` and keep
  `TRUSTED_PROXY_COUNT=1`. `X-Forwarded-For` is a list the client can prepend
  forged entries to, so the server reads the entry **one from the end** (the
  one Traefik appended), not the first. With one trusted proxy that is the real
  client; the forged prefix is ignored.
- **Cloudflare *and* Traefik both parsing `X-Forwarded-For`**: set
  `TRUSTED_PROXY_COUNT=2` so the server reads the second entry from the end.

Getting the count wrong doesn't expose anything — it just reads the wrong hop —
but it weakens the per-IP limits, so match it to the real chain.

---

## 6. Security headers and `/metrics`

**The server sets its own security headers on every response**
(`server/crates/server/src/http/security.rs`), so there is nothing to configure
in Traefik for them. They are:

- `Content-Security-Policy` — `default-src 'self'`; no third-party origins; the
  WebSocket connects same-origin; `frame-ancestors 'none'`, `base-uri 'none'`,
  `object-src 'none'`, `form-action 'self'`; `upgrade-insecure-requests` in
  production.
- `Strict-Transport-Security` — `max-age=63072000; includeSubDomains; preload`
  (emitted only when `PUBLIC_URL` is `https://`).
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Resource-Policy: same-origin`, and a restrictive
  `Permissions-Policy` (camera, microphone, geolocation, etc. all denied).

You can confirm them after deploy with
`curl -sI https://chat.jmistry.com | grep -i -E 'content-security|strict-transport|x-content|x-frame|referrer|permissions|cross-origin'`
or a scan at https://securityheaders.com (target: A/A+).

**`GET /metrics`** (Prometheus) is on the app port but **guarded by a bearer
token**. Set `METRICS_TOKEN` to a long random value and scrape with
`Authorization: Bearer <token>`. When `METRICS_TOKEN` is unset the endpoint is
**disabled** (returns 404), so a forgotten config never exposes metrics — it
fails closed, not open. A wrong or missing token is also a 404, so the endpoint
doesn't advertise itself. Keep the Traefik block rule in §9 as well, as defense
in depth, and scrape over the internal network (docs/design.md §13).

---

## 7. Deploys, auto-deploy, and the reconnect blip

A push to `main` that passes CI triggers a rebuild and recreates the
`server` replicas (§3, step 5). On SIGTERM each instance **drains gracefully**:

1. `/readyz` starts returning 503, so Traefik stops routing new traffic to it.
2. Every open socket is sent a `reconnect` frame with a short randomised delay.
3. The sockets close; clients retry until a new replica is up, then resync.

Compose recreates both replicas at once, so the site is unreachable until the
new ones are up: about 20 seconds on the 2026-12-22 deploy. Clients reconnect on
their own and resync, so no messages are lost. Avoiding the gap needs Stack mode
or two separate services (docs/design.md §14.3).

---

## 8. Verify a deployment

```bash
# Health (public):
curl -sf https://chat.jmistry.com/healthz          # -> ok
curl -sf https://chat.jmistry.com/readyz | jq       # all deps true, shutting_down:false

# Security headers (expect CSP, HSTS, nosniff, DENY, ...):
curl -sI https://chat.jmistry.com | grep -iE 'content-security|strict-transport|x-content|x-frame|referrer|permissions|cross-origin'

# /metrics must NOT be reachable without the token (expect 404):
curl -s -o /dev/null -w '%{http_code}\n' https://chat.jmistry.com/metrics
# With the token, over the internal network, it renders (expect 200):
# curl -sf -H "Authorization: Bearer $METRICS_TOKEN" http://server:8080/metrics | head

# GitHub sign-in config is live:
curl -s https://chat.jmistry.com/api/auth/config | jq
```

Then open https://chat.jmistry.com, use **Try as guest**, send a message in a
demo room, and open a second browser to confirm real-time fan-out.

---

## 9. Keep `/metrics` internal (Traefik snippet)

Attach a middleware on the router that serves `chat.jmistry.com` to return 403
for `/metrics` (and scrape from inside the compose network at
`http://server:8080/metrics`):

```yaml
# Dokploy → Traefik file provider (adjust router/service names to your stack)
http:
  middlewares:
    block-metrics:
      replacePathRegex:
        regex: "^/metrics$"
        replacement: "/__blocked"   # 404s, or use an ipAllowList middleware instead
```

Prefer an `ipAllowList` middleware restricted to your monitoring network if you
scrape from outside the compose network.

---

## 10. Operator commands

Run inside a `server` container (there is no UI or HTTP endpoint for these):

```bash
# Suspend an account: ends its sessions and refuses future logins.
docker exec <container> /app/server admin ban <handle>

# Delete a single message (fans out exactly like the author's own delete).
docker exec <container> /app/server admin delete-message <room_id> <message_id>

# Rebuild a room's search index (e.g. after a Redis flush).
docker exec <container> /app/server reindex --room <room_id>

# Free the Scylla space of a room already deleted from Postgres.
docker exec <container> /app/server reclaim --room <room_id>
```

`admin delete-message`, `reindex` and `reclaim` connect to the stores directly;
`delete-message` briefly leases a worker ID, so it takes a few seconds to start.

---

## 11. Data and backups

Postgres, Redis and Scylla each keep a named volume. Registered users' data is
kept indefinitely; guests and the demo rooms expire on their own
(docs/design.md §11). Backups are out of scope for v1 (Phase 0) — snapshot the
volumes at the host or storage layer if you need them. Redis runs with AOF
(`appendfsync everysec`, `noeviction`) so sessions and idempotency keys survive
a restart.
