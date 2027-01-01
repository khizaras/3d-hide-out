import type { RuntimeSettings } from "../game/runtime.js";
import type { QualityPreset } from "../game/renderer.js";

interface Props {
  settings: RuntimeSettings;
  onChange(next: RuntimeSettings): void;
  onClose(): void;
}

export function SettingsPanel({ settings, onChange, onClose }: Props) {
  const set = (patch: Partial<RuntimeSettings>) => onChange({ ...settings, ...patch });
  const setAudio = (patch: Partial<RuntimeSettings["audio"]>) => set({ audio: { ...settings.audio, ...patch } });

  return (
    <div className="modal-backdrop" role="dialog" aria-label="Settings">
      <div className="panel settings-panel">
        <div className="panel-head">
          <h2>Settings</h2>
          <button className="ghost" onClick={onClose} aria-label="Close settings">✕</button>
        </div>

        <label className="setting-row">
          <span>Mouse sensitivity <b>{settings.sensitivity.toFixed(2)}</b></span>
          <input type="range" min={0.3} max={3} step={0.05} value={settings.sensitivity}
            onChange={(e) => set({ sensitivity: Number(e.target.value) })} />
        </label>
        <label className="setting-row checkbox">
          <span>Invert Y</span>
          <input type="checkbox" checked={settings.invertY} onChange={(e) => set({ invertY: e.target.checked })} />
        </label>
        <label className="setting-row">
          <span>Field of view <b>{settings.fov}°</b></span>
          <input type="range" min={60} max={100} step={1} value={settings.fov}
            onChange={(e) => set({ fov: Number(e.target.value) })} />
        </label>
        <label className="setting-row">
          <span>Graphics quality</span>
          <select value={settings.quality} onChange={(e) => set({ quality: e.target.value as QualityPreset })}>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="ultra">Ultra</option>
          </select>
        </label>

        <hr />
        <label className="setting-row">
          <span>Master volume <b>{Math.round(settings.audio.master * 100)}%</b></span>
          <input type="range" min={0} max={1} step={0.05} value={settings.audio.master}
            onChange={(e) => setAudio({ master: Number(e.target.value) })} />
        </label>
        <label className="setting-row">
          <span>SFX volume <b>{Math.round(settings.audio.sfx * 100)}%</b></span>
          <input type="range" min={0} max={1} step={0.05} value={settings.audio.sfx}
            onChange={(e) => setAudio({ sfx: Number(e.target.value) })} />
        </label>
        <label className="setting-row checkbox">
          <span>Mute all</span>
          <input type="checkbox" checked={settings.audio.muted} onChange={(e) => setAudio({ muted: e.target.checked })} />
        </label>
        <label className="setting-row checkbox">
          <span>Debug overlay (F3)</span>
          <input type="checkbox" checked={settings.showDebug} onChange={(e) => set({ showDebug: e.target.checked })} />
        </label>

        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}
