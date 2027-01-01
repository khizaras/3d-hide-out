import { test, expect } from "@playwright/test";

/**
 * Selectable-map gate: the warehouse must be pickable from the menu, be
 * requested on room create, and actually render. Proved by (a) the lobby
 * heading coming from the room's authoritative mapId and (b) the debug
 * overlay reporting a live scene with non-zero draw calls and geometry —
 * the warehouse has far more obstacles than the depot, so a scene that
 * silently fell back to the depot would still pass (b), which is why (a)
 * is the load-bearing assertion.
 */
test("warehouse is selectable and renders", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("/?forceWebGL=1");

  // Pick the indoor map from the menu.
  const card = page.getByRole("radio", { name: /Ironside Warehouse/i });
  await expect(card).toBeVisible({ timeout: 20000 });
  await card.click();
  await expect(card).toHaveAttribute("aria-checked", "true");

  await page.getByPlaceholder(/callsign|e\.g\./i).fill("Warehouse");
  await page.getByRole("button", { name: /Create room/ }).click();

  await expect(page.getByText("Lobby — Ironside Warehouse")).toBeVisible({ timeout: 20000 });

  await page.getByRole("button", { name: /More bots/ }).click();
  await page.getByRole("button", { name: /Start round/ }).click();

  await expect(page.getByTestId("game-canvas")).toBeVisible({ timeout: 20000 });
  await expect(page.locator(".phase-label")).toBeVisible({ timeout: 40000 });
  await page.keyboard.press("F3");
  const overlay = page.locator(".debug-overlay");
  await expect(overlay).toBeVisible({ timeout: 40000 });

  const num = (text: string, re: RegExp): number => {
    const m = text.match(re);
    return m ? Number(m[1]) : NaN;
  };
  await expect
    .poll(async () => num((await overlay.textContent()) ?? "", /Draw calls: (\d+)/), { timeout: 30000 })
    .toBeGreaterThan(0);

  const text = (await overlay.textContent()) ?? "";
  expect(num(text, /tris: ([\d.]+)/)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});