import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, Euler, MathUtils, Matrix3, Matrix4,
  NormalBlending, PerspectiveCamera, Points, Scene, ShaderMaterial, Vector3, WebGLRenderer,
} from "three";

export type CloudData = {
  points: Float32Array;
  clusters: readonly string[];
};
export type CloudTheme = "light" | "dark";
export type CloudHit = { cluster: number; x: number; y: number };

export const cloudColors = [
  "#7ad7c6", "#85adff", "#baadfc", "#efa5ac", "#e9b977",
  "#9fcc8a", "#f08ebf", "#75c5e8", "#e3a487", "#a7d7e1",
];
export const lightCloudColors = [
  "#148471", "#3c61ba", "#7053b4", "#b13f61", "#a76b1d",
  "#537b38", "#a44281", "#167795", "#9a5238", "#287e83",
];

const narrowViewport = "(max-width: 680px)";
const recordSize = 4;
const desktopCopies = 10;
const narrowCopies = 4;
const cameraDistance = 4.3;
const embeddingScale = 1.24;
const umapFraming = 1.34;
const minimumFrameAspect = 1.44;
const initialYaw = .36;
const initialPitch = -.23;

const vertexShader = /* glsl */ `
  attribute vec3 aTint;
  attribute vec3 aLightTint;
  attribute float aCluster;
  attribute float aSeed;
  uniform mat3 uRotation;
  uniform float uDpr;
  uniform float uCluster;
  uniform float uNarrow;
  uniform float uLight;
  varying vec3 vTint;
  varying float vOpacity;
  void main() {
    vec3 source = uRotation * position;
    vec4 viewPosition = modelViewMatrix * vec4(source, 1.0);
    gl_Position = projectionMatrix * viewPosition;

    float depth = smoothstep(-1.2, 1.1, source.z);
    float perspective = 4.3 / -viewPosition.z;
    gl_PointSize = uDpr * mix(1.65, 3.3, aSeed) * perspective;
    float darkOpacity = mix(0.18, 0.64, depth);
    float lightOpacity = mix(0.30, 0.76, depth);
    float muted = uCluster < 0.0 || abs(aCluster - uCluster) < 0.5 ? 1.0 : mix(0.13, 0.09, uLight);
    vOpacity = min(1.0, mix(darkOpacity, lightOpacity, uLight) * muted * mix(1.0, 1.28, uNarrow));
    vTint = mix(aTint, aLightTint, uLight);
  }
`;

const fragmentShader = /* glsl */ `
  varying vec3 vTint;
  varying float vOpacity;
  void main() {
    float radius = length(gl_PointCoord - vec2(0.5)) * 2.0;
    float coverage = 1.0 - smoothstep(0.14, 1.0, radius);
    if (coverage < 0.005) discard;
    gl_FragColor = vec4(vTint, coverage * vOpacity);
    #include <colorspace_fragment>
  }
`;

function buildGeometry(data: CloudData) {
  const count = data.points.length / recordSize;
  const total = count * desktopCopies;
  const source = new Float32Array(total * 3);
  const tint = new Float32Array(total * 3);
  const lightTint = new Float32Array(total * 3);
  const cluster = new Float32Array(total);
  const seed = new Float32Array(total);
  const colors = data.clusters.map((_, index) => new Color(cloudColors[index % cloudColors.length]));
  const lightColors = data.clusters.map((_, index) => new Color(lightCloudColors[index % lightCloudColors.length]));
  let randomState = 202901;
  const random = () => {
    randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
    return randomState / 4294967296;
  };
  const jitter = () => (random() + random() + random() - 1.5) / 1.5;
  for (let index = 0; index < total; index++) {
    const row = (index % count) * recordSize;
    const output = index * 3;
    const replica = index >= count;
    const clusterIndex = data.points[row + 3];
    source[output] = data.points[row] * embeddingScale + (replica ? jitter() * .066 : 0);
    source[output + 1] = data.points[row + 1] * embeddingScale + (replica ? jitter() * .066 : 0);
    source[output + 2] = data.points[row + 2] * embeddingScale + (replica ? jitter() * .066 : 0);
    colors[clusterIndex].toArray(tint, output);
    lightColors[clusterIndex].toArray(lightTint, output);
    cluster[index] = clusterIndex;
    seed[index] = random();
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(source, 3));
  geometry.setAttribute("aTint", new BufferAttribute(tint, 3));
  geometry.setAttribute("aLightTint", new BufferAttribute(lightTint, 3));
  geometry.setAttribute("aCluster", new BufferAttribute(cluster, 1));
  geometry.setAttribute("aSeed", new BufferAttribute(seed, 1));
  return { geometry, source, cluster, count };
}

export function createHomeCloud(
  canvas: HTMLCanvasElement,
  data: CloudData,
  onHover: (hit: CloudHit | null) => void,
  onUnavailable: () => void,
) {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
  } catch {
    onUnavailable();
    return null;
  }
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(39, 1, .1, 20);
  camera.position.z = cameraDistance;
  camera.updateMatrixWorld();

  const { geometry, source, cluster, count } = buildGeometry(data);
  const uniforms = {
    uRotation: { value: new Matrix3() },
    uDpr: { value: 1 },
    uCluster: { value: -1 },
    uNarrow: { value: 0 },
    uLight: { value: 1 },
  };
  const material = new ShaderMaterial({
    uniforms, vertexShader, fragmentShader, transparent: true,
    blending: NormalBlending,
    depthWrite: false, depthTest: false, toneMapped: false,
  });
  const cloud = new Points(geometry, material);
  cloud.frustumCulled = false;
  cloud.renderOrder = 1;
  scene.add(cloud);

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const narrow = window.matchMedia(narrowViewport);
  const rotation4 = new Matrix4();
  const euler = new Euler(initialPitch, initialYaw, 0, "YXZ");
  const point = new Vector3();
  let width = 0;
  let height = 0;
  let fitZoom = 1;
  let zoom = 1;
  let yaw = initialYaw;
  let pitch = initialPitch;
  let parallaxYaw = 0;
  let parallaxPitch = 0;
  let previousFrame: number | null = null;
  let frame = 0;
  let lastPick = -Infinity;
  let pointer: { x: number; y: number } | null = null;
  let drag: { id: number; x: number; y: number } | null = null;
  let hovered: CloudHit | null = null;
  let inView = true;
  let paused = false;
  let disposed = false;
  let lost = false;

  function announce(hit: CloudHit | null) {
    if (hit === null && hovered === null) return;
    if (hit && hovered && hit.cluster === hovered.cluster
      && Math.abs(hit.x - hovered.x) < 1 && Math.abs(hit.y - hovered.y) < 1) return;
    hovered = hit;
    uniforms.uCluster.value = hit?.cluster ?? -1;
    onHover(hit);
  }

  function pick() {
    if (!pointer || drag) {
      announce(null);
      return;
    }
    let nearest = 12 ** 2;
    let hit: CloudHit | null = null;
    for (let index = 0; index < count; index++) {
      point.fromArray(source, index * 3).applyMatrix3(uniforms.uRotation.value);
      point.project(camera);
      const x = (point.x + 1) * width / 2;
      const y = (1 - point.y) * height / 2;
      const distance = (x - pointer.x) ** 2 + (y - pointer.y) ** 2;
      if (distance >= nearest) continue;
      nearest = distance;
      hit = { cluster: cluster[index], x, y };
    }
    announce(hit);
  }

  function canDraw() {
    return !disposed && !lost && inView && !document.hidden && width > 0 && height > 0;
  }

  function schedule() {
    if (canDraw() && !frame) frame = requestAnimationFrame(draw);
  }

  function draw(time: number) {
    frame = 0;
    if (!canDraw()) {
      previousFrame = null;
      return;
    }
    const elapsed = previousFrame === null ? 0 : Math.min(50, time - previousFrame);
    previousFrame = time;
    const frameZoom = fitZoom * zoom * umapFraming;
    if (camera.zoom !== frameZoom) {
      camera.zoom = frameZoom;
      camera.updateProjectionMatrix();
    }
    const followsPointer = !reduced.matches && !paused && !drag;
    const orbit = followsPointer && !hovered;
    if (orbit) yaw = (yaw + elapsed * .00013) % (2 * Math.PI);

    const targetYaw = drag ? parallaxYaw : followsPointer && pointer ? (pointer.x / width - .5) * .14 : 0;
    const targetPitch = drag ? parallaxPitch : followsPointer && pointer ? (pointer.y / height - .5) * .09 : 0;
    const ease = reduced.matches ? 1 : 1 - Math.exp(-elapsed / 95);
    parallaxYaw = MathUtils.lerp(parallaxYaw, targetYaw, ease);
    parallaxPitch = MathUtils.lerp(parallaxPitch, targetPitch, ease);
    euler.set(pitch + parallaxPitch, yaw + parallaxYaw, 0, "YXZ");
    uniforms.uRotation.value.setFromMatrix4(rotation4.makeRotationFromEuler(euler));

    const easingParallax = Math.abs(parallaxYaw - targetYaw) + Math.abs(parallaxPitch - targetPitch) > .0003;
    if (time - lastPick >= 40 || !orbit) {
      lastPick = time;
      pick();
    }
    renderer.render(scene, camera);

    if (orbit || easingParallax) schedule();
    else previousFrame = null;
  }

  function resize() {
    if (disposed || lost) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75, Math.sqrt(2_000_000 / (width * height)));
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    fitZoom = Math.min(1, camera.aspect / minimumFrameAspect);
    camera.updateProjectionMatrix();
    uniforms.uDpr.value = dpr;
    uniforms.uNarrow.value = Number(narrow.matches);
    geometry.setDrawRange(0, count * (narrow.matches ? narrowCopies : desktopCopies));
    schedule();
  }

  function rotate(dx: number, dy: number) {
    yaw = (yaw + dx * .009) % (2 * Math.PI);
    pitch = MathUtils.clamp(pitch + dy * .009, -1.37, 1.37);
    announce(null);
    schedule();
  }

  function zoomBy(factor: number) {
    zoom = MathUtils.clamp(zoom * factor, .58, 2.6);
    leavePointer();
  }

  function wheelZoom(event: WheelEvent) {
    if (event.deltaY === 0 || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? height : 1;
    const delta = MathUtils.clamp(event.deltaY * unit, -180, 180);
    zoomBy(Math.exp(-delta * .002));
  }

  function startDrag(event: PointerEvent) {
    if (event.button !== 0 || drag) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.dataset.dragging = "true";
    pointer = null;
    announce(null);
    schedule();
  }

  function movePointer(event: PointerEvent) {
    if (drag) {
      if (event.pointerId !== drag.id) return;
      rotate(event.clientX - drag.x, event.clientY - drag.y);
      drag.x = event.clientX;
      drag.y = event.clientY;
      return;
    }
    if (event.pointerType !== "mouse") return;
    const bounds = canvas.getBoundingClientRect();
    pointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    lastPick = -Infinity;
    schedule();
  }

  function leavePointer() {
    pointer = null;
    announce(null);
    schedule();
  }

  function endDrag(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    delete canvas.dataset.dragging;
    leavePointer();
  }

  function contextLost() {
    if (lost || disposed) return;
    lost = true;
    cancelAnimationFrame(frame);
    announce(null);
    onUnavailable();
  }

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  const intersectionObserver = new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    if (!inView) previousFrame = null;
    schedule();
  });
  intersectionObserver.observe(canvas);
  const resetFrameClock = () => {
    previousFrame = null;
    schedule();
  };

  reduced.addEventListener("change", resetFrameClock);
  narrow.addEventListener("change", resize);
  document.addEventListener("visibilitychange", resetFrameClock);
  canvas.addEventListener("pointerdown", startDrag);
  canvas.addEventListener("wheel", wheelZoom, { passive: false });
  canvas.addEventListener("pointermove", movePointer);
  canvas.addEventListener("pointerleave", leavePointer);
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("lostpointercapture", endDrag);
  canvas.addEventListener("webglcontextlost", contextLost);
  resize();

  return {
    setTheme(theme: CloudTheme) {
      const light = theme === "light";
      uniforms.uLight.value = Number(light);
      material.blending = light ? NormalBlending : AdditiveBlending;
      schedule();
    },
    setPaused(value: boolean) {
      paused = value;
      resetFrameClock();
    },
    rotate,
    zoomBy,
    reset() {
      yaw = initialYaw;
      pitch = initialPitch;
      zoom = 1;
      leavePointer();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      reduced.removeEventListener("change", resetFrameClock);
      narrow.removeEventListener("change", resize);
      document.removeEventListener("visibilitychange", resetFrameClock);
      canvas.removeEventListener("pointerdown", startDrag);
      canvas.removeEventListener("wheel", wheelZoom);
      canvas.removeEventListener("pointermove", movePointer);
      canvas.removeEventListener("pointerleave", leavePointer);
      canvas.removeEventListener("pointerup", endDrag);
      canvas.removeEventListener("pointercancel", endDrag);
      canvas.removeEventListener("lostpointercapture", endDrag);
      canvas.removeEventListener("webglcontextlost", contextLost);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
    },
  };
}
