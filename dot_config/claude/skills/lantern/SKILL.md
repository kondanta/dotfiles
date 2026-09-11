---
name: lantern
description: >-
  Orient in the Lantern repo before reading or changing it. Use when the task is
  in the lantern working tree, touches its Rust engine (Kingdom Death: Monster
  rules — showdown, hunt, settlement, survivor sheets, monster AI decks), its
  WebSocket protocol / dispatch / session-and-campaign state, the reference-data
  seed pipeline, or the Godot client contract. Also read when another skill needs
  the repo's architecture map or its jj / core-rules / build conventions.
---

# Lantern

Lantern is a **host-authoritative, single-writer** Kingdom Death: Monster game
server in Rust. A Godot client speaks a JSON WebSocket protocol; the server owns
all rules and state and answers with **full snapshots**. This file is the map.
Sub-topics are disclosed to sibling files — read the one the task lands in.

Everything below names **symbols and files**, never line numbers — the tree
moves, the shape holds. When you need current specifics, grep the pattern given.

## The one invariant

There is **one** `Arc<Mutex<Session>>` per process (built in `src/main.rs`), one
`GameState` (`campaign` + `phase`), one route `GET /ws`. A client sends a
`ClientMessage`; the server mutates the single `GameState` and broadcasts
`ServerMessage::State { game_state, derived }` to **every** client over a
`tokio::sync::broadcast` channel. No deltas, no per-client views, no optimistic
client state. The client is a renderer.

Break this and nothing else in the codebase makes sense.

## Map

| Path | Holds |
|---|---|
| `src/network/ws.rs` | `handle_socket` loop → `dispatch` (async — session/connection lifecycle: `Auth`, `Join`, seat management, campaign CRUD — plus routing everything else onward) → `dispatch_game_action` (sync router into the 5 domain modules) + session-orchestration glue (`require_game_state`, `require_showdown`, `recheck`, `install_campaign`, `arm_survival_timeout`) + a large `mod tests` |
| `src/network/auth.rs` | the **tier-authorization** system: `Tier`, `Caller`, `authorize` (the sole gate, called once in `dispatch_game_action`), `msg_tier`, `subject_survivor`, `check_*_or_admin`/`require_*_or_admin`. Not to be confused with `src/lobby/auth.rs` (below) — different concept, same filename. |
| `src/network/wire.rs` | wire framing/broadcast: `wire_frame` (zstd + length-prefix framing), `broadcast`, `build_state_msg`/`broadcast_state(_full)`, `snapshot_alive`/`reconcile_survivor_deaths` (the before/after diff that catches every path that can kill a survivor), `encode`/`encode_error` |
| `src/network/{combat,board,hunt,post_showdown,settlement}_actions.rs` | the 5 domain modules `dispatch_game_action` routes into (sync `dispatch`, one per gameplay area). Some also export an async `dispatch_async` sibling for arms that need a DB lookup first (e.g. `settlement_actions::dispatch_async` for `SelectInnovation`/`CraftGear`, `hunt_actions::dispatch_async` for `BeginShowdown`) — `ws.rs`'s async `dispatch` routes the ~11 gameplay-domain DB-touching arms to these, same "load first, then lock" shape as everything else async. |
| `src/network/protocol.rs` | `ClientMessage` / `ServerMessage` enums, `#[serde(tag = "type", rename_all = "snake_case")]` |
| `src/lobby/session.rs` | `Session`, `GameState { campaign, phase, seats, prompts, campaign_generation }` |
| `src/lobby/phase.rs` | `GamePhase` (`Settlement` / `Hunt` / `Showdown(Box<ShowdownData>)` / `PostShowdown`) + every sub-phase and showdown sub-state enum |
| `src/lobby/auth.rs` | tiny — just `generate_token()` (host-token generation). Not the tier-authorization system; see `src/network/auth.rs` above. |
| `src/lobby/campaign.rs` | campaign install logic |
| `src/engine/model/*` | pure data types: `campaign`, `survivor`, `monster`, `gear`, `board`, `innovation`, `disorder`, `fighting_art`, `ability`, `location`, `status_card`, `prompt` |
| `src/engine/systems/*` | the rules math: `combat`, `showdown`, `hunt`, `hit_location`, `ai_deck`, `survival`, `severe_injury`, `dice`, `fighting_arts`, `gear`, `resource_deck`, `milestones`, `od` |
| `src/engine/derived.rs` | `compute_derived` — a computed convenience view sent in every snapshot so the client never recomputes rules |
| `src/db/campaigns.rs` | load/save the whole `GameState` as one JSON blob |
| `src/db/seed.rs` + `data/*.json` | reference-card ingest into SQLite |
| `migrations/*.sql` | sqlx migrations, applied on boot |
| `memory/*.md` | task decision records — why a non-obvious thing is the way it is; read before assuming a mechanic is wrong |
| `docs/PROTOCOL.md` | the Godot-facing endpoint reference (generated; regenerate when the protocol changes) |

## The sync/async split

`dispatch_game_action(msg, caller, &mut Session, &mut impl DiceRoller)` is
**synchronous** — no lock juggling, no DB, no I/O. It's a thin router:
`authorize()` runs once (the sole gate), then it fans the message out to one
of the 5 domain modules' sync `dispatch`. Every sync unit test enters through
it (`go(msg, &mut sess)` in `mod tests`).

The exception is a handler that must first read a card / monster / innovation
definition from the DB. `ws.rs`'s **async `dispatch`** handles these — either
directly (session/connection-lifecycle arms: `Auth`, `Join`, seats, campaign
CRUD) or by routing to a domain module's **`dispatch_async`** sibling (e.g.
`settlement_actions::dispatch_async`, `hunt_actions::dispatch_async` — not
every domain module has one, only the ones with DB-touching arms). The safe
pattern, used everywhere on this path: **load every DB definition first (no
lock held), then take the lock once, re-validate (`recheck` / `check_*`), and
mutate.** Copy an existing `dispatch_async` arm (e.g. `CraftGear` in
`settlement_actions.rs`) — do not write a new arm that unlocks → `.await` →
relocks without fully re-validating (a TOCTOU class bug; see
`memory/2026-09-01_toctou-fix.md`).

## Adding a game action

1. Add the variant to `ClientMessage` in `protocol.rs`. Field names serialize
   verbatim in `snake_case`; the `type` string is the snake_case variant name.
2. Slot it into the authorization tier system: `msg_tier` in `src/network/auth.rs`
   maps every variant to a `Tier` (`Admin` / `Table` / `Survivor`). Add yours.
3. Add the handler `match` arm in the matching domain module's `dispatch`
   (`combat_actions` / `board_actions` / `hunt_actions` / `post_showdown_actions`
   / `settlement_actions`) — sync, routed there via `dispatch_game_action`.
   If it needs a DB definition first, add it to that same module's
   `dispatch_async` instead (create one, following an existing module's
   pattern, if that domain doesn't have one yet) and route it from `ws.rs`'s
   async `dispatch`, following the load-then-lock pattern above.
4. Open the arm with a **phase gate**: return `encode_error("wrong_phase", …)`
   unless `gs.phase` is the expected variant. Reach state through
   `require_game_state`, `require_showdown`, or `showdown_ref` — grep those names
   to see the accessors.
5. Put the **rules** in the matching `src/engine/systems/*` module. The handler
   only gates, calls in, records the result, and (for showdown token/wound/hit
   mutations) calls `maybe_advance_turn`.
6. A per-request reply reaches only the sender: return `Some(json)` (e.g.
   `encode(&ServerMessage::AttackResult { … })`). The broadcast snapshot is sent
   by the outer loop after the handler returns — do not call `broadcast_state`
   from inside a sync handler.
7. Add a sync unit test in `mod tests` using `go` + `FakeDice`.

Completion: `just check` is green — clippy `-D warnings`, `cargo fmt --check`,
full test suite.

## Determinism

All randomness threads through the `DiceRoller` trait in
`src/engine/systems/dice.rs`. Production is `RealDice`; tests build
`FakeDice::new(vec![…])`, which pops the queued sequence then falls back to a
constant (`FakeDice::remaining()` reports how many rolls a path made). **Never
call `rand::` inside a handler or system** — take the `dice` parameter and pass
it down. A system that instantiates `RealDice` locally is a bug to fix, not a
pattern to copy.

## Reference data

`data/*.json` seeds into SQLite via `lantern seed` (auto-runs on first boot when
`data/` exists and the DB is empty; force a re-ingest with
`mise x -- cargo run -- seed --force`). Each JSON file maps to one reference
table; `src/db/seed.rs` holds the ingest + guard tests that fail at
`cargo test` time on a schema drift. Definitions load lazily from the DB inside
async handlers (`db::seed::load_*`). A missing definition **degrades** (warn +
stub) — it never crashes the server. **After editing any `data/*.json`,
re-seed.**

## Persistence

The entire `GameState` is serialized to one `state_json` column keyed by campaign
id (`src/db/campaigns.rs`), rewritten after every mutating action (clone under
lock, write outside, errors logged only). **No event log.** A bad mutation is
persisted immediately — there is no replay to fix it.

## Phase model

`GamePhase` and its sub-states are in `src/lobby/phase.rs`. Turn and phase
ordering is enforced **only** by hand-written guards in handlers plus boolean /
`Vec` flags on `ShowdownData` (grep `ShowdownData` for the current flag set). The
type system does **not** enforce flow. New flow needs a new guard. For the phase
state machine and where each phase's logic lives, read [domain.md](domain.md).

## When the task is on the wire

Connection lifecycle, the auth handshake, roles and reconnect, the broadcast
channel, campaign switching / `campaign_generation`, the async await-gap hazards,
the showdown transient-event ordering, the `tests/ws_tests.rs` harness, and the
full endpoint contract — read [networking.md](networking.md). The
client-facing summary is `docs/PROTOCOL.md`.

## Repo rules

- **jj, not git.** This repo uses jujutsu: `jj status`, `jj describe -m "…"`,
  `jj new`. Never `git commit` / `git add`. Commit only when asked.
- **Target the KDM core rules.** The engine aims to match the printed Kingdom
  Death: Monster core rules — there is **no intentional homebrew**. If a mechanic
  looks wrong, the default assumption is that it should match the rulebook. But
  **do not change a combat / wound / damage / targeting formula on the strength
  of a recalled rule** — this has shipped broken repeatedly (e.g. the
  `roll_survivor_attack` to-hit threshold, the blind-spot +1 accuracy, knocked-down
  hit-on-3+, per-hit severe injuries). Surface the suspected divergence, quote the
  code, say what you think the rule is *and that it's unverified*, and get the user
  to confirm the rulebook text before editing.
  `memory/2026-09-03_core-rules-alignment.md` has the worked examples.
- **Build through `just`.** `just check`, `just test <filter>`, `just lint`,
  `just fix`, `just serve`. The recipes wrap `mise x -- cargo …` and set the
  environment — run the recipe, not raw `cargo`.
- **Read `memory/` first.** Each `memory/YYYY-MM-DD_*.md` records why a
  non-obvious thing is the way it is, plus open/blocked follow-ups. Skim the
  directory at the start of a session.
