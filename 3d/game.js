// 霓虹斩拍: 竖屏 3D 踩点斩击原型
// 所有音符位置由 "歌曲时间" 推出 (Web Audio 时钟), 顿帧只冻结特效和角色动画, 不影响音符同步。
import * as THREE from './vendor/three-bundle.js';

const SONG = window.SONG;
const $ = (id) => document.getElementById(id);
const cv = $('cv'), stage = $('stage');

// ---------------- 参数 ----------------
const WIN = { perfect: 0.05, great: 0.09, good: 0.13 };
const SCORE = { perfect: 300, great: 200, good: 100 };
const NAME = { perfect: '完美', great: '很好', good: '不错' };
const LEAD = 2.4;                         // 开始前的空白秒数
const LOOK = { easy: 1.55, hard: 1.2 };   // 敌人从出现到抵达判定线的秒数
const FAR = 62;                           // 敌人出现的距离
const BEAT = 60 / SONG.bpm;
const LANE_COL = { 3: [0x22f0ff, 0xff2bd6, 0xc6ff3d], 2: [0x22f0ff, 0xff2bd6] };
const HOLD_COL = 0xff9a2b;
const HIT_Z = -2.2, CHAR_Z = 0.6;

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ---------------- 谱面: 从 2D 原型的谱面派生, 加长条, 可映射到双轨 ----------------
function buildChart(diff, lanes) {
  const src = SONG.charts[diff].map((n) => ({ t: n.t, lane: n.lane, acc: n.type !== 'tap' }));
  const out = [];
  let holdReadyAt = 6, k = 0;
  for (let i = 0; i < src.length; i++) {
    const n = src[i];
    // 长条候选: 困难谱用底鼓/军鼓重音, 简单谱每隔几个音符挑一个
    const cand = diff === 'hard' ? n.acc : (k++ % 7 === 3);
    if (cand && n.t >= holdReadyAt) {
      const want = diff === 'hard' ? 2 : 1.5;
      let j = i + 1;
      while (j < src.length && src[j].t < n.t + want * BEAT) j++;
      const nextT = j < src.length ? src[j].t : SONG.duration - 1;
      const end = Math.min(n.t + want * BEAT, nextT - 0.5 * BEAT);
      if (end - n.t >= 0.9 * BEAT) {
        out.push({ t: n.t, lane: n.lane, type: 'hold', end });
        holdReadyAt = end + 4 * BEAT;
        i = j - 1; // 长条期间的音符拿掉
        continue;
      }
    }
    out.push({ t: n.t, lane: n.lane, type: 'tap' });
  }
  if (lanes === 2) {
    // 0 -> 左, 2 -> 右, 中间轨换到和上一个音符相反的一边, 保持左右交替的手感
    let prev = 1;
    for (const n of out) {
      n.lane = n.lane === 0 ? 0 : n.lane === 2 ? 1 : 1 - prev;
      prev = n.lane;
    }
  }
  return out;
}

// ---------------- 音频 ----------------
const AC = new (window.AudioContext || window.webkitAudioContext)();
const master = AC.createGain(); master.gain.value = 0.9;
const comp = AC.createDynamicsCompressor();
comp.threshold.value = -8; comp.ratio.value = 4; comp.attack.value = 0.002; comp.release.value = 0.12;
master.connect(comp).connect(AC.destination);
const MUSIC_VOL = 0.62;
const musicGain = AC.createGain(); musicGain.gain.value = MUSIC_VOL; musicGain.connect(master);
const sfx = AC.createGain(); sfx.gain.value = 1; sfx.connect(master);
const noiseBuf = AC.createBuffer(1, AC.sampleRate, AC.sampleRate);
{ const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
function curve(k) {
  const c = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
  return c;
}
const DIST_HARD = curve(40), DIST_SOFT = curve(8);

function tone(type, f0, f1, dur, vol, at, dest = sfx, shaper) {
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, at); o.frequency.exponentialRampToValueAtTime(f1, at + dur * 0.5);
  g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  let n = o;
  if (shaper) { const w = AC.createWaveShaper(); w.curve = shaper; o.connect(w); n = w; }
  n.connect(g).connect(dest); o.start(at); o.stop(at + dur + 0.02);
}
function noise(filter, f0, f1, q, dur, vol, at, shaper) {
  const s = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain();
  s.buffer = noiseBuf; s.loop = true;
  f.type = filter; f.Q.value = q; f.frequency.setValueAtTime(f0, at); f.frequency.exponentialRampToValueAtTime(f1, at + dur);
  g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.003); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  s.connect(f);
  let n = f;
  if (shaper) { const w = AC.createWaveShaper(); w.curve = shaper; f.connect(w); n = w; }
  n.connect(g).connect(sfx); s.start(at, Math.random() * 0.5); s.stop(at + dur + 0.02);
}
// 击中时把音乐压低一下 (侧链闪避), 打击声更突出
function duck(depth, rel) {
  const t = AC.currentTime, p = musicGain.gain;
  p.cancelScheduledValues(t); p.setValueAtTime(p.value, t);
  p.linearRampToValueAtTime(MUSIC_VOL * depth, t + 0.008); p.linearRampToValueAtTime(MUSIC_VOL, t + rel);
}
const SFX = {
  // 重打击: 低频冲击 + 失真中频 + 碎裂噪声 + 刀锋高频, 完美再叠一声金属铿锵
  hit(grade) {
    const t = AC.currentTime, big = grade === 'perfect';
    tone('sine', 190, 38, 0.42, 1.3, t);                         // 胸腔里的那一下
    tone('triangle', 140, 55, 0.16, 0.7, t, sfx, DIST_HARD);     // 拳头一样的中低频
    noise('bandpass', 2600, 700, 0.9, 0.11, 0.9, t, DIST_SOFT);  // 碎裂
    noise('highpass', 3500, 9000, 0.7, 0.07, 0.45, t);           // 刀锋划过
    if (big) { tone('square', 1320, 1180, 0.22, 0.09, t); tone('square', 1985, 1760, 0.18, 0.06, t); }
    duck(0.35, 0.2);
  },
  whiff() { noise('bandpass', 700, 3200, 1.4, 0.12, 0.18, AC.currentTime); },
  miss() { const t = AC.currentTime; tone('sine', 110, 50, 0.2, 0.45, t); tone('square', 80, 60, 0.12, 0.08, t, sfx, DIST_SOFT); },
  tick() { noise('bandpass', 3800, 2400, 2, 0.05, 0.22, AC.currentTime, DIST_SOFT); },
  // 长条收尾: 更长的低频 + 爆炸噪声往下扫 + 上扬的一声 "铮"
  finisher() {
    const t = AC.currentTime;
    tone('sine', 160, 30, 0.75, 1.5, t);
    tone('triangle', 120, 45, 0.3, 0.8, t, sfx, DIST_HARD);
    noise('lowpass', 9000, 160, 0.6, 0.6, 1.0, t, DIST_SOFT);
    tone('sine', 2200, 3300, 0.35, 0.12, t + 0.01);
    duck(0.25, 0.4);
  },
  broken() { const t = AC.currentTime; tone('sawtooth', 220, 60, 0.3, 0.25, t, sfx, DIST_SOFT); },
};
// 长条持续音: 两个锯齿波 (五度) 经过被 14Hz 调制的低通 → 电锯一样的 "嗡嗡" 声, 再叠一层滋滋噪声, 音高随按住时间上升
function holdLoop(dur) {
  const t = AC.currentTime, out = AC.createGain();
  out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(0.38, t + 0.03);
  const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 6; lp.frequency.value = 900;
  const lfo = AC.createOscillator(), lfoG = AC.createGain(); lfo.frequency.value = 14; lfoG.gain.value = 650; lfo.connect(lfoG).connect(lp.frequency);
  const ws = AC.createWaveShaper(); ws.curve = DIST_SOFT;
  const oscs = [55, 82.5, 110.3].map((f) => {
    const o = AC.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(f, t); o.frequency.linearRampToValueAtTime(f * 1.6, t + Math.max(0.2, dur));
    o.connect(lp); return o;
  });
  lp.connect(ws).connect(out);
  const ns = AC.createBufferSource(); ns.buffer = noiseBuf; ns.loop = true;
  const bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3200; bp.Q.value = 1.5;
  const ng = AC.createGain(); ng.gain.value = 0.12; lfoG.connect(ng.gain);
  ns.connect(bp).connect(ng).connect(out);
  out.connect(sfx);
  for (const o of oscs) o.start(t);
  lfo.start(t); ns.start(t);
  return () => {
    const e = AC.currentTime;
    out.gain.cancelScheduledValues(e); out.gain.setValueAtTime(out.gain.value, e); out.gain.exponentialRampToValueAtTime(0.0001, e + 0.06);
    for (const o of [...oscs, lfo, ns]) o.stop(e + 0.08);
  };
}

let buffer = null, src = null, startAt = 0;
let offsetMs = store.get('neon-offset', 0);
function rawAudioTime() {
  if (AC.state === 'running' && AC.getOutputTimestamp) {
    const ts = AC.getOutputTimestamp();
    if (ts.contextTime > 0 && ts.performanceTime > 0) return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
  }
  return AC.currentTime - (AC.outputLatency || AC.baseLatency || 0);
}
const songTime = () => rawAudioTime() - startAt - offsetMs / 1000;
function eventTime(ts) {
  const lag = Math.min(0.2, Math.max(0, (performance.now() - ts) / 1000));
  return songTime() - (isFinite(lag) ? lag : 0);
}

async function loadAudio() {
  const res = await fetch('../assets/chipdisko.mp3');
  const total = +res.headers.get('Content-Length') || 0;
  const parts = []; let got = 0;
  if (res.body && res.body.getReader) {
    const rd = res.body.getReader();
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(value); got += value.length;
      $('loadmsg').textContent = total ? `加载音乐 ${Math.round(got / total * 100)}%` : `加载音乐 ${(got / 1048576).toFixed(1)} MB`;
    }
  } else parts.push(new Uint8Array(await res.arrayBuffer()));
  const all = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  buffer = await new Promise((ok, bad) => AC.decodeAudioData(all.buffer, ok, bad));
  $('loadmsg').textContent = '点击开始';
  $('startBtn').disabled = false;
}

// ---------------- 渲染器和场景 ----------------
const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.toneMapping = THREE.NoToneMapping;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0618);
scene.fog = new THREE.FogExp2(0x12062a, 0.018);
const camera = new THREE.PerspectiveCamera(60, 9 / 16, 0.1, 200);
const CAM_POS = new THREE.Vector3(0, 4.4, 6.2), CAM_LOOK = new THREE.Vector3(0, 0.4, -9);
camera.position.copy(CAM_POS); camera.lookAt(CAM_LOOK);

const composer = new THREE.EffectComposer(renderer);
composer.addPass(new THREE.RenderPass(scene, camera));
const bloom = new THREE.UnrealBloomPass(new THREE.Vector2(256, 456), 0.75, 0.4, 0.62);
composer.addPass(bloom);
composer.addPass(new THREE.OutputPass());

scene.add(new THREE.HemisphereLight(0x6a3dff, 0x10001a, 1.1));
const rim = new THREE.DirectionalLight(0xff6bf0, 2.2); rim.position.set(0, 6, -10); scene.add(rim);
const key = new THREE.PointLight(0xb9a6ff, 18, 9, 1.5); key.position.set(0.5, 3.2, 4.2); scene.add(key);
const hitLight = new THREE.PointLight(0x22f0ff, 0, 12, 1.6); hitLight.position.set(0, 1.5, 0.2); scene.add(hitLight);

const bright = (hex, k = 1) => new THREE.Color(hex).multiplyScalar(k);
const addMat = (hex, k = 1, op = 1) => new THREE.MeshBasicMaterial({ color: bright(hex, k), transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });

// 地面: 滚动的霓虹网格 (着色器), 远处淡出
const groundMat = new THREE.ShaderMaterial({
  uniforms: { uOff: { value: 0 }, uPulse: { value: 0 }, uA: { value: new THREE.Color(0xff2bd6) }, uB: { value: new THREE.Color(0x5a2bff) } },
  vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform float uOff; uniform float uPulse; uniform vec3 uA; uniform vec3 uB; varying vec3 vW;
    void main(){
      vec2 p = vec2(vW.x / 1.6, (vW.z - uOff) / 3.2);
      vec2 g = abs(fract(p - 0.5) - 0.5) / fwidth(p);
      float line = 1.0 - min(min(g.x, g.y), 1.0);
      float fade = exp(-max(0.0, -vW.z) * 0.035);
      float side = smoothstep(2.0, 9.0, abs(vW.x));
      vec3 c = mix(uB, uA, side) * line * (0.22 + uPulse * 0.3) * fade;
      gl_FragColor = vec4(c + vec3(0.03, 0.0, 0.06) * fade, 1.0);
    }`,
});
const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 140), groundMat);
ground.rotation.x = -Math.PI / 2; ground.position.z = -55; scene.add(ground);

// 轨道层: 轨道底色、分隔线、按下的高亮、判定线. 换轨道数时整体重建
const track = new THREE.Group(); scene.add(track);
let L = 3, LW = 1.4, laneFlash = [], laneX = (i) => (i - (L - 1) / 2) * LW, hitBar;
function buildTrack() {
  track.clear(); laneFlash = [];
  LW = L === 3 ? 1.4 : 1.8;
  const w = L * LW;
  const base = new THREE.Mesh(new THREE.PlaneGeometry(w, FAR + 8), new THREE.MeshBasicMaterial({ color: 0x0a0418, transparent: true, opacity: 0.82 }));
  base.rotation.x = -Math.PI / 2; base.position.set(0, 0.005, -FAR / 2 + 2); track.add(base);
  for (let i = 0; i <= L; i++) {
    const edge = i === 0 || i === L;
    const m = new THREE.Mesh(new THREE.BoxGeometry(edge ? 0.07 : 0.035, 0.02, FAR + 8), new THREE.MeshBasicMaterial({ color: bright(edge ? 0x22f0ff : 0x9a6bff, edge ? 1.15 : 0.7), fog: true }));
    m.position.set(-w / 2 + i * LW, 0.02, -FAR / 2 + 2); track.add(m);
  }
  for (let i = 0; i < L; i++) {
    const f = new THREE.Mesh(new THREE.PlaneGeometry(LW * 0.96, 9), addMat(LANE_COL[L][i], 1, 0));
    f.rotation.x = -Math.PI / 2; f.position.set(laneX(i), 0.03, HIT_Z - 3.5); track.add(f); laneFlash.push(f);
    const pad = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.5, 6), addMat(LANE_COL[L][i], 1.6, 0.9));
    pad.rotation.x = -Math.PI / 2; pad.position.set(laneX(i), 0.04, HIT_Z); track.add(pad);
  }
  hitBar = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, 0.04, 0.06), new THREE.MeshBasicMaterial({ color: bright(0xffffff, 1) }));
  hitBar.position.set(0, 0.05, HIT_Z); track.add(hitBar);
}

// 两侧的霓虹拱门, 跟着节拍闪
const arches = [];
const ARCH_GAP = 10, ARCH_N = 8;
{
  const post = new THREE.BoxGeometry(0.18, 7, 0.18), beam = new THREE.BoxGeometry(13, 0.16, 0.16);
  for (let i = 0; i < ARCH_N; i++) {
    const hex = i % 2 ? 0x22f0ff : 0xff2bd6;
    const mat = new THREE.MeshBasicMaterial({ color: bright(hex, 1.6) });
    const g = new THREE.Group();
    for (const s of [-1, 1]) { const p = new THREE.Mesh(post, mat); p.position.set(s * 6.5, 3.5, 0); g.add(p); }
    const b = new THREE.Mesh(beam, mat); b.position.y = 7; g.add(b);
    g.userData = { mat, hex };
    scene.add(g); arches.push(g);
  }
}
// 远处的光环和星星
const halo = new THREE.Group(); halo.position.set(0, 6, -95); scene.add(halo);
{
  const r1 = new THREE.Mesh(new THREE.TorusGeometry(16, 0.35, 6, 64), new THREE.MeshBasicMaterial({ color: bright(0xff2bd6, 1.8), fog: false }));
  const r2 = new THREE.Mesh(new THREE.TorusGeometry(11, 0.2, 6, 64), new THREE.MeshBasicMaterial({ color: bright(0x22f0ff, 1.6), fog: false }));
  halo.add(r1, r2);
  const sg = new THREE.BufferGeometry(), sp = [];
  for (let i = 0; i < 500; i++) sp.push((Math.random() - 0.5) * 220, Math.random() * 70 + 2, -90 - Math.random() * 40);
  sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xc9b8ff, size: 0.35, fog: false })));
}

// ---------------- 原创角色: 低多边形 "霓刃", 拿一把光刃 ----------------
const hero = new THREE.Group(); hero.position.set(0, 0, CHAR_Z); hero.scale.setScalar(0.85); scene.add(hero);
const body = new THREE.Group(); hero.add(body);
const armorMat = new THREE.MeshStandardMaterial({ color: 0x4a3a86, metalness: 0.5, roughness: 0.4, flatShading: true });
const trimMat = new THREE.MeshBasicMaterial({ color: bright(0x22f0ff, 1.3) });
const visorMat = new THREE.MeshBasicMaterial({ color: bright(0xff2bd6, 1.6) });
function part(geo, mat, x, y, z, parent = body) { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m; }
function edges(mesh, hex, k) { mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 20), new THREE.LineBasicMaterial({ color: bright(hex, k) }))); }
const legs = [];
for (const s of [-1, 1]) {
  const leg = new THREE.Group(); leg.position.set(s * 0.17, 0.78, 0); body.add(leg);
  const shin = part(new THREE.CylinderGeometry(0.1, 0.13, 0.78, 5), armorMat, 0, -0.39, 0, leg); edges(shin, 0x22f0ff, 0.9);
  part(new THREE.BoxGeometry(0.2, 0.1, 0.32), armorMat, 0, -0.74, -0.05, leg);
  legs.push(leg);
}
const torso = part(new THREE.CylinderGeometry(0.34, 0.24, 0.72, 6), armorMat, 0, 1.18, 0); edges(torso, 0x22f0ff, 1.1);
part(new THREE.BoxGeometry(0.5, 0.05, 0.05), trimMat, 0, 1.05, 0.22);
const jet = part(new THREE.TorusGeometry(0.12, 0.03, 4, 12), visorMat, 0, 1.25, 0.3); // 背后的能量环, 镜头正对着它
const head = part(new THREE.IcosahedronGeometry(0.24, 0), armorMat, 0, 1.78, 0); edges(head, 0xff2bd6, 1.1);
part(new THREE.BoxGeometry(0.36, 0.08, 0.1), visorMat, 0, 1.8, -0.17);
// 围巾飘带: 两段发光的长条
const scarf = part(new THREE.BoxGeometry(0.12, 0.04, 0.7), visorMat, 0.08, 1.52, 0.45); scarf.rotation.x = -0.5;
// 左臂
const armL = new THREE.Group(); armL.position.set(-0.42, 1.42, 0); body.add(armL);
part(new THREE.CylinderGeometry(0.07, 0.08, 0.6, 5), armorMat, 0, -0.3, 0, armL).rotation.z = 0.2;
// 右臂 + 光刃, 绕肩膀旋转挥砍. 光刃沿局部 -z 方向
const armR = new THREE.Group(); armR.position.set(0.42, 1.42, 0); armR.rotation.order = 'YXZ'; body.add(armR);
{
  const upper = part(new THREE.CylinderGeometry(0.075, 0.085, 0.55, 5), armorMat, 0, 0, -0.27, armR); upper.rotation.x = Math.PI / 2;
  part(new THREE.BoxGeometry(0.1, 0.1, 0.22), armorMat, 0, 0, -0.62, armR);
  part(new THREE.BoxGeometry(0.16, 0.05, 0.05), trimMat, 0, 0, -0.72, armR);
  const blade = part(new THREE.BoxGeometry(0.05, 0.09, 1.7), new THREE.MeshBasicMaterial({ color: bright(0xeafeff, 1.5) }), 0, 0, -1.6, armR);
  part(new THREE.BoxGeometry(0.12, 0.15, 1.75), addMat(0x22f0ff, 1, 0.35), 0, 0, -1.6, armR);
  blade.userData.glow = true;
}
const REST = { y: -0.55, x: 0.95 };
const heroAnim = { swingT: 9, dir: 1, fromY: REST.y, toY: REST.y, fromX: REST.x, lunge: 0, flinch: 0, x: 0 };

// 刀光: 一段扇形, 加法混合, 很快淡出
const slashes = [];
for (let i = 0; i < 4; i++) {
  const m = new THREE.Mesh(new THREE.RingGeometry(1.0, 1.55, 28, 1, Math.PI * 0.1, Math.PI * 0.8), addMat(0xbffcff, 1, 0));
  m.rotation.order = 'YXZ'; scene.add(m); slashes.push({ m, t: 9 });
}
let slashI = 0;
function spawnSlash(x, dir, hex) {
  const s = slashes[slashI++ % slashes.length];
  s.t = 0; s.m.material.color.copy(bright(hex, 1.1));
  s.m.position.set(x, 1.0, HIT_Z + 0.5);
  s.m.rotation.set(-Math.PI / 2 + 0.25, 0, 0); s.m.scale.set(dir, 1, 1);
}

// ---------------- 粒子 (火花) ----------------
const PN = 2400;
const pPos = new Float32Array(PN * 3), pCol = new Float32Array(PN * 4), pSize = new Float32Array(PN);
const pVel = new Float32Array(PN * 3), pLife = new Float32Array(PN), pMax = new Float32Array(PN), pBase = new Float32Array(PN);
let pHead = 0;
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('aCol', new THREE.BufferAttribute(pCol, 4).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('aSize', new THREE.BufferAttribute(pSize, 1).setUsage(THREE.DynamicDrawUsage));
const points = new THREE.Points(pGeo, new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `attribute vec4 aCol; attribute float aSize; varying vec4 vC;
    void main(){ vC = aCol; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = aSize * 220.0 / -mv.z; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying vec4 vC; void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d); gl_FragColor = vec4(vC.rgb * (0.8 + a * 0.6), vC.a * a); }`,
}));
points.frustumCulled = false; scene.add(points);
const tmpC = new THREE.Color();
function emit(x, y, z, n, hex, speed, size, life, up = 0, spread = 1) {
  tmpC.set(hex);
  for (let k = 0; k < n; k++) {
    const i = pHead; pHead = (pHead + 1) % PN;
    pPos[i * 3] = x; pPos[i * 3 + 1] = y; pPos[i * 3 + 2] = z;
    const th = Math.random() * Math.PI * 2, ph = Math.acos(Math.random() * 2 - 1), v = speed * (0.35 + Math.random() * 0.8);
    pVel[i * 3] = Math.sin(ph) * Math.cos(th) * v * spread;
    pVel[i * 3 + 1] = Math.abs(Math.cos(ph)) * v + up;
    pVel[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * v * spread - speed * 0.25;
    const w = Math.random() < 0.2 ? 0.6 : 0; // 三成是白热的芯
    pCol[i * 4] = tmpC.r + w; pCol[i * 4 + 1] = tmpC.g + w; pCol[i * 4 + 2] = tmpC.b + w; pCol[i * 4 + 3] = 1;
    pBase[i] = size * (0.5 + Math.random()); pLife[i] = pMax[i] = life * (0.5 + Math.random() * 0.7);
  }
}
function updateParticles(dt) {
  const drag = Math.exp(-dt * 3.2);
  for (let i = 0; i < PN; i++) {
    if (pLife[i] <= 0) { pSize[i] = 0; continue; }
    pLife[i] -= dt;
    const k = Math.max(0, pLife[i] / pMax[i]);
    pVel[i * 3] *= drag; pVel[i * 3 + 1] = pVel[i * 3 + 1] * drag - 9 * dt; pVel[i * 3 + 2] *= drag;
    pPos[i * 3] += pVel[i * 3] * dt; pPos[i * 3 + 1] = Math.max(0.03, pPos[i * 3 + 1] + pVel[i * 3 + 1] * dt); pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
    pCol[i * 4 + 3] = k; pSize[i] = pBase[i] * (0.4 + k * 0.6);
  }
  pGeo.attributes.position.needsUpdate = pGeo.attributes.aCol.needsUpdate = pGeo.attributes.aSize.needsUpdate = true;
}

// 冲击波圆环
const rings = [];
for (let i = 0; i < 10; i++) {
  const m = new THREE.Mesh(new THREE.RingGeometry(0.7, 0.85, 40), addMat(0xffffff, 1.5, 0));
  scene.add(m); rings.push({ m, t: 9, dur: 0.3, grow: 4 });
}
let ringI = 0;
function spawnRing(x, y, z, hex, grow, dur, flat) {
  const r = rings[ringI++ % rings.length];
  r.t = 0; r.dur = dur; r.grow = grow; r.m.position.set(x, y, z);
  r.m.material.color.copy(bright(hex, 1.4));
  if (flat) r.m.rotation.set(-Math.PI / 2, 0, 0); else r.m.quaternion.copy(camera.quaternion);
}

// ---------------- 敌人 ----------------
const ENEMY_GEOS = [new THREE.IcosahedronGeometry(0.46, 0), new THREE.OctahedronGeometry(0.52, 0), new THREE.DodecahedronGeometry(0.44, 0)];
const ENEMY_EDGES = ENEMY_GEOS.map((g) => new THREE.EdgesGeometry(g));
const eyeGeo = new THREE.BoxGeometry(0.12, 0.06, 0.04), ringGeo = new THREE.TorusGeometry(0.66, 0.025, 4, 28);
const pool = [];
function makeEnemy() {
  const g = new THREE.Group();
  const core = new THREE.Mesh(ENEMY_GEOS[0], new THREE.MeshStandardMaterial({ color: 0x14082a, emissive: 0xffffff, emissiveIntensity: 0.4, metalness: 0.4, roughness: 0.45, flatShading: true }));
  const edge = new THREE.LineSegments(ENEMY_EDGES[0], new THREE.LineBasicMaterial({ color: 0xffffff }));
  const eyeMat = new THREE.MeshBasicMaterial({ color: bright(0xffffff, 3) });
  const e1 = new THREE.Mesh(eyeGeo, eyeMat), e2 = new THREE.Mesh(eyeGeo, eyeMat);
  e1.position.set(-0.14, 0.08, 0.42); e2.position.set(0.14, 0.08, 0.42); e1.rotation.z = -0.35; e2.rotation.z = 0.35;
  const halo = new THREE.Mesh(ringGeo, addMat(0xffffff, 1.4, 0.8));
  g.add(core, edge, e1, e2, halo);
  // 长条的光带 (只有长条敌人用)
  const beam = new THREE.Group();
  const bm = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.05, 1), addMat(HOLD_COL, 0.8, 0.35));
  const rl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 1), new THREE.MeshBasicMaterial({ color: bright(HOLD_COL, 2.2) }));
  const rr = rl.clone(); rl.position.x = -0.34; rr.position.x = 0.34;
  const tail = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.05, 4, 6), new THREE.MeshBasicMaterial({ color: bright(HOLD_COL, 2.2) }));
  tail.rotation.x = -Math.PI / 2;
  beam.add(bm, rl, rr); scene.add(beam); scene.add(tail);
  scene.add(g);
  return { g, core, edge, halo, beam, tail, note: null, fly: null };
}
function getEnemy(n, idx) {
  const e = pool.find((p) => !p.note && !p.fly) || (pool.push(makeEnemy()), pool[pool.length - 1]);
  const hold = n.type === 'hold', hex = hold ? HOLD_COL : LANE_COL[L][n.lane];
  const gi = hold ? 1 : idx % 3;
  e.core.geometry = ENEMY_GEOS[gi]; e.edge.geometry = ENEMY_EDGES[gi];
  e.core.material.emissive.set(hex); e.core.material.emissiveIntensity = 0.4;
  e.edge.material.color.copy(bright(hex, 2.4)); e.halo.material.color.copy(bright(hex, 1.4)); e.halo.material.opacity = 0.8;
  e.g.visible = true; e.g.scale.setScalar(hold ? 1.45 : 1.3); e.g.rotation.set(0, 0, 0);
  e.beam.visible = e.tail.visible = hold;
  e.note = n; e.fly = null; n.enemy = e;
  return e;
}
function freeEnemy(e) { e.g.visible = e.beam.visible = e.tail.visible = false; if (e.note) e.note.enemy = null; e.note = null; e.fly = null; }
// 击飞: 往后上方飞, 一边旋转一边缩小
function launch(e, x, strong) {
  const n = e.note; if (n) n.enemy = null; e.note = null;
  e.beam.visible = e.tail.visible = false;
  e.fly = { t: 0, vx: (x >= 0 ? 1 : -1) * (2 + Math.random() * 3), vy: strong ? 11 : 8, vz: -(strong ? 34 : 24), sx: 8 + Math.random() * 8, sy: 6 + Math.random() * 6 };
  e.core.material.emissive.set(0xffffff); e.core.material.emissiveIntensity = 3;
}

// ---------------- 游戏状态 ----------------
let state = 'menu', diff = 'easy', auto = false, look = LOOK.easy, speed = FAR / LOOK.easy;
let notes = [], nextI = 0, holds = [], stats;
let stopUntil = 0, shake = 0, fovKick = 0, flashA = 0, bloomKick = 0, menuT = 0;
const lanePress = [0, 0, 0];

function reset() {
  for (const e of pool) freeEnemy(e);
  for (const h of holds) if (h && h.stop) h.stop();
  notes = buildChart(diff, L).map((n) => ({ ...n, hit: null, enemy: null }));
  nextI = 0; holds = new Array(L).fill(null);
  stats = { score: 0, combo: 0, maxCombo: 0, perfect: 0, great: 0, good: 0, miss: 0, errs: [], judged: 0, pts: 0 };
  heroAnim.x = 0; hero.position.x = 0;
  updateHud();
}

function start() {
  auto = $('autoChk').checked; look = LOOK[diff]; speed = FAR / look;
  buildTrack(); reset();
  AC.resume();
  if (src) try { src.onended = null; src.stop(); } catch {}
  src = AC.createBufferSource(); src.buffer = buffer; src.connect(musicGain);
  musicGain.gain.cancelScheduledValues(0); musicGain.gain.value = MUSIC_VOL;
  startAt = AC.currentTime + LEAD;
  src.start(startAt);
  show(null); $('hud').style.display = '';
  $('modeTxt').textContent = `${L === 3 ? '三轨' : '双轨'} · ${diff === 'easy' ? '简单' : '困难'}${auto ? ' · 自动演示' : ''}`;
  state = 'play';
}
function show(id) { for (const s of ['menu', 'pause', 'result']) $(s).classList.toggle('on', s === id); }
function pauseGame() { if (state !== 'play') return; state = 'pause'; for (let i = 0; i < L; i++) if (holds[i]) holds[i].stop(); AC.suspend(); show('pause'); }
function resumeGame() { if (state !== 'pause') return; show(null); AC.resume().then(() => { state = 'play'; }); }
function quit() {
  if (src) try { src.onended = null; src.stop(); } catch {}
  for (let i = 0; i < L; i++) if (holds[i]) { holds[i].stop(); holds[i] = null; }
  AC.resume(); state = 'menu'; $('hud').style.display = 'none'; show('menu');
  for (const e of pool) freeEnemy(e);
}
function finish() {
  state = 'result'; $('hud').style.display = 'none';
  const acc = stats.judged ? stats.pts / stats.judged : 0;
  $('rank').textContent = acc >= 0.95 ? 'S' : acc >= 0.88 ? 'A' : acc >= 0.75 ? 'B' : 'C';
  $('rScore').textContent = stats.score.toLocaleString();
  $('rLine').textContent = `最大连击 ${stats.maxCombo} · 准确率 ${(acc * 100).toFixed(1)}%`;
  $('rP').textContent = stats.perfect; $('rG').textContent = stats.great; $('rO').textContent = stats.good; $('rM').textContent = stats.miss;
  const e = stats.errs, mean = e.length ? e.reduce((a, b) => a + b, 0) / e.length * 1000 : 0;
  $('rHint').textContent = auto || e.length < 10 ? '' : Math.abs(mean) < 15 ? `平均偏差 ${mean.toFixed(0)} ms，节奏很准` : `平均${mean > 0 ? '偏晚' : '偏早'} ${Math.abs(mean).toFixed(0)} ms，可以把延迟校准调到 ${Math.round((offsetMs + mean) / 5) * 5} ms`;
  show('result');
}

// ---------------- 判定 ----------------
function addCombo(pts, grade) {
  stats.combo++; stats.maxCombo = Math.max(stats.maxCombo, stats.combo);
  stats.score += pts + Math.min(stats.combo, 100) * 2;
  if (grade) { stats[grade]++; stats.judged++; stats.pts += grade === 'perfect' ? 1 : grade === 'great' ? 0.7 : 0.4; }
  comboPop = 1;
}
function impact(x, hex, power) {
  // 顿帧 + 震屏 + 镜头推近 + 辉光爆闪 + 打击点光
  stopUntil = performance.now() + (power >= 1 ? 85 : 55) * Math.max(0.6, power);
  shake = Math.max(shake, 0.22 * power); fovKick = 3.5 * power; bloomKick = 0.45 * power; flashA = 0.35 * power;
  hitLight.color.set(hex); hitLight.intensity = 25 * power; hitLight.position.x = x;
  $('flash').className = '';
}
function swing(lane, hex) {
  const x = laneX(lane);
  // 角色瞬移到该轨道, 中间留一道残影火花
  const from = heroAnim.x;
  if (Math.abs(from - x) > 0.1) for (let k = 0; k <= 6; k++) emit(from + (x - from) * k / 6, 1.1, CHAR_Z, 2, 0x9a6bff, 1.2, 0.18, 0.22, 0, 0.4);
  heroAnim.x = x;
  heroAnim.dir = -heroAnim.dir;
  heroAnim.fromY = heroAnim.dir > 0 ? -1.15 : 1.15; heroAnim.toY = -heroAnim.fromY; heroAnim.fromX = 0.9;
  heroAnim.swingT = 0; heroAnim.lunge = 1;
  spawnSlash(x, heroAnim.dir, hex);
  lanePress[lane] = 1;
}
function hitTap(n, grade, t) {
  const x = laneX(n.lane), hex = LANE_COL[L][n.lane], power = grade === 'perfect' ? 1.15 : grade === 'great' ? 0.9 : 0.7;
  swing(n.lane, hex); SFX.hit(grade);
  if (!n.enemy) getEnemy(n, 0);
  const e = n.enemy; e.g.position.set(x, 0.75, HIT_Z - 0.3); launch(e, x, grade === 'perfect');
  emit(x, 0.8, HIT_Z - 0.2, grade === 'perfect' ? 90 : 55, hex, 11, 0.34, 0.55, 2);
  emit(x, 0.8, HIT_Z - 0.2, 20, 0xffffff, 16, 0.22, 0.3, 1);
  spawnRing(x, 0.8, HIT_Z - 0.3, hex, 5 * power, 0.28, false);
  spawnRing(x, 0.06, HIT_Z, hex, 2.4, 0.3, true);
  impact(x, hex, power);
  addCombo(SCORE[grade], grade);
  showJudge(NAME[grade], hex, grade !== 'perfect' ? (t < n.t ? '早' : '晚') : '');
}
function press(lane, t) {
  if (state !== 'play' || lane >= L) return;
  let best = null;
  for (let i = nextI; i < notes.length; i++) {
    const n = notes[i];
    if (n.t - t > WIN.good) break;
    if (n.hit || n.lane !== lane) continue;
    if (Math.abs(n.t - t) <= WIN.good) { best = n; break; }
  }
  if (!best) { swing(lane, LANE_COL[L][lane]); SFX.whiff(); return; }
  const d = Math.abs(best.t - t);
  const grade = d <= WIN.perfect ? 'perfect' : d <= WIN.great ? 'great' : 'good';
  best.hit = grade; stats.errs.push(t - best.t);
  if (best.type === 'tap') { hitTap(best, grade, t); return; }
  // 长条: 头部像普通音符一样判定, 然后进入按住状态
  const x = laneX(lane);
  swing(lane, HOLD_COL); SFX.hit(grade);
  emit(x, 0.8, HIT_Z - 0.2, 50, HOLD_COL, 10, 0.3, 0.5, 2);
  spawnRing(x, 0.8, HIT_Z - 0.3, HOLD_COL, 4, 0.25, false);
  impact(x, HOLD_COL, 0.8);
  addCombo(SCORE[grade], grade);
  showJudge(NAME[grade], HOLD_COL, '按住');
  if (!best.enemy) getEnemy(best, 0);
  holds[lane] = { n: best, stop: holdLoop(best.end - t), nextTick: best.t + BEAT / 2, lane };
}
function release(lane, t) {
  const h = holds[lane];
  if (!h || state !== 'play') return;
  if (t >= h.n.end - 0.16) completeHold(h); else breakHold(h);
}
function completeHold(h) {
  holds[h.lane] = null; h.stop();
  const x = laneX(h.lane);
  SFX.finisher();
  if (h.n.enemy) { h.n.enemy.g.position.set(x, 0.8, HIT_Z - 0.3); launch(h.n.enemy, x, true); }
  swing(h.lane, HOLD_COL);
  emit(x, 0.9, HIT_Z - 0.2, 160, HOLD_COL, 15, 0.4, 0.8, 3);
  emit(x, 0.9, HIT_Z - 0.2, 24, 0xffffff, 20, 0.22, 0.35, 2);
  spawnRing(x, 0.9, HIT_Z - 0.3, HOLD_COL, 8, 0.4, false);
  spawnRing(x, 0.06, HIT_Z, 0xff2bd6, 4, 0.45, true);
  impact(x, HOLD_COL, 1.4);
  h.n.done = true; addCombo(SCORE.perfect, 'perfect');
  showJudge('斩！', HOLD_COL, '');
}
function breakHold(h) {
  holds[h.lane] = null; h.stop(); SFX.broken();
  h.n.done = true; if (h.n.enemy) freeEnemy(h.n.enemy);
  stats.miss++; stats.judged++; stats.combo = 0; shake = Math.max(shake, 0.08);
  showJudge('断了', '#ff5a7a', '松手太早'); flashMiss();
}
function missNote(n) {
  n.hit = 'miss'; if (n.type === 'hold') n.done = true;
  stats.miss++; stats.judged++; stats.combo = 0;
  heroAnim.flinch = 1; shake = Math.max(shake, 0.1); SFX.miss();
  showJudge('失误', '#ff5a7a', ''); flashMiss();
}
function flashMiss() { flashA = 0.6; $('flash').className = 'miss'; }

function updateGame(t) {
  // 漏掉的音符
  while (nextI < notes.length) {
    const n = notes[nextI];
    if (n.hit) { nextI++; continue; }
    if (t - n.t > WIN.good) { missNote(n); nextI++; continue; }
    break;
  }
  // 长条: 按住期间每半拍加一次连击并迸火花, 到尾巴自动完成
  for (let i = 0; i < L; i++) {
    const h = holds[i]; if (!h) continue;
    if (t >= h.n.end) { completeHold(h); continue; }
    if (t >= h.nextTick) {
      h.nextTick += BEAT / 2; SFX.tick(); addCombo(50);
      shake = Math.max(shake, 0.05); swing(i, HOLD_COL);
      emit(laneX(i), 0.8, HIT_Z - 0.2, 26, HOLD_COL, 9, 0.28, 0.4, 2);
    }
    if (Math.random() < 0.7) emit(laneX(i), 0.7, HIT_Z - 0.1, 3, Math.random() < 0.5 ? HOLD_COL : 0xffe28a, 7, 0.2, 0.35, 3, 0.7);
  }
  if (auto) for (let i = nextI; i < notes.length; i++) {
    const n = notes[i];
    if (n.t > t) break;
    if (!n.hit) press(n.lane, n.t);
  }
  if (t > SONG.duration + 0.3 || (nextI >= notes.length && t > notes[notes.length - 1].t + 2 && holds.every((h) => !h))) finish();
}

// ---------------- 每帧更新画面 ----------------
let comboPop = 0, judgeT = 9;
function showJudge(text, color, sub) {
  const j = $('judge'); j.innerHTML = '';
  j.append(text); if (sub) { const s = document.createElement('small'); s.textContent = sub; j.append(s); }
  j.style.color = typeof color === 'number' ? '#' + color.toString(16).padStart(6, '0') : color;
  judgeT = 0;
}
function updateHud() {
  $('score').textContent = stats.score.toLocaleString();
  $('acc').textContent = `准确率 ${stats.judged ? (stats.pts / stats.judged * 100).toFixed(1) : '100.0'}%`;
  $('comboN').textContent = stats.combo;
  $('combo').style.opacity = stats.combo >= 3 ? 1 : 0;
}

function updateWorld(t, dt, rdt) {
  const beatPh = (((t - SONG.offset) / BEAT) % 1 + 1) % 1, pulse = Math.exp(-beatPh * 5);
  // 场景滚动
  const travel = t * speed;
  groundMat.uniforms.uOff.value = -travel % 3.2; groundMat.uniforms.uPulse.value = pulse;
  for (let i = 0; i < ARCH_N; i++) {
    const a = arches[i];
    a.position.z = ((travel + i * ARCH_GAP) % (ARCH_N * ARCH_GAP)) - (ARCH_N * ARCH_GAP - 8);
    a.visible = a.position.z < -9;
    a.userData.mat.color.copy(bright(a.userData.hex, 0.7 + pulse * 0.9));
  }
  halo.rotation.z += rdt * 0.1; halo.scale.setScalar(1 + pulse * 0.05);
  if (hitBar) hitBar.material.color.copy(bright(0xffd6ff, 0.75 + pulse * 0.6));
  for (let i = 0; i < laneFlash.length; i++) {
    lanePress[i] = Math.max(holds[i] ? 0.7 : 0, lanePress[i] - rdt * 5);
    laneFlash[i].material.opacity = lanePress[i] * 0.22;
  }

  // 敌人: 位置由歌曲时间决定
  if (state === 'play' || state === 'pause') {
    for (let i = nextI; i < notes.length; i++) {
      const n = notes[i];
      if (n.t - t > look) break;
      if (n.hit || n.enemy) continue;
      getEnemy(n, i);
    }
    // 判定线前方还活着的敌人 (包含漏掉后继续冲过来的那一小段)
    for (const e of pool) {
      const n = e.note; if (!n) continue;
      const x = laneX(n.lane);
      if (n.type === 'hold') {
        const held = holds[n.lane] && holds[n.lane].n === n;
        const headZ = held ? HIT_Z - 0.25 : HIT_Z - (n.t - t) * speed;
        const tailZ = Math.min(headZ, HIT_Z - (n.end - t) * speed);
        e.g.position.set(x + (held ? (Math.random() - 0.5) * 0.08 : 0), 0.75 + Math.sin(t * 9) * 0.06, headZ);
        e.g.rotation.y += rdt * (held ? 14 : 2);
        const len = Math.max(0.01, headZ - tailZ);
        e.beam.position.set(x, 0.08, (headZ + tailZ) / 2); e.beam.scale.z = len;
        e.tail.position.set(x, 0.1, tailZ);
        e.core.material.emissiveIntensity = held ? 1.2 + Math.random() : 0.5;
        if ((n.hit === 'miss' || n.done) && headZ > 6) freeEnemy(e);
        else if (n.done && !held) freeEnemy(e);
      } else {
        const z = HIT_Z - (n.t - t) * speed;
        e.g.position.set(x, 0.75 + Math.abs(Math.sin((t - n.t) * Math.PI / BEAT)) * 0.35, z);
        e.g.rotation.y = (t - n.t) * 2; e.halo.rotation.x = t * 3;
        if (z > 7) freeEnemy(e);
      }
    }
  }
  // 被击飞的敌人 (顿帧时冻住)
  for (const e of pool) {
    if (!e.fly) continue;
    const f = e.fly; f.t += dt;
    if (dt > 0) {
      e.g.position.x += f.vx * dt; e.g.position.y += (f.vy - 14 * f.t) * dt; e.g.position.z += f.vz * dt;
      e.g.rotation.x += f.sx * dt; e.g.rotation.z += f.sy * dt;
      e.core.material.emissiveIntensity = Math.max(0.6, 3 - f.t * 8);
      if (Math.random() < 0.6) emit(e.g.position.x, e.g.position.y, e.g.position.z, 2, e.edge.material.color.getHex(), 2, 0.25, 0.35, 0, 0.5);
    } else e.g.scale.set(1.35, 0.7, 1.35); // 顿帧时压扁
    if (dt > 0) e.g.scale.setScalar(Math.max(0.25, 1.3 - f.t * 0.8));
    if (f.t > 1.2 || e.g.position.y < -2) freeEnemy(e);
  }

  // 角色
  const ha = heroAnim;
  ha.swingT += dt;
  hero.position.x += (ha.x - hero.position.x) * (1 - Math.exp(-rdt * 45));
  const sk = Math.min(1, ha.swingT / 0.08), ease = 1 - (1 - sk) ** 3;
  if (ha.swingT < 0.08) {
    armR.rotation.y = ha.fromY + (ha.toY - ha.fromY) * ease;
    armR.rotation.x = ha.fromX + (0.12 - ha.fromX) * ease;
  } else {
    const r = Math.min(1, (ha.swingT - 0.08) / 0.3), e2 = r * r * (3 - 2 * r);
    armR.rotation.y = ha.toY + (REST.y - ha.toY) * e2;
    armR.rotation.x = 0.12 + (REST.x - 0.12) * e2;
  }
  body.rotation.y = armR.rotation.y * 0.35;
  ha.lunge = Math.max(0, ha.lunge - dt * 5); ha.flinch = Math.max(0, ha.flinch - rdt * 3);
  hero.position.z = CHAR_Z - ha.lunge * 1.0 + ha.flinch * 0.4;
  body.rotation.x = -ha.lunge * 0.25 + ha.flinch * 0.3;
  const run = t * 9;
  legs[0].rotation.x = Math.sin(run) * 0.5; legs[1].rotation.x = -Math.sin(run) * 0.5;
  body.position.y = Math.abs(Math.cos(run)) * 0.06;
  armL.rotation.x = -Math.sin(run) * 0.4;
  scarf.rotation.y = Math.sin(t * 7) * 0.3;
  jet.scale.setScalar(1 + pulse * 0.4);
  visorMat.color.copy(bright(0xff2bd6, 1.3 + pulse * 0.6));

  for (const s of slashes) {
    s.t += dt;
    s.m.material.opacity = Math.max(0, 1 - s.t / 0.14) * 0.7;
    s.m.scale.y = 1 + s.t * 2;
  }
  for (const r of rings) {
    r.t += dt;
    const k = Math.min(1, r.t / r.dur);
    r.m.material.opacity = (1 - k) * (1 - k) * 0.8;
    r.m.scale.setScalar(0.4 + k * r.grow);
  }
  updateParticles(dt);

  // 镜头和闪光
  shake *= Math.exp(-rdt * 9); fovKick *= Math.exp(-rdt * 10); bloomKick *= Math.exp(-rdt * 8);
  flashA *= Math.exp(-rdt * 9); hitLight.intensity *= Math.exp(-rdt * 12);
  camera.position.set(CAM_POS.x + hero.position.x * 0.25 + (Math.random() - 0.5) * shake, CAM_POS.y + (Math.random() - 0.5) * shake, CAM_POS.z);
  camera.lookAt(CAM_LOOK.x + hero.position.x * 0.15, CAM_LOOK.y, CAM_LOOK.z);
  camera.rotation.z += (Math.random() - 0.5) * shake * 0.08;
  camera.fov = 60 - fovKick; camera.updateProjectionMatrix();
  bloom.strength = 0.75 + bloomKick + pulse * 0.1;
  $('flash').style.opacity = flashA;

  if (stats) {
    comboPop *= Math.exp(-rdt * 10);
    $('comboN').style.transform = `scale(${1 + comboPop * 0.25})`;
    judgeT += rdt;
    const j = $('judge'); j.style.opacity = Math.max(0, 1 - Math.max(0, judgeT - 0.25) * 3);
    j.style.transform = `translateY(${-judgeT * 30}px) scale(${1 + Math.max(0, 0.12 - judgeT) * 3})`;
  }
}

let lastP = performance.now(), hudDirty = 0;
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  const rdt = Math.min(0.05, (now - lastP) / 1000); lastP = now;
  const dt = now < stopUntil ? 0 : rdt;
  let t;
  if (state === 'play') { t = songTime(); updateGame(t); }
  else if (state === 'pause') t = songTime();
  else { menuT += rdt; t = menuT; menuIdle(rdt); }
  if (state === 'play' && stats && ++hudDirty % 3 === 0) {
    updateHud(); $('prog').style.width = `${Math.min(100, Math.max(0, t / SONG.duration * 100))}%`;
  }
  updateWorld(t, dt, rdt);
  composer.render(rdt);
}
// 选单背景: 角色在跑道上空挥刀
let idleNext = 1;
function menuIdle(rdt) {
  idleNext -= rdt;
  if (idleNext <= 0) {
    idleNext = BEAT * 2;
    const lane = Math.floor(Math.random() * L), hex = LANE_COL[L][lane];
    swing(lane, hex);
    emit(laneX(lane), 0.8, HIT_Z - 0.2, 30, hex, 8, 0.3, 0.5, 2);
    spawnRing(laneX(lane), 0.06, HIT_Z, hex, 3, 0.35, true);
  }
}

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  renderer.setSize(w, h, false); composer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);

// ---------------- 输入 ----------------
const KEYS = {
  3: { KeyA: 0, KeyJ: 0, ArrowLeft: 0, KeyS: 1, KeyK: 1, ArrowDown: 1, Space: 1, KeyD: 2, KeyL: 2, ArrowRight: 2 },
  2: { KeyF: 0, KeyA: 0, ArrowLeft: 0, KeyJ: 1, KeyD: 1, KeyK: 1, ArrowRight: 1 },
};
addEventListener('keydown', (e) => {
  if (e.code === 'Escape' || e.code === 'KeyP') { state === 'play' ? pauseGame() : resumeGame(); return; }
  const lane = KEYS[L][e.code];
  if (lane === undefined || state !== 'play') return;
  e.preventDefault();
  if (e.repeat || auto) return;
  press(lane, eventTime(e.timeStamp));
});
addEventListener('keyup', (e) => {
  const lane = KEYS[L][e.code];
  if (lane === undefined || auto) return;
  if (Object.entries(KEYS[L]).some(([c, l]) => l === lane && c !== e.code && keysDown.has(c))) return;
  release(lane, eventTime(e.timeStamp));
});
const keysDown = new Set();
addEventListener('keydown', (e) => keysDown.add(e.code));
addEventListener('keyup', (e) => keysDown.delete(e.code));
const ptrs = new Map();
cv.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (state !== 'play' || auto) return;
  const r = cv.getBoundingClientRect();
  const lane = Math.max(0, Math.min(L - 1, Math.floor((e.clientX - r.left) / r.width * L)));
  ptrs.set(e.pointerId, lane);
  press(lane, eventTime(e.timeStamp));
});
const up = (e) => {
  const lane = ptrs.get(e.pointerId); ptrs.delete(e.pointerId);
  if (lane === undefined || auto) return;
  if ([...ptrs.values()].includes(lane)) return;
  release(lane, eventTime(e.timeStamp));
};
cv.addEventListener('pointerup', up);
cv.addEventListener('pointercancel', up);
document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });

// ---------------- 选单 ----------------
function seg(id, cb) {
  const bs = [...$(id).querySelectorAll('button')];
  for (const b of bs) b.addEventListener('click', () => { for (const o of bs) o.setAttribute('aria-pressed', o === b); cb(b.dataset.v); });
}
function info() {
  for (const d of ['easy', 'hard']) {
    const c = buildChart(d, L), h = c.filter((n) => n.type === 'hold').length;
    $(d + 'Info').textContent = `${c.length} 个敌人 · ${h} 条长条`;
  }
}
L = store.get('neon-lanes', 3) === 2 ? 2 : 3;
if (L === 2) { const bs = $('laneSeg').querySelectorAll('button'); bs[0].setAttribute('aria-pressed', false); bs[1].setAttribute('aria-pressed', true); }
seg('laneSeg', (v) => { L = +v; store.set('neon-lanes', L); buildTrack(); info(); });
seg('diffSeg', (v) => { diff = v; });
$('startBtn').addEventListener('click', start);
$('againBtn').addEventListener('click', start);
$('menuBtn').addEventListener('click', quit);
$('pauseBtn').addEventListener('click', pauseGame);
$('resumeBtn').addEventListener('click', resumeGame);
$('quitBtn').addEventListener('click', quit);
const off = $('offset');
off.value = offsetMs; $('offsetOut').textContent = `${offsetMs} ms`;
off.addEventListener('input', () => { offsetMs = +off.value; $('offsetOut').textContent = `${offsetMs} ms`; store.set('neon-offset', offsetMs); });

buildTrack(); info(); resize();
stats = { score: 0, combo: 0, maxCombo: 0, perfect: 0, great: 0, good: 0, miss: 0, errs: [], judged: 0, pts: 0 };
frame();
loadAudio().catch((err) => { $('loadmsg').textContent = '音乐加载失败，请刷新重试'; console.error(err); });

// 调试用: 在控制台里可以看状态
window.__neon = { get state() { return state; }, get stats() { return stats; }, get notes() { return notes; }, songTime };
