# DnD5e Lowest Slot Cast

One-click base-slot casting for spells whose upcast does nothing (T35 of the
foundry-modules workspace queue; design locked 2026-07-17).

With MidiQoL's player `consumeResource` set to `item`, spells show their cast
dialog again (upcasting restored) while potions/features stay one-click. This
module closes the loop for the spells where that dialog is pure noise: a
GM-side stamper (at `ready` + `createItem`, so re-import-durable) finds
world-actor leveled slot-cast spells that encode **zero scaling** — no
activity consumption scaling, no damage/healing part scaling, no `@scaling` in
any formula, and no upcast paragraph in the description ("Using a Higher-Level
Spell Slot" / "At Higher Levels" / IT "livelli superiori"; macro-automated
spells like CPR's Magic Missile scale in macro code, so the prose is the only
signal left on the item) — and sets their slot-consuming activities'
`midiProperties.forceConsumeDialog` to `"never"`. That per-activity override
beats every role setting, so both player and GM casts go silent at the base
slot; an empty base pool still pops the dialog (a real slot choice exists).

- **Idempotent**, and an authored `always`/`never` (or a manual flip of one of
  our stamps) is never overwritten. Stamped activity ids are bookkept in
  `flags.dnd5e-lowest-slot-cast.stamped`.
- **Escape hatch:** the world setting *Excluded spells* takes comma-separated
  spell identifiers (e.g. `mage-armor`); listed spells are skipped and any
  existing stamp is removed on the next sweep (which the setting change itself
  triggers). `*` un-stamps everything. The identifier is the slugified spell
  name unless the item data sets `system.identifier` explicitly.
- Detection misses spells whose upcast benefit lives only in prose — those
  keep their dialog (the safe direction). A spell wrongly stamped because its
  data under-encodes its benefit goes on the exclude list.

Plain JS ESM + `@ts-check`, no build. Tests: `npm test` (node `--test`).
