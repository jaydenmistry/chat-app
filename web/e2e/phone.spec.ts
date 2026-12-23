import { expect, test } from "@playwright/test";
import { createRoom, joinRoom, messages, send, signUp, unique } from "./helpers";

// A phone shows the room list and the room as two screens.

test("a phone moves between the room list and a room", async ({ browser }) => {
  const room = unique("room");
  const ada = await signUp(browser, unique("ada"));
  const bob = await signUp(browser, unique("bob"), { width: 390, height: 844 });
  await createRoom(ada, room);

  // Joining opens the room full screen; Back returns to the list.
  await joinRoom(bob, room);
  const list = bob.getByRole("complementary", { name: "Rooms" });
  await expect(list).toBeHidden();
  await bob.getByRole("button", { name: "Back to rooms" }).click();
  await expect(list).toBeVisible();
  await expect(bob.getByRole("log")).toBeHidden();

  // A message that arrives while the list is showing is unread, not read.
  await send(ada, "are you there?");
  const entry = list.getByRole("button", { name: new RegExp(`# ${room}`) });
  await expect(entry.getByLabel("1 unread")).toBeVisible();
  await entry.click();
  await expect(messages(bob)).toHaveText(["are you there?"]);

  // The phone's own Back gesture does the same, and the badge is gone.
  await bob.goBack();
  await expect(entry).toBeVisible();
  await expect(entry.getByLabel(/unread/)).toHaveCount(0);

  // A room deleted while open leaves the phone at the list, with the reason.
  await entry.click();
  ada.on("dialog", (dialog) => void dialog.accept());
  await ada.getByRole("button", { name: "Delete", exact: true }).first().click();
  await expect(list.getByText(`${room} was deleted.`)).toBeVisible();
});

test("nothing is wider than a small phone's screen", async ({ browser }) => {
  const page = await signUp(browser, unique("a_rather_long"), { width: 320, height: 568 });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await createRoom(page, unique("a room with quite a long name"));
  await send(page, "w".repeat(200));
  await expect(messages(page)).toHaveCount(1);
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: /^Members/ }).click();
  await expect(page.getByRole("complementary", { name: "Members" })).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
});

test("typing doesn't move the messages off the bottom", async ({ browser }) => {
  const page = await signUp(browser, unique("ada"), { width: 390, height: 500 });
  await createRoom(page, unique("room"));
  await send(page, Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n"));
  await expect(messages(page)).toHaveCount(1);
  const list = page.getByRole("log");
  const fromBottom = () => list.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  await expect.poll(fromBottom).toBeLessThan(2);

  // Do what an iPhone does on every key (measured from a recording).
  await list.evaluate((el) => {
    document.addEventListener("input", () => {
      el.scrollTop -= 71;
      el.dataset.moved = String(Number(el.dataset.moved ?? 0) + 1);
    });
  });
  const box = page.getByRole("textbox", { name: /^Message/ });
  await box.pressSequentially("hi");
  await expect(list).toHaveAttribute("data-moved", "2");
  await expect.poll(fromBottom).toBeLessThan(2);

  // Sending empties the box, which can move the list the same way.
  await list.evaluate((el) => {
    document.addEventListener("submit", () => setTimeout(() => (el.scrollTop -= 71), 50), { once: true });
  });
  await page.getByRole("button", { name: "Send" }).click();
  await expect(messages(page)).toHaveCount(2);
  await page.waitForTimeout(200);
  await expect.poll(fromBottom).toBeLessThan(2);

  // Someone reading further up is left where they are.
  await list.evaluate((el) => {
    el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -200 }));
    el.scrollTop -= 200;
  });
  await expect.poll(fromBottom).toBeGreaterThan(190);
  await box.pressSequentially("!");
  await expect(list).toHaveAttribute("data-moved", "3");
  await expect.poll(fromBottom).toBeGreaterThan(190);
});
