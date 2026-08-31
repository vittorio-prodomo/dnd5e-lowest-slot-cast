// @ts-check
import test from "node:test";
import assert from "node:assert/strict";
import { cheapestUsableSlotLevel, scalingDelta, planSlotStamp } from "../scripts/slots.js";

test("picks the cheapest slot with a charge left", () => {
  assert.equal(cheapestUsableSlotLevel({ spell1: { value: 0, max: 4 }, spell2: { value: 2, max: 3 } }), 2);
});

test("never offers a slot below the activity's declared floor", () => {
  const spells = { spell1: { value: 3, max: 3 }, spell4: { value: 1, max: 2 } };
  assert.equal(cheapestUsableSlotLevel(spells, 4), 4);
});

test("returns null when nothing at or above the floor is available", () => {
  const spells = { spell1: { value: 3, max: 3 }, spell4: { value: 0, max: 2 } };
  assert.equal(cheapestUsableSlotLevel(spells, 4), null);
});

test("a pool with no max is not a slot", () => {
  assert.equal(cheapestUsableSlotLevel({ spell1: { value: 2, max: 0 } }), null);
});

test("missing or empty spell data yields null", () => {
  assert.equal(cheapestUsableSlotLevel(null), null);
  assert.equal(cheapestUsableSlotLevel(undefined), null);
  assert.equal(cheapestUsableSlotLevel({}), null);
});

test("the delta is measured from the base level and never goes negative", () => {
  assert.equal(scalingDelta(4, 4), 0);
  assert.equal(scalingDelta(6, 4), 2);
  assert.equal(scalingDelta(1, 4), 0);
});

const eligible = {
  consumption: {
    scaling: { allowed: false },
    targets: [{ type: "spellSlots", target: "4", scaling: { mode: "level" } }],
  },
};

test("eligible when the author disallowed scaling on a non-spell slot spender", () => {
  assert.deepEqual(planSlotStamp(eligible, "feat"), { eligible: true, baseLevel: 4 });
});

test("never steals a choice the player still has", () => {
  const choosable = { consumption: { ...eligible.consumption, scaling: { allowed: true } } };
  assert.equal(planSlotStamp(choosable, "feat").eligible, false);
});

test("spells are excluded both ways", () => {
  assert.equal(planSlotStamp(eligible, "spell").eligible, false);
  assert.equal(planSlotStamp({ ...eligible, isSpell: true }, "feat").eligible, false);
});

test("a target without level-mode scaling gives us nothing to choose", () => {
  const inert = {
    consumption: { scaling: { allowed: false }, targets: [{ type: "spellSlots", target: "1", scaling: {} }] },
  };
  assert.equal(planSlotStamp(inert, "feat").eligible, false);
});

test("an activity with no spell-slot target is ignored", () => {
  const other = {
    consumption: { scaling: { allowed: false }, targets: [{ type: "itemUses", target: "", scaling: { mode: "level" } }] },
  };
  assert.equal(planSlotStamp(other, "feat").eligible, false);
});

test("a missing base level falls back to 1", () => {
  const noTarget = {
    consumption: { scaling: { allowed: false }, targets: [{ type: "spellSlots", scaling: { mode: "level" } }] },
  };
  assert.deepEqual(planSlotStamp(noTarget, "feat"), { eligible: true, baseLevel: 1 });
});
