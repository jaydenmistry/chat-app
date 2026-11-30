//! Security response headers, set on every response (static files, API, the
//! WebSocket handshake, and errors alike).
//!
//! The content security policy is strict: `script-src 'self'` only — the built
//! SPA loads external hashed modules and has no inline script, so no
//! `'unsafe-inline'`/`'unsafe-eval'` is needed. `style-src` allows
//! `'unsafe-inline'` because the client sets a few dynamic CSS custom
//! properties through the `style` attribute; style injection is low risk and
//! there is no HTML-injection vector (all user content is rendered as React
//! text). The WebSocket connects same-origin, which `connect-src 'self'`
//! covers.
//!
//! `Strict-Transport-Security` and `upgrade-insecure-requests` are emitted only
//! when the app is served over HTTPS (`PUBLIC_URL` is `https://`), so plain
//! `http://localhost` development is never told to upgrade or pin HTTPS.

use axum::{
    extract::{Request, State},
    http::{
        HeaderName, HeaderValue,
        header::{
            CONTENT_SECURITY_POLICY, REFERRER_POLICY, STRICT_TRANSPORT_SECURITY,
            X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
        },
    },
    middleware::Next,
    response::Response,
};

/// Directives shared by both modes. Production appends
/// `upgrade-insecure-requests`.
const CSP_BASE: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
const CSP_HTTPS: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; upgrade-insecure-requests";

/// Two years, with subdomains, and `preload`-eligible. Only sent over HTTPS.
const HSTS: &str = "max-age=63072000; includeSubDomains; preload";

/// Every browser feature we never use is denied; a few are `self` so the app
/// could opt in later without loosening the rest.
const PERMISSIONS_POLICY: &str = "accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), usb=(), xr-spatial-tracking=()";

/// Middleware state: whether the deployment is HTTPS (from `PUBLIC_URL`).
#[derive(Clone, Copy)]
pub struct Secure(pub bool);

/// Sets the security headers on the outgoing response. Added as an outer layer
/// so it runs on every response, including those produced by inner layers.
pub async fn set_headers(
    State(Secure(secure)): State<Secure>,
    req: Request,
    next: Next,
) -> Response {
    let mut resp = next.run(req).await;
    let h = resp.headers_mut();

    let csp = if secure { CSP_HTTPS } else { CSP_BASE };
    h.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(csp));
    h.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    h.insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static(PERMISSIONS_POLICY),
    );
    h.insert(
        HeaderName::from_static("cross-origin-opener-policy"),
        HeaderValue::from_static("same-origin"),
    );
    h.insert(
        HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    if secure {
        h.insert(STRICT_TRANSPORT_SECURITY, HeaderValue::from_static(HSTS));
    }

    resp
}
