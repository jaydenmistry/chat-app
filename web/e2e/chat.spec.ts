import { expect, test } from "@playwright/test";
import { createRoom, joinRoom, messages, send, signUp, unique } from "./helpers";

// Two people, two browser contexts (separate cookies, like separate
// devices), against the full stack: Vite, Traefik, two server instances.
// Traefik balances each new connection, so the two users usually end up on
// different instances.

test("two users chat in real time", async ({ browser }) => {
  const room = unique("room");
  const ada = await signUp(browser, unique("ada"));
  const bob = await signUp(browser, unique("bob"));
  await createRoom(ada, room);
  await joinRoom(bob, room);

  await send(ada, "hello bob");
  await expect(messages(bob)).toHaveText(["hello bob"]);
  await send(bob, "hi ada\nsecond line");
  await expect(messages(ada)).toHaveText(["hello bob", "hi ada\nsecond line"]);
  // Each sees the message once, though the sender also gets an ack and a
  // fan-out copy.
  await expect(messages(bob)).toHaveCount(2);
});

test("typing indicator and presence", async ({ browser }) => {
  const room = unique("room");
  const adaHandle = unique("ada");
  const bobHandle = unique("bob");
  const ada = await signUp(browser, adaHandle);
  const bob = await signUp(browser, bobHandle);
  await createRoom(ada, room);
  await joinRoom(bob, room);

  await bob.getByRole("textbox", { name: /^Message/ }).pressSequentially("typing…");
  await expect(ada.getByText(`${bobHandle} is typing…`)).toBeVisible();

  // A DM shows the other person's presence.
  await ada.getByRole("button", { name: "New message" }).click();
  await ada.getByLabel("Their handle").fill(bobHandle);
  await ada.getByRole("button", { name: "Open conversation" }).click();
  const dot = ada.getByRole("heading", { level: 1 }).getByRole("img");
  await expect(dot).toHaveAccessibleName("online");

  await bob.context().close();
  await expect(dot).toHaveAccessibleName("offline");
});

test("messages sent while offline arrive after reconnecting", async ({ browser, browserName }) => {
  // WebKit's offline emulation (context.setOffline) doesn't reliably keep the
  // WebSocket closed, so both peers go through repeated reconnect/sync churn and
  // convergence time is effectively unbounded — this scenario can't be made
  // deterministic on WebKit. It runs reliably on Chromium and Firefox; the
  // client-side queue-and-resend behaviour is covered on every engine by the
  // unit test (web/src/realtime/client.test.ts).
  test.skip(browserName === "webkit", "WebKit setOffline doesn't hold the socket closed");
  test.setTimeout(90_000);
  const room = unique("room");
  const ada = await signUp(browser, unique("ada"));
  const bob = await signUp(browser, unique("bob"));
  await createRoom(ada, room);
  await joinRoom(bob, room);
  await send(ada, "before");
  await expect(messages(bob)).toHaveText(["before"]);

  await bob.context().setOffline(true);
  // Going offline drops the socket, so the client shows it's reconnecting.
  await expect(bob.getByRole("status").filter({ hasText: "Reconnecting…" })).toBeVisible();
  await send(ada, "while you were offline");
  // Wait until ada's message has actually committed (left the optimistic
  // "pending" state) before bob composes his, so the two always commit in a
  // fixed order. WebKit's offline emulation doesn't reliably keep bob's socket
  // closed, so without this bob's send could race ahead of ada's and the final
  // order would differ.
  await expect(ada.locator(".message.pending")).toHaveCount(0, { timeout: 20_000 });

  // Bob writes too. His message appears immediately in his own list — the
  // client renders it optimistically and holds it until it's acked. We assert
  // that it's shown, not the transient "sending…" badge: WebKit's offline
  // emulation may reconnect and ack before the badge can be observed, which
  // made this test flaky. The badge itself is covered deterministically by the
  // client unit test (web/src/realtime/client.test.ts); what matters end to end
  // is that nothing composed during the outage is lost, asserted after reconnect.
  await send(bob, "written offline");
  await expect(bob.getByText("written offline")).toBeVisible();

  await bob.context().setOffline(false);
  await expect(bob.getByRole("status").filter({ hasText: "Connected" })).toBeVisible({ timeout: 40_000 });
  // Reconnect and resync can take longer than the default 5 s assertion
  // timeout, so give convergence the same room the reconnect gets.
  await expect(messages(bob)).toHaveText(["before", "while you were offline", "written offline"], {
    timeout: 20_000,
  });
  await expect(messages(ada)).toHaveText(["before", "while you were offline", "written offline"], {
    timeout: 20_000,
  });
});

test("history scrolls back past the first page", async ({ browser }) => {
  const room = unique("room");
  const ada = await signUp(browser, unique("ada"));
  await createRoom(ada, room);
  for (let i = 0; i < 55; i++) {
    await send(ada, `message ${i}`);
  }
  await expect(messages(ada)).toHaveCount(55);

  // A fresh page load shows the latest 50; older ones load on request.
  await ada.reload();
  await expect(messages(ada)).toHaveCount(50);
  await ada.getByRole("button", { name: "Load older messages" }).click();
  await expect(messages(ada)).toHaveCount(55);
  await expect(messages(ada).first()).toHaveText("message 0");
  await expect(ada.getByRole("button", { name: "Load older messages" })).toHaveCount(0);
});
