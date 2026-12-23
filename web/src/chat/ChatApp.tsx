import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Account } from "../Account";
import { ApiRequestError, api } from "../api";
import { Icon, Logo } from "../icons";
import type { Me } from "../protocol/generated/Me";
import type { PublicRoom } from "../protocol/generated/PublicRoom";
import type { Message } from "../protocol/generated/Message";
import type { RoomInfo } from "../protocol/generated/RoomInfo";
import { RoomView } from "./RoomView";
import { type ChatState, unreadLabel } from "./state";
import { PresenceDot, roomLabel } from "./ui";
import { useChat } from "./useChat";
import { usePane, usePhone } from "./usePane";

type Dialog = "none" | "newRoom" | "browse" | "newDm";

export function ChatApp({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const phone = usePhone();
  const { pane, open, back } = usePane();
  const roomShown = useRef(!phone);
  const openRoom = useCallback((roomId: string) => open({ at: "room", roomId }), [open]);
  const { state, members, actions } = useChat(me, onSignedOut, roomShown, openRoom);
  const [dialog, setDialog] = useState<Dialog>("none");
  const [query, setQuery] = useState("");
  // Each submit is a new search, even of the same words: the index may
  // have caught up since.
  const [searching, setSearching] = useState<{ query: string; n: number } | null>(null);

  const active = state.rooms.find((r) => r.id === state.activeRoomId) ?? null;
  // The room opened on a phone can go away (left, deleted, removed). The
  // reducer then picks another active room; a phone goes back to the list.
  const paneRoomReady = pane.at === "room" && (searching !== null || active?.id === pane.roomId);
  const atList = phone && !paneRoomReady;
  const accountShown = pane.at === "account";
  useEffect(() => {
    roomShown.current = !atList && !accountShown;
  }, [atList, accountShown]);

  const select = (roomId: string) => {
    setSearching(null);
    actions.select(roomId);
    openRoom(roomId);
  };
  const joined = (room: RoomInfo) => {
    setSearching(null);
    actions.joined(room);
    openRoom(room.id);
  };

  if (accountShown) {
    return (
      <div className="account">
        <button type="button" className="link back" onClick={back}>
          <Icon name="back" />
          Back to chat
        </button>
        <Account me={me} onSignedOut={onSignedOut} />
      </div>
    );
  }

  const rooms = state.rooms.filter((r) => r.kind !== "dm");
  const dms = state.rooms.filter((r) => r.kind === "dm");
  // A `<Modal>` is a real modal dialog: while one is open the rest of the page
  // is inert, so nothing behind it (the composer especially) can be typed into
  // or tabbed to until it closes. Without this a send fired right after opening
  // a dialog could land in the previously active room.
  const dialogOpen = dialog !== "none";
  const notice = state.notice && (
    <div className="notice" role="status">
      {state.notice}
      <button type="button" className="link" onClick={actions.dismissNotice}>
        Dismiss
      </button>
    </div>
  );

  return (
    <div className={`chat ${atList ? "at-list" : "at-room"}`}>
      <aside className="sidebar" aria-label="Rooms" inert={dialogOpen}>
        <div className="sidebar-head">
          <span className="brand">
            <Logo />
            <strong>Chat</strong>
          </span>
          <ConnectionPill state={state.connection} />
        </div>

        {atList && notice}

        <form
          className="search-box"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim() === "") return;
            setSearching((prev) => ({ query: query.trim(), n: (prev?.n ?? 0) + 1 }));
            open({ at: "room", roomId: null });
          }}
        >
          <Icon name="search" />
          <input
            type="search"
            aria-label="Search messages"
            placeholder="Search messages"
            value={query}
            maxLength={200}
            enterKeyHint="search"
            onChange={(e) => setQuery(e.target.value)}
          />
        </form>

        <nav>
          <SidebarSection title="Rooms">
            {atList && rooms.length === 0 && <li className="hint list-hint">No rooms yet. Browse the public ones to join in.</li>}
            {rooms.map((room) => (
              <RoomButton
                key={room.id}
                room={room}
                active={!atList && !searching && room.id === state.activeRoomId}
                onSelect={select}
              />
            ))}
          </SidebarSection>
          <div className="sidebar-actions">
            {!me.is_guest && (
              <button type="button" className="secondary small" onClick={() => setDialog("newRoom")}>
                <Icon name="plus" />
                New room
              </button>
            )}
            <button type="button" className="secondary small" onClick={() => setDialog("browse")}>
              <Icon name="compass" />
              Browse rooms
            </button>
          </div>
          <SidebarSection title="Direct messages">
            {dms.map((room) => (
              <RoomButton
                key={room.id}
                room={room}
                active={!atList && !searching && room.id === state.activeRoomId}
                onSelect={select}
              >
                <PresenceDot status={room.dm_peer ? state.presence[room.dm_peer.id] : undefined} />
              </RoomButton>
            ))}
          </SidebarSection>
          <div className="sidebar-actions">
            <button type="button" className="secondary small" onClick={() => setDialog("newDm")}>
              <Icon name="compose" />
              New message
            </button>
          </div>
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="link" title="Account" onClick={() => open({ at: "account" })}>
            <Icon name="account" className="icon-md" />
            {me.display_name}
          </button>
          <span className="hint">@{me.handle}</span>
        </div>
      </aside>

      <main className="room" inert={dialogOpen}>
        {notice}
        {phone && !atList && state.connection !== "live" && (
          <p className="notice" role="status">
            Reconnecting…
          </p>
        )}
        {atList ? null : searching ? (
          <SearchPanel
            key={`${searching.n}:${searching.query}`}
            query={searching.query}
            state={state}
            actions={actions}
            onOpen={select}
            onClose={() => {
              setSearching(null);
              if (phone) back();
            }}
          />
        ) : active ? (
          <RoomView key={active.id} me={me} room={active} state={state} members={members} actions={actions} locked={dialogOpen} onBack={phone ? back : undefined} />
        ) : (
          <div className="empty">
            <Icon name="chats" className="icon-xl" />
            <p>You're not in any rooms yet.</p>
            <button type="button" onClick={() => setDialog("browse")}>
              <Icon name="compass" />
              Browse public rooms
            </button>
          </div>
        )}
      </main>

      {dialog === "newRoom" && <NewRoomDialog onClose={() => setDialog("none")} onCreated={joined} />}
      {dialog === "browse" && <BrowseDialog onClose={() => setDialog("none")} onJoined={joined} />}
      {dialog === "newDm" && <NewDmDialog onClose={() => setDialog("none")} onOpened={joined} />}
    </div>
  );
}

function ConnectionPill({ state }: { state: string }) {
  const label = state === "live" ? "Connected" : state === "ended" ? "Signed out" : "Reconnecting…";
  return (
    <span className={`pill pill-${state === "live" ? "ok" : "warn"}`} role="status" aria-live="polite">
      {label}
    </span>
  );
}

function SidebarSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="sidebar-title">{title}</h2>
      <ul className="room-list">{children}</ul>
    </section>
  );
}

function RoomButton({
  room,
  active,
  onSelect,
  children,
}: {
  room: RoomInfo;
  active: boolean;
  onSelect: (id: string) => void;
  children?: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        className={`room-button${active ? " active" : ""}`}
        aria-current={active ? "page" : undefined}
        onClick={() => onSelect(room.id)}
      >
        {children}
        <span className="room-name">{roomLabel(room)}</span>
        {room.kind === "private" && <Icon name="lock" label="private" className="icon-sm" />}
        {unreadLabel(room) && (
          <span className="unread" aria-label={`${unreadLabel(room)} unread`}>
            {unreadLabel(room)}
          </span>
        )}
      </button>
    </li>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="card modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {children}
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

function useSubmit<T>(action: () => Promise<T>, onDone: (value: T) => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(await action());
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.body.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return { submit, error, busy };
}

function NewRoomDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (room: RoomInfo) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"public" | "private">("public");
  const { submit, error, busy } = useSubmit(
    () => api.createRoom(name, kind),
    (room) => {
      onCreated(room);
      onClose();
    },
  );
  return (
    <Modal title="New room" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="room-name">Name</label>
          <input id="room-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} autoFocus />
        </div>
        <fieldset className="field">
          <legend>Who can join</legend>
          <label>
            <input type="radio" checked={kind === "public"} onChange={() => setKind("public")} /> Anyone (public)
          </label>
          <label>
            <input type="radio" checked={kind === "private"} onChange={() => setKind("private")} /> Invite only
            (private)
          </label>
        </fieldset>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={busy || name.trim() === ""}>
          Create room
        </button>
      </form>
    </Modal>
  );
}

function BrowseDialog({ onClose, onJoined }: { onClose: () => void; onJoined: (room: RoomInfo) => void }) {
  const [rooms, setRooms] = useState<PublicRoom[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.publicRooms().then(setRooms, (err: unknown) => setError(String(err)));
  }, []);
  const join = async (id: string) => {
    try {
      onJoined(await api.joinRoom(id));
      onClose();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.body.message : String(err));
    }
  };
  return (
    <Modal title="Public rooms" onClose={onClose}>
      {error && <p className="error" role="alert">{error}</p>}
      {rooms === null ? (
        <p>Loading…</p>
      ) : rooms.length === 0 ? (
        <p className="hint">No public rooms yet.</p>
      ) : (
        <ul className="directory">
          {rooms.map((room) => (
            <li key={room.id}>
              <span>
                # {room.name} <span className="hint">· {room.member_count} {room.member_count === 1 ? "member" : "members"}</span>
              </span>
              {room.joined ? (
                <span className="hint">Joined</span>
              ) : (
                <button type="button" className="small" onClick={() => void join(room.id)}>
                  Join
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function NewDmDialog({ onClose, onOpened }: { onClose: () => void; onOpened: (room: RoomInfo) => void }) {
  const [handle, setHandle] = useState("");
  const { submit, error, busy } = useSubmit(
    () => api.openDm(handle),
    (room) => {
      onOpened(room);
      onClose();
    },
  );
  return (
    <Modal title="New message" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor="dm-handle">Their handle</label>
          <input id="dm-handle" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@handle" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus />
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={busy || handle.trim() === ""}>
          Open conversation
        </button>
      </form>
    </Modal>
  );
}

type Actions = ReturnType<typeof useChat>["actions"];

/** Search results, newest first, across the caller's rooms. */
function SearchPanel({
  query,
  state,
  actions,
  onOpen,
  onClose,
}: {
  query: string;
  state: ChatState;
  actions: Actions;
  onOpen: (roomId: string) => void;
  onClose: () => void;
}) {
  const [results, setResults] = useState<Message[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async (before?: string) => {
    try {
      const page = await actions.search(query, before);
      actions.knowAuthors(page.messages);
      setResults((prev) => [...(before ? (prev ?? []) : []), ...page.messages]);
      setNext(page.next_before);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.body.message : String(err));
    }
  };
  useEffect(() => {
    let cancelled = false;
    actions.search(query).then(
      (page) => {
        if (cancelled) return;
        actions.knowAuthors(page.messages);
        setResults(page.messages);
        setNext(page.next_before);
      },
      (err: unknown) => {
        if (!cancelled) setError(err instanceof ApiRequestError ? err.body.message : String(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [query, actions]);

  const roomName = (id: string) => {
    const room = state.rooms.find((r) => r.id === id);
    return room ? roomLabel(room) : "a room you left";
  };

  return (
    <div className="search-panel" aria-label="Search results">
      <header className="room-head">
        <h1>Results for “{query}”</h1>
        <button type="button" className="secondary small" onClick={onClose}>
          <Icon name="close" />
          Close
        </button>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {results === null && !error && <p className="hint">Searching…</p>}
      {results?.length === 0 && <p className="hint">No messages match. New messages take a few seconds to show up.</p>}
      <ul className="results">
        {results?.map((m) => (
          <li key={m.id}>
            <button type="button" className="result" onClick={() => onOpen(m.room_id)}>
              <span className="hint">
                {roomName(m.room_id)} · {state.profiles[m.author_id]?.display_name ?? "Someone"} ·{" "}
                {new Date(m.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
              </span>
              <span className="content">{m.content}</span>
            </button>
          </li>
        ))}
      </ul>
      {next && (
        <button type="button" className="link" onClick={() => void load(next)}>
          More results
        </button>
      )}
    </div>
  );
}
