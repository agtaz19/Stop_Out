# Stop-Out clients

One Vite and Preact app holds every screen, split by route so a phone downloads only the player code.

| Route | Screen | Who opens it |
| --- | --- | --- |
| `/` | Room code entry | Anyone |
| `/join/:code`, `/play/:code` | Player phone | Players, from the monitor's QR code |
| `/host/:code#key=…` | Shared monitor (1600×900, scaled to fit) | The facilitator, on the projector or a shared screen |
| `/watch/:code#key=…` | Spectator view (the monitor, read-only) | Remote viewers |
| `/console/:code#key=…&host=…` | Facilitator console | The facilitator's laptop |
| `/plan` | Session plan editor | The facilitator, before the session |

Keys travel in the URL fragment, which browsers never send to a server. Each screen moves its key into session storage and clears it from the address bar, so a screenshot of the monitor does not leak the console key. The plan editor prints all three links when it creates a room.

## Run

```bash
pnpm --filter @stop-out/web dev
```

Vite serves on port 5173 and proxies `/api`, `/healthz`, and `/socket.io` to `STOPOUT_SERVER` (default `http://localhost:8080`). For a session, build once and let the server serve the files:

```bash
pnpm --filter @stop-out/web build
```

## Design

- **The server is the source of truth.** Each screen renders the full view the server pushes and sends commands with a client id; a retry after a dropped connection is applied once. A phone that reloads or reconnects needs nothing but its seat (player id and token in local storage).
- **Rules before play.** The lobby shows the player rules sheet from `@stop-out/content`, fitted to the session's rounds and leaderboard, and the attestation to accept; the console counts acceptances. Briefings render the shared markup, including FOMC redlines as struck and inserted words.
- **Live checks use the engine.** Trading calls the engine's `checkAllocation` and margin functions, and auction entry calls `validateAuctionBid`, so a phone shows the same verdict the server will give. The phone's margin check matches the server's to the cent (test/logic.test.ts).
- **Drafts autosave.** An allocation that passes its checks saves 1.2 seconds after the last change; the last saved draft counts at the lock, so a player who never presses Submit is not left in cash.
- **Design tokens** in `src/styles/app.css` match the mockups: dark green surfaces, Inter for text, IBM Plex Mono for numbers, Sora for titles. Fonts are bundled, so a venue without internet still renders correctly.

## Tests

```bash
pnpm --filter @stop-out/web test
```

```bash
pnpm --filter @stop-out/web walkthrough -- /path/for/screens
```

The walkthrough starts the server with an in-memory store, creates a four-round plan with auctions, and plays it in Chromium: one phone (desk head of a three-person pension team), the monitor, and the console, with 29 bots. It screenshots every screen, reloads the phone mid-session, and fails on any console error, bot error, or replay mismatch.
