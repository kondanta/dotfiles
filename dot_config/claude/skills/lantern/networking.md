# Lantern — the wire

Deep reference for `src/network/ws.rs`, `src/network/protocol.rs`, `src/main.rs`,
and `tests/ws_tests.rs`. [SKILL.md](SKILL.md) covers the sync core, the snapshot
broadcast, and persistence; this file is the transport, auth, connection
lifecycle, the await-gap discipline, and the integration-test harness. The
client-facing contract (every message, its fields, gate, and reply) is
`docs/PROTOCOL.md`.

## Router wiring

`src/main.rs` `serve()` builds one `SharedSession = Arc<Mutex<Session>>`
(`tokio::sync::Mutex`) and a single-route Axum app:
`Router::new().route("/ws", get(ws_handler)).with_state(session)`. `ws_handler`
does `ws.on_upgrade(|socket| handle_socket(...))`. Bind address and port come
from env (grep `KDM_PORT` in `main.rs`).

## Connection lifecycle — `handle_socket`

One task per connection. The socket is **not** split; a single
`loop { tokio::select! { … } }` multiplexes two arms on the same `WebSocket`:

- **inbound** — parse text as `ClientMessage`; on parse error send an error
  frame and continue; else `dispatch(...).await`, and if it returns `Some(json)`
  write that frame back **to this socket only**.
- **broadcast** — `broadcast_rx.recv()` → write the JSON straight to the socket.
  `Lagged(n)` is logged and tolerated (the client resyncs on the next snapshot);
  `Closed` breaks the loop.

`broadcast_rx` is subscribed **before** any lock is taken, so no snapshot is
missed. `client_id` is a fresh `Uuid` per connection — connections are not
identified across reconnects; **player identity** is re-established by the `Join`
message (`player_id` → current `client_id` in `sess.players_by_id`, evicting any
older socket for that player).

## Auth and authorization

All of it lives in `src/network/auth.rs` now (extracted from `ws.rs` — see
SKILL.md's Map). There is **no `requires_host` allowlist** (removed; don't
grep for it, you won't find it) — host-only gating is either the `Tier::Admin`
case below, or an ad-hoc `is_host(client_id, session).await` check inline in
an individual async handler arm (grep `is_host(client_id` — ~10 call sites,
each in a specific DB-handler arm that's host-only for reasons narrower than
"every Admin-tier message," e.g. `AddGearToSurvivor`/`AddGearToSettlement`).

1. **`Auth { token }`** compares `token == sess.host_token`. Match → `role:
   "host"`; any other token (or none) → `role: "player"`. A wrong token is **not
   rejected** — it just yields player rights. Stored in `ClientInfo` in
   `sess.clients`.
2. **Tier check for the sync core:** `dispatch_game_action` (the sole gate for
   everything it routes to) calls `authorize(&msg, caller, gs)`, which routes
   through `msg_tier(msg) -> Tier` (`Admin` / `Table` / `Survivor`) — both in
   `auth.rs`. Every `ClientMessage` variant has a tier; add yours to
   `msg_tier`. `Survivor`-tier messages are checked against seat ownership
   (`gs.seats`) via `subject_survivor`.
3. **Async handlers gate themselves inline**, before touching the DB or the
   lock: `require_seated_or_admin` / `require_controls_or_admin` (early
   reject, no lock held) then `check_seated_or_admin` / `check_controls_or_admin`
   (re-check under the lock, right before mutating — also doubles as the
   await-gap re-validation) — all four in `auth.rs`. Copy an existing
   `dispatch_async` arm's gating rather than inventing a new shape.

`host_token` comes from env, else a generated token printed on boot (grep
`host_token` / `generate_token`).

## Snapshot broadcast + transient events

`broadcast_state(&sess)` → one `ServerMessage::State { game_state, derived }`
(full `game_state` clone + `compute_derived`). No deltas, no per-client
filtering — every client receives the whole state, including other survivors'
sheets. Targeted replies (`AttackResult`, `WoundResult`, error, …) travel the
separate `Some(json)` return path and reach only the requester.

**Showdown transient events:** the sync engine accumulates animation events
(`ShowdownEvent`) on `ShowdownData.transient_events` (a `#[serde(skip)]` field —
never persisted, never in the snapshot). After a `dispatch_game_action` call the
loop runs `broadcast_showdown_events(&mut sess)` **before** `broadcast_state` —
so the client receives `MonsterMoved` / `MonsterAttackResult` /
`SurvivorHitLocationRolled` / `SurvivorPhaseStarted` / … , animates them, then
reconciles to the authoritative snapshot that follows. `showdown_event_to_message`
maps each `ShowdownEvent` to its `ServerMessage`.

## Protocol

`ClientMessage` / `ServerMessage` in `protocol.rs`, both
`#[serde(tag = "type", rename_all = "snake_case")]` — a variant `FooBar { baz }`
is `{"type": "foo_bar", "baz": …}`. Note: `GamePhase` / `ShowdownPhase` /
`SurvivorPhaseState` and other **model** enums are **externally tagged**
(`{"Showdown": {…}}`, not `{"type": …}`) — only the two protocol enums use the
internal tag. The client reads e.g. survivor action budget at
`game_state.phase.Showdown.phase.SurvivorPhase.ActiveTurn.tokens[survivor_id]`.

`dispatch` (async, in `ws.rs`) is one match over `ClientMessage` in three
categories:

1. **Session/connection lifecycle** — `Auth`, `Join`, seat management,
   campaign CRUD. Handled directly here; nowhere else needs to know about
   these.
2. **Gameplay DB handlers** — need a card / monster / innovation definition
   from SQLite before mutating. Routed to a domain module's `dispatch_async`
   (`settlement_actions`, `hunt_actions` — see SKILL.md's Map for which
   modules have one and which arms live where).
3. **Default arm** → `dispatch_game_action` (the sync core; see SKILL.md) →
   a domain module's sync `dispatch`.

## The await-gap

Category-2 handlers lock briefly → clone `pool` → **unlock** → `await` the DB →
**re-lock** → apply. The re-lock is where concurrency bugs live: the campaign
may have been switched or unloaded during the await, and phase gates checked
before the await are now stale.

The audited fix (see `memory/2026-09-01_toctou-fix.md`) added two helpers — use
them, don't hand-roll:

- **`recheck(...)`** — re-validate the phase gate (and any precondition) *after*
  re-locking. Never `sess.game_state.as_mut().unwrap()` blind after an await.
- **`install_campaign(...)`** — atomic campaign swap: persists the outgoing
  campaign, bumps `campaign_generation`, then swaps. All of `CreateCampaign` /
  `LoadCampaign` / `SwitchCampaign` / `DeleteCampaign` go through it.

The safest shape for a new DB handler: load **every** DB value first, then take
the lock **once** for validate + mutate + persist + broadcast (copy `CraftGear`
in `settlement_actions::dispatch_async`, or `BeginShowdown` in
`hunt_actions::dispatch_async` for a bigger example). Holding the
`tokio::sync::Mutex` across the `.await` is also legal and closes the gap, at
the cost of serialising the DB call.

## Persistence

Every mutating handler ends by cloning `GameState` under the lock and calling
`db::save_campaign(&pool, &gs)` outside it (errors logged only). No event log.
When you add a mutating async handler, add the save — grep `save_campaign` to see
the pattern.

## Integration tests — `tests/ws_tests.rs`

Real Axum server on `127.0.0.1:0`, `tokio_tungstenite` client, driven purely at
the JSON level — no internal Rust types inspected, the surface matches a real
client.

- `start_server()` — empty session, in-memory sqlite (`sqlite::memory:` +
  `sqlx::migrate!`).
- `start_server_with_state(gs)` / `start_server_with_pool_and_state(pool, gs)` —
  preload a `GameState` (see the `make_showdown_gs*` fixtures).
- `send(ws, json!({...}))` / `recv(ws) -> Value` / `recv_state(ws)` (loops past
  non-`state` frames until the snapshot arrives).
- `auth_as_host` uses `HOST_TOKEN`; `auth_as_player` sends a wrong token and
  asserts `role: "player"`.
- **Integration tests use `RealDice`** (the server's own dispatch). You cannot
  force a die result over the socket — deterministic rules assertions belong in
  the sync unit tests with `FakeDice`. Use a WS test only when the transport,
  auth, multi-client broadcast, or event ordering is the thing under test.

## Regenerating `docs/PROTOCOL.md`

It is generated from `protocol.rs` + the handler match arms (now spread across
`ws.rs` and the 5 domain modules — see SKILL.md's Map) + `authorize` /
`msg_tier` (`auth.rs`) + `compute_derived`. When you add or change a message,
regenerate or hand-patch the affected section so the Godot contract stays
true. **As of 2026-09-11 this file is known stale** on the Dodge/OrderHits/
StandUp changes — see `memory/2026-09-11_remediation-plan.md` and
`memory/2026-09-11_ws-rs-module-split.md` for what actually shipped; don't
trust this doc for those messages until it's regenerated.
