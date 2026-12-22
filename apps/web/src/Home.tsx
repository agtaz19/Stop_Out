import { useState } from "preact/hooks";

/** The front door: enter a room code, or plan a session as the facilitator. */
export default function Home() {
  const [code, setCode] = useState("");
  const clean = code.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 6);
  return (
    <main class="phone">
      <header class="phone-head">
        <span class="kicker" style={{ fontSize: 13 }}>Stop-Out</span>
        <h1 class="title" style={{ fontSize: 22 }}>Join a session</h1>
      </header>
      <form
        class="phone-section"
        onSubmit={(e) => {
          e.preventDefault();
          if (clean.length === 6) location.href = `/join/${clean}`;
        }}
      >
        <label class="stack">
          Room code
          <input class="field" style={{ fontSize: 22, letterSpacing: 4, height: 56 }} value={clean} onInput={(e) => setCode(e.currentTarget.value)} autocomplete="off" autocapitalize="characters" inputMode="text" placeholder="K7Q2PX" />
        </label>
        <button class="btn-primary" type="submit" disabled={clean.length !== 6}>
          Join
        </button>
      </form>
      <footer class="phone-foot">
        <span class="note">
          Running the session? <a href="/plan">Plan a session</a>
        </span>
      </footer>
    </main>
  );
}
