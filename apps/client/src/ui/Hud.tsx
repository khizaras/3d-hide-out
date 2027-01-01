import { DEFAULT_RULES, getProp } from "@hideout/shared";
import type { HudState } from "../game/runtime.js";

interface Props {
  hud: HudState;
  showDebug: boolean;
  onOpenSettings(): void;
  onLeave(): void;
  onOpenPicker(): void;
  onRematch(): void;
  onRequestLock(): void;
}

export function Hud({ hud, showDebug, onOpenSettings, onLeave, onOpenPicker, onRematch, onRequestLock }: Props) {
  const { self, phase } = hud;
  const isHunt = phase === "HUNT_ACTIVE" || phase === "OVERTIME";
  const phaseLabel = {
    WAITING_FOR_PLAYERS: "LOBBY",
    COUNTDOWN: "ROUND STARTING",
    MAP_LOADING: "LOADING MAP…",
    PROP_HIDE: "HIDE!",
    HUNT_ACTIVE: "HUNT",
    OVERTIME: "OVERTIME",
    ROUND_RESULTS: "ROUND OVER",
    INTERMISSION: "NEXT ROUND SOON",
  }[phase] ?? phase;

  const propDef = self?.propId ? getProp(self.propId) : undefined;

  // A prop's own health. It travels in the snapshot entity list (public once
  // observable), so find our own entry rather than adding a second channel.
  const selfEntity = self ? hud.entities.find((e) => e.id === self.sessionId) : undefined;
  const selfHp = selfEntity?.hp;
  const selfMaxHp = DEFAULT_RULES.propMaxHealth;

  return (
    <div className="hud">
      <div className="hud-top">
        <div className="hud-phase">
          <span className="phase-label">{phaseLabel}</span>
          {self && hud.public && (
            <span className="phase-sub">
              {self.role === "hunter" ? `Props left: ${hud.public.propsRemaining}` : `Hunters: ${hud.public.huntersRemaining}`}
            </span>
          )}
        </div>
        <div className="hud-role">
          {self ? (
            <>
              <span className={`role-badge ${self.role}`}>{self.role === "hunter" ? "HUNTER" : "PROP"}</span>
              <span className="score">{self.score} pts</span>
              {!self.alive && <span className="eliminated">ELIMINATED</span>}
            </>
          ) : <span className="role-badge spectator">SPECTATOR</span>}
        </div>
      </div>

      {hud.flash && (
        <div key={hud.flash.id} className={`flash-banner flash-${hud.flash.kind}`}>{hud.flash.text}</div>
      )}

      {self?.role === "hunter" && isHunt && <div className="crosshair" aria-hidden="true" />}

      {self?.role === "hunter" && isHunt && self.ammo !== undefined && (
        <div className={`hud-ammo ${(self.reloadRemainingSeconds ?? 0) > 0 ? "reloading" : (self.ammo ?? 0) === 0 ? "empty" : ""}`}>
          {(self.reloadRemainingSeconds ?? 0) > 0 ? (
            <span className="ammo-reload">RELOADING {(self.reloadRemainingSeconds ?? 0).toFixed(1)}s</span>
          ) : (
            <>
              <span className="ammo-current">{self.ammo}</span>
              <span className="ammo-sep">/</span>
              <span className="ammo-max">{self.ammoMax}</span>
            </>
          )}
        </div>
      )}

      {self?.role === "hunter" && (
        <div className="hud-bottom-left">
          <Ability label="Scan" keyLabel="Q" ready={self.detectReadyInSeconds <= 0} cooldown={self.detectReadyInSeconds} />
          <Ability label="Pulse" keyLabel="E" count={self.detectorCharges} />
        </div>
      )}
      {self?.role === "prop" && selfHp !== undefined && selfHp < selfMaxHp && (
        <div className="hud-prop-health">
          <span className="prop-health-label">DAMAGE</span>
          <span className="prop-health-pips">
            {Array.from({ length: selfMaxHp }, (_, i) => (
              <i key={i} className={i < selfHp ? "pip full" : "pip spent"} />
            ))}
          </span>
        </div>
      )}

      {self?.role === "prop" && (
        <div className="hud-bottom-left">
          <Ability label="Decoy" keyLabel="F" count={self.decoyCharges} />
          <Ability label="Disguise" keyLabel="G" count={self.disguiseCharges} />
          <Ability label="Stun" keyLabel="R" ready={self.stunReadyInSeconds <= 0 && self.stunCharges > 0} cooldown={self.stunReadyInSeconds} count={self.stunCharges} />
          {propDef && <div className="current-disguise">Disguised as <b>{propDef.displayName}</b></div>}
        </div>
      )}

      <div className="hud-controls">
        <button className="ghost" onClick={onOpenSettings}>⚙ Settings</button>
        {phase === "ROUND_RESULTS" && <button className="primary" onClick={onRematch}>Rematch</button>}
        <button className="ghost danger" onClick={onLeave}>Leave</button>
      </div>

      {!hud.pointerLocked && !hud.disguiseOpen && (isHunt || phase === "PROP_HIDE") && (
        <button className="lock-hint" onClick={onRequestLock}>
          Click to capture mouse
        </button>
      )}

      {phase === "PROP_HIDE" && self?.role === "prop" && (
        <button className="picker-cta" onClick={onOpenPicker}>Choose your disguise →</button>
      )}

      {showDebug && (
        <div className="debug-overlay">
          <div>Backend: {hud.backend}</div>
          <div>
            FPS: {hud.fps} · pacing p50 {hud.frameP50.toFixed(1)} / p95 {hud.frameP95.toFixed(1)} ms
            {hud.autoScaled ? " · auto-scaled ↓" : ""}
          </div>
          <div>CPU submit: {hud.frameMs.toFixed(2)} ms</div>
          <div>Draw calls: {hud.drawCalls} · tris: {hud.triangles}</div>
          <div>
            Geom: {hud.geometries} · tex: {hud.textures} ({hud.textureMb.toFixed(0)} MB)
            {" "}· GPU mem: {hud.gpuMemoryMb.toFixed(0)} MB
          </div>
          <div>Ping: {hud.pingMs.toFixed(0)} ms · corrections: {hud.corrections}</div>
          <div>Physics: {hud.usingRapier ? "Rapier" : "AABB fallback"} · entities: {hud.entities.length}</div>
          <div>Phase: {phase}</div>
        </div>
      )}
    </div>
  );
}

function Ability({ label, keyLabel, ready = true, cooldown = 0, count }: { label: string; keyLabel: string; ready?: boolean; cooldown?: number; count?: number }) {
  return (
    <div className={`ability ${ready ? "ready" : "cooling"}`}>
      <span className="ability-key">{keyLabel}</span>
      <span className="ability-label">{label}</span>
      {count !== undefined && <span className="ability-count">×{count}</span>}
      {!ready && cooldown > 0 && <span className="ability-cd">{cooldown.toFixed(1)}s</span>}
    </div>
  );
}
