// @ts-check
import { MODULE_ID, parseExcludeList, planStamp } from "./stamper.js";
import { decideCastDialog, enabledSlotKeys } from "./dynamic.js";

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

/**
 * Resolve every fixed pool this cast would draw from — the activity's own
 * consumption targets plus a linked cast activity's (free-cast copies). An
 * unknown target type or formula cost yields null and fails closed downstream.
 * @param {any} activity
 * @param {any} usageConfig
 * @returns {{cost: number|null, available: number|null}[]}
 */
function resolvePools(activity, usageConfig) {
  const actor = activity.item.actor;
  /** @type {{cost: number|null, available: number|null}[]} */
  const pools = [];
  const addTargets = (/** @type {any} */ act, /** @type {any[]} */ targets) => {
    for (const t of targets ?? []) {
      if (t.combatOnly && !actor.inCombat) continue;
      const cost = Number(t.value ?? 1);
      let available = null;
      if (t.type === "itemUses") {
        const tgt = t.target
          ? actor.items.get(t.target) ?? actor.items.find((/** @type {any} */ i) => i.identifier === t.target)
          : act.item;
        available = tgt?.system?.uses?.value ?? null;
      } else if (t.type === "activityUses") {
        available = act.uses?.value ?? null;
      } else if (t.type === "attribute") {
        const v = Number(foundry.utils.getProperty(actor.system, t.target));
        available = Number.isFinite(v) ? v : null;
      } else if (t.type === "material") {
        available = actor.items.get(t.target)?.system?.quantity ?? null;
      }
      pools.push({ cost: Number.isFinite(cost) ? cost : null, available });
    }
  };
  addTargets(activity, activity.consumption?.targets);
  const linked = activity.getLinkedActivity?.(usageConfig.cause?.activity);
  if (linked && usageConfig.cause?.resources !== false) addTargets(linked, linked.consumption?.targets);
  return pools;
}

/**
 * Would this cast end a DIFFERENT existing concentration effect? dnd5e resolves
 * the effect to end (same-item preferred) into usageConfig.concentration.end
 * before the preUseActivity hook. An unresolvable source item counts as a
 * conflict — the safe direction is the dialog showing.
 * @param {any} usageConfig
 * @param {any} item  the item clone being used (keepId — real item id)
 * @returns {boolean}
 */
function concentrationConflict(usageConfig, item) {
  if (usageConfig.concentration?.begin !== true) return false;
  const endId = usageConfig.concentration?.end;
  if (!endId) return false;
  const eff = item.actor?.effects.get(endId);
  if (!eff) return false;
  const f = eff.flags?.dnd5e?.item;
  const srcId = f?.id ?? (typeof f?.data === "string" ? f.data : f?.data?._id) ?? eff.flags?.dnd5e?.itemId ?? null;
  return srcId !== item.id;
}

/**
 * The per-cast dialog decision (T39). Runs on the casting client for every
 * user — players, GM and NPC casts alike. Fires inside midi's super.use(),
 * after midi's auto-consume decision, before the dialog renders.
 */
Hooks.on(
  "dnd5e.preUseActivity",
  (/** @type {any} */ activity, /** @type {any} */ usageConfig, /** @type {any} */ dialogConfig) => {
    try {
      if (!midiActive()) return;
      const item = activity.item;
      if (item?.type !== "spell" || !item.actor) return;
      const slotActivity = activity.requiresSpellSlot && activity.consumption?.spellSlot !== false;
      const decision = decideCastDialog({
        isSpell: true,
        configure: dialogConfig.configure !== false,
        rollToggle: usageConfig.workflow?.rollOptions?.rollToggle === true,
        programmatic: usageConfig.midiOptions?.configureDialog === false,
        excluded: excludeSet().has("*") || excludeSet().has(item.identifier),
        ritual: item.system.properties?.has?.("ritual") === true,
        stamped:
          (item.flags?.[MODULE_ID]?.stamped ?? []).includes(activity.id) &&
          activity.midiProperties?.forceConsumeDialog === "never",
        conflict: concentrationConflict(usageConfig, item),
        scaling: usageConfig.scaling,
        slotConsume: slotActivity && (usageConfig.consume === true || usageConfig.consume?.spellSlot === true),
        pools: resolvePools(activity, usageConfig),
        enabledSlots: slotActivity
          ? enabledSlotKeys(
              item.actor.system.spells ?? {},
              item.system.level ?? 1,
              item.system.method,
              CONFIG.DND5E?.spellcasting ?? {}
            )
          : [],
      });
      if (decision.action === "suppress") {
        if (decision.slotKey) {
          usageConfig.spell ??= {};
          usageConfig.spell.slot = decision.slotKey;
        }
        dialogConfig.configure = false;
      } else if (decision.action === "force") {
        dialogConfig.configure = true;
      }
    } catch (err) {
      console.error(`${MODULE_ID} | preUseActivity decision failed`, err);
    }
  }
);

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
