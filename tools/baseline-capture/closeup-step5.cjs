#!/usr/bin/env node
/*
 * Phase 2 Step 5 close-range evidence capture (bespoke camera tweak).
 *
 * The runtime exposes no teleport/camPose query param, so this script drives
 * the prop into the warehouse dock-drum pair (wh-drum-dock-a 0x8a4a32 @
 * (-26,-10) / wh-drum-dock-b 0x4e7d5a @ (-24.4,-10.2) — adjacent same-kind
 * obstacles with the most distinct layout colors) and captures:
 *   1. step5-swapped-obstacles-closeup.png — close range on both swapped
 *      obstacles (also the tint-distinctness visual check);
 *   2. step5-clerestory-*.png — shell-wall clerestory windows preserved
 *      (walls are NOT swapped in Step 5; six openings per shell wall).
 * It also records the swapped materials' tint hex values numerically.
 *
 * Usage: node closeup-step5.cjs [--out <dir>]
 * Requires the Vite dev server (default http://localhost:5173).
 */
const path0 = require("path");
const { chromium } = require(
  require.resolve("@playwright/test", { paths: [path0.join(__dirname, "..", "..")] }),
);
const fs = require("fs");
const path = require("path");

const BASE = process.env.BASE_URL ?? "http://localhost:5173";
const outIdx = process.argv.indexOf("--out");
const OUT = outIdx >= 0
  ? path.resolve(process.argv[outIdx + 1])
  : path.resolve(__dirname, "..", "..", "docs", "baseline", "phase2", "step5");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wrapPi = (a) => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Adjacent same-kind obstacles with the MOST distinct layout colors
// (tint check): wh-drum-dock-a 0x8a4a32 @ (-26,-10), wh-drum-dock-b
// 0x4e7d5a @ (-24.4,-10.2).
const TARGET = { x: -25.2, z: -10.1 };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    channel: "chrome",
    args: ["--enable-unsafe-swiftshader"],
  });
  const report = { at: new Date().toISOString(), url: BASE, captures: [], tint: null, errors: [] };

  for (let attempt = 1; attempt <= 8; attempt++) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    page.on("pageerror", (e) => report.errors.push(String(e)));
    try {
      await page.goto(`${BASE}/?assets=glb&fastRound=1`);
      const card = page.getByRole("radio", { name: /Ironside Warehouse/i });
      await card.waitFor({ timeout: 20000 });
      await card.click();
      await page.getByPlaceholder(/callsign|e\.g\./i).fill(`Step5Closeup${attempt}`);
      await page.getByRole("button", { name: /Create room/ }).click();
      await page.getByText(/Lobby —/).first().waitFor({ timeout: 30000 });
      await page.getByRole("button", { name: /More bots/ }).click();
      await page.getByRole("button", { name: /Start round/ }).click();
      await page.getByTestId("game-canvas").waitFor({ timeout: 30000 });
      await page.locator(".phase-label").filter({ hasNotText: "LOBBY" }).waitFor({ timeout: 60000 });

      // Wallclip pattern: poll for a live prop in a MOVABLE phase with the
      // authored swap seam landed. A hunter draw simply burns the attempt.
      const MOVABLE = ["PROP_HIDE", "HUNT_ACTIVE", "OVERTIME"];
      const timeline = [];
      let state = null;
      {
        const deadline = Date.now() + 120000;
        while (Date.now() < deadline) {
          state = await page.evaluate((movable) => {
            const e = window.__hideoutRuntime?.e2e;
            if (!e) return null;
            let n = 0;
            let expected = 0;
            if (e.layout) expected = e.layout.obstacles.filter((o) => (o.kind === "crate" || o.kind === "barrel") && o.ramp !== true).length;
            if (e.mapGroup) e.mapGroup.traverse((o) => {
              if (Array.isArray(o.children) && o.children.some((c) => c.userData && c.userData.authored === true)) n++;
            });
            return { role: e.role, phase: e.phase, alive: e.alive, pos: e.position, swap: `${n}/${expected}` };
          }, MOVABLE);
          if (state && state.role === "prop" && state.alive && state.pos && MOVABLE.includes(state.phase) && state.swap.split("/")[0] === state.swap.split("/")[1]) break;
          if (state && state.role === "hunter") break; // server-fixed for the round
          timeline.push(state);
          await sleep(500);
        }
      }
      report.timeline = report.timeline ?? {};
      report.timeline[`attempt${attempt}`] = timeline.slice(-6);
      if (!state || state.role !== "prop" || !state.alive || !state.pos || !MOVABLE.includes(state.phase)) {
        throw new Error(`no live prop in a movable phase (last: ${JSON.stringify(state)})`);
      }
      if (state.swap.split("/")[0] !== state.swap.split("/")[1]) {
        throw new Error(`authored swaps incomplete (${state.swap})`);
      }
      await sleep(1200); // let shadows/IBL settle on the fresh authored meshes

      // Pointer lock for mouse look. The HUD can intercept clicks over the
      // canvas centre, so verify the lock and retry at an off-HUD point.
      const isLocked = () => page.evaluate(() => Boolean(document.pointerLockElement));
      let locked = false;
      let clickX = 800;
      let clickY = 450;
      for (const [x, y] of [[800, 450], [400, 650], [1200, 650]]) {
        await page.getByTestId("game-canvas").click({ position: { x, y } });
        await sleep(400);
        locked = await isLocked();
        clickX = x;
        clickY = y;
        if (locked) break;
      }
      if (!locked) throw new Error("pointer lock not acquired after 3 click attempts");

      // Camera handle (the runtime adds its PerspectiveCamera to the scene).
      const camInfo = () =>
        page.evaluate(() => {
          const e = window.__hideoutRuntime?.e2e;
          if (!e?.scene) return null;
          let cam = null;
          e.scene.traverse((o) => {
            if (!cam && o.isCamera) cam = o;
          });
          if (!cam) return null;
          const p = e.position;
          return { yaw: cam.rotation.y, pitch: cam.rotation.x, x: p?.x ?? cam.position.x, z: p?.z ?? cam.position.z };
        });

      let cam = await camInfo();
      if (!cam) throw new Error("camera not reachable via e2e scene handle");

      // Virtual mouse cursor position (pointer lock consumes deltas, so the
      // script must track where it last moved TO — re-anchoring to a fixed
      // point would cancel the rotation with the anchor jump).
      let mx = clickX;
      let my = clickY;
      const moveMouse = async (x, y, steps = 5) => {
        await page.mouse.move(x, y, { steps });
        mx = x;
        my = y;
      };

      // Calibrate yaw sensitivity (rad per px) with a known move.
      const y0 = (await camInfo()).yaw;
      await moveMouse(mx + 200, my, 10);
      await sleep(200);
      const y1 = (await camInfo()).yaw;
      const yawSens = wrapPi(y1 - y0) / 200;
      if (!Number.isFinite(yawSens) || Math.abs(y1 - y0) < 0.05) {
        throw new Error(`yaw calibration failed (dyaw=${y1 - y0}, sens=${yawSens}) — mouse look not applied`);
      }

      // Closed-loop steer into the dock drums while holding W+sprint. The bot
      // hunters can kill the prop mid-drive, and long containers can stall the
      // straight-line steer: detect both and bail/detour accordingly.
      await page.keyboard.down("KeyW");
      await page.keyboard.down("ShiftLeft");
      let dist = Infinity;
      let died = false;
      let detourSign = 1;
      let detourUntil = 0;
      let anchor = { t: Date.now(), x: cam.x, z: cam.z };
      let stuckSince = 0;
      let closeShot = false;
      let minDist = Infinity;
      const driveLog = [];
      const t0 = Date.now();
      while (Date.now() - t0 < 75000) {
        cam = await camInfo();
        if (!cam) break;
        const st = await page.evaluate(() => {
          const e = window.__hideoutRuntime?.e2e;
          return { alive: e?.alive ?? true, stunned: e?.stunnedRemainingSeconds ?? 0 };
        });
        if (!st.alive) { died = true; break; }
        const goal = Date.now() < detourUntil
          ? { x: TARGET.x + detourSign * 4, z: TARGET.z + detourSign * 4 }
          : TARGET;
        dist = Math.hypot(cam.x - TARGET.x, cam.z - TARGET.z);
        minDist = Math.min(minDist, dist);
        // Capture the moment the drive is close enough for the tint pair to
        // fill the frame; keep driving to 3.5 m if the prop survives.
        if (!closeShot && dist < 6) {
          closeShot = true;
          await sleep(400);
          await page.screenshot({ path: path.join(OUT, "step5-swapped-obstacles-closeup.png") });
          report.captures.push({ name: "step5-swapped-obstacles-closeup.png", distM: dist });
        }
        if (dist < 3.5) break;
        // Stall detection vs a moving anchor: < 0.4 m over > 2 s -> detour.
        // Stun (hunter whistle) freezes movement legitimately: skip counting.
        if (st.stunned > 0.4) {
          stuckSince = 0;
          anchor = { t: Date.now(), x: cam.x, z: cam.z };
        } else if (Math.hypot(cam.x - anchor.x, cam.z - anchor.z) > 0.4 || Date.now() - anchor.t > 2500) {
          anchor = { t: Date.now(), x: cam.x, z: cam.z };
          stuckSince = 0;
        } else {
          if (stuckSince === 0) stuckSince = Date.now();
          if (Date.now() - stuckSince > 2000) {
            // Stuck at the very start (spawn pinned in geometry): bail fast
            // and re-draw on the next attempt.
            if (Date.now() - t0 < 6000) throw new Error("spawn pinned: no displacement in first 6 s");
            detourSign = -detourSign;
            detourUntil = Date.now() + 3500;
            stuckSince = 0;
            anchor = { t: Date.now(), x: cam.x, z: cam.z };
          }
        }
        driveLog.push({ t: Date.now(), x: cam.x, z: cam.z });
        if (driveLog.length > 8) driveLog.shift();
        const desired = Math.atan2(-(goal.x - cam.x), -(goal.z - cam.z));
        const err = wrapPi(desired - cam.yaw);
        const wantPx = clamp(err / yawSens, -500, 500);
        // Free-drift: pointer lock means synthetic cursor coords may leave the
        // viewport; boundary recentering previously cancelled the correction.
        await moveMouse(mx + wantPx, my, 4);
        await sleep(160);
      }
      report.timeline = report.timeline ?? {};
      report.timeline[`drive${attempt}`] = {
        died,
        closeShot,
        minDistM: minDist === Infinity ? null : Number(minDist.toFixed(2)),
        driveLog,
        elapsedMs: Date.now() - t0,
      };
      if (!closeShot) {
        throw new Error(
          died
            ? "prop killed before closing within 6 m of the drums"
            : `never closed within 6 m (min ${minDist.toFixed(1)} m)`,
        );
      }

      // Tint check: material color hex on the swapped same-kind obstacles.
      report.tint = await page.evaluate(() => {
        const e = window.__hideoutRuntime?.e2e;
        const out = {};
        for (const label of ["wh-drum-dock-a", "wh-drum-dock-b", "wh-crate-dock-a", "wh-crate-dock-b"]) {
          let found = null;
          e.mapGroup.traverse((o) => {
            if (found || o.name !== label) return;
            const authored = (o.children ?? []).find((c) => c.userData && c.userData.authored === true);
            if (!authored) return;
            let hex = null;
            authored.traverse((m) => {
              if (hex === null && m.isMesh && m.material && m.material.color) {
                hex = `#${m.material.color.getHexString()}`;
              }
            });
            found = { name: o.name, tint: hex };
          });
          out[label] = found;
        }
        return out;
      });

      // Clerestory: calibrate pitch sign, tilt up, capture the shell walls
      // (windows preserved — wall kind has no manifest entry, so walls stay
      // procedural), then turn 180 degrees for the opposite shell wall.
      // Calibrate the pitch sign (which screen direction looks UP), then tilt
      // up until pitch >= 0.45 rad (~26 deg), bounded.
      const p0 = (await camInfo()).pitch;
      await moveMouse(mx, my - 100, 6);
      await sleep(200);
      const p1 = (await camInfo()).pitch;
      const upDy = p1 >= p0 ? -50 : 50; // screen delta that increases pitch
      for (let i = 0; i < 24; i++) {
        const c = await camInfo();
        if (!c || c.pitch >= 0.45) break;
        await moveMouse(mx, my + upDy, 4); // free-drift: no viewport clamp
        await sleep(150);
      }
      await sleep(700);
      await page.screenshot({ path: path.join(OUT, "step5-clerestory-a.png") });
      report.captures.push({ name: "step5-clerestory-a.png" });

      cam = await camInfo();
      if (cam) {
        const err = wrapPi(Math.PI); // exactly 180 degrees
        const wantPx = clamp(err / yawSens, -1800, 1800);
        await moveMouse(mx + wantPx, my, 8);
        await sleep(700);
      }
      await page.screenshot({ path: path.join(OUT, "step5-clerestory-b.png") });
      report.captures.push({ name: "step5-clerestory-b.png" });

      await page.keyboard.up("KeyW");
      await page.keyboard.up("ShiftLeft");
      await page.close();
      break; // success
    } catch (e) {
      report.errors.push(`attempt ${attempt}: ${String(e.message ?? e).split("\n")[0]}`);
      console.error(`attempt ${attempt} failed: ${e.message}`);
      try { await page.close(); } catch { /* already closed */ }
    }
  }

  await browser.close();
  const reportPath = path.join(OUT, "step5-closeup-report.json");
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`closeup report written to ${reportPath}`);
  process.exit(report.captures.length === 0 ? 1 : 0);
})();