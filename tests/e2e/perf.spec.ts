import { test, expect } from "@playwright/test";

/**
 * Rendering-instrumentation gate. Proves the perf probe reads a real
 * renderer: non-zero draw calls and resident texture memory mean the scene
 * is actually being submitted to the GPU, and the backend label confirms
 * which path was selected. Runs on the forced WebGL 2 path so the fallback
 * is covered deterministically in CI (no GPU adapter required).
 */
test("debug overlay reports backend, frame pacing and GPU memory", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("/?forceWebGL=1");
  await page.getByPlaceholder(/callsign|e\.g\./i).fill("Perf");
  await page.getByRole("button", { name: /Create room/ }).click();
  await expect(page.getByText("Lobby — Coastal Depot")).toBeVisible({ timeout: 15000 });

  // The overlay renders inside the HUD, which only mounts once the runtime
  // has pushed its first state. Wait for that before toggling, and allow
  // generous timeouts: this spec runs in parallel with the others against a
  // dev server that is also compiling procedural textures for them.
  await expect(page.locator(".phase-label")).toBeVisible({ timeout: 30000 });
  await page.keyboard.press("F3");
  const overlay = page.locator(".debug-overlay");
  await expect(overlay).toBeVisible({ timeout: 30000 });

  // The forced-WebGL path must be reported honestly.
  await expect(overlay).toContainText("Backend: webgl2");

  const num = (text: string, re: RegExp): number => {
    const m = text.match(re);
    return m ? Number(m[1]) : NaN;
  };

  // Draw calls only become non-zero once the scene is submitted, so poll.
  let drawCalls = 0;
  await expect
    .poll(async () => {
      drawCalls = num((await overlay.textContent()) ?? "", /Draw calls: (\d+)/);
      return drawCalls;
    }, { timeout: 20000 })
    .toBeGreaterThan(0);

  const text = (await overlay.textContent()) ?? "";
  expect(num(text, /tris: ([\d.]+)/)).toBeGreaterThan(0);
  expect(num(text, /tex: \d+ \(([\d.]+) MB\)/)).toBeGreaterThan(0);
  expect(num(text, /GPU mem: ([\d.]+) MB/)).toBeGreaterThan(0);
  // An adaptive downgrade calls frameWindow.reset(), which empties the
  // pacing sample buffer. On a slow (headless, software-rendered) host the
  // next samples take seconds to arrive, so poll instead of reading once.
  await expect
    .poll(async () => num((await overlay.textContent()) ?? "", /pacing p50 ([\d.]+)/), {
      timeout: 30000,
      message: "pacing p50 never became non-zero",
    })
    .toBeGreaterThan(0);
  // CPU submit time is a separate, smaller metric — assert it is present
  // and sane rather than equal to pacing.
  expect(num(text, /CPU submit: ([\d.]+) ms/)).toBeGreaterThanOrEqual(0);

  // Adaptive quality must not fight the test: lockQuality is not set here,
  // but a downgrade is allowed, so only assert the overlay stays mounted.
  await page.waitForTimeout(1500);
  await expect(overlay).toBeVisible();
  expect(errors).toEqual([]);
});

test("low quality uses materially less texture memory than high", async ({ page }) => {
  const readTextureMb = async (url: string): Promise<number> => {
    await page.goto(url);
    // showDebug persists to localStorage, so a previous F3 in this test would
    // make the next press toggle it back OFF. Seed it on instead of pressing.
    await page.evaluate(() => {
      const key = "hideout-settings-v1";
      let current: Record<string, unknown> = {};
      try { current = JSON.parse(localStorage.getItem(key) ?? "{}"); } catch { current = {}; }
      localStorage.setItem(key, JSON.stringify({ ...current, showDebug: true }));
    });
    await page.reload();
    await page.getByPlaceholder(/callsign|e\.g\./i).fill("Tex");
    await page.getByRole("button", { name: /Create room/ }).click();
    await expect(page.locator(".phase-label")).toBeVisible({ timeout: 30000 });
    const overlay = page.locator(".debug-overlay");
    await expect(overlay).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(3000); // let textures upload
    const text = (await overlay.textContent()) ?? "";
    const m = text.match(/tex: \d+ \(([\d.]+) MB\)/);
    expect(m, `no texture counter in overlay: ${text}`).toBeTruthy();
    return Number(m?.[1]);
  };

  const low = await readTextureMb("/?forceWebGL=1&quality=low&lockQuality=1");
  const high = await readTextureMb("/?forceWebGL=1&quality=high&lockQuality=1");

  // Surfaces drop from 512 px to 256 px and the floor from 1024 px to 512 px,
  // so texture memory should fall by well over half.
  expect(low).toBeGreaterThan(0);
  expect(low).toBeLessThan(high * 0.7);
});

test("backend is reported as webgpu or webgl2 on the default path", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder(/callsign|e\.g\./i).fill("Perf2");
  await page.getByRole("button", { name: /Create room/ }).click();
  await expect(page.getByText("Lobby — Coastal Depot")).toBeVisible({ timeout: 15000 });

  await expect(page.locator(".phase-label")).toBeVisible({ timeout: 30000 });
  await page.keyboard.press("F3");
  const overlay = page.locator(".debug-overlay");
  await expect(overlay).toBeVisible({ timeout: 30000 });
  await expect(overlay).toContainText(/Backend: (webgpu|webgl2)/);
});