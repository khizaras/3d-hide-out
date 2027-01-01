import { PROP_CATALOGUE, type PropDef } from "@hideout/shared";

interface Props {
  mode: "hide" | "change";
  currentPropId?: string;
  disguiseCharges?: number;
  onSelect(propId: string): void;
  onClose?(): void;
}

export function PropPicker({ mode, currentPropId, disguiseCharges, onSelect, onClose }: Props) {
  return (
    <div className="modal-backdrop picker-backdrop" role="dialog" aria-label="Choose disguise">
      <div className="panel picker-panel">
        <div className="panel-head">
          <h2>{mode === "hide" ? "Pick your disguise" : "Change disguise"}</h2>
          {onClose && <button className="ghost" onClick={onClose} aria-label="Close">✕</button>}
        </div>
        {mode === "change" && (
          <p className="picker-note">Charges remaining: <b>{disguiseCharges ?? 0}</b>. Changing disguise is permanent for this round unless you have charges.</p>
        )}
        <div className="prop-grid">
          {PROP_CATALOGUE.map((prop: PropDef) => (
            <button
              key={prop.id}
              className={`prop-card ${currentPropId === prop.id ? "selected" : ""}`}
              onClick={() => onSelect(prop.id)}
              aria-pressed={currentPropId === prop.id}
            >
              <span className="prop-swatch" style={{ background: `#${prop.color.toString(16).padStart(6, "0")}` }} />
              <span className="prop-name">{prop.displayName}</span>
              <span className="prop-meta">{prop.class} · {prop.height.toFixed(1)}m</span>
              <span className="prop-desc">{prop.description}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
