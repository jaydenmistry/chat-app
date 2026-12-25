import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Me } from "./protocol/generated/Me";

vi.mock("./chat/ChatApp", () => ({ ChatApp: ({ me }: { me: Me }) => <p>Signed in as {me.display_name}</p> }));

const ada: Me = { id: "u", handle: "ada", display_name: "Ada", avatar_url: null, is_guest: false, expires_at: null };
const guest: Me = { id: "g", handle: "guest_abc123", display_name: "Guest abc123", avatar_url: null, is_guest: true, expires_at: "2026-11-05T12:00:00Z" };
const signedOut: [number, unknown] = [401, { code: "unauthorized", message: "sign in first" }];

let calls: string[] = [];

/** Answers each "METHOD /path" with a canned response. */
function routes(table: Record<string, [number, unknown]>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const key = `${init.method} ${url}`;
      calls.push(key);
      const [status, body] = table[key] ?? [404, { code: "not_found", message: "not found" }];
      return new Response(JSON.stringify(body), { status });
    }),
  );
}

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("a guest link", () => {
  it("signs in as a guest and joins the general room", async () => {
    window.history.replaceState(null, "", "/?guest");
    routes({
      "GET /api/me": signedOut,
      "POST /api/auth/guest": [201, guest],
      "GET /api/rooms/public": [200, [{ id: "r1", name: "rust", member_count: 9, joined: false }, { id: "r2", name: "general", member_count: 4, joined: false }]],
      "POST /api/rooms/r2/join": [200, {}],
    });
    render(<App />);
    await screen.findByText("Signed in as Guest abc123");
    expect(calls).toEqual(["GET /api/me", "POST /api/auth/guest", "GET /api/rooms/public", "POST /api/rooms/r2/join"]);
    expect(window.location.search).toBe("");
  });

  it("keeps the session someone already has", async () => {
    window.history.replaceState(null, "", "/?guest");
    routes({ "GET /api/me": [200, ada] });
    render(<App />);
    await screen.findByText("Signed in as Ada");
    expect(calls).toEqual(["GET /api/me"]);
  });

  it("still signs in when the room can't be joined", async () => {
    window.history.replaceState(null, "", "/?guest");
    routes({ "GET /api/me": signedOut, "POST /api/auth/guest": [201, guest], "GET /api/rooms/public": [500, null] });
    render(<App />);
    await screen.findByText("Signed in as Guest abc123");
  });

  it("falls back to the sign-in card and says why", async () => {
    window.history.replaceState(null, "", "/?guest");
    routes({
      "GET /api/me": signedOut,
      "GET /api/auth/config": [200, { github: false }],
      "POST /api/auth/guest": [429, { code: "rate_limited", message: "too many guest accounts from here; try again later" }],
    });
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toBe("too many guest accounts from here; try again later");
    expect(screen.getByRole("button", { name: "Try as guest" })).toBeTruthy();
  });
});

describe("without a guest link", () => {
  it("shows the sign-in card and creates nothing", async () => {
    routes({ "GET /api/me": signedOut, "GET /api/auth/config": [200, { github: false }] });
    render(<App />);
    await screen.findByRole("heading", { name: "Sign in" });
    expect(calls).not.toContain("POST /api/auth/guest");
  });
});
