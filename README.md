# Chat

A real-time chat platform built from the ground up in Rust and React — public rooms, private rooms, direct messages, presence, typing indicators, read receipts, edits, reactions and full-text search, all delivered live over WebSockets and designed to run as multiple stateless instances behind a load balancer.

**Live demo → [chat.jmistry.com](https://chat.jmistry.com)** ([open it as a guest](https://chat.jmistry.com/?guest), no account needed)

![Rust](https://img.shields.io/badge/Rust-1.99-000000?logo=rust&logoColor=white)
![axum](https://img.shields.io/badge/axum-0.8-5E5DF0)
![React](https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![ScyllaDB](https://img.shields.io/badge/ScyllaDB-2026.3-2EB44F)
![Redis](https://img.shields.io/badge/Redis-8-DC382D?logo=redis&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-blue)

---

## Why this project is interesting

Most chat demos are a single process with messages in memory. This one is built the way a real service is built: **every server instance is stateless**, holds only its own live sockets, and can be killed or scaled at any moment. Everything that has to survive an instance dying lives in one of three purpose-chosen data stores. Two instances run behind Traefik with round-robin routing and **no sticky sessions**, so a user's WebSocket can land on a different instance than their HTTP requests and everything still works.

Getting that right meant solving the hard parts honestly:

- **Collision-free message IDs across instances.** 64-bit Snowflake-style IDs where the 10-bit worker number is *leased from Redis* with a quarantine period, lease renewal, local fencing and a high-water mark — so two instances can never mint the same ID, even across restarts or a backwards clock step.
- **Fan-out that tolerates a dropped subscription.** Messages fan out over Redis pub/sub on per-room and per-user channels. Because pub/sub can drop frames while an instance is briefly disconnected, reconnecting clients **resync from a durable change feed** rather than trusting the live stream.
- **Correctness under races** — an edit that overtakes the original message's fan-out, a user removed while they hold sockets on two instances, a guest expiring mid-session, a sender retrying after a timeout that actually succeeded. Each case is reasoned through in the [design doc](docs/design.md#16-the-subtle-cases) and covered by a test.

The full architecture, protocol and rationale live in [`docs/design.md`](docs/design.md) — written and reviewed before the code, the way the project was actually run.

---

## Features

- **Accounts** — password (Argon2id), GitHub OAuth, and ephemeral guest accounts
- **Rooms** — public rooms, invite-only private rooms, and 1:1 direct messages
- **Real-time messaging** — live delivery, full history with pagination, and seamless resume after a reconnect
- **Presence & typing** indicators
- **Read receipts** — live "Seen" in DMs, on-demand "Seen by N" in group rooms
- **Unread counts** per room, capped at `99+`
- **Edit, delete and emoji reactions**, reflected live for everyone in the room
- **Full-text search** across the rooms you're a member of
- **Abuse controls** — shared token-bucket rate limits, size/count caps, and a self-cleaning guest lifecycle
- **A polished, Apple-inspired UI** — translucent materials, a real type scale, spring motion, full dark mode, keyboard and screen-reader accessibility, and a reduced-motion/reduced-transparency path

---

## Architecture

```mermaid
flowchart LR
  B1[Browser] -- HTTPS + WSS --> LB
  B2[Browser] -- HTTPS + WSS --> LB
  LB[Traefik<br/>round robin, no sticky sessions] --> S1[server instance A]
  LB --> S2[server instance B]
  S1 & S2 -- accounts, rooms,<br/>memberships, search index --> PG[(PostgreSQL)]
  S1 & S2 -- messages, reactions,<br/>change feed --> SC[(ScyllaDB)]
  S1 & S2 -- sessions, pub/sub, presence,<br/>rate limits, idempotency,<br/>worker leases, search stream --> R[(Redis)]
```

Each store earns its place:

| Store | Holds | Why |
|---|---|---|
| **PostgreSQL** | Accounts, sessions metadata, rooms, memberships, invites, search index | Relational integrity and constraints — e.g. "one DM per pair of users" is a `UNIQUE` index, not application code. Queries are **compile-time checked** by `sqlx`. |
| **ScyllaDB** | Messages, reactions, the change feed | A wide-column store built for an append-heavy, time-ordered message log. Messages are bucketed by time and found from `(room_id, message_id)` alone — no secondary index. |
| **Redis** | Sessions, pub/sub fan-out, presence, token-bucket rate limits, idempotency, worker-ID leases, the search-indexer stream | One shared clock and one shared coordination point for every instance. |

One binary, three subcommands: `serve` (API + WebSocket gateway + search indexer + scheduled jobs), `migrate`, and `healthcheck`. The built React SPA is served by the Rust server, so the app, `/api` and `/ws` share a single origin — first-party cookies and an exact `Origin` check, with one image to deploy.

---

## Security

Security was treated as a first-class requirement, audited, and verified against the live site. The server audit and how each finding was resolved are in [`docs/audit-server.md`](docs/audit-server.md).

- **Sessions** — 32-byte random tokens in `__Host-`-prefixed, `HttpOnly`, `Secure`, `SameSite=Lax` cookies. Only the **SHA-256 of the token** is ever stored, so a leaked Redis dump or database backup contains no usable credentials. A fresh token is issued on every sign-in (no session fixation).
- **Passwords** — Argon2id at OWASP parameters, hashed on a blocking pool behind a semaphore so a login flood can't exhaust memory. Unknown-email logins verify against a dummy hash to keep timing constant.
- **GitHub OAuth** — authorization-code flow with **PKCE (S256)** and a single-use, browser-bound `state`, which closes login-CSRF.
- **CSRF / cross-origin** — every state-changing request and every WebSocket upgrade must carry an `Origin` that exactly matches the allow-list.
- **Security headers** (verifiable on the live site) — a strict `Content-Security-Policy` (no inline scripts or styles), `Strict-Transport-Security` with `preload`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and cross-origin opener/resource isolation.
- **Abuse controls** — shared token-bucket rate limits on sends, edits, logins, sign-ups and room/DM creation; frame, message and membership caps; and per-user/per-IP socket limits.
- **Supply chain** — every dependency is pinned to an exact version, every GitHub Action is pinned to a commit SHA, and `cargo-deny` gates advisories, licenses and sources in CI.

```console
$ curl -sI https://chat.jmistry.com | grep -i content-security-policy
content-security-policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; upgrade-insecure-requests
```

---

## Testing & CI

Correctness is proven by a layered test suite, not by hand.

- **167 Rust tests** — 94 pure-logic unit tests plus 73 integration tests that run against **real PostgreSQL, Redis and ScyllaDB** spun up on demand with `testcontainers` (no mocks for the parts that matter).
- **66 front-end unit tests** (Vitest + Testing Library) over the state reducers and protocol handling.
- **15 end-to-end specs** (Playwright) exercising the whole stack through the browser, run across **Chromium, Firefox and WebKit**.
- **Failure tests and planted-bug checks** — deliberate faults confirm a specific test actually catches them.
- **The protocol types are generated from Rust**, and CI fails if the committed TypeScript is stale — the client and server can't drift.

Every push runs four GitHub Actions jobs, and `main` deploys only after all four pass:

| Job | What it checks |
|---|---|
| `rust` | `fmt`, `clippy -D warnings`, the full test suite against real containers, generated-type freshness, and `sqlx` query metadata |
| `web` | lint, typecheck, unit tests, production build |
| `deny` | `cargo-deny` — advisories, licenses, sources |
| `e2e` | Playwright against the full Docker Compose stack behind Traefik |

---

## Running it locally

**Prerequisites:** Docker, with Compose.

```bash
# build the server image and start the full stack
# (PostgreSQL, ScyllaDB, Redis, two server instances, Traefik, Vite dev server)
docker compose up -d --build

# the app is served at:
open http://localhost:5173
```

Or run the pieces directly for development — the Rust server with `cargo run -p server -- serve` and the front end with `pnpm dev` (which proxies `/api` and `/ws` to the load balancer). See [`docs/deploy.md`](docs/deploy.md) for production deployment (Dokploy) and [`docs/design.md` §14](docs/design.md#14-repository-local-development-deployment) for the local-development details.

---

## Project layout

```
server/                 Rust workspace (edition 2024)
  crates/protocol/      wire types; the source of the generated TS client
  crates/storage/       PostgreSQL + ScyllaDB + Redis access
  crates/server/        HTTP API, WebSocket gateway, fan-out, jobs, search
  migrations/           SQL (Postgres) and CQL (Scylla)
web/                    React 19 + TypeScript SPA (Vite)
  e2e/                  Playwright specs
deploy/                 Dockerfile and deploy config
docs/                   design.md, protocol.md, deploy.md, testing.md, audit-server.md
compose.yaml            full local/CI stack
.github/workflows/      CI (SHA-pinned actions)
```

Roughly **17k lines of Rust** and **3.6k lines of TypeScript**, plus the design and protocol documents.

---

## Tech stack

**Backend** — Rust (edition 2024), [axum](https://github.com/tokio-rs/axum) 0.8 on Tokio, `sqlx` (compile-time-checked SQL), the ScyllaDB Rust driver, and `redis` for pub/sub, streams and scripting. Metrics via Prometheus; structured tracing throughout.

**Frontend** — React 19 + TypeScript 6, built with Vite 8. No UI framework — the design system is hand-written CSS.

**Infrastructure** — Docker, Docker Compose, Traefik, and a single deployable image that serves the SPA, the REST API and the WebSocket endpoint from one origin. Deployed to [chat.jmistry.com](https://chat.jmistry.com) via Dokploy once CI passes.

---

## Status & roadmap

v1 is feature-complete and deployed. Deliberately out of scope for v1 (future work): file uploads, voice/video, push notifications, end-to-end encryption, federation, mobile apps, email verification and password reset, an admin UI, and backups.

## License

[MIT](LICENSE)
