/** Keyboard + mouse state. Mouse look is applied directly on mousemove. */
export interface LookSettings {
  sensitivity: number;
  invertY: boolean;
}

export interface InputState {
  keys: Set<string>;
  mouseDown: boolean;
  yaw: number;
  pitch: number;
  /** Timestamp (performance.now ms) of the latest non-repeat Space press. */
  jumpPressedAt: number | null;
  /** One-shot action flags consumed by the runtime. */
  pressed: Set<string>;
}

export function createInputState(): InputState {
  return {
    keys: new Set(),
    mouseDown: false,
    yaw: 0,
    pitch: 0,
    jumpPressedAt: null,
    pressed: new Set(),
  };
}

const BASE_SENSITIVITY = 0.0022;

export class InputManager {
  readonly state = createInputState();
  private disposers: (() => void)[] = [];
  private lookSettings: LookSettings = { sensitivity: 1, invertY: false };

  setLookSettings(settings: Partial<LookSettings>): void {
    this.lookSettings = { ...this.lookSettings, ...settings };
  }

  attach(target: HTMLElement): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space") e.preventDefault();
      if (e.code === "Space" && !e.repeat) this.state.jumpPressedAt = performance.now();
      this.state.keys.add(e.code);
      // Key auto-repeat must not re-fire one-shot actions (E/F/R, etc.).
      if (!e.repeat) this.state.pressed.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => this.state.keys.delete(e.code);
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0) {
        this.state.mouseDown = true;
        this.state.pressed.add("MouseDown");
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 0) this.state.mouseDown = false;
    };
    const onMouseMove = (e: MouseEvent) => {
      if (document.pointerLockElement === target) {
        // Apply directly so total rotation is preserved regardless of how
        // events are batched or coalesced by the frame loop.
        const sens = BASE_SENSITIVITY * this.lookSettings.sensitivity;
        this.state.yaw -= e.movementX * sens;
        // Keep yaw in [-PI, PI]: the server rejects yaw outside +-4*PI, and
        // unwrapped accumulation would freeze the player server-side.
        while (this.state.yaw > Math.PI) this.state.yaw -= Math.PI * 2;
        while (this.state.yaw < -Math.PI) this.state.yaw += Math.PI * 2;
        this.state.pitch -= e.movementY * sens * (this.lookSettings.invertY ? -1 : 1);
        this.state.pitch = Math.max(-1.45, Math.min(1.45, this.state.pitch));
      }
    };
    const onBlur = () => {
      this.state.keys.clear();
      this.state.mouseDown = false;
      this.state.pressed.clear();
      this.state.jumpPressedAt = null;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    target.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mouseup", onMouseUp);
    document.addEventListener("mousemove", onMouseMove);
    window.addEventListener("blur", onBlur);
    this.disposers.push(
      () => window.removeEventListener("keydown", onKeyDown),
      () => window.removeEventListener("keyup", onKeyUp),
      () => target.removeEventListener("mousedown", onMouseDown),
      () => window.removeEventListener("mouseup", onMouseUp),
      () => document.removeEventListener("mousemove", onMouseMove),
      () => window.removeEventListener("blur", onBlur),
    );
  }

  consumePressed(code: string): boolean {
    const had = this.state.pressed.has(code);
    if (had) this.state.pressed.delete(code);
    return had;
  }

  consumeAllPressed(): void {
    this.state.pressed.clear();
  }

  /** Take the pending jump edge timestamp, clearing it. Null if none. */
  consumeJumpPressed(): number | null {
    const at = this.state.jumpPressedAt;
    this.state.jumpPressedAt = null;
    return at;
  }

  axis(): { mx: number; mz: number } {
    const k = this.state.keys;
    const mx = (k.has("KeyD") ? 1 : 0) - (k.has("KeyA") ? 1 : 0);
    const mz = (k.has("KeyW") ? 1 : 0) - (k.has("KeyS") ? 1 : 0);
    return { mx, mz };
  }

  detach(): void {
    this.disposers.forEach((d) => d());
    this.disposers = [];
  }
}
