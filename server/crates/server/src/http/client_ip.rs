//! The client's IP address, for session metadata and rate limits.

use std::net::{IpAddr, Ipv6Addr, SocketAddr};

use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::request::Parts,
};

use crate::state::AppState;

/// From `CLIENT_IP_HEADER` when configured (behind Cloudflare that is
/// `CF-Connecting-IP`), otherwise the TCP peer. Trusting the header is safe
/// only when nothing can reach the server except through the proxy that sets
/// it; `deploy/README.md` states that requirement.
pub struct ClientIp(pub IpAddr);

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let from_header = state.config.client_ip_header.as_deref().and_then(|name| {
            let value = parts.headers.get(name)?.to_str().ok()?;
            pick_forwarded(value, state.config.trusted_proxy_count)
        });
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ConnectInfo(addr)| addr.ip());
        Ok(Self(
            from_header.or(peer).unwrap_or(IpAddr::from([0, 0, 0, 0])),
        ))
    }
}

/// The real client IP from a forwarding header. `X-Forwarded-For` style lists
/// grow as `client, proxy1, proxy2, ...`: each proxy *appends* the address it
/// received the request from, so the client-supplied entries are on the left
/// and the trusted proxies' entries are on the right. With `n` trusted proxies
/// between us and the client, the client's real address is the `n`-th entry
/// from the end; everything further left is attacker-controlled and ignored.
/// A single-value header such as `CF-Connecting-IP` is just a one-element list,
/// so this returns that one value.
fn pick_forwarded(value: &str, trusted_proxy_count: usize) -> Option<IpAddr> {
    let parts: Vec<&str> = value
        .split(',')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();
    // The n-th entry from the end (n = trusted proxy count). If the list is
    // shorter than that (a proxy did not append, or the client sent fewer),
    // fall back to the left-most entry rather than reading past the start.
    let idx = parts.len().saturating_sub(trusted_proxy_count.max(1));
    parts.get(idx).and_then(|p| p.parse().ok())
}

/// A stable key fragment for per-IP rate limits and connection caps. One host
/// typically controls a whole IPv6 /64, which is effectively unlimited
/// addresses, so limiting per full IPv6 address is no limit at all. IPv4 is
/// used as is; IPv6 is reduced to its /64 network; an IPv4-mapped IPv6 address
/// is unwrapped to the IPv4 it carries.
pub fn rate_limit_key(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => {
                // The /64 network, so every address in it shares one bucket.
                let [a, b, c, d, ..] = v6.segments();
                format!("{}/64", Ipv6Addr::new(a, b, c, d, 0, 0, 0, 0))
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_value_header_is_taken_as_is() {
        // CF-Connecting-IP carries exactly one address.
        assert_eq!(
            pick_forwarded("203.0.113.7", 1),
            Some("203.0.113.7".parse().unwrap())
        );
    }

    #[test]
    fn forwarded_for_takes_the_real_client_not_the_forged_prefix() {
        // Client forged "1.1.1.1, 2.2.2.2"; the single trusted proxy appended
        // the real peer 203.0.113.7. With one trusted proxy we take the last.
        assert_eq!(
            pick_forwarded("1.1.1.1, 2.2.2.2, 203.0.113.7", 1),
            Some("203.0.113.7".parse().unwrap())
        );
    }

    #[test]
    fn two_trusted_proxies_take_the_second_from_the_end() {
        // With Cloudflare in front of Traefik the list is
        // `forged..., realClient, cloudflareIp`: the edge proxy appended the
        // real client, the next proxy appended the edge. With 2 trusted
        // proxies the real client is the second entry from the end.
        assert_eq!(
            pick_forwarded("1.1.1.1, 203.0.113.7, 10.0.0.1", 2),
            Some("203.0.113.7".parse().unwrap())
        );
    }

    #[test]
    fn shorter_list_than_proxy_count_falls_back_to_leftmost() {
        assert_eq!(
            pick_forwarded("203.0.113.7", 2),
            Some("203.0.113.7".parse().unwrap())
        );
    }

    #[test]
    fn ipv4_key_is_the_address() {
        assert_eq!(
            rate_limit_key("203.0.113.7".parse().unwrap()),
            "203.0.113.7"
        );
    }

    #[test]
    fn ipv6_key_is_the_64_network() {
        // Two addresses in the same /64 share one key; a different /64 does not.
        assert_eq!(
            rate_limit_key("2001:db8:1:2:3:4:5:6".parse().unwrap()),
            "2001:db8:1:2::/64"
        );
        assert_eq!(
            rate_limit_key("2001:db8:1:2:aaaa:bbbb:cccc:dddd".parse().unwrap()),
            "2001:db8:1:2::/64"
        );
        assert_ne!(
            rate_limit_key("2001:db8:1:2::1".parse().unwrap()),
            rate_limit_key("2001:db8:1:3::1".parse().unwrap())
        );
    }

    #[test]
    fn ipv4_mapped_ipv6_unwraps_to_ipv4() {
        assert_eq!(
            rate_limit_key("::ffff:203.0.113.7".parse().unwrap()),
            "203.0.113.7"
        );
    }
}
