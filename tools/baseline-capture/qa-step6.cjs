#!/usr/bin/env node
/*
 * Phase 2 Step 6 QA: instancing + instanced contact shadows.
 *
 * Verifies, on the live game (default procedural path, no ?assets=glb):
 *   1. Shadow presence — every claimed (instanced) obstacle contributes
 *      exactly one disc to the single "instanced:contact-shadow" batch, and
 *      every unclaimed obstacle group keeps exactly one individual disc.
 *   2. Frustum-culling caveat (measured, not hand-waved) — InstancedMesh
 *      culls all-or-nothing via one instance-aware bounding sphere. For a
 *      grid of virtual camera poses this compares, per claimed obstacle,
 *      the OLD per-obstacle AABB-sphere visibility against the NEW
 *      batch-level visibility, and counts poses where a batch is drawn
 *      entirely off-screen-portion (waste) or kept alive by a single far
 *      instance.
 *   3. InstancedMesh inventory (name -> instance count) for the record.
 *
 * Claim expectation is recomputed here as: (kind is shelf|pallet) && no base
 * && no ramp — identical to resolveObstaclePath because the shipped manifest
 * only covers crate/barrel kinds and no label overrides exist for shelves or
 * pallets.
 *
 * Usage: node qa-step6.cjs [--out <dir>]
 * Requires the Vite dev server (default http://localhost:5173) and Colyseus.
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
  : path.resolve(__dirname, "..", "..", "docs", "baseline", "phase2", "step6");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Collect all QA data for one map in a single page.evaluate. */
function collectInPage() {
  const e = window.__hideoutRuntime?.e2e;
  if (!e || !e.mapGroup || !e.layout || !e.camera) return null;
  const layout = e.layout;

  // 1. Expected claim set (mirror of resolveObstaclePath for the shipped manifest).
  const isClaimed = (o) =>
    (o.kind === "shelf" || o.kind === "pallet") && o.base === undefined && o.ramp !== true;
  const claimed = layout.obstacles.filter(isClaimed);
  const claimedLabels = new Set(claimed.map((o) => o.label));

  // 2. Scene-graph inventory.
  const batches = [];
  const obstacleGroups = []; // { label, kind, discCount }
  e.mapGroup.traverse((o) => {
    if (o.isInstancedMesh) {
      o.computeBoundingSphere();
      const c = o.boundingSphere.center.clone().applyMatrix4(o.matrixWorld);
      batches.push({
        name: o.name || "(unnamed)",
        count: o.count,
        sphereRadius: o.boundingSphere.radius,
        sphereCenter: [c.x, c.y, c.z],
      });
    }
    if (o.userData && o.userData.aabb) {
      let discs = 0;
      const meshes = [];
      o.traverse((m) => {
        if (m.isMesh && m.geometry) {
          if (m.geometry.type === "PlaneGeometry") discs++;
          m.geometry.computeBoundingSphere();
          const c = m.geometry.boundingSphere.center.clone().applyMatrix4(m.matrixWorld);
          meshes.push({
            center: [c.x, c.y, c.z],
            radius: m.geometry.boundingSphere.radius,
          });
        }
      });
      obstacleGroups.push({
        label: o.userData.aabb.label ?? "(unlabeled)",
        kind: o.userData.aabb.kind,
        base: o.userData.aabb.base,
        discCount: discs,
        meshes,
      });
    }
  });

  const shadowBatch = batches.find((b) => b.name === "instanced:contact-shadow");

  // 3. Frustum-culling measurement over virtual poses.
  // Camera convention: yaw 0 looks down -Z; forward = (-sin(yaw), 0, -cos(yaw)).
  const P = e.camera.projectionMatrix.elements; // column-major

  function viewElements(px, py, pz, yaw) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const v = new Float64Array(16);
    // Row-major rows placed column-major:
    // row0 = ( cy, 0, -sy, -(cy*px - sy*pz) )
    // row1 = (  0, 1,  0 , -py )
    // row2 = ( sy, 0,  cy, -(sy*px + cy*pz) )
    v[0] = cy; v[4] = 0; v[8] = -sy; v[12] = -(cy * px - sy * pz);
    v[1] = 0; v[5] = 1; v[9] = 0; v[13] = -py;
    v[2] = sy; v[6] = 0; v[10] = cy; v[14] = -(sy * px + cy * pz);
    v[3] = 0; v[7] = 0; v[11] = 0; v[15] = 1;
    return v;
  }

  function mulAP(a, b) { // a·b, both column-major Float64Array(16)
    const out = new Float64Array(16);
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 4; row++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + row] * b[col * 4 + k];
        out[col * 4 + row] = s;
      }
    }
    return out;
  }

  function planesFromPV(m) {
    // Same extraction as three's Frustum.setFromProjectionMatrix (unnormalised).
    return [
      [m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]], // left
      [m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]], // right
      [m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]], // bottom
      [m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]], // top
      [m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]], // near
      [m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]], // far
    ];
  }

  const sphereVisible = (planes, cx, cy, cz, r) =>
    planes.every((p) => p[0] * cx + p[1] * cy + p[2] * cz + p[3] >= -r);

  const poses = [];
  const eyeY = 1.7;
  const hx = layout.bounds.halfX;
  const hz = layout.bounds.halfZ;
  const yawToCenter = (x, z) => Math.atan2(-(0 - x), -(0 - z));
  const poseDefs = [];
  for (let k = 0; k < 8; k++) poseDefs.push({ x: 0, z: 0, yaw: (k * Math.PI) / 4 });
  for (const [x, z] of [[hx - 4, hz - 4], [-(hx - 4), hz - 4], [hx - 4, -(hz - 4)], [-(hx - 4), -(hz - 4)]]) {
    poseDefs.push({ x, z, yaw: yawToCenter(x, z) });
  }
  for (const def of poseDefs) {
    const v = viewElements(def.x, eyeY, def.z, def.yaw);
    const planes = planesFromPV(mulAP(Float64Array.from(P), v));
    // OLD: per-obstacle AABB spheres for each claimed obstacle.
    const oldVis = claimed.map((o) => {
      const r = Math.sqrt(o.hx * o.hx + (o.height / 2) * (o.height / 2) + o.hz * o.hz);
      return sphereVisible(planes, o.x, o.height / 2, o.z, r);
    });
    // NEW: batch-level visibility per part class.
    const newVis = {};
    for (const b of batches) {
      newVis[b.name] = sphereVisible(planes, b.sphereCenter[0], b.sphereCenter[1], b.sphereCenter[2], b.sphereRadius);
    }
    // NEW: one batch spans a whole class, so visibility is per class.
    const batchVisFor = (cls) =>
      claimed.some((o) => o.kind === cls) &&
      Object.entries(newVis).some(([n, v]) => v && n.startsWith(`instanced:${cls}`));
    const newVisPerObstacle = claimed.map((o) =>
      batchVisFor(o.kind === "shelf" ? "shelf" : "pallet"));
    // A part batch is "wasted" at a pose when the batch draws yet per-obstacle
    // culling would have drawn none of its class (all-or-nothing caveat).
    const wastedPartBatches = ["shelf", "pallet"].flatMap((cls) => {
      const batchVis = Object.entries(newVis).some(([n, v]) => v && n.startsWith(`instanced:${cls}`));
      const anyOldVisible = claimed.some((o, i) => o.kind === cls && oldVis[i]);
      return batchVis && !anyOldVisible ? [`instanced:${cls}`] : [];
    });
    // Pose-controlled obstacle draw-candidate comparison. Unclaimed obstacle
    // groups are byte-identical pre/post Step 6, so they cancel out of the
    // delta but are counted for absolute context. CLAIMED obstacles:
    //   PRE  = per-obstacle part meshes (shelf 7+1 disc, pallet 3 bearers +
    //          deck boards + 1 disc), each culled individually by its AABB.
    //   POST = Step 6 instanced batches (1 draw each when the class batch is
    //          frustum-visible), including the single shadow-disc batch.
    // Clerestory/pendant instancing is counted separately (static, below).
    const unclaimedVisMeshes = obstacleGroups
      .filter((g) => !claimedLabels.has(g.label))
      .reduce((acc, g) => acc + g.meshes
        .filter((m) => sphereVisible(planes, m.center[0], m.center[1], m.center[2], m.radius)).length, 0);
    const claimedOldDraws = claimed.reduce((acc, o, i) => {
      if (!oldVis[i]) return acc;
      const len = Math.max(o.hx * 2, o.hz * 2);
      const boards = o.kind === "pallet" ? Math.max(3, Math.floor(len / 0.16)) : 0;
      return acc + (o.kind === "pallet" ? 3 + boards + 1 : 8);
    }, 0);
    const step6BatchesVisible = Object.entries(newVis)
      .filter(([n, v]) => v && n.startsWith("instanced:")).length;
    poses.push({
      pose: { x: def.x, z: def.z, yawDeg: Math.round((def.yaw * 180) / Math.PI) },
      oldVisibleCount: oldVis.filter(Boolean).length,
      newVisibleCount: newVisPerObstacle.filter(Boolean).length,
      visibleBatches: Object.entries(newVis).filter(([, v]) => v).map(([n]) => n),
      wastedPartBatches,
      unclaimedVisMeshes,
      claimedOldDraws,
      postObstacleDraws: unclaimedVisMeshes + step6BatchesVisible,
      preObstacleDraws: unclaimedVisMeshes + claimedOldDraws,
    });
  }

  return {
    mapName: layout.name ?? "(unknown)",
    claimedCount: claimed.length,
    claimedLabels: [...claimedLabels],
    batches,
    obstacleGroups,
    shadowBatch: shadowBatch ?? null,
    poses,
  };
}

async function runMap(browser, report, { tag, mapRadio, callsign }) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on("pageerror", (e) => report.errors.push(`${tag}: ${e.message}`));
  try {
    await page.goto(`${BASE}/?fastRound=1`);
    if (mapRadio) {
      const card = page.getByRole("radio", { name: mapRadio });
      await card.waitFor({ timeout: 20000 });
      await card.click();
    }
    await page.getByPlaceholder(/callsign|e\.g\./i).fill(callsign);
    await page.getByRole("button", { name: /Create room/ }).click();
    await page.getByText(/Lobby —/).first().waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: /More bots/ }).click();
    await page.getByRole("button", { name: /Start round/ }).click();
    await page.getByTestId("game-canvas").waitFor({ timeout: 30000 });

    let data = null;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      data = await page.evaluate(collectInPage);
      if (data) break;
      await sleep(500);
    }
    if (!data) throw new Error("e2e map handle never became available");
    report.maps[tag] = data;
    console.log(`[${tag}] claimed=${data.claimedCount} batches=${data.batches.length} groups=${data.obstacleGroups.length} shadowBatch=${data.shadowBatch ? data.shadowBatch.count : "MISSING"}`);
  } finally {
    await page.close();
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const report = { at: new Date().toISOString(), url: BASE, maps: {}, errors: [] };
  const browser = await chromium.launch({
    headless: true,
    channel: "chrome",
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    await runMap(browser, report, { tag: "ironside-warehouse", mapRadio: /Ironside Warehouse/i, callsign: "Step6QAWh" });
    await runMap(browser, report, { tag: "coastal-depot", mapRadio: null, callsign: "Step6QADp" });
  } finally {
    await browser.close();
  }

  // Pose-controlled draw-candidate averages (obstacle geometry only).
  report.drawCandidates = {};
  for (const [tag, m] of Object.entries(report.maps)) {
    const n = m.poses.length;
    const avg = (k) => +(m.poses.reduce((a, p) => a + p[k], 0) / n).toFixed(2);
    report.drawCandidates[tag] = {
      poses: n,
      avgPreObstacleDraws: avg("preObstacleDraws"),
      avgPostObstacleDraws: avg("postObstacleDraws"),
      avgReduction: +(avg("preObstacleDraws") - avg("postObstacleDraws")).toFixed(2),
    };
    console.log(`[${tag}] avg obstacle draw candidates pre=${report.drawCandidates[tag].avgPreObstacleDraws} post=${report.drawCandidates[tag].avgPostObstacleDraws}`);
  }

  // Gate assertions.
  const fails = [];
  for (const [tag, m] of Object.entries(report.maps)) {
    // Claimed obstacles must NOT have individual groups anymore.
    const stray = m.obstacleGroups.filter((g) => m.claimedLabels.includes(g.label));
    if (stray.length > 0) fails.push(`${tag}: ${stray.length} claimed obstacle(s) still have groups`);
    // Unclaimed floor obstacles keep exactly one disc each (overhangs with a
    // `base` never had discs — buildOverhang adds none, unchanged by Step 6).
    const noDisc = m.obstacleGroups.filter(
      (g) => !m.claimedLabels.includes(g.label) && g.base === undefined && g.discCount !== 1,
    );
    if (noDisc.length > 0) fails.push(`${tag}: ${noDisc.length} unclaimed group(s) without exactly one disc: ${JSON.stringify(noDisc.slice(0, 5))}`);
    const overhangWithDisc = m.obstacleGroups.filter(
      (g) => g.base !== undefined && g.discCount > 0,
    );
    if (overhangWithDisc.length > 0) fails.push(`${tag}: overhang group(s) gained discs: ${JSON.stringify(overhangWithDisc)}`);
    // One instanced shadow disc per claimed obstacle.
    if (!m.shadowBatch) fails.push(`${tag}: no instanced:contact-shadow batch`);
    else if (m.claimedCount > 0 && m.shadowBatch.count !== m.claimedCount) {
      fails.push(`${tag}: shadow batch count ${m.shadowBatch.count} != claimed ${m.claimedCount}`);
    }
  }
  report.gate = { pass: fails.length === 0, failures: fails };

  const outFile = path.join(OUT, "qa-step6-report.json");
  fs.writeFileSync(outFile, JSON.stringify(report, null, 1));
  console.log(`\ngate: ${fails.length === 0 ? "PASS" : "FAIL"}`);
  for (const f of fails) console.log(`  - ${f}`);
  console.log(`written -> ${outFile}`);
  process.exitCode = fails.length === 0 ? 0 : 1;
})();