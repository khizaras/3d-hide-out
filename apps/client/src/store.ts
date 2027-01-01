import type { RuntimeSettings } from "./game/runtime.js";
import { parseQuality, type QualityPreset } from "./game/renderer.js";
import { MAPS } from "@hideout/shared";

/** First registered map is the default playground. */
export const DEFAULT_MAP_ID: string = MAPS[0]?.id ?? "coastal-depot";

export const DEFAULT_SETTINGS: RuntimeSettings = {
  sensitivity: 1.0,
  invertY: false,
  fov: 75,
  quality: "high",
  audio: { master: 0.8, sfx: 0.9, music: 0.4, muted: false },
  showDebug: false,
  mapId: DEFAULT_MAP_ID,
};

const KEY = "hideout-settings-v1";

/**
 * `?quality=low|medium|high|ultra` overrides the saved preset. This is the
 * documented way to pin a preset for demos and tests, so it wins over
 * localStorage (otherwise a saved "ultra" would silently defeat a URL).
 */
function qualityFromUrl(): QualityPreset | null {
  if (typeof window === "undefined") return null;
  const value = new URLSearchParams(window.location.search).get("quality");
  return value ? parseQuality(value) : null;
}

/** `?map=<id>` pins a map for demos/E2E; unknown ids fall back to the default. */
function mapIdFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const value = new URLSearchParams(window.location.search).get("map");
  return value && MAPS.some((m) => m.id === value) ? value : null;
}

export function loadSettings(): RuntimeSettings {
  let settings: RuntimeSettings;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) settings = DEFAULT_SETTINGS;
    else {
      const parsed = JSON.parse(raw) as Partial<RuntimeSettings>;
      settings = {
        ...DEFAULT_SETTINGS,
        ...parsed,
        audio: { ...DEFAULT_SETTINGS.audio, ...(parsed.audio ?? {}) },
      };
    }
  } catch {
    settings = DEFAULT_SETTINGS;
  }
  const fromUrl = qualityFromUrl();
  if (fromUrl) settings = { ...settings, quality: fromUrl };
  const mapFromUrl = mapIdFromUrl();
  if (mapFromUrl) settings = { ...settings, mapId: mapFromUrl };
  if (!MAPS.some((m) => m.id === settings.mapId)) settings = { ...settings, mapId: DEFAULT_MAP_ID };
  return settings;
}

export function saveSettings(settings: RuntimeSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable (private mode) — settings stay in-memory.
  }
}

export function loadName(): string {
  try {
    return localStorage.getItem("hideout-name") ?? "";
  } catch {
    return "";
  }
}

export function saveName(name: string): void {
  try {
    localStorage.setItem("hideout-name", name);
  } catch {
    // ignore
  }
}

export function isQualityPreset(v: string): v is QualityPreset {
  return v === "low" || v === "medium" || v === "high" || v === "ultra";
}
