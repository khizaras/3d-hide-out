const path0 = require("path");
const { chromium } = require(
  require.resolve("@playwright/test", { paths: [path0.join(__dirname, "..", "..")] }),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wrapPi = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
(async () => {
  const browser = await chromium.launch({ headless: true, channel: "chrome", args: ["--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.goto("http://localhost:5173/?assets=glb&fastRound=1");
  const card = page.getByRole("radio", { name: /Ironside Warehouse/i });
  await card.waitFor({ timeout: 20000 });
  await card.click();
  await page.getByPlaceholder(/callsign|e\.g\./i).fill("DbgStep5d");
  await page.getByRole("button", { name: /Create room/ }).click();
  await page.getByText("Lobby — Ironside Warehouse").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: /More bots/ }).click();
  const start = page.getByRole("button", { name: /Start round/ });
  await start.waitFor({ timeout: 10000 });
  // wait until enabled like wallclip
  const t0 = Date.now();
  while (Date.now() - t0 < 10000 && !(await start.isEnabled().catch(() => false))) await sleep(200);
  console.log("start enabled:", await start.isEnabled().catch(() => "gone"));
  await start.click();
  const ok = await page.waitForFunction(() => {
    const e = window.__hideoutRuntime?.e2e;
    const MOVABLE = new Set(["PROP_HIDE", "HUNT_ACTIVE", "OVERTIME"]);
    return e && e.role === "prop" && e.alive && e.position && MOVABLE.has(e.phase ?? "");
  }, undefined, { timeout: 60000 }).then(() => true).catch(() => false);
  console.log("prop round:", ok);
  if (!ok) { await browser.close(); return; }
  // pointer-lock click exactly like the closeup script
  await page.getByTestId("game-canvas").click({ position: { x: 800, y: 450 } });
  await sleep(500);
  const locked = await page.evaluate(() => Boolean(document.pointerLockElement));
  console.log("pointer locked:", locked);
  const camInfo = () => page.evaluate(() => {
    const e = window.__hideoutRuntime?.e2e;
    let cam = null;
    e.scene.traverse((o) => { if (!cam && o.isCamera) cam = o; });
    return { yaw: cam?.rotation.y, pitch: cam?.rotation.x, pos: e.position, phase: e.phase, locked: Boolean(document.pointerLockElement) };
  });
  let c = await camInfo();
  console.log("start:", JSON.stringify(c));
  const y0 = c.yaw;
  await page.mouse.move(1000, 450, { steps: 10 });
  await sleep(200);
  c = await camInfo();
  console.log("after +200px mouse:", JSON.stringify(c), "dyaw=", wrapPi(c.yaw - y0));
  await page.keyboard.down("KeyW");
  await page.keyboard.down("ShiftLeft");
  for (let i = 0; i < 10; i++) {
    await sleep(700);
    c = await camInfo();
    console.log(i, JSON.stringify({ pos: c.pos, yaw: c.yaw?.toFixed(3), phase: c.phase, locked: c.locked }));
  }
  await page.keyboard.up("KeyW");
  await page.keyboard.up("ShiftLeft");
  await browser.close();
})();
