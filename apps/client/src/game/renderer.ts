import {
  WebGPURenderer, ACESFilmicToneMapping, SRGBColorSpace,
  PCFShadowMap, VSMShadowMap, type ShadowMapType,
} from "three/webgpu";

export type QualityPreset = "low" | "medium" | "high" | "ultra";

export interface RendererInfo {
  backend: "webgpu" | "webgl2" | "unknown";
  webgpuAvailable: boolean;
  quality: QualityPreset;
  maxTextureSize: number;
  pixelRatio: number;
}

export interface RendererHandle {
  renderer: WebGPURenderer;
  info: RendererInfo;
  /** Whether the current preset renders through the TSL RenderPipeline. */
  usePost: boolean;
  applyQuality(preset: QualityPreset): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const QUALITY: Record<QualityPreset, {
  pixelRatioCap: number; shadowMap: number; renderScale: number;
  shadowType: ShadowMapType; shadowRadius: number; shadowBlurSamples: number;
  /**
   * Procedural texture resolution in px (surfaces; the floor is 2× this).
   * Texture memory dominates GPU residency on this map — measured at ~158 MB
   * at 512 px — so it scales with quality rather than only pixel ratio.
   */
  textureSize: number;
  /** high/ultra render through the TSL RenderPipeline (bloom + grade); low/medium render directly. */
  post: boolean;
}> = {
  // PCFSoftShadowMap was removed in three@0.188; low/medium stay on PCF.
  low: { pixelRatioCap: 1, shadowMap: 0, renderScale: 0.75, shadowType: PCFShadowMap, shadowRadius: 1, shadowBlurSamples: 0, textureSize: 256, post: false },
  medium: { pixelRatioCap: 1.5, shadowMap: 1024, renderScale: 0.9, shadowType: PCFShadowMap, shadowRadius: 1, shadowBlurSamples: 0, textureSize: 384, post: false },
  high: { pixelRatioCap: 2, shadowMap: 2048, renderScale: 1, shadowType: VSMShadowMap, shadowRadius: 4, shadowBlurSamples: 16, textureSize: 512, post: true },
  ultra: { pixelRatioCap: 2.5, shadowMap: 4096, renderScale: 1, shadowType: VSMShadowMap, shadowRadius: 4, shadowBlurSamples: 16, textureSize: 512, post: true },
};

/** Procedural texture resolution for a preset (surfaces; floor is 2×). */
export function textureSizeForPreset(preset: QualityPreset): number {
  return QUALITY[preset].textureSize;
}

/** Whether a preset should render through the post pipeline (bloom + grade). */
export function postEnabledForPreset(preset: QualityPreset): boolean {
  return QUALITY[preset].post;
}

/* ------------------------------------------------------------------ */
/* Module-level plumbing so createLighting() (which only receives a    */
/* Scene, per runtime.ts) can react to quality changes without a       */
/* runtime.ts edit. The renderer is created before lighting in         */
/* GameRuntime.init(), so the active renderer / current shadow size    */
/* are already set when createLighting runs.                          */
/* ------------------------------------------------------------------ */

export interface ShadowConfig {
  type: ShadowMapType;
  mapSize: number;
  radius: number;
  blurSamples: number;
}

type ShadowConfigListener = (config: ShadowConfig) => void;
const shadowConfigListeners = new Set<ShadowConfigListener>();
type QualityListener = (preset: QualityPreset) => void;
const qualityListeners = new Set<QualityListener>();
let activeRenderer: WebGPURenderer | null = null;
let currentQuality: QualityPreset = "high";
let currentShadowConfig: ShadowConfig = {
  type: VSMShadowMap, mapSize: 2048, radius: 4, blurSamples: 16,
};

export function onShadowConfigChange(listener: ShadowConfigListener): () => void {
  shadowConfigListeners.add(listener);
  return () => { shadowConfigListeners.delete(listener); };
}

export function getShadowConfig(): ShadowConfig {
  return currentShadowConfig;
}

/** @deprecated Use getShadowConfig(). Kept for any external caller. */
export function getShadowMapSize(): number {
  return currentShadowConfig.mapSize;
}

export function onQualityChange(listener: QualityListener): () => void {
  qualityListeners.add(listener);
  return () => { qualityListeners.delete(listener); };
}

export function getQualityPreset(): QualityPreset {
  return currentQuality;
}

export function getActiveRenderer(): WebGPURenderer | null {
  return activeRenderer;
}

function effectivePixelRatio(preset: QualityPreset): number {
  const q = QUALITY[preset];
  return Math.min(window.devicePixelRatio || 1, q.pixelRatioCap) * q.renderScale;
}

/**
 * Single renderer abstraction. WebGPU primary, automatic WebGL 2 fallback
 * via forceWebGL when `?forceWebGL=1` or WebGPU is unavailable.
 */
export async function createRenderer(canvas: HTMLCanvasElement, quality: QualityPreset): Promise<RendererHandle> {
  const params = new URLSearchParams(window.location.search);
  const forceWebGL = params.get("forceWebGL") === "1";
  const webgpuAvailable = !forceWebGL && typeof navigator !== "undefined" && "gpu" in navigator;

  const renderer = new WebGPURenderer({ canvas, forceWebGL: !webgpuAvailable, antialias: true });
  await renderer.init();
  activeRenderer = renderer;

  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.outputColorSpace = SRGBColorSpace;

  const backend = detectBackend(renderer, webgpuAvailable);
  const info: RendererInfo = {
    backend,
    webgpuAvailable,
    quality,
    maxTextureSize: 0,
    pixelRatio: effectivePixelRatio(quality),
  };
  // WebGPURenderer keeps limits on the backend, not on .capabilities.
  info.maxTextureSize =
    (renderer as unknown as { backend?: { capabilities?: { maxTextureSize?: number } } }).backend?.capabilities?.maxTextureSize ?? 0;

  const handle: RendererHandle = {
    renderer,
    info,
    usePost: QUALITY[quality].post,
    applyQuality(preset) {
      info.quality = preset;
      currentQuality = preset;
      const q = QUALITY[preset];
      // Runtime reads this flag each frame; the PassNode inside the
      // RenderPipeline follows renderer.setSize() on resize automatically.
      handle.usePost = q.post;
      renderer.setPixelRatio(effectivePixelRatio(preset));
      info.pixelRatio = effectivePixelRatio(preset);
      renderer.shadowMap.type = q.shadowType;
      renderer.shadowMap.enabled = q.shadowMap > 0;
      currentShadowConfig = {
        type: q.shadowType, mapSize: q.shadowMap,
        radius: q.shadowRadius, blurSamples: q.shadowBlurSamples,
      };
      for (const listener of shadowConfigListeners) listener(currentShadowConfig);
      for (const listener of qualityListeners) listener(preset);
      handle.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
    },
    resize(width, height) {
      const q = QUALITY[info.quality];
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatioCap) * q.renderScale);
      info.pixelRatio = renderer.getPixelRatio();
      renderer.setSize(width, height, false);
    },
    dispose() {
      // The TSL RenderPipeline is owned by GameRuntime, which calls
      // pipeline.dispose() before this handle's dispose().
      if (activeRenderer === renderer) activeRenderer = null;
      renderer.dispose();
    },
  };
  handle.applyQuality(quality);
  return handle;
}

function detectBackend(renderer: WebGPURenderer, webgpuAvailable: boolean): RendererInfo["backend"] {
  const backend = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean; isWebGLBackend?: boolean } }).backend;
  if (backend?.isWebGPUBackend) return "webgpu";
  if (backend?.isWebGLBackend) return "webgl2";
  return webgpuAvailable ? "webgpu" : "webgl2";
}

export function parseQuality(value: string | undefined): QualityPreset {
  return value === "low" || value === "medium" || value === "high" || value === "ultra" ? value : "high";
}
