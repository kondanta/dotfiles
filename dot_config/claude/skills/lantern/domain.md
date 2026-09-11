# Lantern — domain and phase model

The game logic. [SKILL.md](SKILL.md) has the architecture; this file is the
Kingdom Death: Monster phase state machine, where each phase's rules live, and a
map from game terms to code types. The engine targets the **printed core rules**
(see the repo-rules note in SKILL.md).

## Phase state machine

`GamePhase` (`src/lobby/phase.rs`) is a flat enum with a struct per phase; each
struct carries a `sub_phase` enum. Transitions are hand-written in domain-module
handlers (`ws.rs` routes to them; see SKILL.md's Map) — there is no transition
table.

```
Settlement(SettlementState { sub_phase, ... })
  Storytelling → Innovations → Endeavors → GearCrafting
              → DepartingSelection → QuarrySelection
  --SelectQuarry-->
Hunt(HuntState { sub_phase, board, ... })
  AwaitingSetup → RevealingEvent → ResolvingEvent{card} → MonsterMovePending
              → (ResolvingOd) → ShowdownReady{ambushed, survivor_ambush, ...}
  --BeginShowdown-->
Showdown(Box<ShowdownData { phase, monster, board, survivors, ... }>)
  Setup → SurvivorPhase(ActiveTurn{tokens}) ⇄ MonsterPhase → EndOfRound → (loop)
        → Conclusion
  --BeginPostShowdown-->
PostShowdown(PostShowdownState { sub_phase, ... })
  CollectResources → ResolveDeaths → AwardHuntXp → AwardWeaponProficiency
                  → ResolveStraggler → Complete
  --AdvancePostShowdown past Complete--> Settlement (next lantern year)
```

`Showdown` is `Box`ed because `ShowdownData` is large. `MonsterPhaseState` and
`SurvivorPhaseState` each currently have one variant — the monster phase is
resolved automatically (`showdown::attempt_auto_resolve`) and only parks in
`MonsterPhaseState::WaitingForHost` if an AI card needs host input.

## Where each phase's rules live

Handler location as of the 2026-09-11 `ws.rs` split: most message names below
now live in a domain module's `dispatch`/`dispatch_async`
(`settlement_actions.rs`, `hunt_actions.rs`, `combat_actions.rs`,
`post_showdown_actions.rs`), not in `ws.rs` itself — see SKILL.md's Map for
which module owns which. `ws.rs` only still handles these directly if they're
session/connection lifecycle, which none of the ones below are.

| Phase | Handler messages | Rules (`src/engine/systems/*`) |
|---|---|---|
| Settlement | sub-phase advance, `SelectInnovation`, `CraftGear`, `SelectQuarry`, principles | `gear`, `milestones`, `resource_deck` |
| Hunt | `SetupHuntBoard`, `DrawHuntEvent`, `ResolveHuntEvent`, `MoveMonster`, `BeginShowdown` | `hunt` (board build, monster start, advance), `od` (Overwhelming Darkness) |
| Showdown | `RollSurvivorAttack`, `RollWound`, `WoundMonster`, `MoveSurvivor`, `PlaceSurvivor`, `SpendSurvivalAction`, `EndSurvivorTurn`, `DrawHitLocation`, `ResolveTrap` | `combat` (hit / wound / damage), `showdown` (round loop, monster auto-resolve, mid-turn reactions), `ai_deck` (draw / mood / trait / wound tracking), `hit_location` (deck draw, trap), `severe_injury`, `survival`, `board` (grid, movement, reach, collision) |
| PostShowdown | `DrawResourceCard`, `AdvancePostShowdown` | `resource_deck`, `severe_injury` (death resolution), `milestones` |

## The showdown round loop (richest surface)

`ShowdownData` holds `monster: MonsterState`, `board: ShowdownBoard`,
`survivors: Vec<String>` (participant ids), `round`, and `phase: ShowdownPhase`
plus a set of guard flags — grep `ShowdownData` for the current list (e.g.
`pending_hit_locations: Vec<PendingHitLocation>`,
`pending_wounds: Vec<PendingWound>`, `monster_attack_rolled`, `survivor_ambush`,
`ambush_monster_actions_remaining`).

**Setup** — survivors placed (`PlaceSurvivor` teleport, `MoveSurvivor`
uncapped). `begin_first_phase` decides who acts first (survivor ambush →
straight to `ActiveTurn`; else monster acts first via `attempt_auto_resolve`).

**SurvivorPhase(ActiveTurn { tokens })** — **all** participating survivors are
active at once. Each holds `SurvivorTurnTokens { activation_points,
movement_tokens }` (1 each; Surge / Dash add one). There is **no turn order**;
`turn_order` is informational only. A survivor's attack:

1. `RollSurvivorAttack` → `combat::roll_survivor_attack` (one d10 per weapon
   speed; `roll + accuracy >= weapon_accuracy + evasion`; +1 accuracy from the
   blind spot; natural 1 always misses; knocked-down monster is hit on 3+;
   Lantern 10 = perfect hit). Spends one activation point. Auto-draws one
   hit-location card
   per hit (`hit_location::draw`) → pushed to `pending_hit_locations` (each
   carries `survivor_id` + `weapon_id`), and a `HitLocationPendingWound` event
   is queued.
2. `RollWound` (once per pending card, client picks order) →
   `combat::roll_wound` (`d10 + strength >= toughness`; natural 1 fails;
   Lantern 10 wounds; Impervious can't be wounded; crit implies wound). A
   successful non-partial wound → `pending_wounds`. Failed / reflex rolls
   dispatch the hit-location card's typed `effects` (mid-turn monster
   reactions: `PerformBasicAction`, `FullMoveAndGrab`, `StepAwayFromAttacker`)
   via `showdown::monster_basic_action` / `monster_reposition_and_cancel_hits`.
3. `WoundMonster { survivor_id, location_card_id }` → `ai_deck::wound_monster`
   (consumes a `PendingWound`; monster death → `Conclusion`).

`maybe_advance_turn` runs after every token / wound / hit mutation: when every
survivor's tokens are 0 **and** `pending_hit_locations` **and** `pending_wounds`
are both empty, it enters the monster phase.

**MonsterPhase** — `showdown::attempt_auto_resolve`: `ai_deck::draw`, then
mood / trait / attack resolution. An attack card: `select_target`, close the
distance (`board::step_monster_toward`, applying collisions), then
`combat::roll_monster_attack` + hit-location d6 for every hit
(`begin_monster_attack`). Damage isn't applied immediately if the target can
Dodge, *or* if 2+ hits landed (an ordering choice exists either way) — the
rolled-but-unapplied hits sit in `ShowdownData.pending_monster_attack:
Option<PendingMonsterAttack>` (`{ target_id, card_id, hits: Vec<PendingHit>
}`, each hit `{ die_roll, location, cancelled }`) while a
`MonsterPhaseState::SurvivalWindow` opens:
- `SurvivalWindowKind::Dodge { target_id }` — the target may spend 1 survival
  to cancel one hit (`SurvivalResponse::Dodge { hit_index }` — the hit at
  that index in `pending_monster_attack.hits`). Opens even when the target
  *can't* Dodge, purely so the ordering window below still has something to
  chain from — the client sees a Dodge window either way.
- If 2+ hits survive the Dodge window closing, it chains straight into
  `SurvivalWindowKind::OrderHits { target_id }` — the target submits a
  permutation of the surviving hits' indices
  (`SurvivalResponse::OrderHits { order }`) to choose application order
  (matters because armor absorption is per-location and stateful within the
  attack). Declining/timeout falls back to draw order.
- `apply_monster_hits` then runs `combat::apply_damage_to_survivor` per
  surviving hit, in the chosen order.

All of this emits `ShowdownEvent`s (see networking.md).

**EndOfRound** (`showdown::apply_end_of_round`) — bleed tick, monster stands
up, win/loss check → `Conclusion`, else `round += 1`, refresh tokens, emit
`SurvivorPhaseStarted`, back to `ActiveTurn`.

**Knocked-down stand-up timing** (printed rule: "always stand at the end of
the *next* monster turn," not "the end of this round"): a survivor knocked
down during *this* round's survivor phase should stand at *this* round's
end (their next monster turn is the one about to happen); one the monster
itself knocks down *during* its turn must wait a full round — stand only at
the *following* round's end. `ShowdownData.kd_before_monster_turn: Vec<String>`
is the mechanism: snapshotted (`snapshot_kd_before_monster_turn`) at the
instant a monster's turn begins (`begin_first_phase` / `maybe_advance_turn`,
both immediately before calling `attempt_auto_resolve`), it lists who was
*already* knocked down going into that turn. `apply_end_of_round` only
auto-stands a survivor who's in that list — a fresh knock-down from the
monster's own attack this turn isn't in it, so they stay down.

**Determinism:** the whole loop threads `&mut impl DiceRoller`. Tests drive it
with `FakeDice` (`showdown.rs mod tests`).

## Game term → code type

| KDM term | Code |
|---|---|
| Survivor sheet | `engine::model::survivor::Sheet` (`stats`, `combat`, `wounds`, `gear_grid`, `fighting_arts`, `disorders`, `abilities`) |
| Monster (in play) | `engine::model::monster::MonsterState` (`definition` + per-fight `*_tokens`, `knocked_down`, `persistent_injuries`, deck piles) |
| Monster card / stat block | `MonsterDefinition` / `MonsterStats` (per level) |
| AI card | `AiCard` (`has_attack`, `attack_speed/accuracy/damage/reach`, `card_type` = `Regular`/`Duration`/`Mood`/`Trait`, `mood_effects`, `target_rule`). `AiTier` (`Basic`/`Advanced`/`Legendary`/`Special`) filters which cards enter the deck per monster level. |
| Hit location card | `HitLocationCard` (`card_type` Wound/Failure/Reflex/Trap/Impervious, `effects: Vec<HitLocationEffect>`, crit modifiers) |
| Fighting art | `engine::model::fighting_art` (`effects: Vec<FightingArtEffect>` — typed, dispatched inside `combat`) |
| Severe injury | `engine::systems::severe_injury` (`roll_head/arms/body/waist/legs` → `SevereInjuryResult`) |
| Survival actions (Dodge, Encourage, Surge, Dash, Endure) | `engine::systems::survival` + `SpendSurvivalAction` |
| Showdown grid | `engine::model::board::ShowdownBoard` (22×16, monster 2×2 footprint, `footprint_distance` = Chebyshev) |
| Hunt board | `HuntState.board: Vec<HuntBoardSpace>`, built by `hunt::build_board` |
| Settlement | `engine::model::campaign::{Campaign, Settlement}` |
| Player-facing decision | `engine::model::prompt::Prompt` in `GameState.prompts`; answered by `ResolvePrompt` |

## Reference-data shape

Each `data/*.json` deserializes into the matching `engine::model` type via
`serde`. `src/db/seed.rs` has guard tests (`all_monster_definitions_deserialize`,
`white_lion_has_hit_location_deck`) that fail at `cargo test` on schema drift.
Typed card effects (`HitLocationEffect`, `FightingArtEffect`, `MoodEffectKind`,
`ResourceEffect`, …) are `#[serde(tag = "type", rename_all = "snake_case")]` —
`{"type": "perform_basic_action", "bonus_damage": 2}`. After editing a JSON,
`mise x -- cargo run -- seed --force`.
