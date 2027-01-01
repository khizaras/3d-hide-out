import { describe, expect, it } from "vitest";
import { canFireWeapon, isReloading } from "./weapon.js";

describe("canFireWeapon", () => {
  it("allows a shot with rounds left and no reload pending", () => {
    expect(canFireWeapon({ ammo: 8, reloadRemainingSeconds: 0 })).toBe(true);
    expect(canFireWeapon({ ammo: 1, reloadRemainingSeconds: 0 })).toBe(true);
  });

  it("blocks a shot on an empty magazine", () => {
    expect(canFireWeapon({ ammo: 0, reloadRemainingSeconds: 0 })).toBe(false);
  });

  it("blocks a shot while reloading, even if the server refilled the magazine", () => {
    // The server tops the magazine up the instant a reload starts, so ammo can
    // read full while the weapon is still cycling. reloadRemaining is the truth.
    expect(canFireWeapon({ ammo: 8, reloadRemainingSeconds: 1.4 })).toBe(false);
  });

  it("treats an unknown ammo count as fireable so a snapshot race cannot swallow a shot", () => {
    // The server re-validates regardless, so being permissive here is safe and
    // avoids dropping a legitimate click during the first snapshots.
    expect(canFireWeapon({})).toBe(true);
    expect(canFireWeapon({ reloadRemainingSeconds: 0 })).toBe(true);
  });

  it("refuses when there is no self state at all", () => {
    expect(canFireWeapon(null)).toBe(false);
    expect(canFireWeapon(undefined)).toBe(false);
  });

  it("blocks a negative reload epsilon edge only when it is actually positive", () => {
    expect(canFireWeapon({ ammo: 5, reloadRemainingSeconds: -0.001 })).toBe(true);
    expect(canFireWeapon({ ammo: 5, reloadRemainingSeconds: 0.001 })).toBe(false);
  });
});

describe("isReloading", () => {
  it("is true only while the server reports remaining reload time", () => {
    expect(isReloading({ reloadRemainingSeconds: 2.2 })).toBe(true);
    expect(isReloading({ reloadRemainingSeconds: 0 })).toBe(false);
    expect(isReloading({})).toBe(false);
    expect(isReloading(null)).toBe(false);
  });
});