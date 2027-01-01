import { useCallback, useEffect, useRef, useState } from "react";
import { NetClient } from "../game/net.js";
import { GameRuntime, type HudState, type RuntimeSettings } from "../game/runtime.js";
import { Hud } from "./Hud.js";
import { PropPicker } from "./PropPicker.js";
import { SettingsPanel } from "./SettingsPanel.js";
import { getMap } from "@hideout/shared";

interface PlayerRow {
  id: string;
  name: string;
  role: string;
  alive: boolean;
  score: number;
  isBot: boolean;
  connected: boolean;
}

interface Props {
  name: string;
  mode: { type: "create" } | { type: "join"; roomId: string };
  settings: RuntimeSettings;
  onSettingsChange(next: RuntimeSettings): void;
  onExit(): void;
}

// Test affordance (Phase 2 Step 4b): tests/e2e/wallclip.spec.ts reads the
// live runtime through this handle (position sampling, scene traversal).
// Purely a window property — no render-loop or gameplay impact.
declare global {
  interface Window {
    __hideoutRuntime?: GameRuntime | null;
  }
}

export function GameScreen({ name, mode, settings, onSettingsChange, onExit }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const netRef = useRef<NetClient | null>(null);
  const runtimeRef = useRef<GameRuntime | null>(null);
  const [hud, setHud] = useState<HudState | null>(null);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [phase, setPhase] = useState("WAITING_FOR_PLAYERS");
  const [botFill, setBotFill] = useState(0);
  const [winner, setWinner] = useState("");
  const [connectError, setConnectError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showDebug, setShowDebug] = useState(settings.showDebug);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  }, []);

  // Connect once per screen mount (create vs join need different first arguments).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || netRef.current) return;
    let cancelled = false;

    const connect = async () => {
      try {
        // Test affordance: ?fastRound=1 shortens the phase timers so E2E runs
        // do not wait out the full countdown/hide durations. This is still
        // server-owned — the values are merged into the room's rule set, not
        // applied client-side.
        const fastRound = new URLSearchParams(window.location.search).get("fastRound") === "1";
        const createOptions: Record<string, unknown> = { mapId: settings.mapId };
        if (fastRound) {
          createOptions.rules = { countdownSeconds: 1, hideSeconds: 1, huntSeconds: 30, resultsSeconds: 2, intermissionSeconds: 2 };
        }
        const net = mode.type === "create"
          ? await NetClient.create(name, callbacks(), createOptions)
          : await NetClient.join(mode.roomId, name, callbacks());
        if (cancelled) { net.leave(); return; }
        netRef.current = net;
        // The room is authoritative for the map: a joiner must render the
        // host's layout even if their own saved preference differs.
        const roomMapId = getMap(net.room.state.mapId ?? "")?.id;
        const runtime = new GameRuntime(
          canvas,
          net,
          roomMapId ? { ...settings, mapId: roomMapId } : settings,
          (h) => setHud(h),
          () => setPickerOpen(true),
        );
        runtimeRef.current = runtime;
        await runtime.init();
        window.__hideoutRuntime = runtime;
      } catch (err) {
        setConnectError(err instanceof Error ? err.message : "Failed to connect");
      }
    };

    function callbacks() {
      return {
        onSnapshot: (snap: Parameters<GameRuntime["applySnapshot"]>[0]) => runtimeRef.current?.applySnapshot(snap),
        onEvent: (event: Parameters<GameRuntime["applyEvent"]>[0]) => {
          runtimeRef.current?.applyEvent(event);
          if (event.kind === "roundResult") setWinner(String(event.winner ?? ""));
          if (event.kind === "phase") setPhase(String(event.phase ?? ""));
        },
        onError: (message: string) => showToast(`Server: ${message}`),
        onLeave: () => { if (!cancelled) onExit(); },
      };
    }

    void connect();
    return () => {
      cancelled = true;
      if (window.__hideoutRuntime === runtimeRef.current) window.__hideoutRuntime = null;
      runtimeRef.current?.dispose();
      netRef.current?.leave();
      runtimeRef.current = null;
      netRef.current = null;
    };
    // Connect once per screen mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll shared schema state (lobby + scoreboard only — no positions here).
  useEffect(() => {
    const id = setInterval(() => {
      const net = netRef.current;
      if (!net) return;
      const rows: PlayerRow[] = [];
      net.room.state.players.forEach((p: { name: string; role: string; alive: boolean; score: number; isBot: boolean; connected: boolean }, key: string) => {
        rows.push({ id: key, name: p.name, role: p.role, alive: p.alive, score: p.score, isBot: p.isBot, connected: p.connected });
      });
      setPlayers(rows);
      setPhase(net.room.state.phase);
      setBotFill(net.room.state.botFill);
      setWinner(net.room.state.winner);
    }, 250);
    return () => clearInterval(id);
  }, []);

  // F3 debug toggle.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "F3") {
        e.preventDefault();
        setShowDebug((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (settings.showDebug !== showDebug) onSettingsChange({ ...settings, showDebug });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showDebug]);

  if (connectError) {
    return (
      <div className="screen center">
        <h2>Could not connect</h2>
        <p>{connectError}</p>
        <p className="muted">Is the server running? <code>pnpm dev:server</code></p>
        <button className="primary" onClick={onExit}>Back to menu</button>
      </div>
    );
  }

  const inLobby = phase === "WAITING_FOR_PLAYERS";
  const isHost = players[0]?.id === netRef.current?.room.sessionId;

  return (
    <div className="game-screen">
      <canvas ref={canvasRef} className="game-canvas" data-testid="game-canvas" />

      {hud && (
        <Hud
          hud={hud}
          showDebug={showDebug}
          onOpenSettings={() => setSettingsOpen(true)}
          onLeave={onExit}
          onOpenPicker={() => runtimeRef.current?.openDisguisePicker()}
          onRematch={() => netRef.current?.rematch()}
          onRequestLock={() => runtimeRef.current?.requestPointerLock()}
        />
      )}

      {inLobby && (
        <div className="lobby-overlay">
          <div className="panel lobby-panel">
            <h2>Lobby — {getMap(netRef.current?.room.state.mapId ?? "")?.name ?? getMap(settings.mapId)?.name ?? "Unknown map"}</h2>
            <p className="muted">First to hide wins. Hunters find every prop before the timer runs out.</p>
            <div className="player-list">
              {players.length === 0 && <p className="muted">Waiting for players…</p>}
              {players.map((p) => (
                <div key={p.id} className="player-row">
                  <span className="dot online" />
                  <span className="player-name">{p.name}{p.isBot ? " 🤖" : ""}</span>
                  <span className="player-role">{p.role}</span>
                  <span className="player-score">{p.score} pts</span>
                </div>
              ))}
            </div>
            <div className="lobby-controls">
              <label className="bot-fill">
                Bots
                <button className="ghost" onClick={() => netRef.current?.setBotFill(Math.max(0, botFill - 1))} aria-label="Fewer bots">−</button>
                <b>{botFill}</b>
                <button className="ghost" onClick={() => netRef.current?.setBotFill(Math.min(6, botFill + 1))} aria-label="More bots">+</button>
              </label>
              <button
                className="primary big"
                disabled={players.filter((p) => !p.isBot).length + botFill < 2}
                onClick={() => netRef.current?.startRound(botFill)}
              >
                {isHost ? "▶ Start round" : "▶ Start round"}
              </button>
            </div>
            <p className="muted small">Tip: add 1–2 bots to play solo. At least 2 players total are required.</p>
            <button className="ghost danger" onClick={onExit}>Leave lobby</button>
          </div>
        </div>
      )}

      {pickerOpen && hud?.self?.role === "prop" && (
        <PropPicker
          mode={hud.phase === "PROP_HIDE" ? "hide" : "change"}
          currentPropId={hud.self.propId}
          disguiseCharges={hud.self.disguiseCharges}
          onSelect={(propId) => { runtimeRef.current?.selectProp(propId); setPickerOpen(false); }}
          onClose={() => { setPickerOpen(false); runtimeRef.current?.closeDisguisePicker(); }}
        />
      )}

      {phase === "ROUND_RESULTS" && winner && (
        <div className="results-overlay">
          <div className="panel results-panel">
            <h2>{winner === "hunters" ? "🏆 Hunters win!" : "🏆 Props survive!"}</h2>
            <div className="scoreboard">
              {[...players].sort((a, b) => b.score - a.score).map((p) => (
                <div key={p.id} className="score-row">
                  <span>{p.name}{p.isBot ? " 🤖" : ""}</span>
                  <span className={`role-badge ${p.role}`}>{p.role}</span>
                  <b>{p.score}</b>
                </div>
              ))}
            </div>
            <div className="lobby-controls">
              <button className="primary big" onClick={() => netRef.current?.rematch()}>Rematch</button>
              <button className="ghost" onClick={onExit}>Leave</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
      {settingsOpen && (
        <SettingsPanel
          settings={settings}
          onChange={(next) => { onSettingsChange(next); runtimeRef.current?.setSettings(next); }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
