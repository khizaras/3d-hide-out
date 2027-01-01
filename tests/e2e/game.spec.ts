import { test, expect } from "@playwright/test";

/**
 * End-to-end: menu -> create room -> lobby -> start with bots -> hide phase
 * -> HUD shows role. Uses ?forceWebGL=1 so headless CI without WebGPU still
 * exercises the full flow through the WebGL 2 fallback.
 */
test("player can create a room, start a round with bots and see the HUD", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("/?forceWebGL=1");
  await expect(page.getByRole("heading", { name: "HIDEOUT" })).toBeVisible();

  await page.getByPlaceholder(/callsign|e\.g\./i).fill("Tester");
  await page.getByRole("button", { name: /Create room/ }).click();

  // Lobby appears with the player row.
  await expect(page.getByText("Lobby — Coastal Depot")).toBeVisible({ timeout: 15000 });
  // First load is heavy (three + Rapier + procedural textures); allow time
  // for the connect + schema sync + 250ms lobby poll.
  await expect(page.getByText("Tester")).toBeVisible({ timeout: 25000 });

  // Add one bot so the 2-player minimum is met, then start.
  await page.getByRole("button", { name: /More bots/ }).click();
  await page.getByRole("button", { name: /Start round/ }).click();

  // Canvas mounts and the HUD phase indicator advances past the lobby.
  await expect(page.getByTestId("game-canvas")).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".phase-label")).not.toHaveText("LOBBY", { timeout: 20000 });
  await expect(page.locator(".hud-role")).toBeVisible();

  expect(errors).toEqual([]);
});

/**
 * End-to-end: the hunter sidearm HUD.
 *
 * Role assignment is server-owned and random, so this retries short rounds
 * (?fastRound=1 collapses the countdown and hide phases) until the local
 * player draws the hunter. Once it does, it asserts the ammo readout renders
 * and that firing decreases it — the client never decides ammo, it only
 * displays what the server sends.
 */
test("hunter sees an ammo readout that the server decrements on fire", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("/?forceWebGL=1&fastRound=1");
  await page.getByPlaceholder(/callsign|e\.g\./i).fill("Gunner");
  await page.getByRole("button", { name: /Create room/ }).click();
  await expect(page.getByText("Gunner").first()).toBeVisible({ timeout: 25000 });
  await page.getByRole("button", { name: /More bots/ }).click();

  const inHunt = async () => {
    const t = await page.locator(".phase-label").innerText().catch(() => "");
    return t === "HUNT" || t === "OVERTIME";
  };
  const isHunter = async () => page.locator(".role-badge.hunter").isVisible().catch(() => false);

  let gotHunter = false;
  for (let attempt = 0; attempt < 8 && !gotHunter; attempt++) {
    const startRound = page.getByRole("button", { name: /Start round/ });
    if (await startRound.isVisible().catch(() => false)) await startRound.click();

    // Wait for the hunt phase (fastRound makes this a couple of seconds).
    const huntDeadline = Date.now() + 20_000;
    while (Date.now() < huntDeadline && !(await inHunt())) await page.waitForTimeout(250);
    if (!(await inHunt())) continue;

    gotHunter = await isHunter();
    if (gotHunter) break;

    // Drawn as a prop: wait for the round to end, then rematch and retry.
    const resultsDeadline = Date.now() + 45_000;
    let rematch = page.getByRole("button", { name: /Rematch/ });
    while (Date.now() < resultsDeadline && !(await rematch.isVisible().catch(() => false))) {
      await page.waitForTimeout(250);
      rematch = page.getByRole("button", { name: /Rematch/ });
    }
    if (await rematch.isVisible().catch(() => false)) {
      await rematch.click();
      await page.waitForTimeout(1500);
    }
  }

  test.skip(!gotHunter, "could not draw the hunter role within the retry budget");

  // The ammo readout must be present with a full magazine.
  await expect(page.locator(".hud-ammo")).toBeVisible({ timeout: 10000 });
  await expect(page.locator(".hud-ammo .ammo-current")).toHaveText("8");
  await expect(page.locator(".hud-ammo .ammo-max")).toHaveText("8");

  // Fire once and confirm the server decrements it.
  await page.getByTestId("game-canvas").click({ position: { x: 400, y: 300 } });
  await expect(page.locator(".hud-ammo .ammo-current")).toHaveText("7", { timeout: 10000 });

  expect(errors).toEqual([]);
});
