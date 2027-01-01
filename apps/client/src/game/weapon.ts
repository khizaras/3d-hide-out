/**
 * Client-side weapon presentation helpers.
 *
 * Everything here is cosmetic: the server decides the hit, the rate limit and
 * the ammo cost. These functions only answer "should the trigger do anything
 * locally right now", so a dry click does not spam the wire and the HUD can
 * show the right state before the next snapshot arrives.
 */
export interface WeaponHudState {
  /** Rounds remaining, as reported by the server. Undefined for non-hunters. */
  ammo?: number;
  /** Seconds left in the current reload. Undefined or <= 0 means ready. */
  reloadRemainingSeconds?: number;
}

/**
 * True when a trigger pull should be sent to the server.
 *
 * Deliberately conservative: an unknown ammo count is treated as "can fire" so
 * a snapshot race never swallows a legitimate shot — the server re-checks
 * anyway and will simply not apply it.
 */
export function canFireWeapon(self: WeaponHudState | null | undefined): boolean {
  if (!self) return false;
  if (self.ammo === undefined) return true;
  if (self.ammo <= 0) return false;
  return (self.reloadRemainingSeconds ?? 0) <= 0;
}

/** True while the reload overlay should be shown. */
export function isReloading(self: WeaponHudState | null | undefined): boolean {
  return (self?.reloadRemainingSeconds ?? 0) > 0;
}