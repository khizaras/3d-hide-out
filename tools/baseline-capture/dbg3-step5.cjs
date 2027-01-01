const path0 = require("path");
const { chromium } = require(
  require.resolve("@playwright/test", { paths: [path0.join(__dirname, "..", "..")] }),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ headless: true, channel: "chrome", args: ["--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 200)));
  await page.goto("http://localhost:5173/?assets=glb&fastRound=1");
  const card = page.getByRole("radio", { name: /Ironside Warehouse/i });
  await card.waitFor({ timeout: 20000 });
  await card.click();
  await page.getByPlaceholder(/callsign|e\.g\./i).fill("DbgStep5c");
  await page.getByRole("button", { name: /Create room/ }).click();
  await page.getByText("Lobby — Ironside Warehouse").waitFor({ timeout: 20000 });
  // wallclip-style robust start
  const botText = await page.locator(".bot-fill b").textContent().catch(() => "0");
  console.log("bots:", botText);
  if (Number(botText) < 1) { await page.getByRole("button", { name: /More bots/ }).click(); await sleep(300); }
  await sleep(1500);
  const btns = await page.evaluate(() => Array.from(document.querySelectorAll("button")).map((b) => ({ t: b.textContent, disabled: b.disabled })));
  console.log("buttons:", JSON.stringify(btns));
  const start = page.getByRole("button", { name: /start/i }).first();
  await start.waitFor({ state: "visible", timeout: 10000 });
  console.log("start enabled:", await start.isEnabled());
  await start.click();
  // wait for movable phase + prop role
  const ok = await page.waitForFunction(() => {
    const e = window.__hideoutRuntime?.e2e;
    if (!e) return false;
    const MOVABLE = new Set(["PROP_HIDE", "HUNT_ACTIVE", "OVERTIME"]);
    return e.role === "prop" && e.alive && MOVABLE.has(e.phase ?? "");
  }, undefined, { timeout: 60000 }).then(() => true).catch(() => false);
  const st0 = await page.evaluate(() => { const e = window.__hideoutRuntime?.e2e; return e && { role: e.role, phase: e.phase, alive: e.alive, pos: e.position, stunned: e.stunnedRemainingSeconds }; });
  console.log("movable+prop:", ok, JSON.stringify(st0));
  if (!ok) { await browser.close(); return; }
  // NO pointer-lock click: wallclip-style plain keyboard.
  await page.keyboard.down("KeyW");
  for (let i = 0; i < 8; i++) {
    await sleep(700);
    const s = await page.evaluate(() => { const e = window.__hideoutRuntime?.e2e; return e && { pos: e.position, phase: e.phase }; });
    console.log(i, JSON.stringify(s));
  }
  await page.keyboard.up("KeyW");
  await browser.close();
})();
