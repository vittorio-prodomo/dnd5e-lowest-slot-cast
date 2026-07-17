// @ts-check
import { MODULE_ID, parseExcludeList, planStamp } from "./stamper.js";

const SETTING_EXCLUDE = "excludeList";

/** @returns {Set<string>} */
function excludeSet() {
  return parseExcludeList(game.settings.get(MODULE_ID, SETTING_EXCLUDE));
}

/** @returns {boolean} */
function midiActive() {
  return game.modules.get("midi-qol")?.active === true;
}

/**
 * Ids of this spell's slot-consuming activities. dnd5e's own requiresSpellSlot
 * getter drops cantrips, innate/at-will methods and slotless actors natively.
 * @param {any} item
 * @returns {string[]}
 */
function slotActivityIds(item) {
  const out = [];
  for (const activity of item.system.activities ?? []) {
    if (activity.requiresSpellSlot && activity.consumption?.spellSlot !== false) out.push(activity.id);
  }
  return out;
}

/**
 * Stamp/un-stamp one spell item per the plan.
 * @param {any} item
 * @param {Set<string>} exclude
 * @returns {Promise<boolean>} true if an update was applied
 */
async function stampItem(item, exclude) {
  if (item.type !== "spell" || !item.actor) return false;
  if (item.getFlag("dnd5e", "cachedFor")) return false; // transient linked-cast copies
  const updates = planStamp(item.toObject(), item.identifier, slotActivityIds(item), exclude);
  if (!updates) return false;
  await item.update(updates);
  return true;
}

/** @returns {Promise<number>} count of items updated */
async function sweepWorld() {
  const exclude = excludeSet();
  let n = 0;
  for (const actor of game.actors) {
    for (const item of actor.items) {
      if (item.type === "spell" && (await stampItem(item, exclude))) n++;
    }
  }
  if (n) console.log(`${MODULE_ID} | updated ${n} spell(s)`);
  return n;
}

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, SETTING_EXCLUDE, {
    name: "DND5ELSC.Settings.ExcludeList.Name",
    hint: "DND5ELSC.Settings.ExcludeList.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "",
    onChange: () => {
      if (game.ready && game.users.activeGM?.isSelf && midiActive()) sweepWorld();
    },
  });
});

Hooks.once("ready", async () => {
  if (!game.users.activeGM?.isSelf || !midiActive()) return;
  await sweepWorld();
});

Hooks.on("createItem", async (/** @type {any} */ item) => {
  if (!game.users.activeGM?.isSelf || !midiActive()) return;
  if (item.type !== "spell" || !item.actor) return;
  await stampItem(item, excludeSet());
});
