/* Rain Generator: the page. Renders each layer with RainSynth, mixes them
 * live with Web Audio (level, room send, mute, solo, room, master), shows
 * the spectrum and the level, keeps presets, and exports the mix as a
 * seamless loop (WAV or OGG).
 */
(function () {
  'use strict';
  const S = window.RainSynth;
  const $ = (id) => document.getElementById(id);
  const OGG_JS = 'https://cdn.jsdelivr.net/npm/wasm-media-encoders@0.7.0/dist/umd/WasmMediaEncoder.min.js';
  const OGG_WASM = 'https://cdn.jsdelivr.net/npm/wasm-media-encoders@0.7.0/wasm/ogg.wasm';
  // Exports can be levelled to this average, so that loops match each other.
  const TARGET_RMS_DB = -26;
  const STORE = 'rain-generator';

  // --- state -----------------------------------------------------------------

  function defaults() {
    const state = { name: 'Steady rain', global: { seconds: 24, seed: 1 }, layers: {} };
    for (const q of S.GLOBAL) state.global[q.key] = q.def;
    for (const layer of S.LAYERS) {
      const l = { on: layer.on, solo: false };
      for (const q of layer.params) l[q.key] = q.def;
      state.layers[layer.id] = l;
    }
    return state;
  }
  // A preset or saved state laid over the defaults.
  function merged(preset) {
    const state = defaults();
    if (!preset) return state;
    if (preset.name) state.name = preset.name;
    Object.assign(state.global, preset.global || {});
    for (const id in preset.layers || {}) {
      if (state.layers[id]) Object.assign(state.layers[id], preset.layers[id], { solo: false });
    }
    return state;
  }

  const BUILT_IN = [
    { name: 'Drizzle', global: { intensity: 0.15, swell: 0.2 },
      layers: { wash: { level: -12, lowcut: 700, highcut: 11000, color: 0.4 }, drops: { rate: 10, level: -10 },
        patter: { rate: 260, level: -12 }, plinks: { rate: 3 }, drips: { rate: 0.6 }, rumble: { level: -32 } } },
    { name: 'Light rain (rain_light)', global: { intensity: 0.35, swell: 0.3 },
      layers: { wash: { level: -8, lowcut: 450, highcut: 9500 }, drops: { rate: 18 }, patter: { rate: 450 },
        rumble: { level: -24 } } },
    { name: 'Steady rain', global: {}, layers: {} },
    { name: 'Heavy rain (rain_heavy)', global: { intensity: 0.8, swell: 0.4 },
      layers: { wash: { level: -3, lowcut: 260, highcut: 7500, color: 0.7 }, drops: { rate: 30, close: 0.5, level: -10 },
        patter: { rate: 900, level: -11 }, plinks: { rate: 10 }, drips: { rate: 1.2 }, rumble: { level: -10, cutoff: 170 } } },
    { name: 'Downpour', global: { intensity: 1, swell: 0.45, swellCycles: 3 },
      layers: { wash: { level: -1, lowcut: 200, highcut: 6500, color: 0.75, flutter: 0.35 }, drops: { rate: 40, close: 0.4, level: -12 },
        patter: { rate: 1400, level: -12 }, plinks: { rate: 16 }, drips: { rate: 1.6 }, rumble: { level: -6, cutoff: 200 } } },
    { name: 'Under the tent', global: { intensity: 0.55 },
      layers: { wash: { level: -12, lowcut: 250, highcut: 4500 }, canvas: { on: true, level: -6, rate: 40 },
        drops: { level: -18, close: 0.2 }, patter: { level: -20 }, plinks: { on: false }, drips: { level: -20 },
        rumble: { level: -14 } } },
  ];

  let state = merged(JSON.parse(localStorage.getItem(STORE + ':state') || 'null'));
  let userPresets = JSON.parse(localStorage.getItem(STORE + ':presets') || '[]');
  const save = () => localStorage.setItem(STORE + ':state', JSON.stringify(state));

  // --- audio -----------------------------------------------------------------

  let ctx = null;
  let master = null, highcut = null, roomIn = null, convolver = null, analyser = null;
  let startedAt = 0;         // ctx time the loops were started at
  let playing = false;
  const voices = {};         // id -> {buffer, source, fade, gain, send, rms}
  let reference = null;      // a file being played instead, to compare

  function ensureContext() {
    if (ctx) return;
    ctx = new AudioContext({ sampleRate: S.SR });
    master = ctx.createGain();
    highcut = ctx.createBiquadFilter();
    highcut.type = 'lowpass';
    analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.85;
    roomIn = ctx.createGain();
    convolver = ctx.createConvolver();
    convolver.normalize = false;
    roomIn.connect(convolver).connect(highcut);
    highcut.connect(master).connect(analyser).connect(ctx.destination);
    updateRoom();
    applyMix();
  }

  function toBuffer(context, s) {
    const b = context.createBuffer(2, s.L.length, S.SR);
    b.copyToChannel(s.L, 0);
    b.copyToChannel(s.R, 1);
    return b;
  }

  function loopLength() { return S.loopSamples(state.global.seconds) / S.SR; }

  // Starts a layer's loop in step with the others, fading over the old one.
  function startVoice(id) {
    const v = voices[id];
    if (!ctx || !playing || !v || !v.buffer) return;
    const src = ctx.createBufferSource();
    src.buffer = v.buffer;
    src.loop = true;
    const fade = ctx.createGain();
    src.connect(fade).connect(v.gain);
    const now = ctx.currentTime;
    const offset = (now - startedAt) % v.buffer.duration;
    fade.gain.setValueAtTime(0, now);
    fade.gain.linearRampToValueAtTime(1, now + 0.15);
    src.start(now, offset);
    if (v.source) {
      const old = v.source, oldFade = v.fade;
      oldFade.gain.setValueAtTime(oldFade.gain.value, now);
      oldFade.gain.linearRampToValueAtTime(0, now + 0.15);
      old.stop(now + 0.2);
    }
    v.source = src;
    v.fade = fade;
  }

  function voiceFor(id) {
    if (!voices[id]) voices[id] = {};
    const v = voices[id];
    if (ctx && !v.gain) {
      v.gain = ctx.createGain();
      v.send = ctx.createGain();
      v.gain.connect(highcut);
      v.gain.connect(v.send).connect(roomIn);
    }
    return v;
  }

  function layerGain(id) {
    const l = state.layers[id];
    const anySolo = Object.values(state.layers).some((x) => x.solo);
    if (!l.on || (anySolo && !l.solo)) return 0;
    return S.db(l.level);
  }

  // Applies the live settings: levels, sends, mute and solo, master.
  function applyMix() {
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const layer of S.LAYERS) {
      const v = voiceFor(layer.id);
      v.gain.gain.setTargetAtTime(layerGain(layer.id), t, 0.03);
      v.send.gain.setTargetAtTime(state.layers[layer.id].room, t, 0.03);
    }
    highcut.frequency.setTargetAtTime(state.global.highcut, t, 0.03);
    master.gain.setTargetAtTime(S.db(state.global.master) * Number($('volume').value) * (reference ? 0 : 1), t, 0.03);
  }

  let roomTimer = 0;
  function updateRoom() {
    clearTimeout(roomTimer);
    roomTimer = setTimeout(() => {
      if (!ctx) return;
      const ir = S.impulse(Math.min(state.global.roomSize, loopLength() * 0.5), state.global.roomDamp, state.global.seed);
      convolver.buffer = toBuffer(ctx, ir);
    }, 120);
  }

  // --- rendering -------------------------------------------------------------

  const dirty = new Set();
  let renderTimer = 0;
  function rerender(ids) {
    for (const id of ids) dirty.add(id);
    $('status').textContent = 'Rendering…';
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderDirty, 140);
  }
  function renderDirty() {
    const t0 = performance.now();
    const ids = [...dirty];
    dirty.clear();
    for (const id of ids) {
      const v = voiceFor(id);
      const s = S.render(id, state.layers[id], state.global);
      let e = 0;
      for (let i = 0; i < s.L.length; i++) e += s.L[i] * s.L[i] + s.R[i] * s.R[i];
      v.rms = 10 * Math.log10(e / (2 * s.L.length) + 1e-12);
      v.samples = s;
      v.buffer = ctx ? toBuffer(ctx, s) : null;
      showLayerLevel(id);
      startVoice(id);
    }
    $('status').textContent = `Rendered ${ids.length} layer${ids.length === 1 ? '' : 's'} in ${Math.round(performance.now() - t0)} ms · loop ${loopLength().toFixed(1)} s`;
  }
  const allIds = () => S.LAYERS.map((l) => l.id);

  // --- play ------------------------------------------------------------------

  async function play() {
    ensureContext();
    await ctx.resume();
    if (playing) return;
    playing = true;
    startedAt = ctx.currentTime;
    for (const id of allIds()) {
      const v = voiceFor(id);
      if (v.samples && !v.buffer) v.buffer = toBuffer(ctx, v.samples);
      if (!v.samples) dirty.add(id);
      else startVoice(id);
    }
    if (dirty.size) renderDirty();
    $('playBtn').textContent = '■ Stop';
    $('playBtn').classList.add('on');
  }
  function stop() {
    playing = false;
    for (const id in voices) {
      const v = voices[id];
      if (v.source) { v.source.stop(); v.source = null; }
    }
    $('playBtn').textContent = '▶ Play';
    $('playBtn').classList.remove('on');
  }
  // After the loop length changes every layer restarts together.
  function restartAll() {
    if (!playing) return;
    stop();
    play();
  }

  // A file of the user's own, for comparing. It plays in place of the mix.
  let referenceFile = null;  // {name, buffer} of the last file loaded

  async function loadReference(file) {
    ensureContext();
    try {
      const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
      stopReference();
      referenceFile = { name: file.name, buffer };
      $('refPlay').textContent = file.name;
      $('refPlay').hidden = false;
      await toggleReference();
    } catch (err) {
      toast(`Could not read ${file.name}: ${err.message}`, true);
    }
  }

  function stopReference() {
    if (!reference) return;
    reference.src.stop();
    reference = null;
    $('refPlay').classList.remove('on');
    applyMix();
  }

  async function toggleReference() {
    if (reference) return stopReference();
    await ctx.resume();
    const src = ctx.createBufferSource();
    src.buffer = referenceFile.buffer;
    src.loop = true;
    const g = ctx.createGain();
    g.gain.value = Number($('volume').value);
    src.connect(g).connect(analyser);
    src.start();
    reference = { src };
    $('refPlay').classList.add('on');
    if (!playing) await play();
    applyMix();
  }

  // --- export ----------------------------------------------------------------

  // The whole mix through the same graph, offline: two loops, keeping the
  // second, so the room's tail wraps round to the start.
  async function renderMix() {
    const n = S.loopSamples(state.global.seconds);
    for (const id of allIds()) if (!voiceFor(id).samples) dirty.add(id);
    if (dirty.size) renderDirty();
    const off = new OfflineAudioContext(2, n * 2, S.SR);
    const hc = off.createBiquadFilter();
    hc.type = 'lowpass';
    hc.frequency.value = state.global.highcut;
    const mg = off.createGain();
    mg.gain.value = S.db(state.global.master);
    hc.connect(mg).connect(off.destination);
    const conv = off.createConvolver();
    conv.normalize = false;
    conv.buffer = toBuffer(off, S.impulse(Math.min(state.global.roomSize, loopLength() * 0.5), state.global.roomDamp, state.global.seed));
    conv.connect(hc);
    for (const id of allIds()) {
      const gain = layerGain(id);
      if (gain === 0) continue;
      const src = off.createBufferSource();
      src.buffer = toBuffer(off, voices[id].samples);
      src.loop = true;
      const g = off.createGain();
      g.gain.value = gain;
      const send = off.createGain();
      send.gain.value = state.layers[id].room;
      src.connect(g).connect(hc);
      g.connect(send).connect(conv);
      src.start(0);
    }
    const out = await off.startRendering();
    const L = out.getChannelData(0).slice(n, 2 * n);
    const R = out.getChannelData(1).slice(n, 2 * n);
    let e = 0, peak = 0;
    for (let i = 0; i < n; i++) {
      e += L[i] * L[i] + R[i] * R[i];
      peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    }
    let rms = 10 * Math.log10(e / (2 * n) + 1e-12);
    let gain = 1;
    if ($('levelGame').checked) gain = S.db(TARGET_RMS_DB - rms);
    let limited = false;
    if (peak * gain > 0.98) {
      // Soft-limit the few peaks that would clip.
      limited = true;
      for (const ch of [L, R]) for (let i = 0; i < n; i++) ch[i] = Math.tanh(ch[i] * gain * 1.02) / 1.02;
    } else if (gain !== 1) {
      for (const ch of [L, R]) for (let i = 0; i < n; i++) ch[i] *= gain;
    }
    rms += 20 * Math.log10(gain);
    return { L, R, rms, limited };
  }

  function encodeWav(L, R) {
    const n = L.length, buf = new ArrayBuffer(44 + n * 4), dv = new DataView(buf);
    const text = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    text(0, 'RIFF'); dv.setUint32(4, 36 + n * 4, true); text(8, 'WAVE');
    text(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
    dv.setUint32(24, S.SR, true); dv.setUint32(28, S.SR * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
    text(36, 'data'); dv.setUint32(40, n * 4, true);
    for (let i = 0, o = 44; i < n; i++, o += 4) {
      dv.setInt16(o, Math.max(-1, Math.min(1, L[i])) * 32767, true);
      dv.setInt16(o + 2, Math.max(-1, Math.min(1, R[i])) * 32767, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  let oggEncoder = null;
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src; el.onload = resolve; el.onerror = () => reject(new Error('could not load ' + src));
      document.head.appendChild(el);
    });
  }
  async function encodeOgg(L, R) {
    if (!oggEncoder) {
      toast('Loading the OGG encoder…');
      if (!window.WasmMediaEncoder) await loadScript(OGG_JS);
      oggEncoder = window.WasmMediaEncoder.createEncoder('audio/ogg', OGG_WASM);
    }
    let enc;
    try { enc = await oggEncoder; } catch (err) { oggEncoder = null; throw err; }
    enc.configure({ channels: 2, sampleRate: S.SR, vbrQuality: Number($('oggQ').value) });
    const chunks = [];
    for (let i = 0; i < L.length; i += 8192) chunks.push(enc.encode([L.subarray(i, i + 8192), R.subarray(i, i + 8192)]).slice());
    chunks.push(enc.finalize().slice());
    return new Blob(chunks, { type: 'audio/ogg' });
  }

  const fileName = () => {
    const pick = $('fileName').value;
    const base = pick === 'custom' ? ($('customName').value.trim() || 'rain') : pick;
    return `${base}.${$('format').value}`;
  };

  async function buildFile() {
    const mix = await renderMix();
    const blob = $('format').value === 'ogg' ? await encodeOgg(mix.L, mix.R) : encodeWav(mix.L, mix.R);
    $('exportInfo').textContent = `${fileName()}: ${loopLength().toFixed(1)} s loop, ${mix.rms.toFixed(1)} dB average` +
      (mix.limited ? ', a few peaks softened' : '') + `, ${(blob.size / 1024).toFixed(0)} kB`;
    return blob;
  }

  async function busy(btn, fn) {
    btn.disabled = true;
    try { await fn(); } catch (err) { toast(err.message || String(err), true); } finally { btn.disabled = false; }
  }

  async function download() {
    const blob = await buildFile();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName();
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(`Downloaded ${fileName()}`, false, true);
  }

  let folder = null;
  async function saveToFolder() {
    if (!window.showDirectoryPicker) throw new Error('This browser cannot write to a folder; use Download.');
    if (!folder) {
      folder = await window.showDirectoryPicker({ id: 'rain-beds', mode: 'readwrite' });
      $('folderState').textContent = `Folder: ${folder.name}`;
    }
    const blob = await buildFile();
    const handle = await folder.getFileHandle(fileName(), { create: true });
    const w = await handle.createWritable();
    await w.write(blob);
    await w.close();
    toast(`Saved ${fileName()} in ${folder.name}`, false, true);
  }

  // --- presets ---------------------------------------------------------------

  function snapshot(name) {
    const copy = JSON.parse(JSON.stringify(state));
    copy.name = name;
    for (const id in copy.layers) delete copy.layers[id].solo;
    return copy;
  }
  function applyPreset(preset) {
    const keep = { seconds: state.global.seconds };
    state = merged(preset);
    if (!preset.global || preset.global.seconds === undefined) state.global.seconds = keep.seconds;
    save();
    buildControls();
    updateRoom();
    applyMix();
    rerender(allIds());
    showPresets();
  }
  function showPresets() {
    const list = $('presetList');
    list.innerHTML = '';
    const group = (title, items, own) => {
      const h = document.createElement('div');
      h.className = 'gname';
      h.textContent = title;
      list.appendChild(h);
      items.forEach((p, i) => {
        const row = document.createElement('div');
        row.className = 'pitem' + (p.name === state.name ? ' active' : '');
        row.innerHTML = `<span class="pn"></span>`;
        row.querySelector('.pn').textContent = p.name;
        row.onclick = () => applyPreset(p);
        if (own) {
          const del = document.createElement('button');
          del.className = 'ghost del';
          del.title = 'Delete';
          del.textContent = '✕';
          del.onclick = (ev) => {
            ev.stopPropagation();
            userPresets.splice(i, 1);
            localStorage.setItem(STORE + ':presets', JSON.stringify(userPresets));
            showPresets();
          };
          row.appendChild(del);
        }
        list.appendChild(row);
      });
    };
    group('Built in', BUILT_IN, false);
    if (userPresets.length) group('Yours', userPresets, true);
    $('soundTitle').textContent = state.name;
  }

  // --- controls --------------------------------------------------------------

  function sliderPos(q, value) {
    if (!q.log) return value;
    return Math.log(value / q.min) / Math.log(q.max / q.min);
  }
  function sliderValue(q, pos) {
    if (!q.log) return pos;
    const v = q.min * Math.pow(q.max / q.min, pos);
    return Math.round(v / q.step) * q.step;
  }
  function format(q, v) {
    const digits = q.step >= 1 ? 0 : q.step >= 0.1 ? 1 : 2;
    let text = Number(v).toFixed(v >= 1000 ? 0 : digits);
    if (q.unit === 'Hz' && v >= 1000) text = (v / 1000).toFixed(v >= 10000 ? 1 : 2) + 'k';
    return text + (q.unit ? ' ' + q.unit : '');
  }

  // One slider row; onChange(value) after a move.
  function row(q, value, onChange) {
    const el = document.createElement('div');
    el.className = 'prow' + (q.live ? ' live' : '');
    el.title = q.about || '';
    const label = document.createElement('label');
    label.textContent = q.label;
    const input = document.createElement('input');
    input.type = 'range';
    if (q.log) { input.min = 0; input.max = 1; input.step = 0.001; }
    else { input.min = q.min; input.max = q.max; input.step = q.step; }
    input.value = sliderPos(q, value);
    const out = document.createElement('span');
    out.className = 'val';
    out.textContent = format(q, value);
    input.oninput = () => {
      const v = sliderValue(q, Number(input.value));
      out.textContent = format(q, v);
      onChange(v);
    };
    // Double-click puts it back to its default.
    input.ondblclick = () => {
      input.value = sliderPos(q, q.def);
      input.oninput();
    };
    el.append(label, input, out);
    return el;
  }

  function showLayerLevel(id) {
    const el = document.querySelector(`[data-layer="${id}"] .lvl`);
    const v = voices[id];
    if (el && v && v.rms !== undefined) {
      const at = v.rms + state.layers[id].level;
      el.textContent = isFinite(at) && at > -100 ? `${at.toFixed(0)} dB` : '';
    }
  }

  function buildControls() {
    const g = $('globalBody');
    g.innerHTML = '';
    const lengthQ = { key: 'seconds', label: 'Loop length', min: 6, max: 60, step: 1, def: 24, unit: 's',
      about: 'Longer loops repeat less audibly. 20 to 40 s works well.' };
    g.appendChild(row(lengthQ, state.global.seconds, (v) => {
      state.global.seconds = v; save(); updateRoom(); rerender(allIds()); clearTimeout(restartTimer);
      restartTimer = setTimeout(restartAll, 400);
    }));
    for (const q of S.GLOBAL) {
      g.appendChild(row(q, state.global[q.key], (v) => {
        state.global[q.key] = v;
        save();
        if (q.key === 'roomSize' || q.key === 'roomDamp') updateRoom();
        if (q.live) applyMix();
        else rerender(allIds());
      }));
    }

    const box = $('layers');
    box.innerHTML = '';
    for (const layer of S.LAYERS) {
      const l = state.layers[layer.id];
      const card = document.createElement('section');
      card.className = 'card layer' + (l.on ? '' : ' off');
      card.dataset.layer = layer.id;
      const head = document.createElement('div');
      head.className = 'card-h';
      const on = document.createElement('input');
      on.type = 'checkbox';
      on.checked = l.on;
      on.title = 'On or off';
      on.onchange = () => { l.on = on.checked; card.classList.toggle('off', !l.on); save(); applyMix(); };
      const title = document.createElement('span');
      title.className = 'lname';
      title.textContent = layer.name;
      const lvl = document.createElement('span');
      lvl.className = 'lvl muted small';
      lvl.title = 'Average level of this layer on its own, before the room and master';
      const solo = document.createElement('button');
      solo.className = 'ghost solo' + (l.solo ? ' on' : '');
      solo.textContent = 'Solo';
      solo.title = 'Hear only the layers in solo';
      solo.onclick = () => {
        l.solo = !l.solo;
        solo.classList.toggle('on', l.solo);
        applyMix();
      };
      head.append(on, title, lvl, solo);
      const about = document.createElement('div');
      about.className = 'about muted small';
      about.textContent = layer.about;
      const body = document.createElement('div');
      body.className = 'card-b';
      body.appendChild(about);
      for (const q of layer.params) {
        body.appendChild(row(q, l[q.key], (v) => {
          l[q.key] = v;
          save();
          if (q.live) { applyMix(); showLayerLevel(layer.id); }
          else rerender([layer.id]);
        }));
      }
      card.append(head, body);
      box.appendChild(card);
      showLayerLevel(layer.id);
    }
    $('seed').value = state.global.seed;
  }
  let restartTimer = 0;

  // --- spectrum and meter ------------------------------------------------------

  function draw() {
    requestAnimationFrame(draw);
    const cv = $('spec');
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(document.documentElement);
    g.fillStyle = css.getPropertyValue('--plot-bg');
    g.fillRect(0, 0, w, h);
    const fLo = 30, fHi = 20000, dbLo = -110, dbHi = -20;
    const xOf = (f) => (Math.log(f / fLo) / Math.log(fHi / fLo)) * w;
    const yOf = (d) => h - ((d - dbLo) / (dbHi - dbLo)) * h;
    g.strokeStyle = css.getPropertyValue('--plot-grid');
    g.fillStyle = css.getPropertyValue('--faint');
    g.font = '11px system-ui';
    g.lineWidth = 1;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = xOf(f);
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
      g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 3, h - 4);
    }
    for (let d = -100; d <= -30; d += 20) {
      const y = yOf(d);
      g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
      g.fillText(d + ' dB', 4, y - 3);
    }
    if (!analyser || !playing) return;
    const bins = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(bins);
    g.strokeStyle = css.getPropertyValue('--accent');
    g.lineWidth = 1.6;
    g.beginPath();
    let first = true;
    for (let i = 1; i < bins.length; i++) {
      const f = (i * S.SR) / analyser.fftSize;
      if (f < fLo) continue;
      const x = xOf(f), y = yOf(bins[i]);
      if (first) { g.moveTo(x, y); first = false; } else g.lineTo(x, y);
    }
    g.stroke();
    // Level meter: average over the last ~0.1 s, against the target level.
    const wave = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(wave);
    let e = 0;
    for (const s of wave) e += s * s;
    const rms = 10 * Math.log10(e / wave.length + 1e-12);
    meter = meter === null ? rms : meter * 0.9 + rms * 0.1;
    const m = $('meterFill');
    m.style.width = Math.max(0, Math.min(100, ((meter + 60) / 60) * 100)) + '%';
    $('meterText').textContent = `${meter.toFixed(1)} dB average (target: ${TARGET_RMS_DB} dB)`;
  }
  let meter = null;

  // --- small things ------------------------------------------------------------

  function toast(text, err, ok) {
    const t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : ok ? ' ok' : '');
    t.textContent = text;
    $('toasts').appendChild(t);
    setTimeout(() => t.remove(), err ? 7000 : 3000);
  }

  function wire() {
    $('playBtn').onclick = () => (playing ? stop() : play());
    $('volume').oninput = applyMix;
    $('seed').onchange = () => {
      state.global.seed = Math.max(0, Math.floor(Number($('seed').value) || 0));
      save(); updateRoom(); rerender(allIds());
    };
    $('seedNew').onclick = () => {
      state.global.seed = Math.floor(Math.random() * 100000);
      $('seed').value = state.global.seed;
      save(); updateRoom(); rerender(allIds());
    };
    $('refLoad').onclick = () => $('refFile').click();
    $('refFile').onchange = () => {
      const file = $('refFile').files[0];
      $('refFile').value = '';
      if (file) loadReference(file);
    };
    $('refPlay').onclick = toggleReference;
    $('savePreset').onclick = () => {
      const name = prompt('Name for this preset:', state.name);
      if (!name) return;
      userPresets = userPresets.filter((p) => p.name !== name);
      userPresets.push(snapshot(name));
      state.name = name;
      save();
      localStorage.setItem(STORE + ':presets', JSON.stringify(userPresets));
      showPresets();
    };
    $('exportPresets').onclick = () => {
      const blob = new Blob([JSON.stringify({ current: snapshot(state.name), presets: userPresets }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'rain_presets.json';
      a.click();
    };
    $('importPresets').onclick = () => $('importFile').click();
    $('importFile').onchange = async () => {
      const file = $('importFile').files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const list = Array.isArray(data) ? data : data.presets || [];
        for (const p of list) {
          userPresets = userPresets.filter((q) => q.name !== p.name);
          userPresets.push(p);
        }
        localStorage.setItem(STORE + ':presets', JSON.stringify(userPresets));
        showPresets();
        toast(`Imported ${list.length} preset${list.length === 1 ? '' : 's'}`, false, true);
      } catch (err) { toast('Not a presets file: ' + err.message, true); }
      $('importFile').value = '';
    };
    $('fileName').onchange = () => { $('customName').hidden = $('fileName').value !== 'custom'; };
    $('format').onchange = () => { $('oggQWrap').hidden = $('format').value !== 'ogg'; };
    $('downloadBtn').onclick = () => busy($('downloadBtn'), download);
    $('folderBtn').onclick = () => busy($('folderBtn'), saveToFolder);
    if (!window.showDirectoryPicker) $('folderBtn').hidden = true;
    document.addEventListener('keydown', (ev) => {
      if (ev.code === 'Space' && !(ev.target instanceof HTMLInputElement && ev.target.type !== 'range') &&
          !(ev.target instanceof HTMLSelectElement)) {
        ev.preventDefault();
        playing ? stop() : play();
      }
    });
  }

  wire();
  buildControls();
  showPresets();
  rerender(allIds());
  draw();
  window.RainApp = { state: () => state, voices, renderMix, buildFile, play, stop };
})();
