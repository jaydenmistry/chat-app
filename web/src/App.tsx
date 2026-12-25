import { useEffect, useState } from "react";
import { ApiRequestError, api } from "./api";
import { ChatApp } from "./chat/ChatApp";
import { isGuestLink, openGuestLink } from "./guestLink";
import type { Me } from "./protocol/generated/Me";
import { SignIn } from "./SignIn";

type State =
  | { kind: "loading" }
  | { kind: "signed-out"; error?: string }
  | { kind: "signed-in"; me: Me }
  | { kind: "error"; message: string };

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    api.me().then(
      (me) => setState({ kind: "signed-in", me }),
      (err: unknown) => {
        if (!(err instanceof ApiRequestError && err.status === 401)) {
          setState({ kind: "error", message: message(err) });
        } else if (isGuestLink()) {
          openGuestLink().then(
            (me) => setState({ kind: "signed-in", me }),
            (err: unknown) => setState({ kind: "signed-out", error: message(err) }),
          );
        } else {
          setState({ kind: "signed-out" });
        }
      },
    );
  }, []);

  switch (state.kind) {
    case "loading":
      return <main className="centered">Loading…</main>;
    case "error":
      return (
        <main className="centered">
          <p role="alert">Something went wrong: {state.message}</p>
        </main>
      );
    case "signed-out":
      return <SignIn initialError={state.error} onSignedIn={(me) => setState({ kind: "signed-in", me })} />;
    case "signed-in":
      return <ChatApp me={state.me} onSignedOut={() => setState({ kind: "signed-out" })} />;
  }
}
