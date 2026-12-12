/* Rain synthesis for the Rain Generator.
 *
 * Every layer is rendered on its own as a stereo loop of exactly N samples
 * that repeats without a seam: events (drops, plinks, ...) that run past the
 * end wrap round to the start, filters are run over the loop twice and only
 * the second pass is kept (so their state at the start is the one from the
 * end), and every slow modulation does a whole number of cycles per loop.
 *
 * Levels are not applied here: app.js mixes the layers live (level, room
 * send, mute, solo) and renders the final mix with an OfflineAudioContext.
 *
 *   RainSynth.LAYERS          what each layer is and its parameters
 *   RainSynth.render(id, layerParams, globalParams) -> {L, R} Float32Arrays
 *   RainSynth.loopSamples(seconds)
 */
(function () {
  'use strict';
  const SR = 44100;
  const BLOCK = 256;

  // Each parameter: key, label, min, max, step, def, unit; log: slider is
  // logarithmic; live: changes only the mix (no new render needed).
  const LEVEL = (def) => ({ key: 'level', label: 'Level', min: -40, max: 6, step: 0.5, def, unit: 'dB', live: true });
  const ROOM = (def) => ({ key: 'room', label: 'Room', min: 0, max: 1, step: 0.01, def, live: true });
  const SPREAD = (def) => ({ key: 'spread', label: 'Stereo spread', min: 0, max: 1, step: 0.01, def });
  const RATE = (def, max, log = true) => ({ key: 'rate', label: 'Per second', min: max > 50 ? 1 : 0.05, max, step: 0.01, def, log });

  const LAYERS = [
    {
      id: 'wash', name: 'Steady rain', on: true,
      about: 'The hiss of countless far drops: filtered noise that swells and flutters.',
      params: [
        LEVEL(-6),
        { key: 'lowcut', label: 'Low cut', min: 40, max: 3000, step: 1, def: 350, unit: 'Hz', log: true },
        { key: 'highcut', label: 'High cut', min: 1000, max: 18000, step: 10, def: 8500, unit: 'Hz', log: true },
        { key: 'color', label: 'Darker (pink)', min: 0, max: 1, step: 0.01, def: 0.6 },
        { key: 'flutter', label: 'Flutter', min: 0, max: 1, step: 0.01, def: 0.25 },
        { key: 'flutterSpeed', label: 'Flutter speed', min: 2, max: 60, step: 0.5, def: 14, unit: 'Hz', log: true },
        { key: 'width', label: 'Width', min: 0, max: 1, step: 0.01, def: 0.85 },
        ROOM(0.15),
      ],
    },
    {
      id: 'drops', name: 'Drops', on: true,
      about: 'Single drops close by, on hard ground and stones: a short ping and a click.',
      params: [
        LEVEL(-8), RATE(22, 400),
        { key: 'pitchLo', label: 'Pitch low', min: 300, max: 12000, step: 10, def: 1800, unit: 'Hz', log: true },
        { key: 'pitchHi', label: 'Pitch high', min: 300, max: 12000, step: 10, def: 6000, unit: 'Hz', log: true },
        { key: 'decay', label: 'Ring', min: 1, max: 60, step: 0.5, def: 6, unit: 'ms', log: true },
        { key: 'chirp', label: 'Pitch drop', min: 0, max: 0.8, step: 0.01, def: 0.2 },
        { key: 'click', label: 'Click', min: 0, max: 1, step: 0.01, def: 0.35 },
        { key: 'vary', label: 'Loudness varies', min: 0, max: 36, step: 0.5, def: 18, unit: 'dB' },
        { key: 'close', label: 'Closeness', min: 0, max: 1, step: 0.01, def: 0.6 },
        SPREAD(0.9), ROOM(0.3),
      ],
    },
    {
      id: 'patter', name: 'Leaves and grass', on: true,
      about: 'A dense patter of tiny ticks on leaves and grass blades.',
      params: [
        LEVEL(-10), RATE(600, 4000),
        { key: 'bright', label: 'Brightness', min: 800, max: 12000, step: 10, def: 4500, unit: 'Hz', log: true },
        { key: 'focus', label: 'Focus', min: 0.3, max: 6, step: 0.05, def: 1.2, log: true },
        { key: 'decay', label: 'Tick length', min: 0.3, max: 12, step: 0.1, def: 2, unit: 'ms', log: true },
        { key: 'vary', label: 'Loudness varies', min: 0, max: 36, step: 0.5, def: 14, unit: 'dB' },
        SPREAD(1), ROOM(0.2),
      ],
    },
    {
      id: 'plinks', name: 'On water', on: true,
      about: 'Drops falling into a puddle or lake: little bubbles that rise in pitch.',
      params: [
        LEVEL(-18), RATE(6, 200),
        { key: 'pitchLo', label: 'Pitch low', min: 200, max: 8000, step: 10, def: 900, unit: 'Hz', log: true },
        { key: 'pitchHi', label: 'Pitch high', min: 200, max: 8000, step: 10, def: 2600, unit: 'Hz', log: true },
        { key: 'rise', label: 'Rise', min: 0, max: 2, step: 0.01, def: 0.6 },
        { key: 'decay', label: 'Ring', min: 2, max: 120, step: 0.5, def: 22, unit: 'ms', log: true },
        { key: 'vary', label: 'Loudness varies', min: 0, max: 36, step: 0.5, def: 15, unit: 'dB' },
        SPREAD(0.8), ROOM(0.4),
      ],
    },
    {
      id: 'canvas', name: 'On canvas', on: false,
      about: 'Drops on the tent: soft, low thuds with a little fabric rustle.',
      params: [
        LEVEL(-12), RATE(30, 400),
        { key: 'tone', label: 'Tone', min: 80, max: 1500, step: 1, def: 380, unit: 'Hz', log: true },
        { key: 'decay', label: 'Length', min: 3, max: 80, step: 0.5, def: 16, unit: 'ms', log: true },
        { key: 'texture', label: 'Rustle', min: 0, max: 1, step: 0.01, def: 0.4 },
        { key: 'vary', label: 'Loudness varies', min: 0, max: 36, step: 0.5, def: 12, unit: 'dB' },
        SPREAD(0.5), ROOM(0.1),
      ],
    },
    {
      id: 'drips', name: 'Tree drips', on: true,
      about: 'Big, slow drops from leaves and branches, with a little splash.',
      params: [
        LEVEL(-14), RATE(0.8, 12),
        { key: 'pitchLo', label: 'Pitch low', min: 150, max: 5000, step: 5, def: 500, unit: 'Hz', log: true },
        { key: 'pitchHi', label: 'Pitch high', min: 150, max: 5000, step: 5, def: 1600, unit: 'Hz', log: true },
        { key: 'decay', label: 'Ring', min: 3, max: 120, step: 0.5, def: 30, unit: 'ms', log: true },
        { key: 'splash', label: 'Splash', min: 0, max: 1, step: 0.01, def: 0.35 },
        SPREAD(1), ROOM(0.6),
      ],
    },
    {
      id: 'rumble', name: 'Low rumble', on: true,
      about: 'The deep roar of heavy rain over a wide area. Follows the swell.',
      params: [
        LEVEL(-16),
        { key: 'cutoff', label: 'Cutoff', min: 30, max: 600, step: 1, def: 150, unit: 'Hz', log: true },
        { key: 'width', label: 'Width', min: 0, max: 1, step: 0.01, def: 0.3 },
        ROOM(0),
      ],
    },
  ];

  // Settings for the whole sound. live: changes only the mix.
  const GLOBAL = [
    { key: 'intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, def: 0.5,
      about: 'Drizzle to downpour: more events in every layer, louder hiss and rumble.' },
    { key: 'swell', label: 'Swell', min: 0, max: 1, step: 0.01, def: 0.3,
      about: 'How much the rain comes and goes in waves (all layers).' },
    { key: 'swellCycles', label: 'Swells per loop', min: 1, max: 8, step: 1, def: 2 },
    { key: 'roomSize', label: 'Room size', min: 0.2, max: 4, step: 0.05, def: 1.2, unit: 's', live: true, log: true },
    { key: 'roomDamp', label: 'Room dark', min: 0, max: 1, step: 0.01, def: 0.5, live: true },
    { key: 'highcut', label: 'Master high cut', min: 2000, max: 20000, step: 10, def: 16000, unit: 'Hz', live: true, log: true },
    { key: 'master', label: 'Master', min: -24, max: 12, step: 0.5, def: 0, unit: 'dB', live: true },
  ];

  // --- helpers -------------------------------------------------------------

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashSeed(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  const db = (d) => Math.pow(10, d / 20);
  const logLerp = (a, b, t) => Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * t);

  function loopSamples(seconds) {
    return Math.max(BLOCK * 8, Math.round((seconds * SR) / BLOCK) * BLOCK);
  }

  // RBJ biquad coefficients.
  function biquad(type, f, q) {
    const w = (2 * Math.PI * Math.min(f, SR * 0.49)) / SR;
    const cs = Math.cos(w), sn = Math.sin(w), alpha = sn / (2 * q);
    let b0, b1, b2;
    if (type === 'lp') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; }
    else if (type === 'hp') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; }
    else { b0 = alpha; b1 = 0; b2 = -alpha; } // band pass, 0 dB peak
    const a0 = 1 + alpha;
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cs) / a0, a2: (1 - alpha) / a0 };
  }
  // Filters x in place as a loop: once to settle, then again for real.
  function filterLoop(x, c) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const n = x.length;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        const xi = x[i];
        const y = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1; x1 = xi; y2 = y1; y1 = y;
        if (pass === 1) x[i] = y;
      }
    }
  }
  function filterBoth(s, c) { filterLoop(s.L, c); filterLoop(s.R, c); }

  // How strong the rain is at each moment of the loop, 1 +- swell; a whole
  // number of slow waves per loop, the same for every layer.
  function swellCurve(n, g, seed) {
    const rand = mulberry32(hashSeed('swell' + seed));
    const c = Math.max(1, Math.round(g.swellCycles));
    const p1 = rand() * Math.PI * 2, p2 = rand() * Math.PI * 2, p3 = rand() * Math.PI * 2;
    const blocks = n / BLOCK;
    const out = new Float32Array(blocks);
    for (let b = 0; b < blocks; b++) {
      const t = (b / blocks) * Math.PI * 2;
      const m = 0.55 * Math.sin(c * t + p1) + 0.3 * Math.sin((2 * c + 1) * t + p2) + 0.15 * Math.sin((3 * c + 2) * t + p3);
      out[b] = Math.max(0.05, 1 + g.swell * 0.85 * m);
    }
    return out;
  }
  const swellAt = (curve, i) => curve[(i / BLOCK) | 0];

  // How much the intensity multiplies the number of events: 0.15x to 3x.
  const rateFactor = (g) => Math.pow(20, g.intensity - 0.5) * (0.4 + 0.6 * Math.min(1, g.intensity * 4));

  function pan(p) {
    const a = ((p + 1) * Math.PI) / 4;
    return [Math.cos(a), Math.sin(a)];
  }

  // Places events at random over the loop, more where the swell is up.
  // Calls make(start, rand) for each.
  function scatter(n, rate, curve, rand, make) {
    const seconds = n / SR;
    let peak = 0;
    for (let i = 0; i < curve.length; i++) peak = Math.max(peak, curve[i]);
    const tries = Math.round(rate * seconds * peak);
    for (let k = 0; k < tries; k++) {
      const start = (rand() * n) | 0;
      if (rand() * peak > swellAt(curve, start)) continue;
      make(start);
    }
  }

  // Adds samples of one event, generated by fn(k) for k < len, panned.
  function addEvent(s, start, len, gain, p, fn) {
    const n = s.L.length;
    const [gl, gr] = pan(p);
    const L = s.L, R = s.R;
    for (let k = 0; k < len; k++) {
      const v = fn(k) * gain;
      const i = (start + k) % n;
      L[i] += v * gl;
      R[i] += v * gr;
    }
  }

  // --- layers ----------------------------------------------------------------

  const RENDER = {
    wash(n, p, g, rand, curve) {
      const s = { L: new Float32Array(n), R: new Float32Array(n) };
      // Pink noise (Kellet), mixed with white by colour; L and R share a part.
      const pink = () => {
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        return (w) => {
          b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
          b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
          const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926;
          return out * 0.11;
        };
      };
      const pl = pink(), pr = pink(), pc = pink();
      const shared = 1 - p.width, own = Math.sqrt(1 - shared * shared);
      for (let i = 0; i < n; i++) {
        const wc = rand() * 2 - 1, wl = rand() * 2 - 1, wr = rand() * 2 - 1;
        const c = (1 - p.color) * wc + p.color * pc(wc) * 3;
        const l = (1 - p.color) * wl + p.color * pl(wl) * 3;
        const r = (1 - p.color) * wr + p.color * pr(wr) * 3;
        s.L[i] = shared * c + own * l;
        s.R[i] = shared * c + own * r;
      }
      filterBoth(s, biquad('hp', p.lowcut, 0.707));
      filterBoth(s, biquad('hp', p.lowcut, 0.707));
      filterBoth(s, biquad('lp', p.highcut, 0.707));
      // Flutter: fast random wobble of loudness, as a loop of control points.
      const step = Math.max(1, Math.round(SR / p.flutterSpeed / 2));
      const points = Math.max(4, Math.round(n / step));
      const ctrl = new Float32Array(points);
      for (let k = 0; k < points; k++) ctrl[k] = rand() * 2 - 1;
      const gain = 0.25 * (0.55 + 0.9 * g.intensity);
      for (let i = 0; i < n; i++) {
        const f = (i / n) * points, k = f | 0, t = f - k;
        const sm = t * t * (3 - 2 * t);
        const w = ctrl[k] * (1 - sm) + ctrl[(k + 1) % points] * sm;
        const m = gain * swellAt(curve, i) * Math.max(0, 1 + p.flutter * 0.7 * w);
        s.L[i] *= m; s.R[i] *= m;
      }
      return s;
    },

    drops(n, p, g, rand, curve) {
      const s = { L: new Float32Array(n), R: new Float32Array(n) };
      const lo = Math.min(p.pitchLo, p.pitchHi), hi = Math.max(p.pitchLo, p.pitchHi);
      scatter(n, p.rate * rateFactor(g), curve, rand, (start) => {
        const f0 = logLerp(lo, hi, rand());
        const tau = (p.decay / 1000) * (0.6 + 0.8 * rand());
        const len = Math.min(n, Math.ceil(tau * 5 * SR));
        const amp = db(-rand() * p.vary);
        let ph = rand() * 6.283;
        addEvent(s, start, len, amp, (rand() * 2 - 1) * p.spread, (k) => {
          const t = k / SR;
          const env = Math.exp(-t / tau) * Math.min(1, k / 6);
          ph += (2 * Math.PI * f0 * (1 - p.chirp * Math.min(1, t / (3 * tau)))) / SR;
          const click = p.click * (rand() * 2 - 1) * Math.exp(-t / 0.0007);
          return env * Math.sin(ph) * (1 - p.click * 0.6) + click;
        });
      });
      filterBoth(s, biquad('lp', logLerp(1200, 18000, p.close), 0.707));
      filterBoth(s, biquad('hp', 120, 0.707));
      return s;
    },

    patter(n, p, g, rand, curve) {
      const s = { L: new Float32Array(n), R: new Float32Array(n) };
      scatter(n, p.rate * rateFactor(g), curve, rand, (start) => {
        const tau = (p.decay / 1000) * (0.5 + rand());
        const len = Math.min(n, Math.ceil(tau * 5 * SR));
        const amp = 0.45 * db(-rand() * p.vary);
        addEvent(s, start, len, amp, (rand() * 2 - 1) * p.spread, (k) =>
          (rand() * 2 - 1) * Math.exp(-k / SR / tau) * Math.min(1, k / 3));
      });
      filterBoth(s, biquad('bp', p.bright, p.focus));
      filterBoth(s, biquad('hp', 200, 0.707));
      // A band pass at 0 dB peak loses much of the energy; make it up.
      const makeUp = 1.5 + 0.8 * p.focus;
      for (let i = 0; i < n; i++) { s.L[i] *= makeUp; s.R[i] *= makeUp; }
      return s;
    },

    plinks(n, p, g, rand, curve) {
      const s = { L: new Float32Array(n), R: new Float32Array(n) };
      const lo = Math.min(p.pitchLo, p.pitchHi), hi = Math.max(p.pitchLo, p.pitchHi);
      scatter(n, p.rate * rateFactor(g), curve, rand, (start) => {
        const f0 = logLerp(lo, hi, rand());
        const tau = (p.decay / 1000) * (0.6 + 0.8 * rand());
        const len = Math.min(n, Math.ceil(tau * 5 * SR));
        const amp = 0.7 * db(-rand() * p.vary);
        let ph = 0;
        addEvent(s, start, len, amp, (rand() * 2 - 1) * p.spread, (k) => {
          const t = k / SR;
          ph += (2 * Math.PI * f0 * (1 + p.rise * t / tau)) / SR;
          return Math.sin(ph) * Math.exp(-t / tau) * Math.min(1, k / 20);
        });
      });
      return s;
    },

    canvas(n, p, g, rand, curve) {
      const s = { L: new Float32Array(n), R: new Float32Array(n) };
      scatter(n, p.rate * rateFactor(g), curve, rand, (start) => {
        const f = p.tone * (0.85 + 0.3 * rand());
        const tau = (p.decay / 1000) * (0.7 + 0.6 * rand());
        const len = Math.min(n, Math.ceil(tau * 5 * SR));
        const amp = 0.8 * db(-rand() * p.vary);
        addEvent(s, start, len, amp, (rand() * 2 - 1) * p.spread, (k) => {
          const t = k / SR;
          const body = Math.sin(2 * Math.PI * f * t) * Math.exp(-t / tau) * Math.min(1, k / 30);
          const rustle = (rand() * 2 - 1) * Math.exp(-t / (tau * 0.35));
          return (1 - p.texture) * body + p.texture * rustle * 0.7;
        });
      });
      filterBoth(s, biquad('lp', p.tone * 5, 0.707));
      return s;
    },

    drips(n, p, g, rand, curve) {
      const s = { L: new Float32Array(n), R: new Float32Array(n) };
      const lo = Math.min(p.pitchLo, p.pitchHi), hi = Math.max(p.pitchLo, p.pitchHi);
      // Drips do not come in waves as much: half the swell.
      const calm = curve.map((v) => 1 + (v - 1) * 0.5);
      scatter(n, p.rate * Math.sqrt(rateFactor(g)), calm, rand, (start) => {
        const f0 = logLerp(lo, hi, rand());
        const tau = (p.decay / 1000) * (0.7 + 0.6 * rand());
        const len = Math.min(n, Math.ceil(tau * 5 * SR));
        const amp = 0.9 * db(-rand() * 10);
        let ph = 0;
        addEvent(s, start, len, amp, (rand() * 2 - 1) * p.spread, (k) => {
          const t = k / SR;
          ph += (2 * Math.PI * f0 * (1 + 0.5 * t / tau)) / SR;
          const tone = Math.sin(ph) * Math.exp(-t / tau) * Math.min(1, k / 12);
          const splash = p.splash * (rand() * 2 - 1) * Math.exp(-t / 0.006) * Math.min(1, k / 4);
          return tone * (1 - p.splash * 0.4) + splash;
        });
      });
      filterBoth(s, biquad('hp', 150, 0.707));
      return s;
    },

    rumble(n, p, g, rand, curve) {
      const s = { L: new Float32Array(n), R: new Float32Array(n) };
      const shared = 1 - p.width, own = Math.sqrt(1 - shared * shared);
      for (let i = 0; i < n; i++) {
        const c = rand() * 2 - 1;
        s.L[i] = shared * c + own * (rand() * 2 - 1);
        s.R[i] = shared * c + own * (rand() * 2 - 1);
      }
      filterBoth(s, biquad('lp', p.cutoff, 0.707));
      filterBoth(s, biquad('lp', p.cutoff, 0.707));
      filterBoth(s, biquad('hp', 25, 0.707));
      // Louder with intensity; makes up for the narrow band.
      const gain = 4 * Math.sqrt(300 / p.cutoff) * (0.3 + 1.4 * g.intensity * g.intensity);
      for (let i = 0; i < n; i++) {
        const m = gain * swellAt(curve, i);
        s.L[i] *= m; s.R[i] *= m;
      }
      return s;
    },
  };

  function values(spec, given) {
    const out = {};
    for (const q of spec) out[q.key] = given && typeof given[q.key] === 'number' ? given[q.key] : q.def;
    return out;
  }

  /** One layer as a seamless stereo loop of g.seconds. */
  function render(id, layerParams, globalParams) {
    const layer = LAYERS.find((l) => l.id === id);
    const p = values(layer.params, layerParams);
    const g = values(GLOBAL, globalParams);
    g.seconds = globalParams.seconds;
    g.seed = globalParams.seed;
    const n = loopSamples(g.seconds);
    const curve = swellCurve(n, g, g.seed);
    const rand = mulberry32(hashSeed(id + ':' + g.seed));
    return RENDER[id](n, p, g, rand, curve);
  }

  /** A stereo room impulse response, t60 seconds long, darker with damp. */
  function impulse(t60, damp, seed) {
    const n = Math.max(256, Math.round(t60 * SR));
    const rand = mulberry32(hashSeed('room' + seed));
    const L = new Float32Array(n), R = new Float32Array(n);
    let l = 0, r = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const env = Math.pow(10, (-3 * t) / t60) * Math.min(1, i / (SR * 0.004));
      // Gets darker as it fades: a one-pole low pass that closes over time.
      const a = Math.min(0.97, damp * 0.6 + damp * 0.35 * (t / t60));
      l = a * l + (1 - a) * (rand() * 2 - 1);
      r = a * r + (1 - a) * (rand() * 2 - 1);
      L[i] = l * env; R[i] = r * env;
    }
    let e = 0;
    for (let i = 0; i < n; i++) e += L[i] * L[i] + R[i] * R[i];
    const norm = 1 / Math.sqrt(e / 2 + 1e-9);
    for (let i = 0; i < n; i++) { L[i] *= norm; R[i] *= norm; }
    return { L, R };
  }

  window.RainSynth = { SR, LAYERS, GLOBAL, render, impulse, loopSamples, values, db };
})();
