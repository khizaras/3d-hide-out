/**
 * Visual + performance baseline capture for the HIDEOUT prop-hunt game.
 *
 * Drives the real menu -> lobby -> round flow (same path as the E2E suite)
 * and captures one screenshot + the F3 debug-overlay telemetry per map per
 * renderer backend. Run with the Colyseus server (port 2567) and the Vite
 * client (port 5173) already running:
 *
 *   node capture.cjs [--out <dir>] [--headful]
 *
 * Backend selection: default pages load without ?forceWebGL so Chrome picks
 * WebGPU when available; the overlay text records which backend was chosen.
 */
const path = require("path");
const fs = require("fs");
const { chromium } = require(
  require.resolve("@playwright/test", { paths: [path.join(__dirname, "..", "..")] }),
);

const OUT = (() => {
  const i = process.argv.indexOf("--out");
  return i >= 0 ? path.resolve(process.argv[i + 1]) : path.join(__dirname, "..", "..", "docs", "baseline");
})();
const HEADFUL = process.argv.includes("--headful");
const BASE = "http://localhost:5173";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function captureMap(browser, { callsign, mapRadio, forceWebGL, outName, extraQuery, gallery, lookAround }) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const params = new URLSearchParams();
  if (forceWebGL) params.set("forceWebGL", "1");
  if (extraQuery) for (const [k, v] of Object.entries(extraQuery)) params.set(k, v);
  const qs = params.toString();
  const url = qs ? `${BASE}/?${qs}` : `${BASE}/`;
  await page.goto(url, { waitUntil: "domcontentloaded" });

  // Standalone test scenes (no menu -> lobby -> round flow).
  if (gallery) {
    await page.getByTestId("gallery-canvas").waitFor({ timeout: 30_000 });
    await sleep(5000); // let authored assets + IBL settle
    await page.screenshot({ path: path.join(OUT, `${outName}.png`) });
    await page.close();
    return { outName, errors, overlay: "(gallery)" };
  }

  await page.getByRole("heading", { name: "HIDEOUT" }).waitFor({ timeout: 30_000 });
  if (outName === "menu-webgpu") {
    await page.screenshot({ path: path.join(OUT, `${outName}.png`) });
    await page.close();
    return { outName, errors, overlay: "(menu)" };
  }
  if (mapRadio) {
    const card = page.getByRole("radio", { name: mapRadio });
    await card.waitFor({ timeout: 20_000 });
    await card.click();
  }
  await page.getByPlaceholder(/callsign|e\.g\./i).fill(callsign);
  await page.getByRole("button", { name: /Create room/ }).click();
  await page.getByText(/Lobby —/).first().waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: /More bots/ }).click();
  await page.getByRole("button", { name: /Start round/ }).click();

  await page.getByTestId("game-canvas").waitFor({ timeout: 30_000 });
  // Let the phase leave LOBBY, then let the scene settle (texture gen, shadow
  // maps, bots spreading out) before the capture.
  await page
    .locator(".phase-label")
    .filter({ hasNotText: "LOBBY" })
    .waitFor({ timeout: 60_000 });
  await sleep(8000);

  // Optional: click to grab the pointer, then sweep the view so captures can
  // show props that spawn out of the deterministic first-person frame.
  if (lookAround) {
    await page.getByTestId("game-canvas").click({ position: { x: 800, y: 450 } });
    await sleep(600);
    await page.mouse.move(800, 450);
    await page.mouse.move(1500, 430, { steps: 30 });
    await sleep(1200);
  }

  // F3 opens the debug overlay with backend/frame/GPU-memory telemetry.
  await page.keyboard.press("F3");
  let overlay = "(overlay not visible)";
  try {
    await page.locator(".debug-overlay").waitFor({ timeout: 20_000 });
    overlay = (await page.locator(".debug-overlay").innerText()).replace(/\s+/g, " ");
  } catch { /* keep placeholder */ }

  const canvas = page.getByTestId("game-canvas");
  await canvas.screenshot({ path: path.join(OUT, `${outName}.png`) });
  await page.close();
  return { outName, errors, overlay };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    headless: !HEADFUL,
    channel: "chrome", // real Chrome -> real WebGPU on the installed GPU
    args: ["--enable-unsafe-swiftshader"],
  });

  const runs = [
    { callsign: "BaseDepot", mapRadio: null, forceWebGL: false, outName: "coastal-depot-webgpu" },
    { callsign: "BaseWare", mapRadio: /Ironside Warehouse/i, forceWebGL: false, outName: "ironside-warehouse-webgpu" },
    { callsign: "BaseFb", mapRadio: null, forceWebGL: true, outName: "coastal-depot-webgl2-fallback" },
    // Phase 2 Step 0: warehouse on the WebGL 2 fallback path (plan Step 0 requires both maps on both backends).
    { callsign: "BaseWareFb", mapRadio: /Ironside Warehouse/i, forceWebGL: true, outName: "ironside-warehouse-webgl2" },
    { callsign: "BaseMenu", mapRadio: null, forceWebGL: false, outName: "menu-webgpu" },
    // Phase 1 evidence: authored-asset pilot on both backends + material gallery.
    { callsign: "BaseGlb", mapRadio: null, forceWebGL: false, outName: "coastal-depot-glb-webgpu", extraQuery: { assets: "glb" } },
    { callsign: "BaseGlbFb", mapRadio: null, forceWebGL: true, outName: "coastal-depot-glb-webgl2", extraQuery: { assets: "glb" } },
    { callsign: "Gallery", mapRadio: null, forceWebGL: false, outName: "material-gallery-webgpu", gallery: true, extraQuery: { gallery: "1", assets: "glb" } },
    // Phase 2 Step 4 gate: gallery on the WebGL 2 fallback backend too (plan Step 4 requires both backends).
    { callsign: "GalleryFb", mapRadio: null, forceWebGL: true, outName: "material-gallery-webgl2", gallery: true, extraQuery: { gallery: "1", assets: "glb" } },
    { callsign: "BaseGlbLook", mapRadio: null, forceWebGL: false, outName: "coastal-depot-glb-look", extraQuery: { assets: "glb" }, lookAround: true },
    // Phase 2 Step 5 gate: warehouse with authored obstacle swaps (crate/barrel seeds) on both backends.
    { callsign: "WareGlb", mapRadio: /Ironside Warehouse/i, forceWebGL: false, outName: "ironside-warehouse-glb-webgpu", extraQuery: { assets: "glb" } },
    { callsign: "WareGlbFb", mapRadio: /Ironside Warehouse/i, forceWebGL: true, outName: "ironside-warehouse-glb-webgl2", extraQuery: { assets: "glb" } },
  ];

  const onlyIdx = process.argv.indexOf("--only");
  const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;
  const results = [];
  for (const r of runs.filter((x) => !only || x.outName === only)) {
    try {
      results.push(await captureMap(browser, r));
      console.log(`captured ${r.outName}`);
    } catch (e) {
      console.error(`FAILED ${r.outName}: ${e.message.split("\n")[0]}`);
      results.push({ outName: r.outName, errors: [String(e)], overlay: "(failed)" });
    }
  }
  await browser.close();

  // Merge with any previous run so --only captures don't lose earlier results.
  const reportPath = path.join(OUT, "capture-report.json");
  let prev = [];
  try { prev = JSON.parse(fs.readFileSync(reportPath, "utf8")).results ?? []; } catch { /* first run */ }
  const merged = [...prev.filter((p) => !results.some((r) => r.outName === p.outName)), ...results];
  fs.writeFileSync(
    reportPath,
    JSON.stringify({ capturedAt: new Date().toISOString(), url: BASE, results: merged }, null, 2),
  );
  console.log(`done -> ${OUT}`);
})();