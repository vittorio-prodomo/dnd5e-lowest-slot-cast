// @ts-check
import { MODULE_ID, parseExcludeList, planStamp } from "./stamper.js";
import { classifyConcentration, decideCastDialog, decideDualPoolCast, enabledSlotKeys } from "./dynamic.js";
import { cheapestUsableSlotLevel, scalingDelta, planSlotStamp } from "./slots.js";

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
 * What concentration would this cast end, if any? dnd5e resolves the effect to
 * end (same-item preferred) into usageConfig.concentration.end before the
 * preUseActivity hook. An unresolvable source item reads as a different spell —
 * the safe direction is the warning showing.
 * @param {any} usageConfig
 * @param {any} item  the item clone being used (keepId — real item id)
 * @returns {{endsConcentration: boolean, sameSpell: boolean}}
 */
function concentrationEnd(usageConfig, item) {
  const none = { endsConcentration: false, sameSpell: false };
  if (usageConfig.concentration?.begin !== true) return none;
  const endId = usageConfig.concentration?.end;
  if (!endId) return none;
  const eff = item.actor?.effects.get(endId);
  if (!eff) return none;
  const f = eff.flags?.dnd5e?.item;
  const srcId = f?.id ?? (typeof f?.data === "string" ? f.data : f?.data?._id) ?? eff.flags?.dnd5e?.itemId ?? null;
  return { endsConcentration: true, sameSpell: srcId === item.id };
}

/**
 * Per-spell same-spell-recast claims (the 2026-08-29 concentration re-frame).
 * A flow that owns the "recast while concentrating on this very spell" moment
 * (Flaming Sphere's move/re-cast prompt, Hunter's Mark's gate) registers its
 * item identifier here and the generic warning stands down for it.
 * Exposed on the module's api — see registerApi().
 */
const sameSpellClaims = new Set();

function registerApi() {
  const mod = game.modules.get(MODULE_ID);
  if (!mod) return;
  mod.api = {
    /** @param {string} identifier the spell item's identifier */
    claimSameSpellRecast: (identifier) => sameSpellClaims.add(identifier),
    releaseSameSpellRecast: (identifier) => sameSpellClaims.delete(identifier),
    isSameSpellRecastClaimed: (identifier) => sameSpellClaims.has(identifier),
  };
}

/**
 * The dual-pool pair on a vanilla-shaped granted spell: its own uses pool, a
 * `forward` free-cast activity spending it, and the slot-casting activity the
 * forward delegates to (the official Hunter's Mark shape). Null when the item
 * is not that shape.
 * @param {any} item
 * @returns {{forward: any, slot: any}|null}
 */
function dualPoolPair(item) {
  if (item?.type !== "spell" || !item.actor) return null;
  if (!item.system.uses?.max) return null;
  const activities = item.system.activities;
  if (!activities) return null;
  for (const fwd of activities) {
    if (fwd.type !== "forward") continue;
    const targets = fwd.consumption?.targets ?? [];
    if (!targets.some((t) => t.type === "itemUses" && !t.target)) continue;
    const slot = activities.get(fwd.activity?.id);
    if (!slot || slot.consumption?.spellSlot !== true) continue;
    return { forward: fwd, slot };
  }
  return null;
}

/**
 * Re-dispatch a routed cast. The routed flag stops the router touching its own
 * re-entry; per-spell gates and the concentration classifier both see it.
 * @param {any} activity
 * @param {any} usageConfig  the original config (control keys stripped)
 * @param {boolean} configure
 * @param {object} [extra]   extra usageConfig fields (e.g. a chosen slot)
 */
function redispatch(activity, usageConfig, configure, extra = {}) {
  const cfg = foundry.utils.mergeObject(
    foundry.utils.deepClone(usageConfig ?? {}),
    { dnd5eLSC: { routed: true }, ...extra },
    { inplace: false },
  );
  activity.use(cfg, { configure }, {}).catch((err) =>
    console.error(`${MODULE_ID} | routed re-dispatch failed`, err));
}

/**
 * Cheapest-slot choice for NON-SPELL activities that cost a spell slot
 * (T200). Separate hook, separate concern: the rules below are all about
 * whether the DIALOG appears; this one chooses a LEVEL and leaves the dialog
 * alone. See scripts/slots.js for why such activities are invisible to
 * everything else in this module.
 *
 * Runs regardless of midi — this is dnd5e consumption, not a midi decision.
 */
Hooks.on(
  "dnd5e.preUseActivity",
  (/** @type {any} */ activity, /** @type {any} */ usageConfig) => {
    try {
      const item = activity?.item;
      if (!item?.actor || !usageConfig) return;
      const { eligible, baseLevel } = planSlotStamp(activity, item.type);
      if (!eligible) return;

      const level = cheapestUsableSlotLevel(item.actor.system?.spells, baseLevel);
      // Nothing available: leave it alone rather than refuse. The player may
      // still untick the consume checkbox, and dnd5e raises its own
      // ConsumptionError otherwise — a clearer message than ours would be.
      if (level === null) return;

      usageConfig.scaling = scalingDelta(level, baseLevel);
    } catch (/** @type {any} */ error) {
      console.error("dnd5e-lowest-slot-cast | cheapest-slot stamp failed", error);
    }
  }
);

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
      const lsc = usageConfig.dnd5eLSC ?? {};
      const rollToggle = usageConfig.workflow?.rollOptions?.rollToggle === true;
      const programmatic = usageConfig.midiOptions?.configureDialog === false || lsc.routed === true;
      const excluded = excludeSet().has("*") || excludeSet().has(item.identifier);
      const end = concentrationEnd(usageConfig, item);
      const concentration = classifyConcentration({
        ...end,
        claimed: end.sameSpell && sameSpellClaims.has(item.identifier),
        handled: lsc.handled === true,
      });

      // --- Dual-pool routing (vanilla granted-spell shape) --------------------
      // One rule wherever the click lands: pool stock casts free with no dialog;
      // an empty pool falls to the slot path with confirm-or-upcast friction;
      // fully dry gets the standard out-of-resources dialog. A "warn"
      // concentration end keeps its dialog on every branch — the dialog's
      // Concentration section is the agreed warning vehicle. "claimed" stands
      // down: the per-spell gate on this same hook owns the whole click.
      const pair = dualPoolPair(item);
      const clicked =
        pair && activity.id === pair.forward.id ? "forward"
        : pair && activity.id === pair.slot.id ? "slot"
        : null;
      if (clicked && !rollToggle && !programmatic && !excluded && concentration !== "claimed") {
        const route = decideDualPoolCast({
          clicked,
          poolValue: item.system.uses?.value ?? 0,
          enabledSlots: enabledSlotKeys(
            item.actor.system.spells ?? {},
            item.system.level ?? 1,
            item.system.method,
            CONFIG.DND5E?.spellcasting ?? {}
          ),
        });
        const warn = concentration === "warn";
        if (route.action === "free") {
          dialogConfig.configure = warn; // silent free cast; dialog stays only to warn
          return;
        }
        if (route.action === "redirect-free") {
          redispatch(pair.forward, usageConfig, warn);
          return false;
        }
        if (route.action === "slot-usage-dialog" || route.action === "slot-empty-dialog") {
          if (clicked === "slot") {
            dialogConfig.configure = true; // the usage dialog is the confirm (and the warning)
            return;
          }
          redispatch(pair.slot, usageConfig, true);
          return false;
        }
        // slot-confirm: one legal slot, nothing to upcast — a lightweight
        // confirm stands in for the dialog. Cancel = zero footprint.
        const slotLabel = CONFIG.DND5E?.spellLevels?.[
          item.actor.system.spells?.[route.slotKey]?.level ?? item.system.level ?? 1
        ] ?? route.slotKey;
        (async () => {
          const confirmed = await foundry.applications.api.DialogV2.confirm({
            window: { title: game.i18n.localize("DND5ELSC.SlotConfirm.Title") },
            content: game.i18n.format("DND5ELSC.SlotConfirm.Content", { name: item.name, slot: slotLabel }),
            yes: { label: game.i18n.localize("DND5ELSC.SlotConfirm.Yes"), default: true },
          }).catch(() => false);
          if (!confirmed) return;
          redispatch(pair.slot, usageConfig, warn, { spell: { slot: route.slotKey } });
        })();
        return false;
      }

      // --- T39 dialog decision (with the 2026-08-29 concentration model) ------
      const slotActivity = activity.requiresSpellSlot && activity.consumption?.spellSlot !== false;
      const decision = decideCastDialog({
        isSpell: true,
        configure: dialogConfig.configure !== false,
        rollToggle,
        programmatic,
        excluded,
        ritual: item.system.properties?.has?.("ritual") === true,
        stamped:
          (item.flags?.[MODULE_ID]?.stamped ?? []).includes(activity.id) &&
          activity.midiProperties?.forceConsumeDialog === "never",
        concentration,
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

// The empty-slot usage dialog leaves CAST SPELL clickable even when "Consume
// Spell Slot?" is ticked with nothing selectable — confirming just errors.
// Disable the submit button in exactly that state; unticking consume re-enables
// it (the dialog re-renders on change, so this hook re-fires).
Hooks.on("renderApplicationV2", (/** @type {any} */ app, /** @type {any} */ htmlEl) => {
  try {
    if (!app?.constructor?.name?.includes("ActivityUsageDialog")) return;
    const root = htmlEl instanceof HTMLElement ? htmlEl : htmlEl?.[0];
    if (!root) return;
    const consume = root.querySelector('input[name="consume.spellSlot"], dnd5e-checkbox[name="consume.spellSlot"]');
    if (!consume) return;
    const select = root.querySelector('select[name="spell.slot"]');
    if (!select) return;
    const anySelectable = [...select.options].some((o) => !o.disabled);
    const submit = root.querySelector('button[type="submit"], .form-footer button');
    if (!submit) return;
    submit.disabled = consume.checked && !anySelectable;
  } catch (err) {
    console.error(`${MODULE_ID} | usage-dialog button sync failed`, err);
  }
});

Hooks.once("init", () => {
  registerApi();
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
