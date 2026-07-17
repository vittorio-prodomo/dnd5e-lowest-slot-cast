import { test } from "node:test";
import assert from "node:assert/strict";
import { MODULE_ID, parseExcludeList, spellHasScaling, planStamp } from "../scripts/stamper.js";

const NEVER = (id) => `system.activities.${id}.midiProperties.forceConsumeDialog`;
const STAMPED = `flags.${MODULE_ID}.stamped`;
const UNSTAMP = `flags.${MODULE_ID}.-=stamped`;

/** Build a spell item.toObject() shape. */
function makeSpell({ activities = {}, flags = {}, level = 1 } = {}) {
  return { type: "spell", system: { level, activities }, flags };
}

const plainActivity = (fcd) => ({
  consumption: { scaling: { allowed: false, max: "" }, spellSlot: true, targets: [] },
  damage: { parts: [{ number: 1, denomination: 8, scaling: { mode: "", number: null, formula: "" } }] },
  ...(fcd !== undefined ? { midiProperties: { forceConsumeDialog: fcd } } : {}),
});

// --- parseExcludeList ---

test("parseExcludeList: empty/undefined → empty set", () => {
  assert.equal(parseExcludeList("").size, 0);
  assert.equal(parseExcludeList(undefined).size, 0);
});

test("parseExcludeList: commas, semicolons, whitespace, case", () => {
  const set = parseExcludeList(" Mage-Armor,shield;  false-life ");
  assert.deepEqual([...set].sort(), ["false-life", "mage-armor", "shield"]);
});

test("parseExcludeList: wildcard survives", () => {
  assert.ok(parseExcludeList("*").has("*"));
});

// --- spellHasScaling ---

test("scaling: none anywhere → false", () => {
  assert.equal(spellHasScaling(makeSpell({ activities: { a: plainActivity() } }).system), false);
});

test("scaling: consumption.scaling.allowed → true", () => {
  const a = plainActivity();
  a.consumption.scaling.allowed = true;
  assert.equal(spellHasScaling({ activities: { a } }), true);
});

test("scaling: damage part scaling mode → true", () => {
  const a = plainActivity();
  a.damage.parts[0].scaling.mode = "whole";
  assert.equal(spellHasScaling({ activities: { a } }), true);
});

test("scaling: healing part scaling mode → true", () => {
  const a = plainActivity();
  delete a.damage;
  a.healing = { number: 2, denomination: 4, scaling: { mode: "whole", number: 1, formula: "" } };
  assert.equal(spellHasScaling({ activities: { a } }), true);
});

test("scaling: consumption target scaling → true", () => {
  const a = plainActivity();
  a.consumption.targets = [{ type: "itemUses", scaling: { mode: "amount", formula: "" } }];
  assert.equal(spellHasScaling({ activities: { a } }), true);
});

test("scaling: EN 2024 upcast prose in description → true", () => {
  const sys = { activities: { a: plainActivity() },
    description: { value: "<p><strong>Using a Higher-Level Spell Slot.</strong> One more dart per level.</p>" } };
  assert.equal(spellHasScaling(sys), true);
});

test("scaling: EN 2014 upcast prose in description → true", () => {
  const sys = { activities: { a: plainActivity() },
    description: { value: "<p><em>At Higher Levels.</em> +1d6 per slot level.</p>" } };
  assert.equal(spellHasScaling(sys), true);
});

test("scaling: IT upcast prose in description → true", () => {
  const sys = { activities: { a: plainActivity() },
    description: { value: "<p><em>Ai Livelli Superiori.</em> Un bersaglio aggiuntivo.</p>" } };
  assert.equal(spellHasScaling(sys), true);
  const sys24 = { activities: { a: plainActivity() },
    description: { value: "<p>Usare uno Slot Incantesimo di Livello Superiore: la durata aumenta.</p>" } };
  assert.equal(spellHasScaling(sys24), true);
});

test("scaling: plain description without upcast prose → false", () => {
  const sys = { activities: { a: plainActivity() },
    description: { value: "<p>You touch a willing creature. Its base AC becomes 13 + Dex.</p>" } };
  assert.equal(spellHasScaling(sys), false);
});

test("scaling: @scaling in a custom formula → true", () => {
  const a = plainActivity();
  a.damage.parts[0].custom = { enabled: true, formula: "1d8 + @scaling" };
  assert.equal(spellHasScaling({ activities: { a } }), true);
});

// --- planStamp ---

test("stamp: fresh eligible spell → never + bookkeeping", () => {
  const item = makeSpell({ activities: { a1: plainActivity() } });
  const updates = planStamp(item, "mage-armor", ["a1"], new Set());
  assert.deepEqual(updates, { [NEVER("a1")]: "never", [STAMPED]: ["a1"] });
});

test("stamp: idempotent — already stamped → null", () => {
  const item = makeSpell({
    activities: { a1: plainActivity("never") },
    flags: { [MODULE_ID]: { stamped: ["a1"] } },
  });
  assert.equal(planStamp(item, "mage-armor", ["a1"], new Set()), null);
});

test("stamp: authored always is respected, sibling still stamped", () => {
  const item = makeSpell({ activities: { a1: plainActivity("always"), a2: plainActivity() } });
  const updates = planStamp(item, "mage-armor", ["a1", "a2"], new Set());
  assert.deepEqual(updates, { [NEVER("a2")]: "never", [STAMPED]: ["a2"] });
});

test("stamp: authored never is left unclaimed → null", () => {
  const item = makeSpell({ activities: { a1: plainActivity("never") } });
  assert.equal(planStamp(item, "mage-armor", ["a1"], new Set()), null);
});

test("stamp: manual flip of ours to always → respected, dropped from bookkeeping", () => {
  const item = makeSpell({
    activities: { a1: plainActivity("always"), a2: plainActivity("never") },
    flags: { [MODULE_ID]: { stamped: ["a1", "a2"] } },
  });
  const updates = planStamp(item, "mage-armor", ["a1", "a2"], new Set());
  assert.deepEqual(updates, { [STAMPED]: ["a2"] });
});

test("unstamp: excluded + stamped → default + flag removal", () => {
  const item = makeSpell({
    activities: { a1: plainActivity("never") },
    flags: { [MODULE_ID]: { stamped: ["a1"] } },
  });
  const updates = planStamp(item, "mage-armor", ["a1"], new Set(["mage-armor"]));
  assert.deepEqual(updates, { [NEVER("a1")]: "default", [UNSTAMP]: null });
});

test("unstamp: excluded + not stamped → null (authored values untouched)", () => {
  const item = makeSpell({ activities: { a1: plainActivity("never") } });
  assert.equal(planStamp(item, "mage-armor", ["a1"], new Set(["mage-armor"])), null);
});

test("unstamp: wildcard exclude → default + flag removal", () => {
  const item = makeSpell({
    activities: { a1: plainActivity("never") },
    flags: { [MODULE_ID]: { stamped: ["a1"] } },
  });
  const updates = planStamp(item, "mage-armor", ["a1"], new Set(["*"]));
  assert.deepEqual(updates, { [NEVER("a1")]: "default", [UNSTAMP]: null });
});

test("unstamp: item grew scaling after our stamp → default + flag removal", () => {
  const a1 = plainActivity("never");
  a1.consumption.scaling.allowed = true;
  const item = makeSpell({ activities: { a1 }, flags: { [MODULE_ID]: { stamped: ["a1"] } } });
  const updates = planStamp(item, "mage-armor", ["a1"], new Set());
  assert.deepEqual(updates, { [NEVER("a1")]: "default", [UNSTAMP]: null });
});

test("unstamp: stamped activity deleted meanwhile → flag removal only", () => {
  const item = makeSpell({ activities: {}, flags: { [MODULE_ID]: { stamped: ["gone"] } } });
  const updates = planStamp(item, "mage-armor", [], new Set());
  assert.deepEqual(updates, { [UNSTAMP]: null });
});

test("no-op: scaling spell, never stamped → null", () => {
  const a = plainActivity();
  a.damage.parts[0].scaling.mode = "whole";
  const item = makeSpell({ activities: { a } });
  assert.equal(planStamp(item, "magic-missile", ["a"], new Set()), null);
});

test("no-op: no slot-consuming activities → null", () => {
  const item = makeSpell({ activities: { a1: plainActivity() } });
  assert.equal(planStamp(item, "mage-armor", [], new Set()), null);
});
