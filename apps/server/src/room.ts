import { Room, type Client } from "colyseus";
import {
  assertTransition, buildHunterView, buildPropView, canTransition,
  clampToBounds, DEFAULT_RULES, getMap, hunterCountFor, isHuntPhase,
  phaseDuration, parseMessage, resolveCircleVsAabbs, shotDirection,
  ClientMessages, ServerMessages, SelectPropSchema, ChangeDisguiseSchema,
  DetectSchema, InputSchema, StartRoundSchema, SetReadySchema,
  SetBotFillSchema, ChatSchema, ShootSchema, ReloadSchema,
  randomPropId, resolveHuntEnd, whistleCue,
  type GameRules, type MapLayout, type Phase, type SelfState, type Snapshot, type SnapshotEntity, type ServerEvent,
  type ShootMessage,
} from "@hideout/shared";
import { RoomState, PlayerPublic } from "./state.js";
import { isStunned, makeEntity, type SimEntity } from "./entities.js";
import { applySpread, applyWeaponDamage, integrateEntity, raycastDetect, raycastShot, applyStun } from "./simulation.js";
import { botInput, botName } from "./bots.js";

export interface RoomOptions {
  mapId?: string;
  botFill?: number;
  hunterCount?: number;
  /** Test overrides — e.g. short phase durations. */
  rules?: Partial<GameRules>;
}

const MAP_LOADING_MS = 1200;

export class HideoutRoom extends Room<{ state: RoomState }> {
  override autoDispose = true;
  private rules: GameRules = { ...DEFAULT_RULES };
  private layout: MapLayout = getMap("coastal-depot")!;
  private entities = new Map<string, SimEntity>();
  private decoySeq = 0;
  private botSeq = 0;
  private winner: "hunters" | "props" | null = null;
  private phaseStartedAt = 0;
  private roundBotFill = 0;
  private roundHunterCount: number | null = null;
  private botTimer: ReturnType<typeof setTimeout> | null = null;

  async onCreate(options: RoomOptions = {}) {
    this.setState(new RoomState());
    this.maxClients = this.rules.maxPlayers;
    if (options.rules) this.rules = { ...this.rules, ...options.rules };
    if (options.mapId && getMap(options.mapId)) this.layout = getMap(options.mapId)!;
    this.state.mapId = this.layout.id;
    this.state.botFill = options.botFill ?? 0;
    this.setSimulationInterval((dt) => this.tick(dt / 1000), Math.round(1000 / this.rules.tickHz));
    this.setMetadata({ name: "HIDEOUT", mapId: this.layout.id });

    this.onMessage(ClientMessages.Input, (client, raw) => this.handleInput(client, raw));
    this.onMessage(ClientMessages.SelectProp, (client, raw) => this.handleSelectProp(client, raw));
    this.onMessage(ClientMessages.ChangeDisguise, (client, raw) => this.handleChangeDisguise(client, raw));
    this.onMessage(ClientMessages.PlaceDecoy, (client, raw) => this.handlePlaceDecoy(client, raw));
    this.onMessage(ClientMessages.Stun, (client, raw) => this.handleStun(client, raw));
    this.onMessage(ClientMessages.Detect, (client, raw) => this.handleDetect(client, raw));
    this.onMessage(ClientMessages.Shoot, (client, raw) => this.handleShoot(client, raw));
    this.onMessage(ClientMessages.Reload, (client, raw) => this.handleReload(client, raw));
    this.onMessage(ClientMessages.DetectorPulse, (client, raw) => this.handleDetectorPulse(client, raw));
    this.onMessage(ClientMessages.StartRound, (client, raw) => this.handleStartRound(client, raw));
    this.onMessage(ClientMessages.SetReady, (client, raw) => this.handleSetReady(client, raw));
    this.onMessage(ClientMessages.SetBotFill, (client, raw) => this.handleSetBotFill(client, raw));
    this.onMessage(ClientMessages.Rematch, (client, raw) => this.handleRematch(client, raw));
    this.onMessage(ClientMessages.Chat, (client, raw) => this.handleChat(client, raw));
  }

  onJoin(client: Client, options: { name?: string }) {
    const name = sanitizeName(options?.name ?? `Player-${client.sessionId.slice(0, 4)}`);
    const pub = new PlayerPublic();
    pub.name = name;
    pub.role = "spectator";
    pub.alive = true;
    pub.connected = true;
    this.state.players.set(client.sessionId, pub);
    this.broadcast(ServerMessages.Event, { kind: "playerJoined", name, sessionId: client.sessionId } satisfies ServerEvent);
  }

  async onDrop(client: Client) {
    const ent = this.entities.get(client.sessionId);
    const pub = this.state.players.get(client.sessionId);
    const inRound = ["HUNT_ACTIVE", "OVERTIME", "PROP_HIDE"].includes(this.state.phase);
    if (ent && inRound) {
      try {
        await this.allowReconnection(client, this.rules.reconnectGraceSeconds);
        if (pub) pub.connected = true;
        ent.connected = true;
        return;
      } catch {
        // Reconnect window expired — fall through to removal below.
      }
    }
    this.removePlayer(client);
  }

  onLeave(client: Client) {
    this.removePlayer(client);
  }

  private removePlayer(client: Client) {
    const pub = this.state.players.get(client.sessionId);
    const ent = this.entities.get(client.sessionId);
    if (pub) pub.connected = false;
    if (ent) {
      ent.connected = false;
      ent.alive = false;
      this.checkEliminationWin();
    }
    if (pub && !ent) this.state.players.delete(client.sessionId);
    this.broadcast(ServerMessages.Event, { kind: "playerLeft", sessionId: client.sessionId } satisfies ServerEvent);
    this.refreshRemaining();
  }

  onDispose() {
    if (this.botTimer) clearTimeout(this.botTimer);
    this.entities.clear();
  }

  // ---------------------------------------------------------------- phases
  private transition(next: Phase, durationMs?: number) {
    const cur = this.state.phase as Phase;
    if (!canTransition(cur, next)) {
      console.warn(`[room] illegal transition ${cur} -> ${next}`);
      return;
    }
    assertTransition(cur, next);
    this.state.phase = next;
    this.phaseStartedAt = Date.now();
    this.state.phaseEndsAt = durationMs ? Date.now() + durationMs : 0;
    this.broadcast(ServerMessages.Event, { kind: "phase", phase: next, phaseEndsAt: this.state.phaseEndsAt } satisfies ServerEvent);
  }

  private handleStartRound(client: Client, raw: unknown) {
    const parsed = parseMessage(StartRoundSchema, raw ?? {});
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const phase = this.state.phase as Phase;
    if (phase !== "WAITING_FOR_PLAYERS" && phase !== "INTERMISSION") {
      return this.sendError(client, "round already in progress");
    }
    const humans = [...this.state.players.values()].filter((p) => p.connected && !p.isBot);
    if (humans.length < 1) return this.sendError(client, "no players in lobby");
    if (humans.length + parsed.value.botFill < this.rules.minPlayers) {
      return this.sendError(client, `need at least ${this.rules.minPlayers} players (add bots)`);
    }
    this.roundBotFill = parsed.value.botFill;
    this.roundHunterCount = parsed.value.hunterCount ?? null;
    this.startCountdown();
  }

  private handleRematch(client: Client, raw: unknown) {
    void raw;
    const phase = this.state.phase as Phase;
    if (phase === "ROUND_RESULTS" || phase === "INTERMISSION") {
      this.transition("WAITING_FOR_PLAYERS");
      this.startCountdown();
    }
  }

  private startCountdown() {
    if (this.botTimer) { clearTimeout(this.botTimer); this.botTimer = null; }
    this.state.roundNumber += 1;
    this.winner = null;
    this.state.winner = "";
    this.clearBots();
    this.transition("COUNTDOWN", this.rules.countdownSeconds * 1000);
    this.botTimer = setTimeout(() => this.assignRolesAndSpawns(), this.rules.countdownSeconds * 1000);
  }

  private assignRolesAndSpawns() {
    if (this.state.phase !== "COUNTDOWN") return;
    // Spawn bots for this round.
    for (let i = 0; i < this.roundBotFill; i++) {
      const id = `bot-${++this.botSeq}`;
      const pub = new PlayerPublic();
      pub.name = botName(this.botSeq - 1);
      pub.isBot = true;
      pub.connected = true;
      this.state.players.set(id, pub);
    }
    const ids = [...this.state.players.keys()].filter((id) => {
      const p = this.state.players.get(id);
      return p && p.connected;
    });
    const hunterCount = this.roundHunterCount ?? hunterCountFor(ids.length, this.rules);
    // Shuffle deterministically-ish (Fisher-Yates with Math.random is fine for a game).
    const shuffled = [...ids];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    const hunterIds = new Set(shuffled.slice(0, Math.min(hunterCount, shuffled.length - 1)));
    let hunterIdx = 0;
    let propIdx = 0;
    for (const id of shuffled) {
      const pub = this.state.players.get(id)!;
      const isBot = pub.isBot;
      const role = hunterIds.has(id) ? "hunter" : "prop";
      pub.role = role;
      pub.alive = true;
      pub.ready = false;
      const spawn = role === "hunter"
        ? this.layout.hunterSpawns[hunterIdx++ % this.layout.hunterSpawns.length]!
        : this.layout.propSpawns[propIdx++ % this.layout.propSpawns.length]!;
      const ent = makeEntity(id, role as "hunter" | "prop", pub.name, isBot, isBot ? null : id, spawn, this.rules);
      if (role === "prop") {
        ent.propId = randomPropId();
        ent.nextWhistleAt = Date.now() + (this.rules.whistleIntervalSeconds * 1000) * (0.5 + Math.random());
      }
      this.entities.set(id, ent);
    }
    this.transition("MAP_LOADING", MAP_LOADING_MS);
    this.botTimer = setTimeout(() => {
      if (this.state.phase === "MAP_LOADING") {
        this.transition("PROP_HIDE", this.rules.hideSeconds * 1000);
      }
    }, MAP_LOADING_MS);
  }

  private clearBots() {
    for (const [id, pub] of [...this.state.players.entries()]) {
      if (pub.isBot) this.state.players.delete(id);
    }
    for (const [id, ent] of [...this.entities.entries()]) {
      if (ent.isBot) this.entities.delete(id);
    }
  }

  private endRound(winner: "hunters" | "props") {
    if (this.winner) return;
    this.winner = winner;
    this.state.winner = winner;
    for (const ent of this.entities.values()) {
      if (!ent.alive) continue;
      if (winner === "hunters" && ent.kind === "hunter") ent.score += this.rules.scoreHunterWinBonus;
      if (winner === "props" && ent.kind === "prop") ent.score += this.rules.scorePropWinBonus;
      const pub = this.state.players.get(ent.id);
      if (pub) pub.score = ent.score;
    }
    this.broadcast(ServerMessages.Event, { kind: "roundResult", winner } satisfies ServerEvent);
    this.transition("ROUND_RESULTS", this.rules.resultsSeconds * 1000);
  }

  private checkEliminationWin() {
    if (!isHuntPhase(this.state.phase as Phase) && this.state.phase !== "PROP_HIDE") return;
    const propsAlive = [...this.entities.values()].filter((e) => e.kind === "prop" && e.alive).length;
    const huntersAlive = [...this.entities.values()].filter((e) => e.kind === "hunter" && e.alive).length;
    if (propsAlive === 0 && this.entities.size > 0) this.endRound("hunters");
    else if (huntersAlive === 0 && this.entities.size > 0) this.endRound("props");
    this.refreshRemaining();
  }

  private refreshRemaining() {
    this.state.propsRemaining = [...this.entities.values()].filter((e) => e.kind === "prop" && e.alive).length;
    this.state.huntersRemaining = [...this.entities.values()].filter((e) => e.kind === "hunter" && e.alive).length;
  }

  // ------------------------------------------------------------- tick loop
  private tick(dt: number) {
    const now = Date.now();
    this.state.tick += 1;
    const phase = this.state.phase as Phase;

    // Phase timers.
    if (this.state.phaseEndsAt && now >= this.state.phaseEndsAt) {
      if (phase === "PROP_HIDE") {
        this.transition("HUNT_ACTIVE", this.rules.huntSeconds * 1000);
      } else if (phase === "HUNT_ACTIVE") {
        const propsAlive = [...this.entities.values()].filter((e) => e.kind === "prop" && e.alive).length;
        const { winner, nextPhase } = resolveHuntEnd(propsAlive, phase);
        if (winner) this.endRound(winner);
        else this.transition(nextPhase, phaseDuration(nextPhase, this.rules) * 1000);
      } else if (phase === "OVERTIME") {
        this.endRound("props");
      } else if (phase === "ROUND_RESULTS") {
        this.transition("INTERMISSION", this.rules.intermissionSeconds * 1000);
      } else if (phase === "INTERMISSION") {
        this.transition("WAITING_FOR_PLAYERS");
        this.entities.clear();
        for (const pub of this.state.players.values()) {
          if (!pub.isBot) { pub.role = "spectator"; pub.alive = true; }
        }
        this.clearBots();
      }
    }

    // Bots think. Movement is frozen outside the playable phases so players
    // cannot drift during countdown, results or intermission.
    const simulationActive = phase === "PROP_HIDE" || phase === "HUNT_ACTIVE" || phase === "OVERTIME";
    if (this.entities.size > 0 && simulationActive) {
      for (const ent of this.entities.values()) {
        if (!ent.isBot || !ent.alive) continue;
        ent.input = botInput(ent, { entities: [...this.entities.values()], layout: this.layout, rules: this.rules, now, phase });
        const flagged = ent as SimEntity & { _wantFire?: boolean; _wantStun?: boolean };
        if (flagged._wantFire) { flagged._wantFire = false; this.doDetect(ent); }
        if (flagged._wantStun) { flagged._wantStun = false; this.doStun(ent); }
      }
      // Decoys wander.
      for (const ent of this.entities.values()) {
        if (ent.kind !== "decoy") continue;
        if (now >= ent.decoyExpiresAt) { ent.alive = false; this.broadcast(ServerMessages.Event, { kind: "decoyDestroyed", id: ent.id } satisfies ServerEvent); continue; }
        if (ent.decoyHome && Math.hypot(ent.x - ent.decoyHome.x, ent.z - ent.decoyHome.z) > this.rules.decoyWanderRadius) {
          ent.decoyDir += Math.PI;
        }
        // Overhangs (raised `base`) are walkable-under at ground level, so
        // they are not decoy blockers (matches the shared resolver).
        const moved = resolveCircleVsAabbs(
          { x: ent.x + Math.sin(ent.decoyDir) * 1.2 * dt, z: ent.z + Math.cos(ent.decoyDir) * 1.2 * dt },
          0.45,
          this.layout.obstacles
            .filter((ob) => ob.solid && (ob.base ?? 0) <= 0)
            .map((ob) => ({ x: ob.x, z: ob.z, hx: ob.hx, hz: ob.hz })),
        );
        const bounded = clampToBounds(moved, this.layout.bounds.halfX, this.layout.bounds.halfZ, 0.45);
        ent.x = bounded.x;
        ent.z = bounded.z;
        ent.yaw = ent.decoyDir;
        if (Math.random() < 0.01) ent.decoyDir += (Math.random() - 0.5) * 1.2;
      }
      for (const ent of this.entities.values()) {
        integrateEntity(ent, dt, now, this.rules, this.layout, phase);
      }
      this.checkWhistles(now);
    }

    this.broadcastSnapshots(now);
    this.refreshRemaining();
  }

  private checkWhistles(now: number) {
    const phase = this.state.phase as Phase;
    if (!isHuntPhase(phase)) return;
    const interval = (phase === "OVERTIME" ? this.rules.whistleOvertimeIntervalSeconds : this.rules.whistleIntervalSeconds) * 1000;
    for (const prop of this.entities.values()) {
      if (prop.kind !== "prop" || !prop.alive || now < prop.nextWhistleAt) continue;
      prop.nextWhistleAt = now + interval;
      prop.exposedUntil = Math.max(prop.exposedUntil, now + 1500);
      for (const client of this.clients) {
        const hunter = this.entities.get(client.sessionId);
        if (hunter && hunter.kind === "hunter" && hunter.alive) {
          // Coarse cue only — never include the disguise or identity.
          client.send(ServerMessages.Event, { kind: "whistle", cue: whistleCue(hunter, prop) } satisfies ServerEvent);
        }
      }
      const owner = this.entities.get(prop.id);
      if (owner && owner.sessionId) {
        const ownerClient = this.clients.find((c) => c.sessionId === owner.sessionId);
        ownerClient?.send(ServerMessages.Event, { kind: "whistle", own: true } satisfies ServerEvent);
      }
    }
  }

  // -------------------------------------------------------------- messages
  private handleInput(client: Client, raw: unknown) {
    const parsed = parseMessage(InputSchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const ent = this.entities.get(client.sessionId);
    if (!ent || !ent.alive) return;
    const v = parsed.value;
    if (v.seq <= ent.lastSeq) return; // stale / duplicate
    const nowMs = Date.now();
    if (nowMs - ent.lastInputAt < 12) return; // per-entity rate limit (~80/s ceiling)
    ent.lastSeq = v.seq;
    ent.lastInputAt = nowMs;
    // Preserve an unconsumed jump edge across uploads until integrateEntity
    // consumes it; a fresh edge stamps the server time.
    const jumpPressedAt = v.jumpPressed ? nowMs : ent.input.jumpPressedAt;
    ent.input = {
      mx: clampUnit(v.mx), mz: clampUnit(v.mz), yaw: v.yaw,
      jump: v.jump, sprint: v.sprint, crouch: v.crouch, rotate: v.rotate ?? 0,
      jumpPressedAt,
    };
  }

  private handleSelectProp(client: Client, raw: unknown) {
    const parsed = parseMessage(SelectPropSchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const ent = this.entities.get(client.sessionId);
    if (!ent || ent.kind !== "prop" || !ent.alive) return this.sendError(client, "not a prop");
    if (this.state.phase !== "PROP_HIDE" && this.state.phase !== "MAP_LOADING") {
      return this.sendError(client, "disguise selection is only open during hide phase");
    }
    ent.propId = parsed.value.propId;
  }

  private handleChangeDisguise(client: Client, raw: unknown) {
    const parsed = parseMessage(ChangeDisguiseSchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const ent = this.entities.get(client.sessionId);
    if (!ent || ent.kind !== "prop" || !ent.alive) return this.sendError(client, "not a prop");
    if (!isHuntPhase(this.state.phase as Phase)) return this.sendError(client, "disguise changes only during the hunt");
    if (ent.disguiseCharges <= 0) return this.sendError(client, "no disguise charges left");
    if (parsed.value.propId === ent.propId) return;
    ent.disguiseCharges -= 1;
    ent.propId = parsed.value.propId;
    this.broadcast(ServerMessages.Event, { kind: "abilityUsed", ability: "disguise", sessionId: client.sessionId } satisfies ServerEvent);
  }

  private handlePlaceDecoy(client: Client, raw: unknown) {
    void raw;
    const ent = this.entities.get(client.sessionId);
    if (!ent || ent.kind !== "prop" || !ent.alive) return this.sendError(client, "not a prop");
    if (!isHuntPhase(this.state.phase as Phase)) return this.sendError(client, "decoys only during the hunt");
    if (ent.decoyCharges <= 0) return this.sendError(client, "no decoy charges left");
    if (!ent.propId) return this.sendError(client, "no disguise selected");
    ent.decoyCharges -= 1;
    const id = `decoy-${++this.decoySeq}`;
    // Generic name: decoys must never reveal the owner's identity to hunters.
    const decoy = makeEntity(id, "decoy", "Decoy", false, null, { x: ent.x, z: ent.z, yaw: ent.yaw }, this.rules);
    decoy.propId = ent.propId;
    decoy.alive = true;
    decoy.decoyExpiresAt = Date.now() + this.rules.decoyLifetimeSeconds * 1000;
    decoy.decoyHome = { x: ent.x, z: ent.z };
    this.entities.set(id, decoy);
    this.broadcast(ServerMessages.Event, { kind: "abilityUsed", ability: "decoy", id } satisfies ServerEvent);
  }

  private handleStun(client: Client, raw: unknown) {
    void raw;
    const ent = this.entities.get(client.sessionId);
    if (!ent || ent.kind !== "prop" || !ent.alive) return this.sendError(client, "not a prop");
    if (!isHuntPhase(this.state.phase as Phase)) return this.sendError(client, "stun only during the hunt");
    this.doStun(ent);
  }

  private doStun(prop: SimEntity) {
    const now = Date.now();
    if (prop.stunCharges <= 0 || now < prop.stunReadyAt) return;
    const count = applyStun(prop, [...this.entities.values()], now, this.rules);
    this.broadcast(ServerMessages.Event, { kind: "stunned", count, sessionId: prop.sessionId } satisfies ServerEvent);
  }

  private handleDetect(client: Client, raw: unknown) {
    const parsed = parseMessage(DetectSchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const ent = this.entities.get(client.sessionId);
    if (!ent || ent.kind !== "hunter") return this.sendError(client, "not a hunter");
    this.doDetect(ent);
  }

  private doDetect(hunter: SimEntity) {
    const now = Date.now();
    if (!hunter.alive || now < hunter.detectReadyAt) return;
    hunter.detectReadyAt = now + this.rules.hunterDetectCooldownSeconds * 1000;
    const result = raycastDetect(hunter, [...this.entities.values()], now, this.rules, this.layout);
    if (!result.hit || !result.targetId) return;
    const target = this.entities.get(result.targetId);
    if (!target) return;
    if (result.kind === "prop") {
      target.alive = false;
      hunter.score += this.rules.scorePerFind;
      const hunterPub = this.state.players.get(hunter.id);
      if (hunterPub) hunterPub.score = hunter.score;
      const targetPub = this.state.players.get(target.id);
      if (targetPub) targetPub.alive = false;
      this.broadcast(ServerMessages.Event, { kind: "propFound", targetId: target.id, bySessionId: hunter.sessionId, score: hunter.score } satisfies ServerEvent);
      this.checkEliminationWin();
    } else {
      target.alive = false;
      this.broadcast(ServerMessages.Event, { kind: "decoyDestroyed", id: target.id, bySessionId: hunter.sessionId } satisfies ServerEvent);
    }
  }

  private handleShoot(client: Client, raw: unknown) {
    const parsed = parseMessage(ShootSchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const ent = this.entities.get(client.sessionId);
    if (!ent || ent.kind !== "hunter" || !ent.alive) return this.sendError(client, "not a hunter");
    this.doShoot(ent, parsed.value);
  }

  /**
   * Resolve one trigger pull. The client sends only a direction; fire rate,
   * ammo, hit detection and scoring are all decided here (CLAUDE.md rules 4,
   * 5 and 8 — never trust a client-reported hit).
   */
  private doShoot(hunter: SimEntity, msg: ShootMessage) {
    const weapon = this.rules.hunterWeapon;
    const now = Date.now();
    if (!isHuntPhase(this.state.phase as Phase)) return;
    if (isStunned(hunter, now)) return;
    // Reject a replayed or duplicated message instead of letting it fire.
    if (msg.seq <= hunter.lastShotSeq) return;
    hunter.lastShotSeq = msg.seq;
    if (now < hunter.reloadUntil) return;
    if (now - hunter.lastShotAt < weapon.fireRateMs) return;
    if (hunter.ammo <= 0) {
      hunter.reloadUntil = now + weapon.reloadSeconds * 1000;
      hunter.ammo = weapon.magazineSize;
      return;
    }

    hunter.ammo -= 1;
    hunter.lastShotAt = now;

    const origin = { x: hunter.x, y: hunter.y + this.rules.hunterEyeHeight, z: hunter.z };
    const dir = applySpread(shotDirection(msg.yaw, msg.pitch ?? 0), weapon.spreadRad);
    const result = raycastShot(origin, dir, [...this.entities.values()], this.rules, this.layout);

    this.broadcast(ServerMessages.Event, {
      kind: "shotFired",
      sessionId: hunter.sessionId,
      from: origin,
      to: result.point,
    } satisfies ServerEvent);

    if (result.kind === null || result.kind === "wall" || !result.targetId) return;

    const target = this.entities.get(result.targetId);
    if (!target || !target.alive) return;

    if (result.kind === "decoy") {
      // Decoys shatter in one hit: they are a distraction, not a fight.
      target.alive = false;
      this.broadcast(ServerMessages.Event, { kind: "decoyDestroyed", id: target.id, bySessionId: hunter.sessionId } satisfies ServerEvent);
      return;
    }

    const damage = applyWeaponDamage(target, weapon.damage);
    const targetPub = this.state.players.get(target.id);
    if (targetPub) targetPub.hp = damage.hp;

    if (!damage.destroyed) {
      this.broadcast(ServerMessages.Event, { kind: "propDamaged", targetId: target.id, hp: damage.hp, bySessionId: hunter.sessionId } satisfies ServerEvent);
      return;
    }

    target.alive = false;
    hunter.score += this.rules.scorePerKill;
    const hunterPub = this.state.players.get(hunter.id);
    if (hunterPub) hunterPub.score = hunter.score;
    if (targetPub) targetPub.alive = false;
    this.broadcast(ServerMessages.Event, { kind: "propFound", targetId: target.id, bySessionId: hunter.sessionId, score: hunter.score } satisfies ServerEvent);
    this.checkEliminationWin();
  }

  private handleReload(client: Client, raw: unknown) {
    const parsed = parseMessage(ReloadSchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const ent = this.entities.get(client.sessionId);
    if (!ent || ent.kind !== "hunter" || !ent.alive) return this.sendError(client, "not a hunter");
    if (ent.ammo >= this.rules.hunterWeapon.magazineSize) return;
    ent.reloadUntil = Date.now() + this.rules.hunterWeapon.reloadSeconds * 1000;
    ent.ammo = this.rules.hunterWeapon.magazineSize;
  }

  private handleDetectorPulse(client: Client, raw: unknown) {
    void raw;
    const ent = this.entities.get(client.sessionId);
    if (!ent || ent.kind !== "hunter" || !ent.alive) return this.sendError(client, "not a hunter");
    if (!isHuntPhase(this.state.phase as Phase)) return this.sendError(client, "detector only during the hunt");
    if (ent.detectorCharges <= 0) return this.sendError(client, "no detector charges left");
    ent.detectorCharges -= 1;
    const now = Date.now();
    let revealed = 0;
    for (const e of this.entities.values()) {
      if ((e.kind === "prop" || e.kind === "decoy") && e.alive && Math.hypot(e.x - ent.x, e.z - ent.z) <= this.rules.hunterDetectorRadius) {
        e.exposedUntil = Math.max(e.exposedUntil, now + this.rules.hunterDetectorRevealSeconds * 1000);
        revealed++;
      }
    }
    client.send(ServerMessages.Event, { kind: "detectorPulse", revealed } satisfies ServerEvent);
  }

  private handleSetReady(client: Client, raw: unknown) {
    const parsed = parseMessage(SetReadySchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const pub = this.state.players.get(client.sessionId);
    if (pub) pub.ready = parsed.value.ready;
  }

  private handleSetBotFill(client: Client, raw: unknown) {
    const parsed = parseMessage(SetBotFillSchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    if (this.state.phase !== "WAITING_FOR_PLAYERS") return this.sendError(client, "bot fill is lobby-only");
    this.state.botFill = parsed.value.botFill;
  }

  private handleChat(client: Client, raw: unknown) {
    const parsed = parseMessage(ChatSchema, raw);
    if (!parsed.ok) return this.sendError(client, parsed.error);
    const pub = this.state.players.get(client.sessionId);
    this.broadcast(ServerMessages.Event, { kind: "chat", name: pub?.name ?? "Player", text: parsed.value.text } satisfies ServerEvent);
  }

  private sendError(client: Client, message: string) {
    client.send(ServerMessages.Error, { message });
  }

  // ------------------------------------------------------------- snapshots
  private broadcastSnapshots(now: number) {
    const all = [...this.entities.values()];
    for (const client of this.clients) {
      const self = this.entities.get(client.sessionId);
      let entities: SnapshotEntity[];
      if (self && self.kind === "hunter" && self.alive && isHuntPhase(this.state.phase as Phase)) {
        entities = buildHunterView(self, all, now, this.rules);
      } else if (self && self.kind === "prop" && self.alive) {
        entities = buildPropView(all);
      } else if (self && self.alive) {
        // Spectator / lobby: only hunters are public during hide/countdown.
        entities = all.filter((e) => e.kind === "hunter" && e.alive).map((e) => ({
          id: e.id, kind: e.kind as "hunter", name: e.name, isBot: e.isBot,
          x: e.x, y: e.y, z: e.z, yaw: e.yaw, alive: e.alive,
        }));
      } else {
        entities = [];
      }
      const snapshot: Snapshot = {
        tick: this.state.tick,
        serverTime: now,
        phase: this.state.phase,
        entities,
        self: self
          ? toSelfState(self, now, this.state.players.keys().next().value === self.id, this.state.phaseEndsAt, this.rules)
          : null,
        public: {
          propsRemaining: this.state.propsRemaining,
          huntersRemaining: this.state.huntersRemaining,
          winner: this.winner,
          mapId: this.layout.id,
        },
      };
      client.send(ServerMessages.Snapshot, snapshot);
    }
  }
}

function toSelfState(e: SimEntity, now: number, isHost: boolean, phaseEndsAt: number, rules: GameRules): SelfState {
  return {
    sessionId: e.id,
    role: e.kind === "hunter" ? "hunter" : "prop",
    alive: e.alive,
    score: e.score,
    propId: e.propId ?? undefined,
    decoyCharges: e.decoyCharges,
    disguiseCharges: e.disguiseCharges,
    stunCharges: e.stunCharges,
    stunReadyInSeconds: Math.max(0, (e.stunReadyAt - now) / 1000),
    detectReadyInSeconds: Math.max(0, (e.detectReadyAt - now) / 1000),
    detectorCharges: e.detectorCharges,
    isBot: e.isBot,
    isHost,
    phaseEndsInSeconds: phaseEndsAt ? Math.max(0, (phaseEndsAt - now) / 1000) : 0,
    // Owner-only: only the prop itself ever receives its boost remaining.
    ...(e.kind === "prop"
      ? { speedBoostRemainingSeconds: Math.max(0, (e.speedBoostUntil - now) / 1000) }
      : {}),
    // Owner-only: stun state for local prediction freeze.
    stunnedRemainingSeconds: Math.max(0, (e.stunnedUntil - now) / 1000),
    // Owner-only: sidearm state for the hunter HUD. Ammo is server-authoritative
    // (it decrements on the server), so the client only ever displays it.
    ...(e.kind === "hunter"
      ? {
          ammo: e.ammo,
          ammoMax: rules.hunterWeapon.magazineSize,
          reloadRemainingSeconds: Math.max(0, (e.reloadUntil - now) / 1000),
        }
      : {}),
  };
}

function clampUnit(v: number): number {
  return Math.max(-1, Math.min(1, v));
}

function sanitizeName(raw: string): string {
  const cleaned = raw.replace(/[^\w ._-]/g, "").trim().slice(0, 16);
  return cleaned || "Player";
}
