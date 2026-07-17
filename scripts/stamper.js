// @ts-check

/** Module id — also the item-flag namespace for stamp bookkeeping. */
export const MODULE_ID = "dnd5e-lowest-slot-cast";

/**
 * Parse the world exclude-list setting into a set of spell identifiers.
 * Entries are comma/semicolon/whitespace-separated; "*" excludes every spell.
 * @param {string} raw
 * @returns {Set<string>}
 */
export function parseExcludeList(raw) {
  return new Set(
    String(raw ?? "")
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Upcast paragraph in a spell description, EN 2024/2014 + IT. Needed because
 * macro-automated spells (CPR Magic Missile, Flaming Sphere, …) implement
 * their scaling in macro code, not item data — the prose is the only signal
 * left on the item.
 */
const UPCAST_PROSE = /at higher levels|higher[-\s]level spell slot|livell[oi] superior/i;

/**
 * Does this spell scale on upcast? Checks every activity for consumption
 * scaling (extra uses/targets per slot level), consumption-target scaling,
 * damage/healing part scaling, any literal `@scaling` reference anywhere in
 * the system data (custom formulas, target counts, enrichers), and an upcast
 * paragraph in the description (macro-implemented scaling isn't data-encoded).
 * "False" means upcasting this spell is a no-op — the safe direction for a
 * miss is a scaling spell keeping its dialog, never the reverse.
 * @param {any} system  item.toObject().system of a spell
 * @returns {boolean}
 */
export function spellHasScaling(system) {
  if (UPCAST_PROSE.test(system?.description?.value ?? "")) return true;
  for (const a of Object.values(system?.activities ?? {})) {
    if (a?.consumption?.scaling?.allowed) return true;
    for (const t of a?.consumption?.targets ?? []) {
      if (t?.scaling?.mode || t?.scaling?.allowed) return true;
    }
    const parts = [...(a?.damage?.parts ?? []), ...(a?.healing ? [a.healing] : [])];
    for (const p of parts) if (p?.scaling?.mode) return true;
  }
  return /@scaling\b/.test(JSON.stringify(system ?? {}));
}

/**
 * Plan the stamp/un-stamp update for one spell item. Pure — the caller supplies
 * live-derived inputs (identifier, slot-consuming activity ids) and applies the
 * returned payload via Item#update.
 *
 * Rules (T35 locked design):
 * - Only ever flips a "default" forceConsumeDialog — an authored "always" or
 *   "never" is never touched, and a manual flip of one of ours is respected.
 * - Bookkeeps stamped activity ids in flags[MODULE_ID].stamped so exclusion —
 *   or the item growing scaling later — un-stamps exactly what we set.
 *
 * @param {any} itemData              item.toObject()
 * @param {string} identifier         the spell's dnd5e identifier
 * @param {string[]} slotActivityIds  ids of slot-consuming activities
 * @param {Set<string>} exclude       parsed exclude list
 * @returns {Record<string, any>|null} update payload, or null if nothing to do
 */
export function planStamp(itemData, identifier, slotActivityIds, exclude) {
  const system = itemData?.system ?? {};
  const activities = system.activities ?? {};
  /** @type {string[]} */
  const stamped = itemData?.flags?.[MODULE_ID]?.stamped ?? [];
  const excluded = exclude.has("*") || exclude.has(identifier);
  const eligible = !excluded && slotActivityIds.length > 0 && !spellHasScaling(system);

  /** @type {Record<string, any>} */
  const updates = {};

  if (!eligible) {
    if (!stamped.length) return null;
    for (const id of stamped) {
      if (activities[id]?.midiProperties?.forceConsumeDialog === "never") {
        updates[`system.activities.${id}.midiProperties.forceConsumeDialog`] = "default";
      }
    }
    updates[`flags.${MODULE_ID}.-=stamped`] = null;
    return updates;
  }

  /** @type {string[]} */
  const nextStamped = [];
  for (const id of slotActivityIds) {
    const current = activities[id]?.midiProperties?.forceConsumeDialog ?? "default";
    if (current === "never") {
      // Already silent — ours (keep bookkeeping) or authored (leave unclaimed).
      if (stamped.includes(id)) nextStamped.push(id);
      continue;
    }
    // Authored "always", or a manual flip of one of ours — respected either way.
    if (current !== "default") continue;
    updates[`system.activities.${id}.midiProperties.forceConsumeDialog`] = "never";
    nextStamped.push(id);
  }

  const stampedChanged =
    nextStamped.length !== stamped.length || nextStamped.some((id) => !stamped.includes(id));
  if (stampedChanged) {
    if (nextStamped.length) updates[`flags.${MODULE_ID}.stamped`] = nextStamped;
    else updates[`flags.${MODULE_ID}.-=stamped`] = null;
  }
  return Object.keys(updates).length ? updates : null;
}
