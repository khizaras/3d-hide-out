import { test, expect } from "@playwright/test";

/**
 * Load/unload soak: join a room, let the runtime initialise (renderer,
 * Rapier, textures, post pipeline), then leave and repeat. Guards against
 * GPU-resource / listener leaks across remounts (blueprint Phase 5 gate).
 */
test("repeated join/leave cycles stay error-free and heap-bounded", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  const heapMb = async (): Promise<number | null> => {
    const value = await page.evaluate(() =>
      (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
    );
    return value === null ? null : value / (1024 * 1024);
  };

  await page.goto("/?forceWebGL=1");
  await expect(page.getByRole("heading", { name: "HIDEOUT" })).toBeVisible();

  let baseline: number | null = null;
  for (let cycle = 0; cycle < 3; cycle++) {
    await page.getByPlaceholder(/callsign|e\.g\./i).fill(`Soak-${cycle}`);
    await page.getByRole("button", { name: /Create room/ }).click();
    await expect(page.getByText("Lobby — Coastal Depot")).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(`Soak-${cycle}`)).toBeVisible({ timeout: 25000 });
    // Let the 3D runtime initialise fully before tearing it down.
    await page.waitForTimeout(1500);
    if (cycle === 0) baseline = await heapMb();

    await page.getByRole("button", { name: "Leave lobby" }).click();
    await expect(page.getByRole("heading", { name: "HIDEOUT" })).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(500);
  }

  expect(errors).toEqual([]);
  const after = await heapMb();
  if (baseline !== null && after !== null) {
    // Two extra full mounts should not leak tens of MB of JS heap.
    expect(after - baseline).toBeLessThan(40);
  }
});
