// Which screen a phone shows. A wide window shows the room list and the room
// side by side; a phone shows one at a time, and its Back gesture or button
// returns from a room to the list instead of leaving the app.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/** Keep in step with the breakpoint in styles.css. */
const PHONE = "(max-width: 720px)";

/** `roomId` is null while the room's place is taken by search results. */
export type Pane = { at: "list" } | { at: "room"; roomId: string | null } | { at: "account" };

const LIST: Pane = { at: "list" };

function subscribe(onChange: () => void) {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const isPhone = () => window.matchMedia(PHONE).matches;

export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone);
}

/** The pane stored in the current history entry, if we put one there. */
function stored(state: unknown): Pane | null {
  return state !== null && typeof state === "object" && "at" in state ? (state as Pane) : null;
}

export function usePane() {
  const [pane, setPane] = useState<Pane>(LIST);

  useEffect(() => {
    // A reload keeps the history entry's state but starts at the list.
    if (stored(window.history.state)) window.history.replaceState(null, "");
    const onPop = (event: PopStateEvent) => setPane(stored(event.state) ?? LIST);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const open = useCallback((next: Pane) => {
    setPane(next);
    if (!isPhone()) return;
    // One entry above the list at most, so one Back always reaches it.
    if (stored(window.history.state)) window.history.replaceState(next, "");
    else window.history.pushState(next, "");
  }, []);

  const back = useCallback(() => {
    if (stored(window.history.state)) window.history.back();
    else setPane(LIST);
  }, []);

  return { pane, open, back };
}
