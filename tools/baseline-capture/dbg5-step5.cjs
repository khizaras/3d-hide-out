const path0 = require("path");
const { chromium } = require(
  require.resolve("@playwright/test", { paths: [path0.join(__dirname, "..", "..")] }),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wrapPi = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const TARGET = { x: -25.2, z: -10.1 };
(async () => {
  const browser = await chromium.launch({ headless: true, channel: "chrome", args: ["--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.goto("http://localhost:5173/?assets=glb&fastRound=1");
  await page.getByRole("radio", { name: /Ironside Warehouse/i }).waitFor({ timeout: 20000 });
  await page.getByRole("radio", { name: /Ironside Warehouse/i }).click();
  await page.getByPlaceholder(/callsign|e\.g\./i).fill("DbgStep5e");
  await page.getByRole("button", { name: /Create room/ }).click();
  await page.getByText("Lobby — Ironside Warehouse").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: /More bots/ }).click();
  const start = page.getByRole("button", { name: /Start round/ });
  await start.waitFor({ timeout: 10000 });
  while (!(await start.isEnabled().catch(() => false))) await sleep(200);
  await start.click();
  const MOVABLE = ["PROP_HIDE", "HUNT_ACTIVE", "OVERTIME"];
  let state = null;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    state = await page.evaluate((movable) => {
      const e = window.__hideoutRuntime?.e2e;
      return e && { role: e.role, phase: e.phase, alive: e.alive, pos: e.position, stunned: e.stunnedRemainingSeconds };
    }, MOVABLE);
    if (state && state.role === "prop" && state.alive && state.pos && MOVABLE.includes(state.phase)) break;
    if (state && state.role === "hunter") break;
    await sleep(400);
  }
  console.log("draw:", JSON.stringify(state));
  if (!state || state.role !== "prop") { await browser.close(); return; }
  const isLocked = () => page.evaluate(() => Boolean(document.pointerLockElement));
  let locked = false;
  for (const [x, y] of [[800, 450], [400, 650]]) {
    await page.getByTestId("game-canvas").click({ position: { x, y } });
    await sleep(400);
    locked = await isLocked();
    if (locked) break;
  }
  console.log("locked:", locked);
  const camInfo = () => page.evaluate(() => {
    const rt = window.__hideoutRuntime;
    const e = rt?.e2e;
    let cam = null;
    e.scene.traverse((o) => { if (!cam && o.isCamera) cam = o; });
    const s = rt?.input?.state;
    return cam && { yaw: s?.yaw ?? cam.rotation.y, pitch: s?.pitch ?? cam.rotation.x, x: e.position?.x, z: e.position?.z, phase: e.phase, alive: e.alive, stunned: e.stunnedRemainingSeconds };
  });
  let mx = 800, my = 450;
  const moveMouse = async (x, y, steps = 5) => { await page.mouse.move(x, y, { steps }); mx = x; my = y; };
  const y0 = (await camInfo()).yaw;
  await moveMouse(mx + 200, my, 10);
  await sleep(200);
  const y1 = (await camInfo()).yaw;
  const yawSens = wrapPi(y1 - y0) / 200;
  console.log("yawSens:", yawSens);
  await page.keyboard.down("KeyW");
  await page.keyboard.down("ShiftLeft");
  const t0 = Date.now();
  let detourSign = 1, detourUntil = 0, anchor = { t: Date.now(), x: (await camInfo()).x, z: (await camInfo()).z }, stuckSince = 0;
  while (Date.now() - t0 < 60000) {
    const c = await camInfo();
    if (!c) break;
    console.log(((Date.now() - t0) / 1000).toFixed(1), c.phase, "alive=" + c.alive, "stun=" + (c.stunned ?? 0).toFixed?.(2), "pos=" + c.x?.toFixed(1) + "," + c.z?.toFixed(1), "yaw=" + c.yaw.toFixed(2), "pitch=" + c.pitch.toFixed(2));
    if (!c.alive) break;
    const goal = Date.now() < detourUntil ? { x: TARGET.x + detourSign * 4, z: TARGET.z + detourSign * 4 } : TARGET;
    const dist = Math.hypot(c.x - TARGET.x, c.z - TARGET.z);
    if (dist < 3.5) { console.log("ARRIVED"); break; }
    if ((c.stunned ?? 0) > 0.4) { stuckSince = 0; anchor = { t: Date.now(), x: c.x, z: c.z }; }
    else if (Math.hypot(c.x - anchor.x, c.z - anchor.z) > 0.4 || Date.now() - anchor.t > 2500) { anchor = { t: Date.now(), x: c.x, z: c.z }; stuckSince = 0; }
    else {
      if (stuckSince === 0) stuckSince = Date.now();
      if (Date.now() - stuckSince > 2000) { detourSign = -detourSign; detourUntil = Date.now() + 3500; stuckSince = 0; anchor = { t: Date.now(), x: c.x, z: c.z }; console.log("  DETOUR", detourSign); }
    }
    const desired = Math.atan2(-(goal.x - c.x), -(goal.z - c.z));
    const err = wrapPi(desired - c.yaw);
    const wantPx = clamp(err / yawSens, -500, 500);
    await moveMouse(mx + wantPx, my, 4);
    await sleep(160);
  }
  await page.keyboard.up("KeyW");
  await page.keyboard.up("ShiftLeft");
  await browser.close();
})();
