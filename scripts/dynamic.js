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
 * Classify the concentration situation for a cast. Pure.
 *
 * The 2026-08-29 model (evolving T39's locked design, Vittorio's re-frame):
 * ending ANY existing concentration warrants a warning by default — same-spell
 * recasts included. Per-spell flows (Flaming Sphere's move/re-cast prompt,
 * Hunter's Mark's move/re-cast gate) register a CLAIM on their item identifier
 * and own that moment instead; the generic layer stands down for them. A gate's
 * re-dispatch carries a handled flag so re-entry is not warned again.
 *
 * @param {{ endsConcentration: boolean, sameSpell: boolean, claimed: boolean,
 *           handled: boolean }} c
 * @returns {"none"|"warn"|"claimed"}
 */
export function classifyConcentration(c) {
  if (!c.endsConcentration || c.handled) return "none";
  if (c.sameSpell && c.claimed) return "claimed";
  return "warn";
}

/**
 * Decide what to do with this cast's configuration dialog. Pure — the caller
 * snapshots live state and applies the result to dialogConfig/usageConfig.
 *
 * Rules (T39 locked design + the 2026-08-29 concentration re-frame):
 * - Suppress iff nothing is choosable — (a) slot cast with exactly ONE legal
 *   slot level in the caster's current inventory, or (b) a fixed (non-scaling)
 *   cast that only draws on available fixed pools — AND the cast would not end
 *   an existing concentration effect that the generic layer must warn about.
 * - concentration "warn" (any unclaimed concentration end, same-spell included)
 *   never suppresses, and forces the dialog back on a midi-silenced (stamped)
 *   spell — the dialog's Concentration section is the warning vehicle.
 * - concentration "claimed": a per-spell gate owns the moment — stand down
 *   entirely (no suppress, no force; the gate's own hook decides).
 * - RollToggle flips and programmatic uses (configureDialog:false) are never
 *   touched; ritual-eligible and excluded spells keep their dialog.
 *
 * @param {{
 *   isSpell: boolean, configure: boolean, rollToggle: boolean,
 *   programmatic: boolean, excluded: boolean, ritual: boolean,
 *   stamped: boolean, concentration: "none"|"warn"|"claimed",
 *   scaling: number|false|undefined,
 *   slotConsume: boolean, pools: {cost: number|null, available: number|null}[],
 *   enabledSlots: string[],
 * }} s
 * @returns {{action: "none"|"suppress"|"force", slotKey?: string}}
 */
export function decideCastDialog(s) {
  const none = /** @type {const} */ ({ action: "none" });
  if (!s.isSpell) return none;
  if (s.rollToggle || s.programmatic) return none;
  if (s.concentration === "claimed") return none;
  if (s.concentration === "warn") return !s.configure && s.stamped ? { action: "force" } : none;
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

/**
 * Route one click on a dual-pool spell — a spell carrying its own limited-use
 * pool plus a `forward` free-cast activity delegating to the slot-casting
 * activity (the vanilla Hunter's Mark shape).
 *
 * Policy (Vittorio, 2026-08-28/29):
 *  (i)  pool has stock → spend a use, ask nothing — whichever entry was
 *       clicked. Nobody consciously burns a slot while a free use exists.
 *  (ii) pool empty, slots available → the slot path, with friction: when an
 *       upcast choice exists the usage dialog IS the confirmation; with a
 *       single legal slot a lightweight confirm stands in for it.
 *  (iii) both empty → the slot path with its dialog forced — the standard
 *       out-of-resources dialog (warning shown, consume untickable-off), NOT
 *       an invented toast. Consistency with every other resourceless cast.
 *
 * @param {{ clicked: "forward"|"slot", poolValue: number,
 *           enabledSlots: string[] }} s
 * @returns {{ action: "free"|"redirect-free"|"slot-usage-dialog"
 *             |"slot-confirm"|"slot-empty-dialog", slotKey?: string }}
 */
export function decideDualPoolCast(s) {
  if (s.poolValue >= 1) {
    return { action: s.clicked === "forward" ? "free" : "redirect-free" };
  }
  if (s.enabledSlots.length > 1) return { action: "slot-usage-dialog" };
  if (s.enabledSlots.length === 1) return { action: "slot-confirm", slotKey: s.enabledSlots[0] };
  return { action: "slot-empty-dialog" };
}

