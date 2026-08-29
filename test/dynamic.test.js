import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyConcentration, decideCastDialog, decideDualPoolCast, enabledSlotKeys, poolsAvailable } from "../scripts/dynamic.js";

// --- enabledSlotKeys ---

const LEVELED = (over = {}) => ({
  spell1: { level: 1, max: 4, value: 4, type: "spell" },
  spell2: { level: 2, max: 2, value: 2, type: "spell" },
  ...over,
});
const CASTING = { spell: { exclusive: { spells: false, slots: false } }, pact: { exclusive: { spells: false, slots: true } } };

test("slots: below-base levels excluded", () => {
  assert.deepEqual(enabledSlotKeys(LEVELED(), 2, "spell", CASTING), ["spell2"]);
});

test("slots: empty pools excluded, higher available slot stays", () => {
  const spells = LEVELED({ spell1: { level: 1, max: 4, value: 0, type: "spell" } });
  assert.deepEqual(enabledSlotKeys(spells, 1, "spell", CASTING), ["spell2"]);
});

test("slots: zero-max and typeless entries never count", () => {
  const spells = LEVELED({
    spell3: { level: 3, max: 0, value: 0, type: "spell" },
    weird: { level: 2, max: 1, value: 1, type: "" },
  });
  assert.deepEqual(enabledSlotKeys(spells, 1, "spell", CASTING), ["spell1", "spell2"]);
});

test("slots: exclusive slot type only serves its own method", () => {
  const spells = LEVELED({ pact: { level: 2, max: 2, value: 2, type: "pact" } });
  assert.deepEqual(enabledSlotKeys(spells, 2, "spell", CASTING), ["spell2"]);
  assert.deepEqual(enabledSlotKeys(spells, 2, "pact", CASTING), ["spell2", "pact"]);
});

test("slots: exclusive method ignores other slot types", () => {
  const casting = { ...CASTING, pact: { exclusive: { spells: true, slots: true } } };
  const spells = LEVELED({ pact: { level: 2, max: 2, value: 2, type: "pact" } });
  assert.deepEqual(enabledSlotKeys(spells, 1, "pact", casting), ["pact"]);
});

test("slots: levels above the highest owned slot excluded", () => {
  assert.deepEqual(enabledSlotKeys(LEVELED(), 3, "spell", CASTING), []);
});

// --- poolsAvailable ---

test("pools: empty list is vacuously available", () => {
  assert.equal(poolsAvailable([]), true);
});

test("pools: available >= cost passes, shortfall fails", () => {
  assert.equal(poolsAvailable([{ cost: 1, available: 2 }]), true);
  assert.equal(poolsAvailable([{ cost: 1, available: 0 }]), false);
});

test("pools: unresolvable cost or availability fails closed", () => {
  assert.equal(poolsAvailable([{ cost: null, available: 3 }]), false);
  assert.equal(poolsAvailable([{ cost: 1, available: null }]), false);
});

// --- decideCastDialog ---

/** Baseline: Nigel casting Flaming Sphere with only its base L2 slot legal. */
const faceA = (over = {}) => ({
  isSpell: true,
  configure: true,
  rollToggle: false,
  programmatic: false,
  excluded: false,
  ritual: false,
  stamped: false,
  concentration: "none",
  scaling: 0,
  slotConsume: true,
  pools: [],
  enabledSlots: ["spell2"],
  ...over,
});

/** Baseline: an innate free-cast copy drawing on a fixed feature pool. */
const faceB = (over = {}) => faceA({ scaling: false, slotConsume: false, enabledSlots: [], pools: [{ cost: 1, available: 2 }], ...over });

test("face a: single legal slot suppresses and picks that slot", () => {
  assert.deepEqual(decideCastDialog(faceA()), { action: "suppress", slotKey: "spell2" });
});

test("face a: two legal slots keep the dialog", () => {
  assert.deepEqual(decideCastDialog(faceA({ enabledSlots: ["spell1", "spell2"] })), { action: "none" });
});

test("face a: no legal slots keep the dialog", () => {
  assert.deepEqual(decideCastDialog(faceA({ enabledSlots: [] })), { action: "none" });
});

test("face a: single legal slot above base is picked (empty base pool)", () => {
  assert.deepEqual(decideCastDialog(faceA({ enabledSlots: ["spell3"] })), { action: "suppress", slotKey: "spell3" });
});

test("face a: extra consumption pool must be verifiably available", () => {
  assert.deepEqual(decideCastDialog(faceA({ pools: [{ cost: 1, available: 0 }] })), { action: "none" });
  assert.deepEqual(decideCastDialog(faceA({ pools: [{ cost: 1, available: 1 }] })), { action: "suppress", slotKey: "spell2" });
});

test("face b: fixed-pool free-cast suppresses", () => {
  assert.deepEqual(decideCastDialog(faceB()), { action: "suppress" });
});

test("face b: empty pool keeps the dialog", () => {
  assert.deepEqual(decideCastDialog(faceB({ pools: [{ cost: 1, available: 0 }] })), { action: "none" });
});

test("face b: nothing consumed at all keeps the dialog (cantrips etc.)", () => {
  assert.deepEqual(decideCastDialog(faceB({ pools: [] })), { action: "none" });
});

test("face b: fixed-level slot cast (scroll shape) keeps the dialog", () => {
  assert.deepEqual(decideCastDialog(faceB({ slotConsume: true })), { action: "none" });
});

test("ritual-eligible cast keeps the dialog", () => {
  assert.deepEqual(decideCastDialog(faceA({ ritual: true })), { action: "none" });
});

test("excluded spell keeps the dialog", () => {
  assert.deepEqual(decideCastDialog(faceA({ excluded: true })), { action: "none" });
});

test("RollToggle flip is always respected", () => {
  assert.deepEqual(decideCastDialog(faceA({ rollToggle: true })), { action: "none" });
  assert.deepEqual(decideCastDialog(faceA({ rollToggle: true, concentration: "warn", configure: false, stamped: true })), { action: "none" });
});

test("programmatic use (configureDialog:false) is never touched", () => {
  assert.deepEqual(decideCastDialog(faceA({ programmatic: true })), { action: "none" });
  assert.deepEqual(decideCastDialog(faceA({ programmatic: true, concentration: "warn", configure: false, stamped: true })), { action: "none" });
});

test("non-spell items are never touched", () => {
  assert.deepEqual(decideCastDialog(faceA({ isSpell: false })), { action: "none" });
});

test("conflict: stamped silent cast forces the dialog back", () => {
  assert.deepEqual(decideCastDialog(faceA({ concentration: "warn", configure: false, stamped: true })), { action: "force" });
});

test("conflict: unstamped cast keeps its natural dialog, never suppressed", () => {
  assert.deepEqual(decideCastDialog(faceA({ concentration: "warn" })), { action: "none" });
});

test("conflict: silent-but-unstamped cast is left alone", () => {
  assert.deepEqual(decideCastDialog(faceA({ concentration: "warn", configure: false })), { action: "none" });
});

test("already-silent cast has nothing to suppress", () => {
  assert.deepEqual(decideCastDialog(faceA({ configure: false })), { action: "none" });
});

test("no-conflict stamped cast stays silent", () => {
  assert.deepEqual(decideCastDialog(faceA({ configure: false, stamped: true })), { action: "none" });
});

// --- classifyConcentration (2026-08-29 re-frame) ---

test("concentration: no ending effect is never warned", () => {
  assert.equal(classifyConcentration({ endsConcentration: false, sameSpell: false, claimed: false, handled: false }), "none");
});

test("concentration: a different-spell end warns (the old T39 conflict)", () => {
  assert.equal(classifyConcentration({ endsConcentration: true, sameSpell: false, claimed: false, handled: false }), "warn");
});

test("concentration: a same-spell recast NOW warns by default", () => {
  // The old carve-out ("same-item is not a conflict") is gone: silence there is
  // no longer the default, it is something a per-spell gate must claim.
  assert.equal(classifyConcentration({ endsConcentration: true, sameSpell: true, claimed: false, handled: false }), "warn");
});

test("concentration: a claimed same-spell recast is the gate's problem", () => {
  assert.equal(classifyConcentration({ endsConcentration: true, sameSpell: true, claimed: true, handled: false }), "claimed");
});

test("concentration: a claim only covers the SAME spell", () => {
  // Hunter's Mark's gate must not silence a cast that ends Faerie Fire.
  assert.equal(classifyConcentration({ endsConcentration: true, sameSpell: false, claimed: true, handled: false }), "warn");
});

test("concentration: a gate's re-dispatch (handled flag) passes untouched", () => {
  assert.equal(classifyConcentration({ endsConcentration: true, sameSpell: true, claimed: false, handled: true }), "none");
});

test("decide: claimed concentration stands down completely", () => {
  // Neither suppressed (the gate may still want dnd5e's dialog later) nor
  // forced (the gate provides its own friction).
  assert.deepEqual(decideCastDialog(faceA({ concentration: "claimed", configure: false, stamped: true })), { action: "none" });
  assert.deepEqual(decideCastDialog(faceA({ concentration: "claimed" })), { action: "none" });
});

// --- decideDualPoolCast ---

test("dual-pool (i): pool stock + forward click casts free, no dialog", () => {
  assert.deepEqual(decideDualPoolCast({ clicked: "forward", poolValue: 2, enabledSlots: ["spell1"] }), { action: "free" });
});

test("dual-pool (i): pool stock + slot click is redirected to the free cast", () => {
  // "No player consciously spends a slot while a free use exists" — Vittorio.
  assert.deepEqual(decideDualPoolCast({ clicked: "slot", poolValue: 1, enabledSlots: ["spell1"] }), { action: "redirect-free" });
});

test("dual-pool (ii): empty pool + several slot levels -> the usage dialog is the confirm", () => {
  assert.deepEqual(decideDualPoolCast({ clicked: "forward", poolValue: 0, enabledSlots: ["spell1", "spell2"] }), { action: "slot-usage-dialog" });
});

test("dual-pool (ii): empty pool + one legal slot -> lightweight confirm", () => {
  assert.deepEqual(decideDualPoolCast({ clicked: "slot", poolValue: 0, enabledSlots: ["spell1"] }), { action: "slot-confirm", slotKey: "spell1" });
});

test("dual-pool (iii): both empty -> the standard out-of-resources dialog", () => {
  assert.deepEqual(decideDualPoolCast({ clicked: "forward", poolValue: 0, enabledSlots: [] }), { action: "slot-empty-dialog" });
});

