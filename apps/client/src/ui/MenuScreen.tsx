import { useEffect, useState } from "react";
import { NetClient } from "../game/net.js";
import { loadName, saveName, DEFAULT_MAP_ID } from "../store.js";
import { SettingsPanel } from "./SettingsPanel.js";
import type { RuntimeSettings } from "../game/runtime.js";
import { MAPS, getMap } from "@hideout/shared";

interface Props {
  settings: RuntimeSettings;
  onSettingsChange(next: RuntimeSettings): void;
  onCreate(name: string, mapId: string): void;
  onJoin(name: string, roomId: string): void;
}

interface RoomEntry {
  roomId: string;
  clients: number;
  name?: string;
  mapId?: string;
}

export function MenuScreen({ settings, onSettingsChange, onCreate, onJoin }: Props) {
  const [name, setName] = useState(loadName());
  const [mapId, setMapId] = useState(
    MAPS.some((m) => m.id === settings.mapId) ? settings.mapId : DEFAULT_MAP_ID,
  );
  const [rooms, setRooms] = useState<RoomEntry[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshRooms = async () => {
    setRefreshing(true);
    try {
      setRooms(await NetClient.listRooms());
      setError(null);
    } catch {
      setError("Cannot reach the server. Is it running? (pnpm dev:server)");
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => { void refreshRooms(); }, []);

  const submit = (fn: (name: string) => void) => {
    const trimmed = name.trim() || "Player";
    saveName(trimmed);
    fn(trimmed);
  };

  const createRoom = (): void => {
    const trimmed = name.trim() || "Player";
    saveName(trimmed);
    onSettingsChange({ ...settings, mapId });
    onCreate(trimmed, mapId);
  };

  return (
    <div className="screen menu-screen">
      <div className="menu-hero">
        <h1 className="game-title">HIDEOUT</h1>
        <p className="tagline">Hide as a prop. Hunt the props. One warehouse. No witnesses.</p>
      </div>

      <div className="panel menu-panel">
        <label className="field">
          <span>Callsign</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={16} placeholder="e.g. CrateLord" />
        </label>
        <div className="field">
          <span>Map</span>
          <div className="map-picker" role="radiogroup" aria-label="Map">
            {MAPS.map((m) => (
              <button
                key={m.id}
                role="radio"
                aria-checked={m.id === mapId}
                className={`map-card${m.id === mapId ? " selected" : ""}`}
                onClick={() => setMapId(m.id)}
              >
                <b>{m.name}</b>
                <span className="muted small">{m.blurb}</span>
              </button>
            ))}
          </div>
        </div>
        <button className="primary big" onClick={createRoom}>▶ Create room</button>

        <div className="divider">open rooms</div>
        {error && <p className="error">{error}</p>}
        {rooms.length === 0 && !error && <p className="muted">No open rooms yet — create one above.</p>}
        {rooms.map((r) => (
          <div key={r.roomId} className="room-row">
            <span>
              {r.name ?? "HIDEOUT"} <span className="muted">· {r.clients} player{r.clients === 1 ? "" : "s"}</span>
              {getMap(r.mapId ?? "") && <span className="muted"> · {getMap(r.mapId ?? "")!.name}</span>}
            </span>
            <button className="ghost" onClick={() => submit((n) => onJoin(n, r.roomId))}>Join</button>
          </div>
        ))}
        <button className="ghost" onClick={() => void refreshRooms()} disabled={refreshing}>
          {refreshing ? "Refreshing…" : "↻ Refresh rooms"}
        </button>
        <button className="ghost" onClick={() => setSettingsOpen(true)}>⚙ Settings</button>
      </div>

      <div className="how-to">
        <h3>How to play</h3>
        <div className="how-grid">
          <div><b>Props</b><span>WASD move · Shift sprint · Mouse orbit · Q/E rotate · G disguise · F decoy · R stun</span></div>
          <div><b>Hunters</b><span>WASD move · Shift sprint · C crouch · LMB shoot · R reload · Q scan · E pulse · Space jump</span></div>
        </div>
        <p className="muted small">Props hide for 25s, then Hunters have 4 minutes to find every last one. Listen for whistles — direction and distance only, never exact position.</p>
      </div>

      {settingsOpen && (
        <SettingsPanel settings={settings} onChange={onSettingsChange} onClose={() => setSettingsOpen(false)} />
      )}
    </div>
  );
}
