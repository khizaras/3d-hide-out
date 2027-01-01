import { describe, expect, it, afterEach } from "vitest";
import { InputManager } from "./input.js";

class FakeTarget extends EventTarget {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, _options?: unknown): void {
    super.addEventListener(type, listener as EventListener);
  }
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, _options?: unknown): void {
    super.removeEventListener(type, listener as EventListener);
  }
}

let restoreGlobals: (() => void) | null = null;

function installFakeDom() {
  const win = new FakeTarget();
  const doc = new FakeTarget() as FakeTarget & { pointerLockElement: unknown };
  doc.pointerLockElement = null;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = doc;
  restoreGlobals = () => {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
  };
  return { win, doc };
}

function move(doc: FakeTarget, movementX: number, movementY: number) {
  const e = new Event("mousemove") as Event & Record<string, number>;
  e.movementX = movementX;
  e.movementY = movementY;
  doc.dispatchEvent(e);
}

function key(win: FakeTarget, code: string, repeat = false) {
  const e = new Event("keydown") as Event & Record<string, unknown>;
  e.code = code;
  e.repeat = repeat;
  e.preventDefault = () => {};
  win.dispatchEvent(e);
}

afterEach(() => {
  restoreGlobals?.();
  restoreGlobals = null;
});

describe("InputManager look", () => {
  it("total yaw equals sum(movementX) * sensitivity regardless of batching", () => {
    const { doc } = installFakeDom();
    const target = new FakeTarget() as unknown as HTMLElement;
    doc.pointerLockElement = target;
    const mgr = new InputManager();
    mgr.setLookSettings({ sensitivity: 2, invertY: false });
    mgr.attach(target);
    // One big event vs many small events must give identical yaw.
    move(doc, 100, 0);
    const yawSingle = mgr.state.yaw;
    mgr.state.yaw = 0;
    for (const dx of [10, 20, 30, 40]) move(doc, dx, 0);
    expect(mgr.state.yaw).toBeCloseTo(yawSingle, 10);
    expect(mgr.state.yaw).toBeCloseTo(-100 * 0.0022 * 2, 10);
    mgr.detach();
  });

  it("clamps pitch at +/-1.45 and honours invertY", () => {
    const { doc } = installFakeDom();
    const target = new FakeTarget() as unknown as HTMLElement;
    doc.pointerLockElement = target;
    const mgr = new InputManager();
    mgr.setLookSettings({ sensitivity: 1, invertY: false });
    mgr.attach(target);
    move(doc, 0, -10000);
    expect(mgr.state.pitch).toBe(1.45);
    move(doc, 0, 20000);
    expect(mgr.state.pitch).toBe(-1.45);
    mgr.setLookSettings({ invertY: true });
    mgr.state.pitch = 0;
    move(doc, 0, 100);
    expect(mgr.state.pitch).toBeCloseTo(0.22, 10);
    mgr.detach();
  });

  it("ignores mouse movement without pointer lock", () => {
    const { doc } = installFakeDom();
    const target = new FakeTarget() as unknown as HTMLElement;
    doc.pointerLockElement = null;
    const mgr = new InputManager();
    mgr.attach(target);
    move(doc, 500, 500);
    expect(mgr.state.yaw).toBe(0);
    expect(mgr.state.pitch).toBe(0);
    mgr.detach();
  });

  it("records a non-repeat Space edge once", () => {
    const { win } = installFakeDom();
    const target = new FakeTarget() as unknown as HTMLElement;
    const mgr = new InputManager();
    mgr.attach(target);
    key(win, "Space");
    expect(mgr.consumeJumpPressed()).not.toBeNull();
    expect(mgr.consumeJumpPressed()).toBeNull();
    key(win, "Space", true);
    expect(mgr.consumeJumpPressed()).toBeNull();
    mgr.detach();
  });
});
