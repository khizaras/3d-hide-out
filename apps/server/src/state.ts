import { Schema, MapSchema, type } from "@colyseus/schema";

/**
 * Shared lobby/round schema — deliberately contains NO positions, disguises
 * or ability state. Gameplay transforms travel only in per-client filtered
 * snapshots. Hunters therefore never receive hidden Prop data via state sync.
 */
export class PlayerPublic extends Schema {
  @type("string") name = "";
  @type("string") role = "spectator"; // hunter | prop | spectator
  @type("boolean") alive = true;
  @type("number") score = 0;
  /** Prop health, 0..propMaxHealth. Public: only observable once shot. */
  @type("number") hp = 0;
  @type("boolean") isBot = false;
  @type("boolean") ready = false;
  @type("boolean") connected = true;
}

export class RoomState extends Schema {
  @type("string") phase = "WAITING_FOR_PLAYERS";
  @type("number") phaseEndsAt = 0; // epoch ms, 0 when untimed
  @type("string") mapId = "coastal-depot";
  @type("string") winner = ""; // "" | hunters | props
  @type("number") propsRemaining = 0;
  @type("number") huntersRemaining = 0;
  @type("number") botFill = 0;
  @type("number") tick = 0;
  @type("number") roundNumber = 0;
  @type({ map: PlayerPublic }) players = new MapSchema<PlayerPublic>();
}
