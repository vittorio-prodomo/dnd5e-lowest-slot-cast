// @ts-check
/**
 * Choosing the slot a NON-SPELL activity spends.
 *
 * Sibling concern to this module's spell-side rules, and deliberately a
 * separate mechanism. A feature that costs "a spell slot" (Primal Companion's
 * Restore Companion, a drake revival, a spend-a-slot-to-regain-a-use rider)
 * is invisible to everything else here: dnd5e's `requiresSpellSlot` opens with
 * `if (!this.isSpell) return false`, so such an activity has no spell-slot
 * picker, no `usageConfig.spell.slot`, and cannot be reached by the
 * `forceConsumeDialog` stamp.
 *
 * What it has instead is a `spellSlots` consumption target whose level dnd5e
 * resolves as `target` formula + `usageConfig.scaling`. So when the author has
 * declared the level NOT choosable (`consumption.scaling.allowed === false`),
 * the level is pure cost and the only sensible pick is the cheapest slot the
 * actor can still spend — which is what these functions decide.
 */

/**
 * The cheapest slot level at or above `baseLevel` that still has a charge.
 *
 * ⚠️ The search starts at `baseLevel`, NOT at 1: a feature may declare a floor
 * (e.g. "expend a spell slot of level 4 or higher"), and offering a level-1
 * slot there would resolve to a slot the activity may not legally spend — or,
 * once clamped, silently consume the empty base level instead.
 *
 * ⚠️ Limited to the `spell1`…`spell9` pools on purpose: dnd5e's `spellSlots`
 * consumption writes to `system.spells.spell<N>.value`, so a pact-magic pool
 * cannot be spent down this path however RAW-legal that would be.
 *
 * @param {Record<string, {value?: number, max?: number}|undefined>|null|undefined} spells
 * @param {number} [baseLevel=1]  The activity's declared floor.
 * @param {number} [maxLevel=9]
 * @returns {number|null} The level to spend, or null when nothing is available.
 */
export function cheapestUsableSlotLevel(spells, baseLevel = 1, maxLevel = 9) {
  if (!spells) return null;
  const floor = Math.max(1, Math.trunc(baseLevel) || 1);
  for (let level = floor; level <= maxLevel; level++) {
    const pool = spells[`spell${level}`];
    if (!pool) continue;
    if ((pool.max ?? 0) > 0 && (pool.value ?? 0) > 0) return level;
  }
  return null;
}

/**
 * The `usageConfig.scaling` delta that makes dnd5e consume `level`. Measured
 * from the activity's own base level, never negative.
 *
 * @param {number} level
 * @param {number} baseLevel
 * @returns {number}
 */
export function scalingDelta(level, baseLevel) {
  return Math.max(0, level - baseLevel);
}

/**
 * Decides whether this activity is one we may choose a slot for.
 *
 * Only when the author has taken the choice away (`scaling.allowed === false`)
 * — otherwise the player is entitled to pick, and stamping would steal it.
 * Spells are excluded structurally as well as by predicate: dnd5e's
 * `_prepareUsageScaling` recomputes `scaling` from the chosen slot for them,
 * so a stamp would be overwritten anyway.
 *
 * @param {{isSpell?: boolean, consumption?: {scaling?: {allowed?: boolean}, targets?: Array<{type?: string, target?: string, scaling?: {mode?: string}}>}}} activity
 * @param {string} [itemType]
 * @returns {{eligible: boolean, baseLevel: number}}
 */
export function planSlotStamp(activity, itemType) {
  const no = { eligible: false, baseLevel: 1 };
  if (!activity || itemType === "spell" || activity.isSpell) return no;
  const consumption = activity.consumption;
  if (!consumption || consumption.scaling?.allowed !== false) return no;
  const target = (consumption.targets ?? []).find((t) => t?.type === "spellSlots");
  if (!target) return no;
  // Without level-mode scaling on the TARGET, dnd5e ignores config.scaling
  // entirely and the slot is fixed — there is nothing for us to choose.
  if (target.scaling?.mode !== "level") return no;
  return { eligible: true, baseLevel: Number(target.target) || 1 };
}
