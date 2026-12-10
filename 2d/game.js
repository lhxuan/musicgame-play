// 夜跑节拍: 竖屏跑酷音游原型, 双轨 / 三轨两种点击模式
// 时间全部以 "歌曲时间" (秒) 为准, 由 Web Audio 的时钟推出来, 不用帧计数。
{
  const SONG = window.SONG;
  const $ = (id) => document.getElementById(id);
  const cv = $('cv'), ctx = cv.getContext('2d');
  const stage = $('stage');

  // ---------- 参数 ----------
  const WIN = { perfect: 0.05, great: 0.11 };
  const LEAD = 2.4;
  const LOOK = { easy: 1.3, hard: 1.05 };
  const C = { yel: '#ffd23f', cor: '#ff7a66', mint: '#47e0b0', pink: '#ff8fb8' };
  const MODES = {
    2: { colors: [C.cor, C.yel], keys: [['KeyF', 'KeyD', 'ArrowLeft'], ['KeyJ', 'KeyK', 'ArrowRight']], labels: ['F', 'J'], home: 0.5 },
    3: { colors: [C.yel, C.cor, C.mint], keys: [['KeyD', 'KeyF', 'ArrowLeft'], ['Space', 'KeyG', 'KeyH', 'ArrowDown', 'ArrowUp'], ['KeyJ', 'KeyK', 'ArrowRight']], labels: ['F', '空格', 'J'], home: 1 },
  };
  const KEY_HELP = {
    2: [['点左半屏 / F', '打左轨：底鼓'], ['点右半屏 / J', '打右轨：军鼓和旋律'], ['两边同时', '双押：乐句开头的重拍'], ['按住不放', '长按条，松开在尾巴上']],
    3: [['点左边 / F', '打左轨：旋律和军鼓'], ['点中间 / 空格', '打中轨：底鼓，大块头要重击'], ['点右边 / J', '打右轨：镲片'], ['按住不放', '长按条，松开在尾巴上']],
  };

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };

  // ---------- 音频 ----------
  // iOS: 改成 "playback", 不受静音键影响, 按媒体音量播放
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  const AC = new (window.AudioContext || window.webkitAudioContext)();
  // 总线: 音乐 (已做响度处理, 约 -11 LUFS) 和音效混在一起后过一个快速限幅器, 防止破音
  const limiter = AC.createDynamicsCompressor();
  limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.08;
  limiter.connect(AC.destination);
  const MUSIC_VOL = 0.9;
  const musicGain = AC.createGain(); musicGain.gain.value = MUSIC_VOL; musicGain.connect(limiter);
  function duck(depth, rel) {
    const t = AC.currentTime, p = musicGain.gain;
    p.cancelScheduledValues(t); p.setValueAtTime(p.value, t);
    p.linearRampToValueAtTime(MUSIC_VOL * depth, t + 0.006); p.linearRampToValueAtTime(MUSIC_VOL, t + rel);
  }
  // 音效总线: 轻微失真让打击更脆, 再压缩收住峰值, 推响后和音乐一起进限幅器
  const comp = AC.createDynamicsCompressor();
  comp.threshold.value = -14; comp.knee.value = 6; comp.ratio.value = 6; comp.attack.value = 0.001; comp.release.value = 0.1;
  const sfxOut = AC.createGain(); sfxOut.gain.value = 1.4;
  comp.connect(sfxOut); sfxOut.connect(limiter);
  const shaper = AC.createWaveShaper();
  { const n = 1024, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(x * 2.2); } shaper.curve = c; }
  const sfx = AC.createGain(); sfx.gain.value = 0.9; sfx.connect(shaper); shaper.connect(comp);
  const noiseBuf = AC.createBuffer(1, AC.sampleRate, AC.sampleRate);
  { const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }

  function env(node, t0, peak, dur, attack = 0.002) {
    const g = AC.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    node.connect(g); g.connect(sfx);
    return g;
  }
  function osc(type, f0, f1, t0, dur, peak) {
    const o = AC.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t0 + dur * 0.6);
    env(o, t0, peak, dur); o.start(t0); o.stop(t0 + dur + 0.02);
    return o;
  }
  function noise(t0, dur, peak, ftype, freq, q = 1) {
    const s = AC.createBufferSource(); s.buffer = noiseBuf;
    s.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = AC.createBiquadFilter(); f.type = ftype; f.frequency.value = freq; f.Q.value = q;
    s.connect(f); env(f, t0, peak, dur); s.start(t0, Math.random() * 0.5); s.stop(t0 + dur + 0.02);
  }
  const SND = {
    // 普通打击: 底鼓式的身体 + 手机外放也听得见的中频 "砰" + 点击瞬态 + 拳击的 "啪" + 高频碎响
    hit(pitch = 1) {
      const t = AC.currentTime;
      osc('sine', 190 * pitch, 48, t, 0.22, 1.0);
      osc('triangle', 480 * pitch, 110, t, 0.1, 0.7);
      osc('triangle', 95 * pitch, 40, t, 0.12, 0.5);
      noise(t, 0.012, 1.0, 'highpass', 2200);
      noise(t, 0.07, 0.95, 'bandpass', 2000 * pitch, 0.8);
      noise(t, 0.03, 0.35, 'highpass', 6000);
      duck(0.55, 0.15);
    },
    // 重击: 更低更长, 加一层轰鸣和镲
    big() {
      const t = AC.currentTime;
      osc('sine', 150, 36, t, 0.45, 1.0);
      osc('sine', 60, 40, t, 0.5, 0.7);
      osc('triangle', 420, 90, t, 0.18, 0.8);
      noise(t, 0.015, 1.0, 'highpass', 2000);
      duck(0.4, 0.3);
      noise(t, 0.22, 0.8, 'lowpass', 900);
      noise(t, 0.06, 0.9, 'bandpass', 1500, 0.7);
      noise(t, 0.5, 0.22, 'highpass', 5500);
    },
    swing() { noise(AC.currentTime, 0.07, 0.12, 'bandpass', 2600, 2); },
    miss() { osc('square', 110, 70, AC.currentTime, 0.12, 0.12); },
    heart() { const t = AC.currentTime; osc('sine', 1320, 1320, t, 0.4, 0.35); osc('sine', 1980, 1980, t + 0.06, 0.45, 0.25); },
    fever() { const t = AC.currentTime; noise(t, 0.6, 0.3, 'bandpass', 1200, 3); osc('sawtooth', 220, 880, t, 0.5, 0.12); },
    // 长按: 持续的 "嗡" 声, 低通滤波跟着八分音符起伏, 越按越亮
    holdStart(lane) {
      const t = AC.currentTime, base = [196, 220, 262][lane] || 220;
      const out = AC.createGain(); out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(0.16, t + 0.04);
      const f = AC.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 8;
      f.frequency.setValueAtTime(500, t); f.frequency.linearRampToValueAtTime(2400, t + 1.2);
      const lfo = AC.createOscillator(); lfo.frequency.value = SONG.bpm / 60 * 2;
      const lg = AC.createGain(); lg.gain.value = 350; lfo.connect(lg); lg.connect(f.frequency);
      const oscs = [base, base * 1.007, base * 2].map((fr, i) => { const o = AC.createOscillator(); o.type = i === 2 ? 'square' : 'sawtooth'; o.frequency.value = fr; o.connect(f); o.start(t); return o; });
      f.connect(out); out.connect(sfx); lfo.start(t);
      return { out, oscs, lfo };
    },
    holdStop(h, ok) {
      if (!h) return;
      const t = AC.currentTime;
      h.out.gain.cancelScheduledValues(t); h.out.gain.setValueAtTime(h.out.gain.value, t); h.out.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      for (const o of h.oscs) { if (!ok) o.frequency.exponentialRampToValueAtTime(o.frequency.value * 0.4, t + 0.08); o.stop(t + 0.1); }
      h.lfo.stop(t + 0.1);
      if (ok) { // 收尾: 一记重音 + 上行琶音
        osc('sine', 170, 45, t, 0.25, 0.9);
        noise(t, 0.08, 0.5, 'highpass', 3000);
        [784, 988, 1175, 1568].forEach((fr, i) => osc('triangle', fr, fr, t + i * 0.045, 0.22, 0.28));
      } else osc('sawtooth', 300, 60, t, 0.3, 0.2);
    },
  };

  let buffer = null, src = null, startAt = 0;
  let offsetMs = store.get('nl-offset', 0);

  async function loadAudio() {
    const res = await fetch('../assets/chipdisko.mp3');
    const total = +res.headers.get('Content-Length') || 0;
    let got = 0; const parts = [];
    if (res.body && res.body.getReader) {
      const rd = res.body.getReader();
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        parts.push(value); got += value.length;
        $('easyInfo').textContent = $('hardInfo').textContent = total ? `加载音乐 ${Math.round(got / total * 100)}%` : `加载音乐 ${(got / 1048576).toFixed(1)} MB`;
      }
    } else parts.push(new Uint8Array(await res.arrayBuffer()));
    const all = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    buffer = await new Promise((ok, bad) => AC.decodeAudioData(all.buffer, ok, bad));
    $('easyBtn').disabled = $('hardBtn').disabled = false;
    renderMenu();
  }

  function rawAudioTime() {
    if (AC.getOutputTimestamp) {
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

  // ---------- 状态 ----------
  let mode = store.get('nl-mode', 2) === 3 ? 3 : 2;
  let state = 'menu', diff = 'easy', auto = false;
  let notes = [], nextMiss = 0, stats, player, fx, flyers, judgeTxt, laneFlash, lastT = 0;
  let shake = 0, freezeUntil = 0, fever = 0, feverEnd = -1;
  // 震动: 安卓 navigator.vibrate; iOS 18+ 在点击事件里切换 <input switch> 会有系统轻触反馈
  const iosSwitch = (() => {
    if (navigator.vibrate) return null;
    const lb = document.createElement('label'), inp = document.createElement('input');
    inp.type = 'checkbox'; inp.setAttribute('switch', ''); lb.append(inp);
    lb.style.cssText = 'position:fixed;left:-99px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    lb.setAttribute('aria-hidden', 'true'); document.body.append(lb);
    return lb;
  })();
  function buzz(ms) { if (auto) return; try { if (navigator.vibrate) navigator.vibrate(ms); else if (iosSwitch) iosSwitch.click(); } catch {} }
  const N = () => mode;

  function reset() {
    notes = SONG.charts[mode][diff].map((n) => ({ ...n, hit: null }));
    nextMiss = 0;
    stats = { score: 0, combo: 0, maxCombo: 0, perfect: 0, great: 0, miss: 0, hp: 100, errs: [], failed: false };
    player = { x: MODES[mode].home, lane: -1, strikeAt: -9, idleAt: -9, hurtAt: -9 };
    fx = []; flyers = []; judgeTxt = null; laneFlash = [-9, -9, -9];
    fever = 0; feverEnd = -1e9; shake = 0;
    updateHud();
  }

  function stopHolds() { for (const n of notes) if (n.snd) { SND.holdStop(n.snd, false); n.snd = null; } }

  function start(d) {
    diff = d; auto = $('autoChk').checked;
    if (document.activeElement) document.activeElement.blur();
    stopHolds();
    reset();
    AC.resume();
    if (src) try { src.stop(); } catch {}
    src = AC.createBufferSource(); src.buffer = buffer; src.connect(musicGain);
    startAt = AC.currentTime + LEAD;
    src.start(startAt);
    show(null); state = 'play';
  }
  function show(id) { for (const s of ['menu', 'pause', 'result']) $(s).classList.toggle('on', s === id); }
  function pauseGame() { if (state !== 'play') return; state = 'pause'; AC.suspend(); show('pause'); }
  function resumeGame() { if (state !== 'pause') return; show(null); AC.resume().then(() => { state = 'play'; }); }
  function quit() { stopHolds(); if (src) try { src.stop(); } catch {} AC.resume(); state = 'menu'; show('menu'); }

  // ---------- 判定 ----------
  const feverOn = (t) => t < feverEnd;
  function addScore(base, t) { stats.score += Math.round((base + Math.min(stats.combo, 100) * 2) * (feverOn(t) ? 1.5 : 1)); }
  function addCombo() { stats.combo++; stats.maxCombo = Math.max(stats.maxCombo, stats.combo); const b = $('comboN'); b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }
  function gainFever(v, t) {
    if (feverOn(t)) return;
    fever = Math.min(100, fever + v);
    if (fever >= 100) { feverEnd = t + 16 * 60 / SONG.bpm; fever = 100; SND.fever(); shake = Math.max(shake, 8); }
  }

  function press(lane, ts) {
    if (state !== 'play') return;
    const t = ts == null ? songTime() : eventTime(ts);
    const now = songTime();
    laneFlash[lane] = now;
    player.lane = lane; player.strikeAt = now; player.idleAt = now;
    let best = null, bestD = 9;
    for (let i = nextMiss; i < notes.length; i++) {
      const n = notes[i];
      if (n.t - t > WIN.great) break;
      if (n.hit || n.holding || n.lane !== lane) continue;
      const d = Math.abs(n.t - t);
      if (d <= WIN.great && d < bestD) { best = n; bestD = d; }
    }
    if (!best) { SND.swing(); return; }
    const grade = bestD <= WIN.perfect ? 'perfect' : 'great';
    best.hit = grade;
    if (best.type === 'heart') {
      stats.hp = Math.min(100, stats.hp + 15); SND.heart();
      judgeTxt = { text: '+HP', color: C.pink, at: now };
      burst(best, C.pink); updateHud(); return;
    }
    stats[grade]++; addCombo();
    stats.errs.push(t - best.t);
    const big = best.type === 'big';
    addScore((grade === 'perfect' ? 300 : 150) * (big ? 2 : 1), now);
    gainFever(grade === 'perfect' ? 3 : 1.5, now);
    if (big) { SND.big(); shake = Math.max(shake, 13); freezeUntil = performance.now() + 90; buzz(35); }
    else { SND.hit(1 + lane * 0.08); shake = Math.max(shake, grade === 'perfect' ? 6 : 3.5); freezeUntil = performance.now() + 50; buzz(grade === 'perfect' ? 20 : 12); }
    if (best.type === 'hold') { best.hit = null; best.holding = grade; best.snd = SND.holdStart(lane); best.tick = now; }
    else knock(best);
    burst(best, colorOf(best));
    judgeTxt = { text: grade === 'perfect' ? 'PERFECT' : 'GREAT', color: grade === 'perfect' ? C.yel : C.mint, at: now, early: t < best.t };
    updateHud();
  }

  function missNote(n, t) {
    n.hit = 'miss';
    if (n.type === 'heart') return;
    stats.miss++; stats.combo = 0;
    hurt(diff === 'easy' ? 5 : 8, t);
    judgeTxt = { text: 'MISS', color: '#9ab', at: t };
  }
  function hurt(v, t) {
    if (auto) v = 0;
    stats.hp = Math.max(0, stats.hp - v);
    player.hurtAt = t; shake = Math.max(shake, 6); SND.miss(); buzz(50);
    updateHud();
    if (stats.hp <= 0 && !stats.failed) { stats.failed = true; setTimeout(() => finish(true), 400); }
  }

  // 长按: 每帧检查是否还按着
  function updateHolds(t) {
    for (let i = nextMiss; i < notes.length && notes[i].t <= t; i++) {
      const n = notes[i];
      if (!n.holding) continue;
      if (t >= n.end) {
        n.holding = null; n.hit = 'perfect'; stats.perfect++; addCombo();
        addScore(300, t); gainFever(3, t);
        SND.holdStop(n.snd, true); n.snd = null; shake = Math.max(shake, 5); freezeUntil = performance.now() + 50;
        knock({ ...n, t: n.end }); burst(n, colorOf(n));
        judgeTxt = { text: 'PERFECT', color: C.yel, at: t };
        updateHud();
      } else if (!held(n.lane)) {
        if (t > n.end - 0.08) continue; // 尾巴附近松手算成功, 下一帧结算
        n.holding = null; n.hit = 'miss'; stats.miss++; stats.combo = 0;
        SND.holdStop(n.snd, false); n.snd = null;
        hurt(diff === 'easy' ? 4 : 6, t);
        judgeTxt = { text: '松早了', color: '#9ab', at: t };
      } else {
        player.lane = n.lane; player.idleAt = t;
        if (t - n.tick > 0.1) { n.tick = t; stats.score += feverOn(t) ? 15 : 10; updateHud(); fx.push({ spark: true, lane: n.lane, life: 0, c: colorOf(n), vx: Math.random() - 0.5 }); }
      }
    }
  }

  function autoPlay(t) {
    for (let i = nextMiss; i < notes.length; i++) {
      const n = notes[i];
      if (n.t > t) break;
      if (!n.hit && !n.holding) press(n.lane);
    }
  }

  // ---------- 输入 ----------
  const keysDown = new Map(), pointers = new Map();
  function keyLane(code) { const k = MODES[mode].keys; for (let l = 0; l < k.length; l++) if (k[l].includes(code)) return l; return -1; }
  function held(lane) {
    if (auto) return true;
    for (const l of keysDown.values()) if (l === lane) return true;
    for (const l of pointers.values()) if (l === lane) return true;
    return false;
  }
  addEventListener('keydown', (e) => {
    if (e.code === 'Escape' || e.code === 'KeyP') { state === 'play' ? pauseGame() : resumeGame(); return; }
    if (state !== 'play') return;
    const l = keyLane(e.code);
    if (l < 0) return;
    e.preventDefault();
    if (e.repeat || auto) return;
    keysDown.set(e.code, l);
    press(l, e.timeStamp);
  });
  addEventListener('keyup', (e) => keysDown.delete(e.code));
  addEventListener('blur', () => { keysDown.clear(); pointers.clear(); });
  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (state !== 'play' || auto) return;
    const r = cv.getBoundingClientRect();
    const l = Math.max(0, Math.min(N() - 1, Math.floor((e.clientX - r.left) / r.width * N())));
    pointers.set(e.pointerId, l);
    try { cv.setPointerCapture(e.pointerId); } catch {}
    press(l, e.timeStamp);
  });
  const up = (e) => pointers.delete(e.pointerId);
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });

  // ---------- 界面 ----------
  function renderMenu() {
    $('m2').setAttribute('aria-checked', mode === 2); $('m3').setAttribute('aria-checked', mode === 3);
    $('keys').innerHTML = KEY_HELP[mode].map(([k, v]) => `<kbd>${k}</kbd><span>${v}</span>`).join('');
    if (!buffer) return;
    const c = SONG.charts[mode];
    $('easyInfo').textContent = `${c.easy.length} 个音符 · 跟 1、3 拍`;
    $('hardInfo').textContent = `${c.hard.length} 个音符 · 加八分音符`;
  }
  $('m2').onclick = () => { mode = 2; store.set('nl-mode', 2); player.x = MODES[2].home; renderMenu(); };
  $('m3').onclick = () => { mode = 3; store.set('nl-mode', 3); player.x = MODES[3].home; renderMenu(); };
  $('easyBtn').onclick = () => start('easy');
  $('hardBtn').onclick = () => start('hard');
  $('pauseBtn').onclick = () => (state === 'play' ? pauseGame() : resumeGame());
  $('resumeBtn').onclick = resumeGame;
  $('retryBtn').onclick = () => { AC.resume(); start(diff); };
  $('quitBtn').onclick = quit;
  $('againBtn').onclick = () => start(diff);
  $('menuBtn').onclick = () => { state = 'menu'; show('menu'); };
  const off = $('offset');
  const setOffset = (v) => { offsetMs = v; off.value = v; $('offsetOut').textContent = `${v > 0 ? '+' : ''}${v} ms`; store.set('nl-offset', v); };
  off.oninput = () => setOffset(+off.value);
  setOffset(offsetMs);
  $('songMeta').textContent = `${SONG.artist} · ${Math.round(SONG.bpm)} BPM · ${Math.floor(SONG.duration / 60)}:${String(Math.round(SONG.duration % 60)).padStart(2, '0')}`;

  function accuracy() {
    const n = stats.perfect + stats.great + stats.miss;
    return n ? (stats.perfect + stats.great * 0.6) / n : 1;
  }
  function updateHud() {
    $('score').textContent = stats.score.toLocaleString();
    $('acc').textContent = (accuracy() * 100).toFixed(2) + '%';
    $('comboN').textContent = stats.combo;
    $('combo').style.opacity = stats.combo >= 5 ? 1 : 0;
    $('hp').firstElementChild.style.width = stats.hp + '%';
  }

  let suggest = 0;
  function finish(failed) {
    if (state === 'result') return;
    state = 'result';
    stopHolds();
    if (failed && src) { try { src.stop(AC.currentTime + 0.3); } catch {} }
    const a = accuracy() * 100;
    $('rank').textContent = failed ? 'F' : stats.miss === 0 && a >= 95 ? 'S+' : a >= 95 ? 'S' : a >= 90 ? 'A' : a >= 80 ? 'B' : a >= 70 ? 'C' : 'D';
    $('resTitle').textContent = failed ? '体力耗尽' : stats.miss === 0 ? '全连！' : '完成！';
    const cell = (v, l) => `<div><b>${v}</b><small>${l}</small></div>`;
    $('stats').innerHTML = [
      cell(stats.score.toLocaleString(), '分数'), cell(a.toFixed(2) + '%', '准确率'),
      cell(stats.maxCombo, '最大连击'), cell(`${stats.perfect} / ${stats.great}`, 'PERFECT / GREAT'),
      cell(stats.miss, 'MISS'), cell(`${mode === 2 ? '双轨' : '三轨'} · ${diff === 'easy' ? '简单' : '困难'}`, auto ? '自动演示' : '模式'),
    ].join('');
    const e = stats.errs;
    suggest = 0;
    if (e.length >= 20 && !auto) {
      const mean = e.reduce((s, x) => s + x, 0) / e.length * 1000;
      $('calTip').textContent = `你的平均击打${mean > 0 ? '偏晚' : '偏早'} ${Math.abs(mean).toFixed(0)} ms。`;
      if (Math.abs(mean) > 15) suggest = Math.max(-200, Math.min(200, Math.round((offsetMs + mean) / 5) * 5));
    } else $('calTip').textContent = '';
    $('applyCal').style.display = suggest ? '' : 'none';
    $('applyCal').textContent = `应用建议的校准（${suggest > 0 ? '+' : ''}${suggest} ms）`;
    show('result');
  }
  $('applyCal').onclick = () => { setOffset(suggest); $('applyCal').style.display = 'none'; };

  // ---------- 绘制 ----------
  let W = 0, H = 0, DPR = 1;
  function resize() {
    DPR = Math.min(2, devicePixelRatio || 1);
    W = stage.clientWidth; H = stage.clientHeight;
    cv.width = W * DPR; cv.height = H * DPR;
  }
  const ro = new ResizeObserver(resize); ro.observe(stage); resize();

  const K = 3;
  const geo = () => {
    const track = Math.min(W * 0.8, H * 0.48); // 判定线处跑道总宽, 两种模式一样宽
    return { hor: H * 0.3, hitY: H * 0.8, laneW: track / N(), cx: W / 2 };
  };
  const laneX = (l) => l - (N() - 1) / 2;
  function proj(z, lx, g) {
    const p = 1 / (1 + K * z), p1 = 1 / (1 + K);
    return { x: g.cx + lx * g.laneW * p, y: g.hor + (g.hitY - g.hor) * (p - p1) / (1 - p1), s: p };
  }
  const colorOf = (n) => (n.type === 'heart' ? C.pink : n.type === 'big' ? C.cor : MODES[mode].colors[n.lane]);
  const unit = (g) => Math.min(g.laneW, W * 0.27); // 角色和敌人的基准尺寸

  const city = [];
  { let s = 7; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let x = 0, i = 0; x < 1; i++) { const w = 0.03 + r() * 0.07; city.push({ x, w, h: 0.04 + r() * 0.14, layer: i % 2, win: r() }); x += w * (0.6 + r() * 0.5); } }

  function beatPulse(t) {
    const beat = 60 / SONG.bpm;
    return t > 0 ? Math.exp(-((((t - SONG.offset) / beat) % 1 + 1) % 1) * 5) : 0;
  }

  function drawBg(t, g) {
    const pulse = beatPulse(t), fv = feverOn(t);
    const sky = ctx.createLinearGradient(0, 0, 0, g.hor);
    sky.addColorStop(0, fv ? '#1d1405' : '#071315'); sky.addColorStop(1, fv ? '#5a3d0c' : '#14434a');
    ctx.fillStyle = sky; ctx.fillRect(-20, -20, W + 40, g.hor + 22);
    const mr = W * 0.085, mx = W * 0.8, my = g.hor * 0.42;
    ctx.fillStyle = `rgba(255,122,102,${0.12 + pulse * 0.2})`;
    ctx.beginPath(); ctx.arc(mx, my, mr * (1.5 + pulse * 0.2), 0, 7); ctx.fill();
    ctx.fillStyle = '#ffb59f'; ctx.beginPath(); ctx.arc(mx, my, mr, 0, 7); ctx.fill();
    for (const L of [0, 1]) {
      ctx.fillStyle = L ? '#0a2427' : '#103539';
      for (const b of city) if (b.layer === L) {
        const bh = b.h * H * (L ? 1 : 0.8) * (1 + pulse * 0.05 * L);
        ctx.fillRect(b.x * W, g.hor - bh, b.w * W + 1, bh + 1);
        if (L && b.win > 0.4) { ctx.fillStyle = fv ? '#ffd23faa' : '#ffd23f55'; for (let k = 0; k < 3; k++) ctx.fillRect(b.x * W + b.w * W * 0.3, g.hor - bh + 8 + k * 12, 3, 4); ctx.fillStyle = '#0a2427'; }
      }
    }
    ctx.fillStyle = '#0b1f22'; ctx.fillRect(-20, g.hor, W + 40, H - g.hor + 20);
  }

  function quad(a, b, c, d) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.fill(); }

  function drawTrack(t, g) {
    const n = N(), half = n / 2, fv = feverOn(t);
    const grd = ctx.createLinearGradient(0, g.hor, 0, H);
    grd.addColorStop(0, fv ? '#3d2f0c' : '#12383c'); grd.addColorStop(1, fv ? '#5e4812' : '#1b5257');
    ctx.fillStyle = grd; quad(proj(1, -half, g), proj(1, half, g), proj(-0.3, half, g), proj(-0.3, -half, g));
    for (let l = 0; l < n; l++) {
      const k = Math.max(0, 1 - (t - laneFlash[l]) / 0.2);
      if (k <= 0) continue;
      const lx = laneX(l);
      ctx.fillStyle = MODES[mode].colors[l] + Math.round(k * 60).toString(16).padStart(2, '0');
      quad(proj(1, lx - 0.5, g), proj(1, lx + 0.5, g), proj(-0.3, lx + 0.5, g), proj(-0.3, lx - 0.5, g));
    }
    const beat = 60 / SONG.bpm, look = LOOK[diff];
    for (let i = Math.ceil((t - 0.3 * look - SONG.offset) / beat); ; i++) {
      const z = (SONG.offset + i * beat - t) / look;
      if (z > 1) break;
      const a = proj(z, -half, g), b = proj(z, half, g), bar = ((i % 4) + 4) % 4 === 0;
      ctx.strokeStyle = bar ? `rgba(255,210,63,${0.55 * (1 - z * 0.7)})` : `rgba(255,255,255,${0.1 * (1 - z * 0.7)})`;
      ctx.lineWidth = (bar ? 3 : 1.5) * a.s;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (let i = 0; i <= n; i++) {
      const lx = i - half, edge = i === 0 || i === n;
      const p = proj(1, lx, g), q = proj(-0.3, lx, g);
      ctx.strokeStyle = edge ? (fv ? '#ffd23fcc' : '#47e0b0aa') : '#ffffff26';
      ctx.lineWidth = edge ? 3 : 1.5;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    }
    // 判定圈 + 按键提示
    const u = unit(g);
    ctx.textAlign = 'center';
    for (let l = 0; l < n; l++) {
      const p = proj(0, laneX(l), g);
      ctx.strokeStyle = MODES[mode].colors[l] + '88'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(p.x, p.y, u * 0.34, u * 0.12, 0, 0, 7); ctx.stroke();
      ctx.fillStyle = '#ffffff55'; ctx.font = `700 ${Math.round(u * 0.17)}px "Baloo 2","PingFang SC",sans-serif`;
      ctx.fillText(MODES[mode].labels[l], p.x, p.y + u * 0.75);
    }
  }

  function blob(x, y, r, color, big, t) {
    // 原创小怪: 圆滚滚的身体, 两只小角, 一对大眼
    const bob = Math.sin(t * 12 + x) * r * 0.05;
    y += bob;
    ctx.fillStyle = '#00000044'; ctx.beginPath(); ctx.ellipse(x, y + r * 0.95, r * 0.9, r * 0.25, 0, 0, 7); ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(x - r * 0.6, y - r * 0.6); ctx.lineTo(x - r * 0.35, y - r * 1.25); ctx.lineTo(x - r * 0.1, y - r * 0.8); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x + r * 0.6, y - r * 0.6); ctx.lineTo(x + r * 0.35, y - r * 1.25); ctx.lineTo(x + r * 0.1, y - r * 0.8); ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    ctx.fillStyle = '#00000030'; ctx.beginPath(); ctx.arc(x, y + r * 0.15, r * 0.9, 0.1, Math.PI - 0.1); ctx.fill();
    ctx.fillStyle = '#ffffff55'; ctx.beginPath(); ctx.arc(x - r * 0.4, y - r * 0.45, r * 0.18, 0, 7); ctx.fill();
    for (const s of [-1, 1]) {
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.ellipse(x + s * r * 0.32, y - r * 0.05, r * 0.22, r * 0.27, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#0d2326'; ctx.beginPath(); ctx.arc(x + s * r * 0.3, y + r * 0.04, r * 0.12, 0, 7); ctx.fill();
    }
    if (big) {
      ctx.strokeStyle = '#3a120c'; ctx.lineWidth = r * 0.1; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x - r * 0.55, y - r * 0.4); ctx.lineTo(x - r * 0.12, y - r * 0.25); ctx.moveTo(x + r * 0.55, y - r * 0.4); ctx.lineTo(x + r * 0.12, y - r * 0.25); ctx.stroke();
      ctx.fillStyle = '#3a120c'; ctx.beginPath(); ctx.ellipse(x, y + r * 0.5, r * 0.25, r * 0.12, 0, 0, 7); ctx.fill();
    }
  }
  function heart(x, y, r) {
    ctx.fillStyle = C.pink;
    ctx.beginPath(); ctx.moveTo(x, y + r * 0.8);
    ctx.bezierCurveTo(x - r * 1.3, y - r * 0.1, x - r * 0.6, y - r * 1.1, x, y - r * 0.45);
    ctx.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.3, y - r * 0.1, x, y + r * 0.8); ctx.fill();
    ctx.fillStyle = '#ffffff88'; ctx.beginPath(); ctx.arc(x - r * 0.4, y - r * 0.35, r * 0.15, 0, 7); ctx.fill();
  }

  function drawHold(n, t, g) {
    const look = LOOK[diff], u = unit(g);
    const z0 = n.holding ? 0 : (n.t - t) / look, z1 = Math.min(1.05, (n.end - t) / look);
    if (z0 > 1.05 || z1 < -0.3) return;
    const lx = laneX(n.lane), c = colorOf(n);
    const steps = 12;
    ctx.fillStyle = c + (n.hit === 'miss' ? '33' : n.holding ? 'cc' : '88');
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) { const z = z0 + (z1 - z0) * i / steps, p = proj(z, lx - 0.22, g); i ? ctx.lineTo(p.x, p.y - u * 0.25 * p.s) : ctx.moveTo(p.x, p.y - u * 0.25 * p.s); }
    for (let i = steps; i >= 0; i--) { const z = z0 + (z1 - z0) * i / steps, p = proj(z, lx + 0.22, g); ctx.lineTo(p.x, p.y - u * 0.25 * p.s); }
    ctx.fill();
    // 节拍纹路
    ctx.strokeStyle = '#ffffff66'; ctx.lineWidth = 2;
    const beat = 60 / SONG.bpm / 2;
    for (let bt = n.t; bt <= n.end; bt += beat) {
      const z = (bt - t) / look; if (z < z0 || z > z1) continue;
      const a = proj(z, lx - 0.2, g), b = proj(z, lx + 0.2, g);
      ctx.beginPath(); ctx.moveTo(a.x, a.y - u * 0.25 * a.s); ctx.lineTo(b.x, b.y - u * 0.25 * b.s); ctx.stroke();
    }
    const tail = proj(z1, lx, g);
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(tail.x, tail.y - u * 0.25 * tail.s, u * 0.16 * tail.s, 0, 7); ctx.fill();
    if (!n.holding && n.hit !== 'miss') { const p = proj(z0, lx, g); blob(p.x, p.y - u * 0.3 * p.s, u * 0.27 * p.s, c, false, t); }
  }

  function drawNote(n, t, g) {
    if (n.type === 'hold') return drawHold(n, t, g);
    const z = (n.t - t) / LOOK[diff];
    if (z > 1.05 || z < -0.3) return;
    const u = unit(g), p = proj(z, laneX(n.lane), g);
    const r = u * (n.type === 'big' ? 0.42 : 0.27) * p.s;
    ctx.globalAlpha = Math.min(1, (1.05 - z) * 6) * (n.hit === 'miss' ? 0.3 : 1);
    if (n.type === 'heart') heart(p.x, p.y - u * 0.4 * p.s, r * 0.9);
    else blob(p.x, p.y - r * 1.05, r, colorOf(n), n.type === 'big', t);
    ctx.globalAlpha = 1;
  }

  function drawDoubles(list, t, g) {
    // 双押: 同一时间的两只用一道光连起来
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i], b = list[i + 1];
      if (!a.dbl || a.t !== b.t || a.hit || b.hit) continue;
      const z = (a.t - t) / LOOK[diff];
      if (z > 1.05 || z < -0.3) continue;
      const u = unit(g), pa = proj(z, laneX(a.lane), g), pb = proj(z, laneX(b.lane), g);
      ctx.strokeStyle = '#ffffffaa'; ctx.lineWidth = Math.max(2, u * 0.06 * pa.s);
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y - u * 0.28 * pa.s); ctx.lineTo(pb.x, pb.y - u * 0.28 * pb.s); ctx.stroke();
    }
  }

  function drawPlayer(t, g, dt, frozen) {
    const home = MODES[mode].home;
    const target = player.lane >= 0 && t - player.idleAt < 0.35 ? player.lane : home;
    if (!frozen) player.x += (target - player.x) * Math.min(1, dt * (target === home ? 10 : 45));
    const p = proj(0, player.x - (N() - 1) / 2, g);
    const run = ((t - SONG.offset) / (60 / SONG.bpm)) * Math.PI;
    const s = unit(g) * 0.95;
    const st = (t - player.strikeAt) / 0.14; // 出拳动作
    const striking = st >= 0 && st < 1;
    let y = p.y - Math.abs(Math.sin(run)) * s * 0.06;
    if (striking) y -= Math.sin(st * Math.PI) * s * 0.35;
    const hurtK = Math.max(0, 1 - (t - player.hurtAt) / 0.3);
    const x = p.x + Math.sin(t * 90) * hurtK * 5;
    ctx.fillStyle = '#0007'; ctx.beginPath(); ctx.ellipse(p.x, p.y, s * 0.32, s * 0.09, 0, 0, 7); ctx.fill();
    ctx.save(); ctx.translate(x, y);
    if (hurtK > 0) ctx.globalAlpha = 0.5 + 0.5 * Math.round(Math.sin(t * 60) * 0.5 + 0.5);
    ctx.strokeStyle = '#0d2326'; ctx.lineWidth = s * 0.09; ctx.lineCap = 'round';
    const leg = Math.sin(run) * s * 0.12;
    ctx.beginPath(); ctx.moveTo(-s * 0.1, -s * 0.2); ctx.lineTo(-s * 0.1 + leg, 0); ctx.moveTo(s * 0.1, -s * 0.2); ctx.lineTo(s * 0.1 - leg, 0); ctx.stroke();
    ctx.fillStyle = feverOn(t) ? C.yel : C.cor;
    ctx.beginPath(); ctx.moveTo(-s * 0.05, -s * 0.52); ctx.quadraticCurveTo(-s * 0.35, -s * 0.4 + Math.sin(t * 14) * s * 0.06, -s * 0.48, -s * 0.3 + Math.sin(t * 14 + 1) * s * 0.08);
    ctx.lineTo(-s * 0.4, -s * 0.26); ctx.quadraticCurveTo(-s * 0.25, -s * 0.38, s * 0.05, -s * 0.45); ctx.fill();
    ctx.fillStyle = '#eaf6f3';
    ctx.beginPath(); ctx.roundRect(-s * 0.24, -s * 0.72, s * 0.48, s * 0.56, s * 0.22); ctx.fill();
    ctx.fillStyle = '#c4dcd7'; ctx.beginPath(); ctx.roundRect(-s * 0.24, -s * 0.38, s * 0.48, s * 0.22, [0, 0, s * 0.22, s * 0.22]); ctx.fill();
    ctx.strokeStyle = C.yel; ctx.lineWidth = s * 0.06;
    ctx.beginPath(); ctx.arc(0, -s * 0.6, s * 0.2, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    ctx.fillStyle = C.yel;
    ctx.beginPath(); ctx.roundRect(-s * 0.29, -s * 0.66, s * 0.1, s * 0.17, s * 0.04); ctx.roundRect(s * 0.19, -s * 0.66, s * 0.1, s * 0.17, s * 0.04); ctx.fill();
    if (striking) { // 向前挥出的拳头和弧光
      ctx.fillStyle = '#eaf6f3'; ctx.beginPath(); ctx.arc(s * 0.12, -s * 0.85 - st * s * 0.2, s * 0.11, 0, 7); ctx.fill();
      ctx.strokeStyle = `rgba(255,255,255,${1 - st})`; ctx.lineWidth = s * 0.07;
      ctx.beginPath(); ctx.arc(0, -s * 0.7, s * (0.5 + st * 0.25), Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
    }
    ctx.restore(); ctx.globalAlpha = 1;
  }

  // 被打飞的敌人
  function knock(n) {
    const g = geo(), u = unit(g), p = proj(0, laneX(n.lane), g);
    const dir = n.lane < (N() - 1) / 2 ? -1 : n.lane > (N() - 1) / 2 ? 1 : (Math.random() < 0.5 ? -1 : 1);
    flyers.push({ x: p.x, y: p.y - u * 0.3, r: u * (n.type === 'big' ? 0.42 : 0.27), c: colorOf(n), big: n.type === 'big', vx: dir * (0.9 + Math.random() * 0.5) * W, vy: -1.6 * H, life: 0 });
  }
  function burst(n, c) {
    for (let i = 0; i < (n.type === 'big' ? 26 : 14); i++) {
      const a = Math.random() * Math.PI * 2, v = 0.3 + Math.random() * 0.7;
      fx.push({ lane: n.lane, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.5, life: 0, c });
    }
    fx.push({ ring: true, lane: n.lane, life: 0, c, big: n.type === 'big' });
  }

  function drawFx(t, g, dt, frozen) {
    const u = unit(g);
    for (const f of flyers) {
      if (!frozen) f.life += dt;
      const k = f.life;
      const x = f.x + f.vx * k, y = f.y + f.vy * k + 3.2 * H * k * k;
      ctx.save(); ctx.translate(x, y); ctx.rotate(k * 14 * Math.sign(f.vx)); ctx.globalAlpha = Math.max(0, 1 - k * 1.6);
      if (frozen && k < 0.02) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, 0, f.r * 1.1, 0, 7); ctx.fill(); }
      else blob(0, 0, f.r * (1 - k * 0.5), f.c, f.big, t);
      ctx.restore();
    }
    flyers = flyers.filter((f) => f.life < 0.65);
    for (const f of fx) {
      f.life += dt;
      const p = proj(0, laneX(f.lane), g), by = p.y - u * 0.3;
      if (f.ring) {
        const k = f.life / 0.3, R = u * (f.big ? 0.6 : 0.4) * (0.6 + k);
        ctx.strokeStyle = f.c; ctx.globalAlpha = Math.max(0, 1 - k); ctx.lineWidth = 5 * (1 - k) + 1;
        ctx.beginPath(); ctx.arc(p.x, by, R, 0, 7); ctx.stroke();
      } else if (f.spark) {
        const k = f.life / 0.4;
        ctx.globalAlpha = Math.max(0, 1 - k); ctx.fillStyle = f.c;
        ctx.fillRect(p.x + f.vx * u * 0.6 - 2, by - k * u * 1.2, 4, 8);
      } else {
        const k = f.life / 0.45;
        ctx.globalAlpha = Math.max(0, 1 - k); ctx.fillStyle = f.c;
        ctx.fillRect(p.x + f.vx * u * 1.8 * k - 3, by + (f.vy * k + 0.9 * k * k) * u * 1.2 - 3, 6, 6);
      }
    }
    ctx.globalAlpha = 1;
    fx = fx.filter((f) => f.life < 0.45);
    if (judgeTxt) {
      const k = (t - judgeTxt.at) / 0.45;
      if (k > 1 || k < -0.1) judgeTxt = null;
      else {
        const sc = 1 + Math.max(0, 0.25 - k) * 1.2;
        ctx.globalAlpha = 1 - k * k;
        ctx.font = `800 ${Math.round(W * 0.075 * sc)}px "Baloo 2","PingFang SC","Noto Sans SC",sans-serif`;
        ctx.textAlign = 'center'; ctx.fillStyle = judgeTxt.color;
        ctx.fillText(judgeTxt.text, W / 2, g.hitY + (H - g.hitY) * 0.68 - k * 10);
        ctx.globalAlpha = 1;
      }
    }
  }

  function drawCountdown(t, g) {
    if (t >= 0) return;
    const n = Math.ceil(-t);
    if (n > 2) return;
    ctx.font = `800 ${Math.round(W * 0.16)}px "Baloo 2",sans-serif`;
    ctx.textAlign = 'center'; ctx.fillStyle = C.yel;
    ctx.globalAlpha = 0.4 + 0.6 * ((-t) % 1);
    ctx.fillText(String(n), W / 2, g.hor + (g.hitY - g.hor) * 0.4);
    ctx.globalAlpha = 1;
  }

  // ---------- 主循环 ----------
  let lastFrame = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - lastFrame) / 1000); lastFrame = now;
    const frozen = now < freezeUntil; // 顿帧: 角色和被打的敌人定住一下
    const g = geo();
    let t = state === 'menu' ? (now / 1000) % 1000 : songTime();
    if (state === 'pause' || state === 'result') t = lastT;
    if (state === 'play') {
      if (auto) autoPlay(t);
      updateHolds(t);
      while (nextMiss < notes.length) {
        const n = notes[nextMiss];
        if (n.holding) break;
        if (!n.hit && n.t < t - WIN.great) missNote(n, t);
        if (!n.hit) break;
        nextMiss++;
      }
      $('prog').style.width = Math.max(0, Math.min(100, t / SONG.duration * 100)) + '%';
      const fv = feverOn(t);
      if (fv) fever = Math.max(0, (feverEnd - t) / (16 * 60 / SONG.bpm) * 100);
      if (!fv && feverEnd > -1e9 && t >= feverEnd) { feverEnd = -1e9; fever = 0; }
      $('fever').firstElementChild.style.width = fever + '%';
      $('fever').classList.toggle('on', fv); $('feverTag').classList.toggle('on', fv);
      if (t > SONG.duration + 0.5) finish(false);
    }
    lastT = t;
    shake *= Math.pow(0.0005, dt);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    drawBg(t, g);
    drawTrack(t, g);
    if (state !== 'menu') {
      const look = LOOK[diff];
      let hi = nextMiss; while (hi < notes.length && notes[hi].t < t + look * 1.05) hi++;
      let lo = Math.max(0, nextMiss - 1); while (lo > 0 && notes[lo - 1].t > t - look * 0.3) lo--;
      const vis = [];
      for (let i = lo; i < hi; i++) { const n = notes[i]; if (n.type === 'hold' ? n.hit !== 'perfect' : (!n.hit || n.hit === 'miss')) vis.push(n); }
      drawDoubles(vis, t, g);
      for (let i = vis.length - 1; i >= 0; i--) drawNote(vis[i], t, g);
    }
    drawPlayer(t, g, dt, frozen);
    if (state !== 'menu') { drawFx(t, g, dt, frozen); drawCountdown(t, g); }
    requestAnimationFrame(frame);
  }
  reset();
  renderMenu();
  requestAnimationFrame(frame);
  loadAudio().catch((err) => { $('easyInfo').textContent = $('hardInfo').textContent = '音乐加载失败'; console.error(err); });
}
