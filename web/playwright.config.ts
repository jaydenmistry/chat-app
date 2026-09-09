import { defineConfig, devices } from "@playwright/test";

// The only Node global this file uses, declared here instead of pulling in
// all of @types/node.
declare const process: { env: Record<string, string | undefined> };

/**
 * End-to-end tests run against the full local stack (`docker compose up`):
 * the Vite dev server in front of both server instances. Set BASE_URL to
 * point elsewhere.
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // A couple of the real-time tests race a transient UI state (the "sending…"
  // flash, an unread badge) that is occasionally missed on one browser; retry
  // in CI so a timing miss doesn't fail the run. A systematic failure still
  // fails every attempt.
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:5173",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Lets a machine with its own Chromium build run the tests without
        // `playwright install`. CI leaves it unset.
        launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
      },
    },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
