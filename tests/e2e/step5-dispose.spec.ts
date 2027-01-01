import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Phase 2 Step 5 — long-session dispose gate (CLAUDE.md rule 8).
 *
 * Four join/leave cycles under `?assets=glb` in the pattern
 * depot -> warehouse -> depot -> warehouse (the required depot->warehouse->depot
 * re-entry is cycles 1-3; cycle 4 proves templates/textures do not accumulate
 * on re-entry). The map scene builds at the LOBBY stage, so no round start is
 * needed: the authored swap seam fires during scene construction.
 *
 * Assertions per cycle:
 *  - the authored obstacle templates actually load (obstacleTemplates >= 1);
 *  - after "Leave lobby", every authored-asset registry counter returns to 0
 *    (propTemplates / obstacleTemplates / trackedTextures / tintMaterials);
 *  - loaded counters on re-entry do not accumulate beyond the first load;
 *  - zero pageerrors and bounded JS heap across the whole run.
 *
 * Evidence: <repo>/test-results/step5-dispose-report.json
 */

const REPORT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "test-results", "step5-dispose-report.json");
const URL_GLB = "/?assets=glb";

interface AuthoredStats {
  propTemplates: number;
  obstacleTemplates: number;
  trackedTextures: number;
  tintMaterials: number;
}

const ZERO: AuthoredStats = { propTemplates: 0, obstacleTemplates: 0, trackedTextures: 0, tintMaterials: 0 };

/**
 * Read the authored-asset registry sizes through the Vite-served source module.
 * The app may have loaded the module with an HMR `?t=` query, which would make
 * a bare-path dynamic import a SECOND module instance with empty caches — so
 * import the exact URL the app itself fetched (from the resource timeline).
 */
async function authoredStats(page: Page): Promise<AuthoredStats> {
  const stats = await page.evaluate(async () => {
    const urls = performance.getEntriesByType("resource").map((e) => e.name);
    const url = urls.find((n) => /\/src\/game\/assets\/gltf\.ts(\?|$)/.test(n));
    if (!url) throw new Error("gltf.ts not present in the resource timeline");
    const mod = (await import(url)) as { authoredAssetStats(): AuthoredStats };
    return mod.authoredAssetStats();
  });
  return stats ?? { ...ZERO };
}

async function heapMb(page: Page): Promise<number | null> {
  const value = await page.evaluate(() =>
    (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
  );
  return value === null ? null : value / (1024 * 1024);
}

async function joinMapForScene(
  page: Page,
  mapRadio: RegExp | null,
  lobbyText: string,
  callsign: string,
): Promise<void> {
  await page.goto(URL_GLB);
  if (mapRadio) {
    const card = page.getByRole("radio", { name: mapRadio });
    await expect(card).toBeVisible({ timeout: 20000 });
    await card.click();
  }
  await page.getByPlaceholder(/callsign|e\.g\./i).fill(callsign);
  await page.getByRole("button", { name: /Create room/ }).click();
  await expect(page.getByText(lobbyText)).toBeVisible({ timeout: 20000 });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __hideoutRuntime?: { e2e?: { mapGroup: unknown } } }).__hideoutRuntime?.e2e?.mapGroup),
    undefined,
    { timeout: 40000 },
  );
}

/** Wait until at least one authored obstacle template has loaded (swap seam fired). */
async function waitForObstacleTemplate(page: Page, timeoutMs = 30000): Promise<AuthoredStats> {
  const deadline = Date.now() + timeoutMs;
  let last: AuthoredStats = { ...ZERO };
  while (Date.now() < deadline) {
    last = await authoredStats(page);
    if (last.obstacleTemplates >= 1) return last;
    await page.waitForTimeout(500);
  }
  return last;
}

async function leaveLobby(page: Page, callsign: string): Promise<void> {
  await page.getByRole("button", { name: "Leave lobby" }).click();
  await expect(page.getByRole("heading", { name: "HIDEOUT" })).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(1000);
}

interface CycleRecord {
  cycle: number;
  map: string;
  loaded: AuthoredStats;
  afterLeave: AuthoredStats;
}

const MAPS = [
  { map: "Coastal Depot", radio: /Coastal Depot/i, lobby: "Lobby — Coastal Depot" },
  { map: "Ironside Warehouse", radio: /Ironside Warehouse/i, lobby: "Lobby — Ironside Warehouse" },
  { map: "Coastal Depot", radio: /Coastal Depot/i, lobby: "Lobby — Coastal Depot" },
  { map: "Ironside Warehouse", radio: /Ironside Warehouse/i, lobby: "Lobby — Ironside Warehouse" },
] as const;

test("Step 5 dispose gate: ?assets=glb join/leave cycles return registry to zero without accumulation", async ({ page }) => {
  test.setTimeout(420_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  const records: CycleRecord[] = [];
  const baselineHeap = await (async () => {
    await page.goto(URL_GLB);
    await expect(page.getByRole("heading", { name: "HIDEOUT" })).toBeVisible({ timeout: 20000 });
    await page.waitForFunction(
      () => performance.getEntriesByType("resource").some((n) => /\/src\/game\/assets\/gltf\.ts(\?|$)/.test(n.name)),
      undefined,
      { timeout: 20000 },
    );
    return heapMb(page);
  })();
  const baselineStats = await authoredStats(page);
  expect(baselineStats, "fresh page must start with an empty authored-asset registry").toEqual(ZERO);

  let firstLoaded: AuthoredStats | null = null;

  for (let i = 0; i < MAPS.length; i++) {
    const { map, radio, lobby } = MAPS[i]!;
    const callsign = `Step5Dispose-${i}`;
    await joinMapForScene(page, radio, lobby, callsign);

    const loaded = await waitForObstacleTemplate(page);
    expect(loaded.obstacleTemplates, `${map}: authored obstacle template must load under ?assets=glb`).toBeGreaterThanOrEqual(1);
    if (firstLoaded === null) {
      firstLoaded = loaded;
    } else {
      // Re-entry must not accumulate: every counter stays within the first
      // load plus a small margin for load-order timing.
      expect(
        loaded.obstacleTemplates,
        `${map} (re-entry): obstacle templates must not accumulate`,
      ).toBeLessThanOrEqual(firstLoaded.obstacleTemplates + 1);
      expect(
        loaded.trackedTextures,
        `${map} (re-entry): tracked textures must not accumulate`,
      ).toBeLessThanOrEqual(firstLoaded.trackedTextures + 4);
    }

    await leaveLobby(page, callsign);
    const afterLeave = await authoredStats(page);
    expect(
      afterLeave,
      `${map}: authored-asset registry must return to zero after leaving`,
    ).toEqual(ZERO);

    records.push({ cycle: i + 1, map, loaded, afterLeave });
    await page.waitForTimeout(500);
  }

  expect(errors, "zero pageerrors across 4 glb join/leave cycles").toEqual([]);
  const afterHeap = await heapMb(page);
  if (baselineHeap !== null && afterHeap !== null) {
    expect(afterHeap - baselineHeap, "JS heap bounded across 4 mount/unmount cycles").toBeLessThan(40);
  }

  try {
    mkdirSync(dirname(REPORT_PATH), { recursive: true });
    writeFileSync(
      REPORT_PATH,
      JSON.stringify(
        {
          at: new Date().toISOString(),
          url: URL_GLB,
          baselineHeapMb: baselineHeap,
          afterHeapMb: afterHeap,
          baselineStats,
          cycles: records,
          pageerrors: errors,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.warn("[step5-dispose] report write failed:", err);
  }
});