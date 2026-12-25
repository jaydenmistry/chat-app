// `/?guest` opens the app as a guest without the sign-in card, so another site
// can link straight into the demo. It never replaces a session: App only gets
// here once the server has said that nobody is signed in.

import { api } from "./api";
import type { Me } from "./protocol/generated/Me";

/** A seeded demo room, so the visitor lands in a conversation instead of an empty app. */
const ROOM = "general";

export function isGuestLink(): boolean {
  return new URLSearchParams(window.location.search).has("guest");
}

export async function openGuestLink(): Promise<Me> {
  // Drop ?guest first, so a reload after signing out shows the sign-in card.
  window.history.replaceState(null, "", "/");
  const me = await api.guest();
  try {
    const room = (await api.publicRooms()).find((r) => r.name === ROOM);
    if (room) await api.joinRoom(room.id);
  } catch {
    // They're signed in either way, and can pick a room from the list.
  }
  return me;
}
