/**
 * Hunter sidearm tuning. The server owns every field: the client only renders
 * what the server tells it, so fire rate cannot be cheated by sending more
 * shoot messages than the rate limit allows.
 */
export interface WeaponRules {
  /** Rounds per magazine. */
  magazineSize: number;
  /** Minimum gap between two shots (ms), enforced server-side. */
  fireRateMs: number;
  /** Time to reload an empty magazine (seconds). */
  reloadSeconds: number;
  /** Maximum shot travel distance (metres). */
  range: number;
  /** Half-angle of aim jitter applied by the server (radians). */
  spreadRad: number;
  /** Damage per hit; a prop dies at `propMaxHealth / damage`. */
  damage: number;
}

/**
 * Server-owned tuning configuration. Every balance value lives here (or in
 * props.ts / map.ts) — never buried in component logic. The client imports
 * this for presentation only; the server is the authority.
 */
export interface GameRules {
  minPlayers: number;
  maxPlayers: number;
  defaultHunterCount: number;
  /** Hunter share when player count differs from default (1 hunter per N players, min 1). */
  hunterDivisor: number;
  countdownSeconds: number;
  hideSeconds: number;
  huntSeconds: number;
  overtimeSeconds: number;
  intermissionSeconds: number;
  resultsSeconds: number;
  tickHz: number;
  inputHz: number;
  /** Props per-hunter reveal radius for hunter snapshot filtering (metres). */
  revealRadius: number;
  whistleIntervalSeconds: number;
  whistleOvertimeIntervalSeconds: number;
  propDecoyCharges: number;
  propDisguiseCharges: number;
  propStunCharges: number;
  propStunCooldownSeconds: number;
  propStunRadius: number;
  propStunDurationSeconds: number;
  propStunSpeedBoostSeconds: number;
  propSpeedBoostMultiplier: number;
  decoyLifetimeSeconds: number;
  decoyWanderRadius: number;
  hunterDetectorCharges: number;
  hunterDetectorRadius: number;
  hunterDetectorRevealSeconds: number;
  hunterDetectCooldownSeconds: number;
  hunterDetectRange: number;
  /** Hunter sidearm. Server-owned: fire rate, ammo and hits are all validated. */
  hunterWeapon: WeaponRules;
  /** Shots a prop survives before being destroyed. */
  propMaxHealth: number;
  hunterWalkSpeed: number;
  hunterSprintSpeed: number;
  hunterCrouchSpeed: number;
  hunterJumpVelocity: number;
  hunterGravity: number;
  hunterRadius: number;
  hunterEyeHeight: number;
  hunterCrouchEyeHeight: number;
  propJumpVelocity: number;
  propGravity: number;
  /** Maximum prop facing rotation rate (radians per second). */
  maxRotateRadPerSec: number;
  /**
   * Maximum ledge height a grounded actor can walk up onto instead of being
   * blocked (metres). Shared by server and client so climbing agrees.
   */
  climbStepHeight: number;
  /** Horizontal acceleration toward desired velocity (m/s^2). */
  groundAccel: number;
  airAccel: number;
  /** Exponential ground-friction rate when there is no input (1/s). */
  groundFriction: number;
  jumpBufferMs: number;
  coyoteMs: number;
  scorePerFind: number;
  /** Awarded when a prop's health reaches zero and it is destroyed. */
  scorePerKill: number;
  scoreHunterWinBonus: number;
  scorePropWinBonus: number;
  reconnectGraceSeconds: number;
  mapBounds: { halfX: number; halfZ: number };
  hunterSpawnLock: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export const DEFAULT_RULES: GameRules = {
  minPlayers: 2,
  maxPlayers: 10,
  defaultHunterCount: 2,
  hunterDivisor: 4,
  countdownSeconds: 5,
  hideSeconds: 25,
  huntSeconds: 240,
  overtimeSeconds: 20,
  intermissionSeconds: 8,
  resultsSeconds: 10,
  tickHz: 20,
  inputHz: 30,
  revealRadius: 45,
  whistleIntervalSeconds: 26,
  whistleOvertimeIntervalSeconds: 12,
  propDecoyCharges: 2,
  propDisguiseCharges: 2,
  propStunCharges: 1,
  propStunCooldownSeconds: 20,
  propStunRadius: 12,
  propStunDurationSeconds: 2.5,
  propStunSpeedBoostSeconds: 2.5,
  decoyLifetimeSeconds: 20,
  decoyWanderRadius: 6,
  hunterDetectorCharges: 3,
  hunterDetectorRadius: 15,
  hunterDetectorRevealSeconds: 3,
  propSpeedBoostMultiplier: 1.8,
  hunterDetectCooldownSeconds: 0.6,
  hunterDetectRange: 30,
  // A slow, low-capacity sidearm: enough to finish a spotted prop, not enough
  // to clear the map. 8 rounds at 2.2 shots/s with a 2.2 s reload keeps
  // pressure on "find them first, then shoot".
  hunterWeapon: {
    magazineSize: 8,
    fireRateMs: 450,
    reloadSeconds: 2.2,
    range: 45,
    spreadRad: 0.012,
    damage: 1,
  },
  propMaxHealth: 5,
  hunterWalkSpeed: 5.2,
  hunterSprintSpeed: 7.0,
  hunterCrouchSpeed: 3.0,
  hunterJumpVelocity: 6.5,
  hunterGravity: 18,
  hunterRadius: 0.45,
  hunterEyeHeight: 1.62,
  hunterCrouchEyeHeight: 1.1,
  // Props used to reach a 0.41 m apex — low enough that they could not get
  // onto anything. 5.0 / 16 gives a ~0.78 m apex with a ~0.63 s hang, which
  // pairs with climbStepHeight so a prop can hop onto a pallet or low crate.
  propJumpVelocity: 5.0,
  propGravity: 16,
  maxRotateRadPerSec: 1.6,
  climbStepHeight: 0.55,
  groundAccel: 52,
  airAccel: 15,
  groundFriction: 10,
  // The buffer has to outlast the gap between "pressed just before landing"
  // and the actual landing tick. Props now hang ~0.63 s and hunters ~0.72 s,
  // so 120 ms dropped presses made near the ground; 200 ms covers it.
  jumpBufferMs: 200,
  coyoteMs: 100,
  scorePerFind: 100,
  // Destroying a prop pays less than a detector "find": the gun is only
  // available after the prop has already been spotted.
  scorePerKill: 60,
  scoreHunterWinBonus: 150,
  scorePropWinBonus: 200,
  reconnectGraceSeconds: 15,
  mapBounds: { halfX: 32, halfZ: 32 },
  hunterSpawnLock: { minX: -31, maxX: -24, minZ: -31, maxZ: -24 },
};

export function hunterCountFor(playerCount: number, rules: GameRules = DEFAULT_RULES): number {
  if (playerCount <= 1) return 0;
  const computed = Math.max(1, Math.floor(playerCount / rules.hunterDivisor));
  return Math.min(computed, Math.max(1, playerCount - 1));
}
