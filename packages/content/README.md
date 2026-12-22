# @stop-out/content

Player-facing text shared by the phones, the monitor, and the desk prep kit.

- `rules.ts`: the player rules sheet, fitted to a session's rounds and leaderboard, with penalty sizes and thresholds read from the engine, and the lobby attestation.
- `cards.ts`: the four fund cards and benchmark labels.
- `glossary.ts`: the glossary, with where each term appears in the game.
- `briefing.ts`: the briefing markup (kicker, title, tables, and `{-struck-}` / `{+inserted+}` redline marks) and its parser. Nothing is parsed as HTML.
- `redline.ts`: a word-level diff of two statements into the redline marks.

Writer templates and the writing rules are in [templates/README.md](templates/README.md). To redline an FOMC statement against the prior one:

```bash
pnpm --filter @stop-out/content redline -- prior_statement.txt new_statement.txt
```
