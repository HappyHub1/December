/**
 * vrm-dance.js
 *
 * Plays an MMD dance motion (.vmd) on a VRM avatar (.vrm) with three.js +
 * @pixiv/three-vrm, as a transparent full-screen overlay:
 *   the avatar walks in from the side, turns to the viewer, dances the whole
 *   motion, then walks off the other side.
 *
 * This is an ES module and needs an import map that provides `three`,
 * `three/addons/` and `@pixiv/three-vrm` (see tests/vrm-dance-test.html).
 *
 * How the retargeting works:
 *   - MMD bones rest with identity rotation in a world-aligned frame, and so do
 *     three-vrm's "normalized" humanoid bones, so VMD rotations map nearly 1:1.
 *   - MMD models rest in an A-pose while VRM rests in a T-pose, so the arm
 *     chain gets a rest-offset rotation (ARM_A_POSE_DEG) folded in.
 *   - The motion drives the legs through leg IK (足ＩＫ / つま先ＩＫ), so the
 *     legs here are solved with an analytic two-bone IK instead of FK.
 *   - VMD is left-handed; the parser converts it to three.js right-handed
 *     (z flipped) and the avatar faces +Z.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { readAsset } from './assets.js';

const VMD_FPS = 30;

// ---------------------------------------------------------------------------
// VMD parsing
// ---------------------------------------------------------------------------

/**
 * Parses a VMD file into per-bone and per-morph keyframe tracks.
 * Positions/rotations are converted to the right-handed three.js frame.
 */
export function parseVMD(buffer) {
  const dv = new DataView(buffer);
  const sjis = new TextDecoder('shift_jis');
  const readStr = (offset, length) => {
    const bytes = new Uint8Array(buffer, offset, length);
    let end = bytes.indexOf(0);
    if (end < 0) end = length;
    return sjis.decode(bytes.subarray(0, end));
  };

  const magic = readStr(0, 30);
  if (!magic.startsWith('Vocaloid Motion Data')) {
    throw new Error('Not a VMD file');
  }
  const modelName = readStr(30, 20);
  let o = 50;

  const bones = new Map();
  const boneCount = dv.getUint32(o, true); o += 4;
  for (let i = 0; i < boneCount; i++) {
    const name = readStr(o, 15);
    const frame = dv.getUint32(o + 15, true);
    const px = dv.getFloat32(o + 19, true);
    const py = dv.getFloat32(o + 23, true);
    const pz = dv.getFloat32(o + 27, true);
    const qx = dv.getFloat32(o + 31, true);
    const qy = dv.getFloat32(o + 35, true);
    const qz = dv.getFloat32(o + 39, true);
    const qw = dv.getFloat32(o + 43, true);
    const ib = new Uint8Array(buffer, o + 47, 64);
    // Bezier control points per channel (X, Y, Z, rotation): x1, y1, x2, y2.
    const interp = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      interp[c * 4 + 0] = ib[c] / 127;
      interp[c * 4 + 1] = ib[c + 4] / 127;
      interp[c * 4 + 2] = ib[c + 8] / 127;
      interp[c * 4 + 3] = ib[c + 12] / 127;
    }
    if (!bones.has(name)) bones.set(name, []);
    bones.get(name).push({
      frame,
      // Left-handed -> right-handed: flip z, and x/y of the quaternion.
      pos: new THREE.Vector3(px, py, -pz),
      rot: new THREE.Quaternion(-qx, -qy, qz, qw).normalize(),
      interp,
    });
    o += 111;
  }

  const morphs = new Map();
  if (o + 4 <= buffer.byteLength) {
    const morphCount = dv.getUint32(o, true); o += 4;
    for (let i = 0; i < morphCount; i++) {
      const name = readStr(o, 15);
      const frame = dv.getUint32(o + 15, true);
      const weight = dv.getFloat32(o + 19, true);
      if (!morphs.has(name)) morphs.set(name, []);
      morphs.get(name).push({ frame, weight });
      o += 23;
    }
  }

  let lastFrame = 0;
  for (const keys of bones.values()) {
    keys.sort((a, b) => a.frame - b.frame);
    lastFrame = Math.max(lastFrame, keys[keys.length - 1].frame);
  }
  for (const keys of morphs.values()) {
    keys.sort((a, b) => a.frame - b.frame);
    lastFrame = Math.max(lastFrame, keys[keys.length - 1].frame);
  }

  return { modelName, bones, morphs, lastFrame };
}

function bezierEase(x1, y1, x2, y2, t) {
  if (x1 === y1 && x2 === y2) return t; // linear
  let lo = 0, hi = 1, s = t;
  for (let i = 0; i < 16; i++) {
    s = (lo + hi) / 2;
    const inv = 1 - s;
    const x = 3 * inv * inv * s * x1 + 3 * inv * s * s * x2 + s * s * s;
    if (x < t) lo = s; else hi = s;
  }
  const inv = 1 - s;
  return 3 * inv * inv * s * y1 + 3 * inv * s * s * y2 + s * s * s;
}

/** Index of the last key whose frame <= f (or -1). */
function findKey(keys, f) {
  let lo = 0, hi = keys.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].frame <= f) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return ans;
}

/** Samples a bone track at fractional frame f into outPos / outRot. */
function sampleBone(keys, f, outPos, outRot) {
  if (!keys || keys.length === 0) {
    outPos.set(0, 0, 0);
    outRot.identity();
    return false;
  }
  const i = findKey(keys, f);
  if (i < 0) {
    outPos.copy(keys[0].pos);
    outRot.copy(keys[0].rot);
    return true;
  }
  if (i >= keys.length - 1) {
    outPos.copy(keys[keys.length - 1].pos);
    outRot.copy(keys[keys.length - 1].rot);
    return true;
  }
  const a = keys[i], b = keys[i + 1];
  const t = (f - a.frame) / (b.frame - a.frame);
  const ip = b.interp; // interpolation lives on the destination key
  outPos.set(
    a.pos.x + (b.pos.x - a.pos.x) * bezierEase(ip[0], ip[1], ip[2], ip[3], t),
    a.pos.y + (b.pos.y - a.pos.y) * bezierEase(ip[4], ip[5], ip[6], ip[7], t),
    a.pos.z + (b.pos.z - a.pos.z) * bezierEase(ip[8], ip[9], ip[10], ip[11], t),
  );
  outRot.slerpQuaternions(a.rot, b.rot, bezierEase(ip[12], ip[13], ip[14], ip[15], t));
  return true;
}

function sampleMorph(keys, f) {
  if (!keys || keys.length === 0) return 0;
  const i = findKey(keys, f);
  if (i < 0) return keys[0].weight;
  if (i >= keys.length - 1) return keys[keys.length - 1].weight;
  const a = keys[i], b = keys[i + 1];
  const t = (f - a.frame) / (b.frame - a.frame);
  return a.weight + (b.weight - a.weight) * t;
}

// ---------------------------------------------------------------------------
// Bone / morph mapping
// ---------------------------------------------------------------------------

const FINGERS = [
  // [MMD finger name, VRM finger name, MMD segment suffixes -> VRM segments]
  ['親指', 'Thumb', [['０', 'Proximal'], ['１', 'Intermediate'], ['２', 'Distal']]],
  ['人指', 'Index', [['１', 'Proximal'], ['２', 'Intermediate'], ['３', 'Distal']]],
  ['中指', 'Middle', [['１', 'Proximal'], ['２', 'Intermediate'], ['３', 'Distal']]],
  ['薬指', 'Ring', [['１', 'Proximal'], ['２', 'Intermediate'], ['３', 'Distal']]],
  ['小指', 'Little', [['１', 'Proximal'], ['２', 'Intermediate'], ['３', 'Distal']]],
];

// Older thumbs only have 親指１/２ (no ０): shift them onto proximal/intermediate... is
// handled by the [０,１,２] mapping above; when ０ is missing proximal just stays at rest.

/** VMD morph name -> [[VRM expression name, weight multiplier], ...] */
const MORPH_MAP = {
  'あ': [['aa', 1]],
  'い': [['ih', 1]],
  'う': [['ou', 1]],
  'え': [['ee', 1]],
  'お': [['oh', 1]],
  'まばたき': [['blink', 1]],
  'ウィンク': [['blinkLeft', 1]],
  'ウィンク２': [['blinkLeft', 1]],
  'ウィンク右': [['blinkRight', 1]],
  'ｳｨﾝｸ２右': [['blinkRight', 1]],
  'はぅ': [['blink', 1]],
  '笑い': [['happy', 0.6]],
  'にこり': [['happy', 0.3]],
  '怒り': [['angry', 0.8]],
  '真面目': [['angry', 0.25]],
  '困る': [['sad', 0.8]],
  'なごみ': [['relaxed', 1]],
  'びっくり': [['surprised', 1], ['Surprised', 1]],
};

const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);

function quatAxis(axis, angle, out = new THREE.Quaternion()) {
  return out.setFromAxisAngle(axis, angle);
}

function easeInOut(t) {
  t = Math.min(1, Math.max(0, t));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Dancer
// ---------------------------------------------------------------------------

export class VrmDancer {
  /**
   * @param {object} opts
   * @param {string} opts.vrmUrl
   * @param {string} opts.vmdUrl
   * @param {string} [opts.replicaLoader] Static reader beside the replicated assets.
   * @param {AbortSignal} [opts.signal]
   * @param {HTMLElement} [opts.container=document.body]
   * @param {boolean} [opts.interactive=false]  orbit controls + pointer events
   * @param {(msg:string)=>void} [opts.onStatus]
   * @param {(state:string)=>void} [opts.onStateChange]
   */
  constructor(opts) {
    this.opts = Object.assign({
      container: document.body,
      interactive: false,
      onStatus: () => {},
      onStateChange: () => {},
    }, opts);

    // Tunables (safe to change while running).
    this.armAPoseDeg = 37;     // MMD model's arm angle below horizontal at rest
    this.travel = 0.5;         // 0 = dance in place, 1 = full stage movement
    this.speed = 1;            // playback speed multiplier
    this.mmdLegLength = 9.3;   // hip->ankle length of the motion's source model (MMD units)
    this.mmdCenterHeight = 8;  // rest height of センター in the source model
    this.walkSpeed = 1.15;     // m/s
    // つま先ＩＫ (toe IK) keys in traced motions are often huge and assume the
    // source model's foot shape; applying them tips the feet way down. Off by
    // default: the foot then just follows the 足ＩＫ rotation.
    this.useToeIK = false;
    this.audio = null;         // optional HTMLAudioElement to sync to
    this.audioOffset = 0;      // seconds: audio time at VMD frame 0

    this.state = 'idle';
    this.loaded = false;
    this._raf = null;
    this._clock = new THREE.Clock(false);
  }

  _status(msg) { this.opts.onStatus(msg); }

  _setState(state) {
    this.state = state;
    this.opts.onStateChange(state);
  }

  // ---- setup --------------------------------------------------------------

  _initRenderer() {
    const canvas = document.createElement('canvas');
    canvas.className = 'c-vrm-dance-canvas';
    Object.assign(canvas.style, {
      position: 'fixed', inset: '0', width: '100vw', height: '100vh',
      zIndex: '9999', pointerEvents: this.opts.interactive ? 'auto' : 'none',
    });
    this.opts.container.appendChild(canvas);
    this.canvas = canvas;

    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    this.scene = scene;

    const camera = new THREE.PerspectiveCamera(25, 1, 0.1, 100);
    camera.position.set(0, 1.2, 6.5);
    this.camera = camera;
    this.cameraTarget = new THREE.Vector3(0, 1.0, 0);
    camera.lookAt(this.cameraTarget);

    if (this.opts.interactive) {
      this.controls = new OrbitControls(camera, canvas);
      this.controls.target.copy(this.cameraTarget);
      this.controls.update();
    }

    const hemi = new THREE.HemisphereLight(0xffffff, 0x666677, 1.6);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, 3, 4);
    scene.add(sun);

    // Soft blob shadow that follows the hips.
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = shadowCanvas.height = 128;
    const ctx = shadowCanvas.getContext('2d');
    const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(0,0,0,0.45)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.9, 0.9),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(shadowCanvas), transparent: true, depthWrite: false,
      }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.002;
    scene.add(shadow);
    this.shadow = shadow;

    this._onResize = () => {
      const w = window.innerWidth, h = window.innerHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    window.addEventListener('resize', this._onResize);
    this._onResize();
  }

  async load() {
    if (this.loaded) return;
    this._status('Loading motion…');
    const vmdBuf = await readAsset(this.opts.vmdUrl, this.opts);
    this.vmd = parseVMD(vmdBuf);

    this._status('Loading model…');
    const bytes = await readAsset(this.opts.vrmUrl, this.opts);
    if (bytes.byteLength < 12 || new DataView(bytes).getUint32(0, true) !== 0x46546c67) {
      throw new Error('Expected a binary VRM file');
    }
    // Models shared through chat must be self-contained. Do not let the model
    // initiate additional network requests to load external textures or buffers.
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      if (/^(blob:|data:)/i.test(url)) return url;
      throw new Error('External model resources are unsupported');
    });
    const loader = new GLTFLoader(manager);
    loader.register((parser) => new VRMLoaderPlugin(parser));
    const gltf = await loader.parseAsync(bytes, '');
    const vrm = gltf.userData.vrm;
    if (!vrm) throw new Error('File did not contain a VRM');
    this.vrm = vrm;
    this.opts.signal?.throwIfAborted();
    this._initRenderer();
    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    if (VRMUtils.combineSkeletons) VRMUtils.combineSkeletons(gltf.scene);
    else if (VRMUtils.removeUnnecessaryJoints) VRMUtils.removeUnnecessaryJoints(gltf.scene);
    VRMUtils.rotateVRM0(vrm); // VRM0 faces -Z; make everything face +Z
    vrm.scene.traverse((o) => { o.frustumCulled = false; });
    this.isVRM0 = vrm.meta?.metaVersion === '0';

    // Avatar root: what we move around the stage. Faces +Z at yaw 0.
    this.root = new THREE.Group();
    this.root.add(vrm.scene);
    this.scene.add(this.root);
    this.root.visible = false;

    if (vrm.lookAt) vrm.lookAt.target = this.camera;

    this._prepareRig();
    this._prepareMotion();
    this.loaded = true;
    this._status('Ready');
  }

  _bone(name) {
    return this.vrm.humanoid.getNormalizedBoneNode(name);
  }

  _prepareRig() {
    const vrm = this.vrm;
    vrm.humanoid.resetNormalizedPose();
    this.root.updateMatrixWorld(true);

    const rest = {};
    const worldToRoot = (node) => this.root.worldToLocal(node.getWorldPosition(new THREE.Vector3()));
    const hips = this._bone('hips');
    rest.hipsLocal = hips.position.clone();
    rest.hipsRoot = worldToRoot(hips);
    for (const side of ['left', 'right']) {
      const up = this._bone(`${side}UpperLeg`);
      const lo = this._bone(`${side}LowerLeg`);
      const ft = this._bone(`${side}Foot`);
      const toes = this._bone(`${side}Toes`);
      const footRoot = worldToRoot(ft);
      let toesRoot = toes ? worldToRoot(toes) : null;
      if (!toesRoot || toesRoot.distanceTo(footRoot) < 0.02) {
        toesRoot = footRoot.clone().add(new THREE.Vector3(0, -footRoot.y * 0.7, 0.14));
      }
      rest[side] = {
        upperRoot: worldToRoot(up),
        kneeRoot: worldToRoot(lo),
        footRoot,
        toesRoot,
      };
    }
    // Uniform scale from the source model's leg length to this avatar's.
    const legLen = (rest.left.upperRoot.distanceTo(rest.left.kneeRoot)
      + rest.left.kneeRoot.distanceTo(rest.left.footRoot));
    rest.legLen = legLen;
    rest.height = (() => {
      const head = this._bone('head');
      return head ? worldToRoot(head).y + 0.12 : 1.5;
    })();
    this.rest = rest;
    this.mmdScale = legLen / this.mmdLegLength;

    // Expressions available on this model.
    const em = vrm.expressionManager;
    this.expressionNames = new Set(em ? Object.keys(em.expressionMap) : []);
    this._exprScratch = new Map();

    // Bones we write every frame (used for pose snapshot/blending).
    this.drivenBones = [
      'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
      'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
      'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
      'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
      'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
    ];
    for (const side of ['left', 'right']) {
      for (const [, vrmFinger, segs] of FINGERS) {
        for (const [, seg] of segs) this.drivenBones.push(`${side}${vrmFinger}${seg}`);
      }
    }
    this.drivenBones = this.drivenBones.filter((b) => this._bone(b));
  }

  _prepareMotion() {
    const vmd = this.vmd;
    const center = vmd.bones.get('センター');
    const s = this.mmdScale;

    // Precompute the center's horizontal path (per frame) and a 1s moving
    // average of it, used to keep the avatar on screen when travel < 1.
    const n = vmd.lastFrame + 1;
    const raw = new Float32Array(n * 2);
    const pos = new THREE.Vector3(), rot = new THREE.Quaternion();
    for (let f = 0; f < n; f++) {
      sampleBone(center, f, pos, rot);
      raw[f * 2] = pos.x;
      raw[f * 2 + 1] = pos.z;
    }
    const smooth = new Float32Array(n * 2);
    const win = VMD_FPS;
    let mx = 0, mz = 0;
    for (let f = 0; f < n; f++) { mx += raw[f * 2]; mz += raw[f * 2 + 1]; }
    mx /= n; mz /= n;
    for (let f = 0; f < n; f++) {
      let sx = 0, sz = 0, c = 0;
      for (let k = Math.max(0, f - win); k <= Math.min(n - 1, f + win); k++) {
        sx += raw[k * 2]; sz += raw[k * 2 + 1]; c++;
      }
      smooth[f * 2] = sx / c;
      smooth[f * 2 + 1] = sz / c;
    }
    this._centerMean = new THREE.Vector2(mx, mz);
    this._centerSmooth = smooth;
    this._mmdS = s;
  }

  /** Horizontal offset (MMD units) to subtract from center/IK at frame f. */
  _travelOffset(f, out) {
    const n = this._centerSmooth.length / 2;
    const i = Math.min(n - 1, Math.max(0, Math.round(f)));
    const t = this.travel;
    out.x = t * this._centerMean.x + (1 - t) * this._centerSmooth[i * 2];
    out.y = t * this._centerMean.y + (1 - t) * this._centerSmooth[i * 2 + 1];
    return out;
  }

  // ---- coordinate helpers ---------------------------------------------------

  /** Root-space (+Z facing) rotation -> normalized bone local frame. */
  _toVrmQ(q) {
    if (this.isVRM0) { q.x = -q.x; q.z = -q.z; }
    return q;
  }

  _toVrmV(v) {
    if (this.isVRM0) { v.x = -v.x; v.z = -v.z; }
    return v;
  }

  // ---- dance pose -----------------------------------------------------------

  _sample(name, pos, rot) {
    return sampleBone(this.vmd.bones.get(name), this._frame, pos, rot);
  }

  /** Writes the dance pose for VMD frame `frame` onto the normalized bones. */
  _applyDance(frame) {
    this._frame = frame;
    const s = this.mmdScale;
    const P = new THREE.Vector3();
    const Q = new THREE.Quaternion();
    const off = this._travelOffset(frame, new THREE.Vector2());

    // ---- torso (MMD world rotations, root space) ----
    const motherPos = new THREE.Vector3(), motherRot = new THREE.Quaternion();
    this._sample('全ての親', motherPos, motherRot);

    const centerPos = new THREE.Vector3(), C = new THREE.Quaternion();
    this._sample('センター', centerPos, C);
    if (this._sample('グルーブ', P, Q)) { centerPos.add(P); C.multiply(Q); }
    centerPos.x -= off.x;
    centerPos.z -= off.y;
    C.premultiply(motherRot);
    centerPos.applyQuaternion(motherRot).add(motherPos);

    const L = new THREE.Quaternion(); this._sample('下半身', P, L);
    const U = new THREE.Quaternion(); this._sample('上半身', P, U);
    const U2 = new THREE.Quaternion(); this._sample('上半身2', P, U2);
    const N = new THREE.Quaternion(); this._sample('首', P, N);
    const H = new THREE.Quaternion(); this._sample('頭', P, H);

    // Effective world rotation per VRM bone (MMD world * rest offset).
    const E = {};
    E.hips = C.clone().multiply(L);
    this._lastHipsQ = E.hips;
    E.spine = C.clone().multiply(U);
    E.chest = E.spine.clone().multiply(U2);
    E.upperChest = E.chest.clone();
    E.neck = E.upperChest.clone().multiply(N);
    E.head = E.neck.clone().multiply(H);

    const aDeg = THREE.MathUtils.degToRad(this.armAPoseDeg);
    for (const [side, jp, sign] of [['left', '左', -1], ['right', '右', 1]]) {
      const O = quatAxis(_axisZ, sign * aDeg, new THREE.Quaternion());
      const qs = new THREE.Quaternion(); this._sample(`${jp}肩`, P, qs);
      const qa = new THREE.Quaternion(); this._sample(`${jp}腕`, P, qa);
      if (this._sample(`${jp}腕捩`, P, Q)) qa.multiply(Q);
      const qe = new THREE.Quaternion(); this._sample(`${jp}ひじ`, P, qe);
      if (this._sample(`${jp}手捩`, P, Q)) qe.multiply(Q);
      const qh = new THREE.Quaternion(); this._sample(`${jp}手首`, P, qh);

      const Wsh = E.upperChest.clone().multiply(qs);
      const Wa = Wsh.clone().multiply(qa);
      const We = Wa.clone().multiply(qe);
      const Wh = We.clone().multiply(qh);
      E[`${side}Shoulder`] = Wsh;
      E[`${side}UpperArm`] = Wa.clone().multiply(O);
      E[`${side}LowerArm`] = We.clone().multiply(O);
      E[`${side}Hand`] = Wh.clone().multiply(O);
      for (const [mmdFinger, vrmFinger, segs] of FINGERS) {
        const W = Wh.clone();
        for (const [suffix, seg] of segs) {
          const q = new THREE.Quaternion();
          this._sample(`${jp}${mmdFinger}${suffix}`, P, q);
          W.multiply(q);
          E[`${side}${vrmFinger}${seg}`] = W.clone().multiply(O);
        }
      }
    }

    const parentOf = (b) => {
      const node = this._bone(b);
      // walk up the normalized hierarchy to the nearest driven ancestor
      let p = node.parent;
      while (p) {
        const name = this._nodeToBone.get(p);
        if (name && E[name]) return name;
        p = p.parent;
      }
      return null;
    };
    if (!this._nodeToBone) {
      this._nodeToBone = new Map();
      for (const b of this.drivenBones) this._nodeToBone.set(this._bone(b), b);
      this._parentCache = new Map();
    }

    const inv = new THREE.Quaternion();
    for (const b of this.drivenBones) {
      if (!E[b]) continue;
      if (!this._parentCache.has(b)) this._parentCache.set(b, parentOf(b));
      const parent = this._parentCache.get(b);
      const local = parent ? inv.copy(E[parent]).invert().multiply(E[b]) : inv.copy(E[b]);
      this._bone(b).quaternion.copy(this._toVrmQ(local.clone()));
    }

    // ---- hips position ----
    const hips = this._bone('hips');
    // Rotating around the MMD center pivot instead of the hips pivot.
    const pivot = new THREE.Vector3(0, this.rest.hipsRoot.y - this.mmdCenterHeight * s, 0);
    const pivotDelta = pivot.clone().applyQuaternion(C).sub(pivot);
    const hipsDelta = centerPos.clone().multiplyScalar(s).add(pivotDelta);
    hips.position.copy(this.rest.hipsLocal).add(this._toVrmV(hipsDelta.clone()));

    // ---- legs via IK ----
    for (const [side, jp] of [['left', '左'], ['right', '右']]) {
      const ikPos = new THREE.Vector3(), ikRot = new THREE.Quaternion();
      this._sample(`${jp}足ＩＫ`, ikPos, ikRot);
      ikPos.x -= off.x;
      ikPos.z -= off.y;
      ikPos.applyQuaternion(motherRot).add(motherPos);
      ikRot.premultiply(motherRot);
      const toePos = new THREE.Vector3(), toeRot = new THREE.Quaternion();
      const hasToe = this.useToeIK && this._sample(`${jp}つま先ＩＫ`, toePos, toeRot);

      const r = this.rest[side];
      const ankleTarget = r.footRoot.clone().add(ikPos.multiplyScalar(s));
      const restToe = r.toesRoot.clone().sub(r.footRoot);
      const toeTarget = hasToe
        ? restToe.clone().add(toePos.multiplyScalar(s)).applyQuaternion(ikRot).add(ankleTarget)
        : null;
      this._solveLeg(side, ankleTarget, ikRot, toeTarget, restToe, E.hips);
    }

    // ---- face ----
    this._applyMorphs(frame);
  }

  /**
   * Two-bone IK for one leg. Targets are in root space.
   * footRot: foot orientation (root space, relative to rest).
   */
  _solveLeg(side, ankleTarget, footRot, toeTarget, restToe, hipsRot) {
    const up = this._bone(`${side}UpperLeg`);
    const lo = this._bone(`${side}LowerLeg`);
    const ft = this._bone(`${side}Foot`);
    const toes = this._bone(`${side}Toes`);
    up.quaternion.identity();
    lo.quaternion.identity();
    ft.quaternion.identity();
    if (toes) toes.quaternion.identity();
    up.updateWorldMatrix(true, true);

    const rootQ = this.root.getWorldQuaternion(new THREE.Quaternion());
    const H = up.getWorldPosition(new THREE.Vector3());
    const K = lo.getWorldPosition(new THREE.Vector3());
    const A = ft.getWorldPosition(new THREE.Vector3());
    const T = this.root.localToWorld(ankleTarget.clone());
    const L1 = H.distanceTo(K), L2 = K.distanceTo(A);

    const toT = _v1.copy(T).sub(H);
    const d = THREE.MathUtils.clamp(toT.length(), Math.abs(L1 - L2) + 1e-3, L1 + L2 - 1e-4);
    const cosK = THREE.MathUtils.clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1);
    const bend = Math.PI - Math.acos(cosK);
    lo.quaternion.copy(this._toVrmQ(quatAxis(_axisX, bend, new THREE.Quaternion())));
    lo.updateWorldMatrix(false, true);

    // Swing the whole leg so the ankle points at the target.
    const A0 = ft.getWorldPosition(new THREE.Vector3());
    const K0 = lo.getWorldPosition(new THREE.Vector3());
    const dirCur = A0.sub(H).normalize();
    const dirTgt = toT.normalize();
    const swing = new THREE.Quaternion().setFromUnitVectors(dirCur, dirTgt);

    // Twist around the hip->ankle axis so the knee points toward the pole.
    const pole = new THREE.Vector3(0, 0, 1).applyQuaternion(hipsRot)
      .add(new THREE.Vector3(0, 0, 1).applyQuaternion(footRot))
      .applyQuaternion(rootQ);
    const kneeDir = K0.sub(H).applyQuaternion(swing);
    const kProj = kneeDir.projectOnPlane(dirTgt);
    const pProj = pole.projectOnPlane(dirTgt);
    let full = swing;
    if (kProj.lengthSq() > 1e-8 && pProj.lengthSq() > 1e-8) {
      kProj.normalize(); pProj.normalize();
      let ang = Math.acos(THREE.MathUtils.clamp(kProj.dot(pProj), -1, 1));
      if (_v2.crossVectors(kProj, pProj).dot(dirTgt) < 0) ang = -ang;
      full = quatAxis(dirTgt, ang, new THREE.Quaternion()).multiply(swing);
    }
    const parentQ = up.parent.getWorldQuaternion(new THREE.Quaternion());
    // new world = full * parentQ (upper local was identity) -> local = parentQ^-1 * full * parentQ
    up.quaternion.copy(parentQ).invert().multiply(full).multiply(parentQ);
    up.updateWorldMatrix(false, true);

    // Foot orientation (with toe IK correcting its pitch/yaw).
    let footQ = footRot.clone();
    const ankleNowRoot = this.root.worldToLocal(ft.getWorldPosition(new THREE.Vector3()));
    if (toeTarget) {
      const base = restToe.clone().applyQuaternion(footRot).normalize();
      const want = toeTarget.clone().sub(ankleNowRoot).normalize();
      footQ = new THREE.Quaternion().setFromUnitVectors(base, want).multiply(footRot);
    }

    // Keep toes on the floor: if the heel is only slightly raised (not a
    // jump), tip the foot down so the toes stay grounded (tiptoe), and never
    // let the toes sink below the floor.
    {
      const r = this.rest[side];
      const footLen = restToe.length();
      const dir = restToe.clone().applyQuaternion(footQ).normalize();
      const toeY = ankleNowRoot.y + dir.y * footLen;
      const lift = ankleNowRoot.y - r.footRoot.y;
      const ground = 1 - THREE.MathUtils.smoothstep(lift, 0.03, 0.08);
      let wantY = toeY;
      if (toeY > r.toesRoot.y && ground > 0) {
        wantY = toeY + (r.toesRoot.y - toeY) * ground;
      } else if (toeY < r.toesRoot.y) {
        wantY = r.toesRoot.y;
      }
      if (Math.abs(wantY - toeY) > 1e-4) {
        // Cap the tiptoe at ~25deg past the rest pitch so feet never point straight down.
        const restDy = (r.toesRoot.y - r.footRoot.y) / footLen;
        const minDy = Math.sin(Math.max(-1.45, Math.asin(THREE.MathUtils.clamp(restDy, -1, 1)) - 0.44));
        const dy = THREE.MathUtils.clamp((wantY - ankleNowRoot.y) / footLen, Math.min(minDy, dir.y), 0.95);
        const h = Math.hypot(dir.x, dir.z);
        if (h > 1e-4) {
          const k = Math.sqrt(1 - dy * dy) / h;
          const want = new THREE.Vector3(dir.x * k, dy, dir.z * k);
          footQ = new THREE.Quaternion().setFromUnitVectors(dir, want).multiply(footQ);
        }
      }
    }
    const sceneQ = this.vrm.scene.getWorldQuaternion(new THREE.Quaternion());
    const footWorld = rootQ.clone().multiply(footQ).multiply(rootQ.clone().invert()).multiply(sceneQ);
    const loQ = lo.getWorldQuaternion(new THREE.Quaternion());
    ft.quaternion.copy(loQ.invert().multiply(footWorld));
  }

  _applyMorphs(frame) {
    const em = this.vrm.expressionManager;
    if (!em) return;
    const acc = this._exprScratch;
    acc.clear();
    for (const [mmd, targets] of Object.entries(MORPH_MAP)) {
      const w = sampleMorph(this.vmd.morphs.get(mmd), frame);
      if (!w) continue;
      for (const [name, mul] of targets) {
        if (!this.expressionNames.has(name)) continue;
        acc.set(name, (acc.get(name) || 0) + w * mul);
      }
    }
    for (const name of this.expressionNames) {
      em.setValue(name, Math.min(1, acc.get(name) || 0));
    }
  }

  _clearMorphs() {
    const em = this.vrm.expressionManager;
    if (!em) return;
    for (const name of this.expressionNames) em.setValue(name, 0);
  }

  // ---- procedural walk -----------------------------------------------------

  /** Writes a walk-cycle pose. phase in radians, amt 0..1 (0 = standing). */
  _applyWalk(phase, amt) {
    const vrm = this.vrm;
    vrm.humanoid.resetNormalizedPose();
    const set = (b, q) => {
      const node = this._bone(b);
      if (node) node.quaternion.copy(this._toVrmQ(q));
    };
    const s = Math.sin(phase), c = Math.cos(phase);
    const legSwing = 0.42 * amt;
    set('leftUpperLeg', quatAxis(_axisX, -legSwing * s));
    set('rightUpperLeg', quatAxis(_axisX, legSwing * s));
    set('leftLowerLeg', quatAxis(_axisX, amt * (0.12 + 0.6 * Math.max(0, c))));
    set('rightLowerLeg', quatAxis(_axisX, amt * (0.12 + 0.6 * Math.max(0, -c))));
    set('leftFoot', quatAxis(_axisX, amt * 0.15 * s));
    set('rightFoot', quatAxis(_axisX, -amt * 0.15 * s));

    const armDown = THREE.MathUtils.degToRad(72);
    const armSwing = 0.38 * amt;
    set('leftUpperArm', quatAxis(_axisX, armSwing * s).multiply(quatAxis(_axisZ, -armDown)));
    set('rightUpperArm', quatAxis(_axisX, -armSwing * s).multiply(quatAxis(_axisZ, armDown)));
    set('leftLowerArm', quatAxis(_axisY, -0.25 - 0.15 * amt));
    set('rightLowerArm', quatAxis(_axisY, 0.25 + 0.15 * amt));

    set('hips', quatAxis(_axisY, 0.1 * amt * s));
    set('spine', quatAxis(_axisY, -0.12 * amt * s).multiply(quatAxis(_axisX, 0.05 * amt)));
    set('head', quatAxis(_axisY, 0.05 * amt * s));

    const hips = this._bone('hips');
    const bob = amt * 0.03 * Math.abs(Math.cos(phase));
    hips.position.copy(this.rest.hipsLocal);
    hips.position.y += bob - amt * 0.02;
  }

  _snapshotPose() {
    const pose = { q: new Map(), hipsPos: this._bone('hips').position.clone() };
    for (const b of this.drivenBones) pose.q.set(b, this._bone(b).quaternion.clone());
    return pose;
  }

  /** Blends the current bone pose toward `from` by (1 - t). */
  _blendFrom(from, t) {
    if (t >= 1) return;
    for (const b of this.drivenBones) {
      const node = this._bone(b);
      const q = from.q.get(b);
      if (q) node.quaternion.slerpQuaternions(q, node.quaternion.clone(), t);
    }
    const hips = this._bone('hips');
    hips.position.lerpVectors(from.hipsPos, hips.position.clone(), t);
  }

  // ---- stage layout --------------------------------------------------------

  /** Half width of the visible ground line at z = 0. */
  _visibleHalfWidth() {
    const cam = this.camera;
    const dist = cam.position.distanceTo(new THREE.Vector3(cam.position.x, 0, 0));
    return Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * dist * cam.aspect;
  }

  /** Where the hips are (root space XZ) at VMD frame 0, so the walk lines up. */
  _danceStartOffset() {
    const pos = new THREE.Vector3(), rot = new THREE.Quaternion();
    sampleBone(this.vmd.bones.get('センター'), 0, pos, rot);
    const off = this._travelOffset(0, new THREE.Vector2());
    return new THREE.Vector3((pos.x - off.x) * this.mmdScale, 0, (pos.z - off.y) * this.mmdScale);
  }

  // ---- playback ------------------------------------------------------------

  play() {
    if (!this.loaded) throw new Error('call load() first');
    this.stop(true);
    const halfW = this._visibleHalfWidth();
    this.stage = new THREE.Vector3(0, 0, 0);
    const startOff = this._danceStartOffset();
    this._walkFrom = new THREE.Vector3(-halfW - 0.8, 0, startOff.z);
    this._walkTo = this.stage.clone().add(startOff);
    this._walkPhase = 0;
    this._t = 0;
    this._danceTime = 0;
    this.root.position.copy(this._walkFrom);
    this.root.rotation.set(0, Math.PI / 2, 0);
    this.root.visible = true;
    this.shadow.visible = true;
    this._clearMorphs();
    this._applyWalk(0, 1);
    this.root.updateMatrixWorld(true);
    this.vrm.update(0);
    this.vrm.springBoneManager?.reset();
    this._setState('enter');
    this._clock.start();
    this._loop();
  }

  /** Jumps straight into the dance at the stage mark (no walk-in). */
  playDanceOnly() {
    this.play();
    this.root.position.copy(this.stage);
    this.root.rotation.set(0, 0, 0);
    this._danceBlendFrom = null;
    this._danceTime = 0;
    this._applyDance(0);
    this.root.updateMatrixWorld(true);
    this.vrm.update(0);
    this.vrm.springBoneManager?.reset();
    this._startAudio();
    this._setState('dance');
  }

  stop(silent = false) {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
    this._clock.stop();
    if (this.audio) this.audio.pause();
    if (this.root) this.root.visible = false;
    if (this.shadow) this.shadow.visible = false;
    if (this.renderer) this.renderer.render(this.scene, this.camera);
    if (!silent) this._setState('idle');
  }

  dispose() {
    this.stop(true);
    window.removeEventListener('resize', this._onResize);
    if (this.vrm) VRMUtils.deepDispose(this.vrm.scene);
    this.controls?.dispose();
    this.renderer?.dispose();
    this.canvas?.remove();
    this.loaded = false;
  }

  _startAudio() {
    if (!this.audio) return;
    this.audio.currentTime = Math.max(0, this.audioOffset);
    this.audio.play().catch(() => {});
  }

  /** Current dance time in seconds (audio-synced when audio is playing). */
  _currentDanceTime(dt) {
    if (this.audio && !this.audio.paused && this.audio.currentTime > 0) {
      return this.audio.currentTime - this.audioOffset;
    }
    return this._danceTime + dt * this.speed;
  }

  _loop = () => {
    this._raf = requestAnimationFrame(this._loop);
    const dt = Math.min(0.05, this._clock.getDelta());
    this._update(dt);
    this.controls?.update();
    this.renderer.render(this.scene, this.camera);
  };

  _update(dt) {
    const root = this.root;
    this._t += dt;

    if (this.state === 'enter') {
      const dir = Math.sign(this._walkTo.x - root.position.x) || 1;
      const step = this.walkSpeed * dt;
      const remaining = Math.abs(this._walkTo.x - root.position.x);
      root.position.x += dir * Math.min(step, remaining);
      root.position.z = this._walkTo.z;
      this._walkPhase += (Math.min(step, remaining) / 0.55) * Math.PI;
      this._applyWalk(this._walkPhase, 1);
      if (remaining <= step) {
        this._turnFrom = root.rotation.y;
        this._t = 0;
        this._setState('turn');
      }
    } else if (this.state === 'turn') {
      const T = 0.45;
      const k = easeInOut(this._t / T);
      root.rotation.y = this._turnFrom * (1 - k);
      this._walkPhase += dt * Math.PI * 3.2;
      this._applyWalk(this._walkPhase, 0.6 * (1 - k));
      if (this._t >= T) {
        root.rotation.y = 0;
        // The dance itself carries the start offset in the hips, so put the
        // root back on the stage mark and shift the snapshot to match.
        root.position.copy(this.stage);
        this._danceBlendFrom = this._snapshotPose();
        this._danceBlendFrom.hipsPos.add(this._toVrmV(this._danceStartOffset()));
        this._danceTime = 0;
        this._t = 0;
        this._startAudio();
        this._setState('dance');
      }
    } else if (this.state === 'dance') {
      this._danceTime = this._currentDanceTime(dt);
      const frame = Math.max(0, this._danceTime * VMD_FPS);
      this._applyDance(Math.min(frame, this.vmd.lastFrame));
      if (this._danceBlendFrom) {
        const k = easeInOut(this._t / 0.6);
        this._blendFrom(this._danceBlendFrom, k);
        if (k >= 1) this._danceBlendFrom = null;
      }
      if (frame >= this.vmd.lastFrame + VMD_FPS * 0.5) {
        // Hand off to the exit walk: move the root under the hips and face
        // the way the hips face, so nothing jumps.
        root.updateMatrixWorld(true);
        const hipsW = this._bone('hips').getWorldPosition(new THREE.Vector3());
        const yaw = new THREE.Euler().setFromQuaternion(this._lastHipsQ, 'YXZ').y;
        const snap = this._snapshotPose();
        snap.hipsPos.x = this.rest.hipsLocal.x;
        snap.hipsPos.z = this.rest.hipsLocal.z;
        snap.q.set('hips', this._toVrmQ(quatAxis(_axisY, -yaw).multiply(this._lastHipsQ)));
        this._exitBlendFrom = snap;
        this._exitYaw0 = yaw;
        root.position.set(hipsW.x, 0, hipsW.z);
        root.rotation.y = yaw;
        this._clearMorphs();
        this._walkPhase = 0;
        this._t = 0;
        this._setState('exit');
      }
    } else if (this.state === 'exit') {
      const turnT = 0.45;
      const k = easeInOut(this._t / turnT);
      // Shortest turn to face +X.
      let target = Math.PI / 2;
      let from = this._exitYaw0;
      while (target - from > Math.PI) from += Math.PI * 2;
      while (target - from < -Math.PI) from -= Math.PI * 2;
      root.rotation.y = from + (target - from) * k;
      const walking = this._t > turnT * 0.5;
      const step = walking ? this.walkSpeed * dt * Math.min(1, (this._t - turnT * 0.5) / 0.3) : 0;
      root.position.x += step;
      this._walkPhase += walking ? (step / 0.55) * Math.PI : dt * Math.PI * 3.2;
      this._applyWalk(this._walkPhase, 0.6 + 0.4 * k);
      this._blendFrom(this._exitBlendFrom, easeInOut(this._t / 0.5));
      if (root.position.x > this._visibleHalfWidth() + 1.0) {
        this.stop(true);
        this._setState('done');
        return;
      }
    }

    root.updateMatrixWorld(true);
    this.vrm.update(dt);
    const hipsW = this._bone('hips').getWorldPosition(_v4);
    this.shadow.position.set(hipsW.x, 0.002, hipsW.z);
  }
}
