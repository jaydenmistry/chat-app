use std::sync::Arc;

use protocol::api::ErrorCode;
use reqwest::StatusCode;
use serde_json::{Value, json};

use crate::{
    app::{TestApp, expect_error},
    infra::Infra,
};

pub async fn healthz_is_always_ok(infra: Arc<Infra>) {
    let app = TestApp::spawn(&infra).await;
    let resp = app.get("/healthz").send().await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.text().await.unwrap(), "ok");
}

pub async fn readyz_reports_dependencies(infra: Arc<Infra>) {
    let app = TestApp::spawn(&infra).await;
    let resp = app.get("/readyz").send().await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(
        body,
        json!({"postgres": true, "redis": true, "scylla": true, "ids": true, "shutting_down": false})
    );
}

/// Postgres connects lazily, so the server starts with a dead database URL
/// and must report itself not ready instead of failing to boot.
pub async fn readyz_fails_when_postgres_is_down(infra: Arc<Infra>) {
    let app = TestApp::spawn_with(&infra, |config| {
        // Port 1 on loopback: nothing listens there.
        config.database_url = server::config::Secret::new("postgres://chat:chat@127.0.0.1:1/chat");
    })
    .await;
    let resp = app.get("/readyz").send().await.unwrap();
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["postgres"], false);
    assert_eq!(body["redis"], true);
    assert_eq!(body["scylla"], true);

    // And a request that needs Postgres is a retryable `unavailable`.
    let resp = app.login("someone@example.com", "whatever123").await;
    expect_error(
        resp,
        StatusCode::SERVICE_UNAVAILABLE,
        ErrorCode::Unavailable,
    )
    .await;
}

pub async fn request_ids_are_assigned_and_propagated(infra: Arc<Infra>) {
    let app = TestApp::spawn(&infra).await;
    let resp = app.get("/healthz").send().await.unwrap();
    let assigned = resp.headers()["x-request-id"].to_str().unwrap();
    assert_eq!(assigned.len(), 36, "a UUID, got {assigned}");

    let resp = app
        .get("/healthz")
        .header("x-request-id", "from-the-proxy")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.headers()["x-request-id"], "from-the-proxy");
}

pub async fn unknown_api_routes_are_json_404(infra: Arc<Infra>) {
    let app = TestApp::spawn(&infra).await;
    let resp = app.get("/api/nope").send().await.unwrap();
    expect_error(resp, StatusCode::NOT_FOUND, ErrorCode::NotFound).await;
    // POSTs too: an unknown route is a 404, not an origin rejection.
    let resp = app.client.post(app.url("/api/nope")).send().await.unwrap();
    expect_error(resp, StatusCode::NOT_FOUND, ErrorCode::NotFound).await;
}

/// Every response carries the security headers (docs/deploy.md 6). The test
/// harness serves over `https://app.test`, so this exercises the production
/// path: HSTS and `upgrade-insecure-requests` are present alongside the rest.
pub async fn security_headers_are_set(infra: Arc<Infra>) {
    let app = TestApp::spawn(&infra).await;
    let resp = app.get("/healthz").send().await.unwrap();
    let h = resp.headers();

    let csp = h
        .get("content-security-policy")
        .expect("CSP present")
        .to_str()
        .unwrap();
    assert!(csp.contains("default-src 'self'"), "strict CSP: {csp}");
    assert!(
        csp.contains("script-src 'self'"),
        "strict script-src: {csp}"
    );
    assert!(!csp.contains("unsafe-"), "nothing inline: {csp}");
    assert!(csp.contains("frame-ancestors 'none'"), "no framing: {csp}");
    assert!(
        csp.contains("upgrade-insecure-requests"),
        "upgrade over https: {csp}"
    );

    assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
    assert_eq!(h.get("x-frame-options").unwrap(), "DENY");
    assert_eq!(h.get("referrer-policy").unwrap(), "no-referrer");
    assert_eq!(h.get("cross-origin-opener-policy").unwrap(), "same-origin");
    assert_eq!(
        h.get("cross-origin-resource-policy").unwrap(),
        "same-origin"
    );
    assert!(
        h.get("permissions-policy").is_some(),
        "permissions policy set"
    );

    // Served over HTTPS, so HSTS is pinned.
    assert_eq!(
        h.get("strict-transport-security").unwrap(),
        "max-age=63072000; includeSubDomains; preload"
    );
}

/// The value of an unlabelled metric line (`name value`), or 0 if absent.
fn metric_value(body: &str, name: &str) -> f64 {
    body.lines()
        .find(|l| !l.starts_with('#') && l.starts_with(name))
        .and_then(|l| l.split_whitespace().last())
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.0)
}

/// `/metrics` renders Prometheus text, and the counters move with real
/// activity (docs/design.md 13). The recorder is process-wide, shared by every
/// concurrent test, so this asserts lower bounds its own activity guarantees.
pub async fn metrics_report_activity(infra: Arc<Infra>) {
    let app = TestApp::spawn_with(&infra, |c| {
        c.metrics_token = Some(server::config::Secret::new("scrape-token"));
    })
    .await;
    let ada = crate::rooms::user(&app, "ada").await;
    let room = app.create_room(&ada, "Metrics", "public").await;
    let mut socket = crate::ws::connect(&app, &ada.cookie).await;
    socket.send_message(room.id, "counted").await;
    // Wait for the fan-out copy, so fanout_latency_seconds has been recorded by
    // the time we scrape.
    socket.expect_message("counted").await;

    // Without the bearer token, the endpoint hides itself (404, not 401).
    for headers in [None, Some("Bearer wrong")] {
        let mut req = app.get("/metrics");
        if let Some(h) = headers {
            req = req.header(reqwest::header::AUTHORIZATION, h);
        }
        assert_eq!(
            req.send().await.unwrap().status(),
            StatusCode::NOT_FOUND,
            "metrics must be hidden without the right token ({headers:?})"
        );
    }

    let body = app
        .get("/metrics")
        .header(reqwest::header::AUTHORIZATION, "Bearer scrape-token")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(
        body.contains("ws_connections_open"),
        "the gauge is registered:\n{body}"
    );
    assert!(
        metric_value(&body, "ws_connections_open") >= 1.0,
        "this test's socket is counted open"
    );
    assert!(
        metric_value(&body, "messages_sent_total") >= 1.0,
        "this test's message is counted sent"
    );
    // The per-call histograms are registered once their paths run: the Scylla
    // write and the fan-out to this socket.
    assert!(
        body.contains("scylla_query_seconds"),
        "scylla timing present"
    );
    assert!(
        body.contains("fanout_latency_seconds"),
        "fanout timing present"
    );
    assert!(body.contains("pg_query_seconds"), "postgres timing present");
    assert!(
        body.contains("redis_command_seconds"),
        "redis timing present"
    );

    app.stop().await;
}

/// Static files are served as they are and client-side routes get the page,
/// but a missing file is a 404: a CDN would otherwise cache the page as it.
pub async fn missing_static_files_are_404(infra: Arc<Infra>) {
    let dir = std::env::temp_dir().join(format!("chat-static-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("assets")).unwrap();
    std::fs::write(dir.join("index.html"), "the page").unwrap();
    std::fs::write(dir.join("assets/app.js"), "the script").unwrap();
    let app = TestApp::spawn_with(&infra, |config| config.static_dir = Some(dir.clone())).await;

    for (path, body) in [
        ("/", "the page"),
        ("/invite/abc_DEF-123", "the page"),
        ("/assets/app.js", "the script"),
    ] {
        let resp = app.get(path).send().await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{path}");
        assert_eq!(resp.text().await.unwrap(), body, "{path}");
    }
    for path in ["/favicon.ico", "/assets/old.js"] {
        let resp = app.get(path).send().await.unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(resp.headers()["cache-control"], "no-store", "{path}");
        assert!(resp.headers().contains_key("content-security-policy"));
    }
    std::fs::remove_dir_all(dir).unwrap();
}
