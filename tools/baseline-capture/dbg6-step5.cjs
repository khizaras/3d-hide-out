const path0 = require("path");
const { chromium } = require(
  require.resolve("@playwright/test", { paths: [path0.join(__dirname, "..", "..")] }),
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ headless: true, channel: "chrome", args: ["--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.goto("http://localhost:5173/?assets=glb&fastRound=1");
  await page.getByRole("radio", { name: /Ironside Warehouse/i }).waitFor({ timeout: 20000 });
  await page.getByRole("radio", { name: /Ironside Warehouse/i }).click();
  await page.getByPlaceholder(/callsign|e\.g\./i).fill("DbgStep5f");
  await page.getByRole("button", { name: /Create room/ }).click();
  await page.getByText("Lobby — Ironside Warehouse").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: /More bots/ }).click();
  const start = page.getByRole("button", { name: /Start round/ });
  await start.waitFor({ timeout: 10000 });
  while (!(await start.isEnabled().catch(() => false))) await sleep(200);
  await start.click();
  await sleep(6000);
  const cams = await page.evaluate(() => {
    const e = window.__hideoutRuntime?.e2e;
    const found = [];
    e.scene.traverse((o) => { if (o.isCamera) found.push({ type: o.type, name: o.name, order: o.rotation.order, x: o.rotation.x, y: o.rotation.y, z: o.rotation.z, pos: [o.position.x, o.position.y, o.position.z].map(v => +v.toFixed(2)) }); });
    return { count: found.length, cams: found, playerPos: e.position, sceneChildren: e.scene.children.map(c => c.type + (c.name ? ":" + c.name : "")) };
  });
  console.log(JSON.stringify(cams, null, 1));
  await browser.close();
})();
