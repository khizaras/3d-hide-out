import {
  clamp, dist2d, hasLineOfSight, type GameRules, type MapLayout,
} from "@hideout/shared";
import type { SimEntity } from "./entities.js";
import { isStunned } from "./entities.js";

export interface BotContext {
  entities: SimEntity[];
  layout: MapLayout;
  rules: GameRules;
  now: number;
  phase: string;
}

const BOT_NAMES = ["Bot-Hawk", "Bot-Moss", "Bot-Cog", "Bot-Rust", "Bot-Fawn", "Bot-Pebble", "Bot-Loom", "Bot-Tarn"];

export function botName(index: number): string {
  return BOT_NAMES[index % BOT_NAMES.length]!;
}

const WAYPOINTS = [
  { x: 0, z: 0 }, { x: -14, z: 12 }, { x: 18, z: -16 }, { x: 18, z: 18 },
  { x: -20, z: -20 }, { x: 8, z: -8 }, { x: -8, z: 8 }, { x: 26, z: 0 },
];

/** Compute a bot's next input. Applied through the same integration as humans. */
export function botInput(bot: SimEntity, ctx: BotContext): SimEntity["input"] {
  const { entities, layout, rules, now, phase } = ctx;
  // Overhangs (raised `base`) are above head height: they neither block
  // ground movement nor occlude 2D line of sight.
  const solid = layout.obstacles
    .filter((o) => o.solid && (o.base ?? 0) <= 0)
    .map((o) => ({ x: o.x, z: o.z, hx: o.hx, hz: o.hz }));
  const input: SimEntity["input"] = { mx: 0, mz: 0, yaw: bot.yaw, jump: false, sprint: false, crouch: false, rotate: 0, jumpPressedAt: -Infinity };
  if (!bot.alive || isStunned(bot, now)) return input;
  if (bot.kind === "decoy") return input;

  if (bot.kind === "hunter") {
    // Chase the nearest visible prop (reveal radius + LOS), else patrol.
    let target: SimEntity | null = null;
    let best = Infinity;
    for (const e of entities) {
      if ((e.kind !== "prop" && e.kind !== "decoy") || !e.alive) continue;
      const d = dist2d(bot.x, bot.z, e.x, e.z);
      if (d < rules.revealRadius && d < best && hasLineOfSight(bot.x, bot.z, e.x, e.z, solid)) {
        target = e; best = d;
      }
    }
    if (target && phase !== "PROP_HIDE") {
      steerToward(input, bot, target.x, target.z, true);
      if (best < 14 && now >= bot.botFireAt) {
        bot.botFireAt = now + 700;
        input.yaw = Math.atan2(-(target.x - bot.x), -(target.z - bot.z));
        (bot as SimEntity & { _wantFire?: boolean })._wantFire = true;
      }
      return input;
    }
    if (!bot.botTarget || now > bot.botWanderAt || dist2d(bot.x, bot.z, bot.botTarget.x, bot.botTarget.z) < 2) {
      bot.botTarget = WAYPOINTS[Math.floor(Math.random() * WAYPOINTS.length)]!;
      bot.botWanderAt = now + 8000;
    }
    steerToward(input, bot, bot.botTarget.x, bot.botTarget.z, false);
    return input;
  }

  // Prop bot: wander slowly, defend with stun, flee disguises when close.
  let nearestHunter: SimEntity | null = null;
  let nearestDist = Infinity;
  for (const e of entities) {
    if (e.kind !== "hunter" || !e.alive) continue;
    const d = dist2d(bot.x, bot.z, e.x, e.z);
    if (d < nearestDist) { nearestHunter = e; nearestDist = d; }
  }
  if (nearestHunter && nearestDist < 8 && bot.stunCharges > 0 && now >= bot.stunReadyAt && phase !== "PROP_HIDE") {
    (bot as SimEntity & { _wantStun?: boolean })._wantStun = true;
  }
  if (!bot.botTarget || now > bot.botWanderAt || dist2d(bot.x, bot.z, bot.botTarget.x, bot.botTarget.z) < 1.5) {
    bot.botTarget = {
      x: Math.max(-28, Math.min(28, bot.x + (Math.random() * 16 - 8))),
      z: Math.max(-28, Math.min(28, bot.z + (Math.random() * 16 - 8))),
    };
    bot.botWanderAt = now + 4000 + Math.random() * 4000;
  }
  const desiredYaw = steerToward(input, bot, bot.botTarget.x, bot.botTarget.z, false);
  // Face the travel direction at a bounded rate (rad/s); movement itself
  // follows input.yaw, so facing never steers the bot sideways.
  input.rotate = clamp(angleDiff(desiredYaw, bot.yaw) * 2, -1.6, 1.6);
  return input;
}

function angleDiff(target: number, current: number): number {
  let d = target - current;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function steerToward(
  input: SimEntity["input"],
  bot: SimEntity,
  tx: number, tz: number,
  sprint: boolean,
): number {
  const dx = tx - bot.x;
  const dz = tz - bot.z;
  const desiredYaw = Math.atan2(-dx, -dz);
  input.yaw = desiredYaw;
  const fwdX = -Math.sin(desiredYaw);
  const fwdZ = -Math.cos(desiredYaw);
  const rightX = Math.cos(desiredYaw);
  const rightZ = -Math.sin(desiredYaw);
  const dist = Math.hypot(dx, dz) || 1;
  input.mx = (rightX * dx + rightZ * dz) / dist;
  input.mz = (fwdX * dx + fwdZ * dz) / dist;
  input.sprint = sprint;
  return desiredYaw;
}
