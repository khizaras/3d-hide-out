/**
 * Material & authored-asset gallery (`?gallery=1`).
 *
 * A standalone test scene for the photoreal migration: one sphere per
 * procedural SurfaceKey plus the authored prop pilot, lit by the bundled HDRI
 * through PMREM so IBL, tone mapping and shadows can be judged in isolation
 * from map gameplay. This is the repeatable capture scene the Phase 1 exit
 * requires; it shares the game's renderer bootstrap so the WebGPU/WebGL 2
 * fallback and the KTX2 support detection behave exactly as in-game.
 */
import { useEffect, useRef } from "react";
import {
  CanvasTexture, Color, DirectionalLight, EquirectangularReflectionMapping,
  HemisphereLight, Mesh, MeshStandardMaterial, PlaneGeometry,
  PerspectiveCamera, Scene, SphereGeometry, SRGBColorSpace, Vector3,
} from "three";
import { PMREMGenerator } from "three/webgpu";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { buildPropMeshById } from "../game/props.js";
import { physicalGlassMaterial, stdMaterial, type SurfaceKey } from "../game/materials.js";
import { createRenderer, type RendererHandle } from "../game/renderer.js";
import { disposeAuthoredAssets } from "../game/assets/gltf.js";

const SURFACES: SurfaceKey[] = ["concrete", "corrugated", "wood", "painted-metal", "fabric", "asphalt", "glass"];
const PROP_IDS = ["prop_crate_wood_a", "prop_barrel_rust", "prop_table_wood"];

function makeLabelTexture(text: string): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "rgba(12,14,16,0.72)";
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = "#e8e6e0";
  ctx.font = "600 28px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 128, 34);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export function GalleryScreen() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let teardown: (() => void) | null = null;
    const cleanups: Array<() => void> = [];

    void (async () => {
      const handle: RendererHandle = await createRenderer(canvas, "high");
      if (disposed) { handle.dispose(); return; }
      const renderer = handle.renderer;

      const scene = new Scene();
      scene.background = new Color(0x0b0d10);

      // HDRI through PMREM — same progressive-enhancement path as the game.
      let hdriTex: { dispose(): void } | null = null;
      void new HDRLoader().loadAsync("hdri/coastal-depot.hdr").then((tex) => {
        if (disposed) { tex.dispose(); return; }
        hdriTex = tex;
        tex.mapping = EquirectangularReflectionMapping;
        const pmrem = new PMREMGenerator(renderer);
        const target = pmrem.fromEquirectangular(tex);
        pmrem.dispose();
        scene.environment = target.texture;
        // Retuned against Phase 1 captures: 0.9 + sun 2.6 clipped the neutral
        // spheres; 0.7 keeps the overcast HDRI readable without blowing albedo.
        scene.environmentIntensity = 0.7;
        scene.background = tex;
        scene.backgroundIntensity = 0.55;
        scene.backgroundBlurriness = 0.35;
      }).catch(() => { /* studio fallback: keep the flat background */ });

      const hemi = new HemisphereLight(0xbfd4e6, 0x3a3630, 0.5);
      scene.add(hemi);
      const sun = new DirectionalLight(0xfff2df, 2.0);
      sun.position.set(6, 9, -4);
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.camera.left = -8;
      sun.shadow.camera.right = 8;
      sun.shadow.camera.top = 8;
      sun.shadow.camera.bottom = -8;
      scene.add(sun, sun.target);

      const floor = new Mesh(new PlaneGeometry(40, 40), stdMaterial(0x6f6c66, 0.92, 0, { surface: "asphalt" }));
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      scene.add(floor);
      cleanups.push(() => floor.geometry.dispose());

      const sphereGeo = new SphereGeometry(0.35, 40, 28);
      cleanups.push(() => sphereGeo.dispose());
      SURFACES.forEach((key, i) => {
        const x = (i - (SURFACES.length - 1) / 2) * 0.95;
        const mat = key === "glass"
          ? physicalGlassMaterial()
          : stdMaterial(0x9a968e, 0.5, 0.15, { surface: key });
        const sphere = new Mesh(sphereGeo, mat);
        sphere.position.set(x, 0.55, -1.5);
        sphere.castShadow = true;
        sphere.receiveShadow = true;
        scene.add(sphere);
        cleanups.push(() => mat.dispose());

        const labelTex = makeLabelTexture(key);
        const plane = new Mesh(
          new PlaneGeometry(0.9, 0.225),
          new MeshStandardMaterial({ map: labelTex, transparent: true, roughness: 1 }),
        );
        plane.position.set(x, 0.12, -1.05);
        plane.rotation.x = -Math.PI / 4;
        scene.add(plane);
        cleanups.push(() => {
          plane.geometry.dispose();
          (plane.material as MeshStandardMaterial).dispose();
          labelTex.dispose();
        });
      });

      PROP_IDS.forEach((id, i) => {
        const prop = buildPropMeshById(id);
        if (!prop) return;
        prop.position.set((i - 1) * 1.6, 0, 0.9);
        scene.add(prop);
      });

      // Fixed three-quarter camera with pointer-drag orbit.
      const target = new Vector3(0, 0.55, 0);
      const camera = new PerspectiveCamera(45, 16 / 9, 0.1, 100);
      let yaw = 0.35;
      let pitch = 0.32;
      const placeCamera = () => {
        const dist = 6.5;
        camera.position.set(
          target.x + Math.sin(yaw) * Math.cos(pitch) * dist,
          target.y + Math.sin(pitch) * dist,
          target.z + Math.cos(yaw) * Math.cos(pitch) * dist,
        );
        camera.lookAt(target);
      };
      placeCamera();

      let dragging = false;
      let lastX = 0;
      let lastY = 0;
      const onDown = (e: PointerEvent) => { dragging = true; lastX = e.clientX; lastY = e.clientY; };
      const onMove = (e: PointerEvent) => {
        if (!dragging) return;
        yaw -= (e.clientX - lastX) * 0.005;
        pitch = Math.min(1.2, Math.max(0.05, pitch + (e.clientY - lastY) * 0.004));
        lastX = e.clientX; lastY = e.clientY;
      };
      const onUp = () => { dragging = false; };
      canvas.addEventListener("pointerdown", onDown);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      cleanups.push(() => {
        canvas.removeEventListener("pointerdown", onDown);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      });

      const resize = () => {
        const w = canvas.clientWidth || window.innerWidth;
        const h = canvas.clientHeight || window.innerHeight;
        handle.resize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      resize();
      const ro = new ResizeObserver(resize);
      ro.observe(canvas);
      cleanups.push(() => ro.disconnect());

      renderer.setAnimationLoop(() => {
        placeCamera();
        renderer.render(scene, camera);
      });

      teardown = () => {
        disposed = true;
        renderer.setAnimationLoop(null);
        for (const fn of cleanups) fn();
        scene.traverse((obj) => {
          const mesh = obj as Mesh;
          if (!mesh.isMesh) return;
          mesh.geometry?.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) m?.dispose();
        });
        hdriTex?.dispose();
        disposeAuthoredAssets();
        handle.dispose();
      };
    })();

    return () => { teardown?.(); };
  }, []);

  return (
    <div className="gallery-root">
      <canvas ref={canvasRef} data-testid="gallery-canvas" className="gallery-canvas" />
      <div className="gallery-hud">
        Material &amp; authored-asset gallery — drag to orbit. Surfaces: procedural PBR. Props: manifest pilot
        (enable with <code>?assets=glb</code>).
      </div>
    </div>
  );
}