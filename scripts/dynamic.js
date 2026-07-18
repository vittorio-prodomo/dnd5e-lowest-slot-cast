// @ts-check

// T39 — per-cast dialog decision (design locked 2026-07-18). The usage dialog is
// suppressed only when it offers no real choice, and forced back for a T35-stamped
// concentration spell whose cast would end a different concentration effect (the
// dialog's concentration section is the agreed warning vehicle).

/**
 * Enabled spell-slot option keys, mirroring the usage dialog's own option builder
 * (ActivityUsageDialog._prepareScalingContext): an entry renders when max > 0,
 * base ≤ level ≤ highest-owned-slot-level, a slot type is set and neither the
 * casting method nor the slot type claims exclusivity over the other; it is
 * enabled (choosable) when slots remain.
 * @param {Record<string, any>} spells        actor.system.spells
 * @param {number} minLevel                   the spell's base level
 * @param {string} method                     item.system.method
 * @param {Record<string, any>} spellcasting  CONFIG.DND5E.spellcasting
 * @returns {string[]}
 */
export function enabledSlotKeys(spells, minLevel, method, spellcasting) {
  const entries = Object.entries(spells ?? {});
  const maxLevel = entries.reduce((max, [, s]) => (s?.max ? Math.max(max, s.level ?? 0) : max), 0);
  const methodModel = spellcasting?.[method];
  /** @type {string[]} */
  const out = [];
  for (const [key, slot] of entries) {
    const level = slot?.level ?? 0;
    if (!slot?.max || level < minLevel || level > maxLevel || !slot.type) continue;
    if (methodModel?.exclusive?.spells && method !== slot.type) continue;
    if (spellcasting?.[slot.type]?.exclusive?.slots && method !== slot.type) continue;
    if ((slot.value ?? 0) > 0) out.push(key);
  }
  return out;
}

/**
 * Every pool this cast would draw from is verifiably affordable. Mirrors the
 * intent of midi's checkAutoConsume dry-run: an unresolvable cost or pool fails
 * closed (the dialog stays — the safe direction).
 * @param {{cost: number|null, available: number|null}[]} pools
 * @returns {boolean}
 */
export function poolsAvailable(pools) {
  return pools.every((p) => p.cost !== null && p.available !== null && p.available >= p.cost);
}

/**
 * Decide what to do with this cast's configuration dialog. Pure — the caller
 * snapshots live state and applies the result to dialogConfig/usageConfig.
 *
 * Rules (T39 locked design):
 * - Suppress iff nothing is choosable — (a) slot cast with exactly ONE legal
 *   slot level in the caster's current inventory, or (b) a fixed (non-scaling)
 *   cast that only draws on available fixed pools — AND the cast would not end
 *   a different existing concentration effect.
 * - A T35-stamped (midi-silenced) concentration spell cast under such a
 *   conflict gets its dialog forced back (closes the silent-swap hole).
 * - RollToggle flips and programmatic uses (configureDialog:false) are never
 *   touched; ritual-eligible and excluded spells keep their dialog.
 *
 * @param {{
 *   isSpell: boolean, configure: boolean, rollToggle: boolean,
 *   programmatic: boolean, excluded: boolean, ritual: boolean,
 *   stamped: boolean, conflict: boolean, scaling: number|false|undefined,
 *   slotConsume: boolean, pools: {cost: number|null, available: number|null}[],
 *   enabledSlots: string[],
 * }} s
 * @returns {{action: "none"|"suppress"|"force", slotKey?: string}}
 */
export function decideCastDialog(s) {
  const none = /** @type {const} */ ({ action: "none" });
  if (!s.isSpell) return none;
  if (s.rollToggle || s.programmatic) return none;
  if (s.conflict) return !s.configure && s.stamped ? { action: "force" } : none;
  if (!s.configure) return none;
  if (s.excluded || s.ritual) return none;
  if (!poolsAvailable(s.pools)) return none;
  if (s.scaling === false) {
    // Fixed cast: no slot choice exists. Suppress only when something IS being
    // consumed from a fixed pool (free-cast copies) — leave cantrips and
    // fixed-level scroll casts alone.
    if (s.slotConsume || !s.pools.length) return none;
    return { action: "suppress" };
  }
  if (!s.slotConsume) return none;
  if (s.enabledSlots.length !== 1) return none;
  return { action: "suppress", slotKey: s.enabledSlots[0] };
}
