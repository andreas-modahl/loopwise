/*
 * viewer.js - the 3D view of the knitting (global THREE r159, WebGL 2).
 *
 * How the yarn is drawn. yarn.js gives a centreline with frames, a fixed number of samples per stitch. That goes to the
 * GPU as one float texture; the tube around it is made in the vertex shader from an instanced template, one instance per
 * stitch. So a new pose (tugging the fabric) only uploads the centreline, playback only changes instance counts, and
 * each block of 256 stitches picks its own level of detail and is culled on its own.
 *
 * Loops that are on a needle are drawn by a second, small mesh whose centreline is bent over the needle on the CPU.
 *
 * Light: one soft key light that travels with the camera, with its own shadow map fitted to what is in view, a hemisphere
 * of ambient light, occlusion worked out from how deep in the fabric a point lies, and a sheen for the wool's halo.
 * Everything is drawn on demand.
 */
(function () {
  'use strict';
  const KNIT = globalThis.KNIT = globalThis.KNIT || {};

  const CHUNK = 256, TEXW = 2048, FOV = 30, DEG = Math.PI / 180;
  // size of a stitch in pixels from which a level applies, rings per stitch (as a share of the samples, or a number), sides
  const LODS = [{ px: 125, share: 2, radial: 16 }, { px: 30, share: 1, radial: 12 }, { px: 20, rings: 20, radial: 8 }, { px: 9, rings: 17, radial: 6 }, { px: 0, rings: 13, radial: 5 }];
  const SHADOW_LOD = { rings: 14, radial: 5 };
  const HAIRS = 30, HAIR_SEG = 4;

  /* ------------------------------------------------------------------ colour modes */

  const KINDS = [
    { key: 'knit', label: 'Knit', color: '#e8dcc4' }, { key: 'purl', label: 'Purl', color: '#8fa3b8' },
    { key: 'dec', label: 'Decrease', color: '#d1495b' }, { key: 'inc', label: 'Increase', color: '#3f9b6e' },
    { key: 'yo', label: 'Yarn over', color: '#2fb5c9' }, { key: 'cable', label: 'Cable', color: '#e39a2d' },
    { key: 'twist', label: 'Twisted', color: '#a86bc4' }, { key: 'slip', label: 'Slipped', color: '#6d72d6' }, { key: 'bobble', label: 'Bobble', color: '#ee7fae' },
    { key: 'brioche', label: 'Brioche', color: '#7a5c45' }, { key: 'wrap', label: 'Wrapped', color: '#5c5a6b' },
    { key: 'cast', label: 'Cast on, picked up', color: '#4b6a53' }, { key: 'bind', label: 'Bound off', color: '#3b3a44' },
  ];
  const KIND_NO = {}; KINDS.forEach((k, i) => { KIND_NO[k.key] = i; });
  const TENSION = ['#2b62c9', '#8fb3e0', '#efe6d6', '#ee9a62', '#c8213a'];

  function kindOf(sim, i) {
    const F = KNIT.F;
    if (sim.layer[i]) return KIND_NO.cable;
    if (sim.flags[i] & F.PASSED) return KIND_NO.slip;
    switch (sim.type[i]) {
      case 1: return KIND_NO.purl; case 2: case 8: return KIND_NO.cast; case 3: return KIND_NO.yo; case 4: return KIND_NO.dec; case 5: return KIND_NO.inc;
      case 6: return KIND_NO.slip; case 7: return KIND_NO.bind; case 9: return KIND_NO.bobble; case 10: return KIND_NO.wrap; case 11: return KIND_NO.twist; case 12: return KIND_NO.brioche;
      default: return sim.flags[i] & F.TWISTED ? KIND_NO.twist : sim.face[i] < 0 ? KIND_NO.purl : KIND_NO.knit;
    }
  }
  /* What the colours mean: [{label, color, count?}]. For 'stitch' only the kinds that occur in sim, if one is given. */
  KNIT.modeLegend = function (mode, sim) {
    if (mode === 'tension') return [['Squeezed', 0], ['Relaxed', 2], ['Stretched', 4]].map(([label, i]) => ({ label, color: TENSION[i] }));
    if (mode === 'stitch') {
      if (!sim) return KINDS.map(({ label, color }) => ({ label, color }));
      const count = new Array(KINDS.length).fill(0);
      for (let i = 0; i < sim.n; i++) count[kindOf(sim, i)]++;
      return KINDS.map(({ label, color }, i) => ({ label, color, count: count[i] })).filter(k => k.count);
    }
    return ((sim && sim.program && sim.program.yarns) || []).map(y => ({ label: y.name || 'Yarn ' + y.id, color: y.color }));
  };
  KNIT.STITCH_LEGEND = KINDS.map(({ label, color }) => ({ label, color }));
  KNIT.TENSION_COLORS = TENSION.slice();

  function hexRgb(hex) {
    let s = String(hex || '').trim().replace('#', '');
    if (/^[0-9a-f]{3}$/i.test(s)) s = s.replace(/./g, '$&$&');
    const v = /^[0-9a-f]{6}/i.test(s) ? parseInt(s.slice(0, 6), 16) : 0xcfc6b8;
    return [v >> 16 & 255, v >> 8 & 255, v & 255];
  }

  /* ------------------------------------------------------------------ shaders */

  const DECODE = `
    vec3 octDecode(vec2 e) {
      vec3 v = vec3(e, 1.0 - abs(e.x) - abs(e.y)); float t = max(-v.z, 0.0);
      v.x += v.x >= 0.0 ? -t : t; v.y += v.y >= 0.0 ? -t : t; return normalize(v);
    }`;

  // position = (ring 0..1, cos, sin); aInst = (slot in the path texture, stitch id); aPart = how much of the slot exists
  const YARN_VERT = `
    precision highp float; precision highp int; precision highp sampler2D;
    uniform sampler2D tPath; uniform sampler2D tStitch; uniform int uRings; uniform mat4 uCast; uniform float uShrink;
    attribute vec2 aInst;
    #ifdef PART
      attribute float aPart;
    #endif
    varying vec3 vN, vT, vFab, vW; varying float vDepth, vU, vV, vMark; varying vec3 vCol; varying float vSeed;
    ${DECODE}
    vec4 px(int i) { return texelFetch(tPath, ivec2(i & ${TEXW - 1}, i >> 11), 0); }
    void main() {
      int slot = int(aInst.x + 0.5), id = int(aInst.y + 0.5);
      vec4 st = texelFetch(tStitch, ivec2(id & ${TEXW - 1}, id >> 11), 0);
      float ring = position.x * float(uRings - 1);
      float open = 1.0;
      #ifdef PART
        float end = aPart * float(uRings - 1);
        open = aPart >= 1.0 ? 1.0 : 1.0 - step(end + 0.999, ring); ring = min(ring, end); st.a = max(st.a, 0.4);
      #endif
      int j = int(floor(ring + 0.001)); float f = ring - float(j); if (f < 0.002) f = 0.0;
      int o = (slot * uRings + j) * 3; int q = f > 0.0 ? o + 3 : o;
      vec4 a = px(o), b0 = px(o + 1), c0 = px(o + 2);
      vec3 T = octDecode(b0.xy), F = octDecode(b0.zw), N = octDecode(c0.xy);
      if (f > 0.0) { 
        // between two samples: a cubic through both, along their tangents
        vec4 a1 = px(q), b1 = px(q + 1), c1 = px(q + 2); vec3 T1 = octDecode(b1.xy); float l = distance(a.xyz, a1.xyz), g = 1.0 - f;
        a = vec4(a.xyz * (1.0 + 2.0 * f) * g * g + T * l * f * g * g + a1.xyz * f * f * (3.0 - 2.0 * f) - T1 * l * f * f * g, mix(a.w, a1.w, f));
        T = normalize(mix(T, T1, f)); F = normalize(mix(F, octDecode(b1.zw), f)); N = normalize(mix(N, octDecode(c1.xy), f)); c0.zw = mix(c0.zw, c1.zw, f); }
      F = normalize(F - T * dot(F, T));
      vec3 B = cross(T, F), n = F * position.y + B * position.z;
      float r = a.w * sqrt(open) * uShrink;
      vec3 p = a.xyz + n * r;
      vN = n; vT = T; vFab = N; vW = p; vDepth = c0.z; vV = c0.w; vSeed = fract(float(id) * 0.61803);
      vU = uv.x; vCol = pow(st.rgb, vec3(2.2)); vMark = st.a;
      gl_Position = st.a < 0.1 ? vec4(2.0, 2.0, 2.0, 1.0) :
      #ifdef CAST
        uCast * vec4(p, 1.0);
      #else
        projectionMatrix * viewMatrix * vec4(p, 1.0);
      #endif
    }`;

  // Shared by the yarn, the needles and the floor.
  const LIGHT = `
    precision highp float; precision highp sampler2D;
    uniform sampler2D tShadow; uniform mat4 uShadowM; uniform vec3 uKey, uUp; uniform vec2 uShadowTexel; // 1/size, world units per texel
    uniform vec3 uBg; uniform float uShadowDepth;
    // Crisp where the caster is near (loop on loop), soft where it is far (one side of a hat on the other).
    float shadowAt(vec3 w, vec3 n) {
      vec4 q = uShadowM * vec4(w + n * uShadowTexel.y * 1.6, 1.0); vec3 s = q.xyz * 0.5 + 0.5;
      if (s.x <= 0.0 || s.x >= 1.0 || s.y <= 0.0 || s.y >= 1.0 || s.z >= 1.0) return 1.0;
      vec2 g = s.xy / uShadowTexel.x - 0.5, i = floor(g), f = g - i; float z = s.z - 0.012 / uShadowDepth, sum = 0.0, tot = 0.0;
      for (int y = -1; y <= 2; y++) for (int x = -1; x <= 2; x++) {
        vec2 d = abs(vec2(float(x), float(y)) - f), k = max(vec2(0.0), 2.0 - d); float w2 = k.x * k.y;
        float occ = textureLod(tShadow, (i + vec2(float(x), float(y)) + 0.5) * uShadowTexel.x, 0.0).r;
        sum += w2 * step(z, occ); tot += w2;
      }
      float crisp = sum / tot, reach = 1.1 * uShadowTexel.x / uShadowTexel.y;           // 1.1 cm in map units
      float an = 6.2832 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))), far = 0.0, m = 0.0;
      for (int k = 0; k < 8; k++) { float t = an + 2.39996 * float(k), r = sqrt((float(k) + 0.5) / 8.0); float occ = textureLod(tShadow, s.xy + vec2(cos(t), sin(t)) * r * reach, 0.0).r; if (occ < z) { far += z - occ; m++; } }
      if (m < 0.5) return crisp;
      float pen = clamp(far / m * uShadowDepth * 0.16 - 0.10, 0.0, 1.1) / 1.1; if (pen <= 0.02) return crisp;
      float soft = 0.0, z2 = z - 0.10 / uShadowDepth;
      for (int k = 0; k < 14; k++) { float t = an + 2.39996 * float(k), r = sqrt((float(k) + 0.5) / 14.0); soft += step(z2, textureLod(tShadow, s.xy + vec2(cos(t), sin(t)) * r * reach * pen, 0.0).r); }
      return mix(crisp, soft / 14.0, smoothstep(0.02, 0.15, pen));
    }
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
    vec3 finish(vec3 c) {                                    // soft shoulder, then sRGB, then dither
      c = max(c, 0.0); c = mix(c, 1.0 - exp(-(c - 0.7) / 0.3) * 0.3, step(0.7, c));
      c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
      return c + (hash(gl_FragCoord.xy) - 0.5) / 255.0;
    }`;

  const YARN_FRAG = LIGHT + `
    uniform float uHi, uYarnR; uniform vec3 uHiCol;    // uYarnR: nominal radius; the twist must not depend on the local one
    varying vec3 vN, vT, vFab, vW; varying float vDepth, vU, vV, vMark; varying vec3 vCol; varying float vSeed;
    const float PLIES = 4.0;
    void main() {
      vec3 n = normalize(vN), T = normalize(vT), V = normalize(cameraPosition - vW), C = cross(T, n);
      // three plies wound round each other, each made of fine fibres
      float lead = uYarnR * 8.5, phase = PLIES * (vU + vV / lead), fw = fwidth(phase), near = 1.0 - smoothstep(0.10, 0.42, fw);
      float s = 2.0 * (fract(phase) - 0.5), ply = floor(phase);
      vec3 across = normalize(C / 6.2832 + T * (uYarnR / lead));
      float along = (vV - vU * uYarnR) / uYarnR;
      float fine = 1.0 - smoothstep(0.03, 0.14, fw);
      float fib = noise(vec2(phase * 11.0, along * 0.5 + ply * 7.0)), fib2 = noise(vec2(phase * 37.0 + 5.0, along * 1.3));
      n = normalize(n + across * (s * abs(s) * 0.62 * near + (fib - 0.5) * 0.8 * fine + (fib2 - 0.5) * 0.75 * fine));
      float groove = 1.0 - 0.42 * near * smoothstep(0.55, 1.0, abs(s));

      // occlusion from the depth inside the fabric: strands at the back are shaded by the ones in front
      vec3 N = normalize(vFab); float side = dot(normalize(vN), N), h = vDepth + side * 0.5;
      float ao = 1.0;
      if (vDepth < 50.0) {
        float front = smoothstep(-0.95, 0.95, h), back = smoothstep(-0.55, 1.30, -h);
        ao = mix(back, front, smoothstep(-0.55, 0.55, side + dot(V, N) * 0.35));
      }
      ao = mix(0.10, 1.0, ao) * groove;
      if (vDepth < 50.0) ao *= 1.0 + 0.18 * smoothstep(1.2, 2.0, h);          // a bobble stands clear of its neighbours and sees more of the sky

      float shade = shadowAt(vW, normalize(vN));
      // the lie of the fabric counts as well as the roundness of the strand, so bobbles, ropes and folds read as shapes
      float nl = dot(normalize(n + N * (dot(V, N) < 0.0 ? -0.45 : 0.45)), uKey), key = max(0.0, (nl + 0.22) / 1.22); key *= key * 0.35 + 0.65;
      float direct = key * mix(0.0, 1.0, min(shade, smoothstep(-0.25, 0.15, dot(vN, uKey)))) * mix(0.45, 1.0, ao);
      float sky = 0.5 + 0.5 * dot(n, uUp), fill = max(0.0, dot(n, V)) * 0.5 + 0.5;
      vec3 alb = vCol * (0.84 + 0.32 * mix(0.5, 0.45 * fib + 0.55 * fib2, fine)) * (0.97 + 0.06 * vSeed);
      // light that bounces inside deep wool takes on its colour, so shade is richer rather than grey
      vec3 deep = pow(max(alb, 0.002), vec3(1.0 + 0.45 * (1.0 - ao)));
      vec3 col = deep * (direct * vec3(1.02, 0.99, 0.94) * 1.22 + ao * mix(vec3(0.36, 0.35, 0.37), vec3(0.53, 0.55, 0.59), sky) * fill);
      float rim = pow(1.0 - max(0.0, dot(n, V)), 3.0);
      col += (alb * 0.75 + 0.035) * rim * ao * (0.25 + 0.75 * direct) * 0.75;

      if (uHi > 0.0) {
        float on = step(0.8, vMark), l = dot(col, vec3(0.3, 0.5, 0.2));
        col = mix(mix(col, mix(vec3(l), uBg, 0.22), 0.42 * uHi), mix(col, uHiCol * (0.12 + l), 0.42 * uHi) + uHiCol * rim * 0.6 * uHi, on);
      }
      gl_FragColor = vec4(finish(col), 1.0);
    }`;

  // Stray fibres: a few bent hairs per stitch, close up only.
  const HAIR_VERT = `
    precision highp float; precision highp int; precision highp sampler2D;
    uniform sampler2D tPath; uniform sampler2D tStitch; uniform int uRings; uniform vec3 uKey; uniform float uFuzz;
    attribute vec2 aInst; varying vec4 vCol;
    ${DECODE}
    vec4 px(int i) { return texelFetch(tPath, ivec2(i & ${TEXW - 1}, i >> 11), 0); }
    float h1(float x) { return fract(sin(x * 12.9898) * 43758.5453); }
    void main() {
      int slot = int(aInst.x + 0.5), id = int(aInst.y + 0.5); vec4 st = texelFetch(tStitch, ivec2(id & ${TEXW - 1}, id >> 11), 0);
      float k = position.x + float(slot % 4096) * 17.0, t = position.y;
      int o = (slot * uRings + int(h1(k) * float(uRings - 1))) * 3;
      vec4 a = px(o), b = px(o + 1), c = px(o + 2); vec3 T = octDecode(b.xy), F = octDecode(b.zw), B = cross(T, F), N = octDecode(c.xy);
      float an = 6.2832 * h1(k + 3.1), len = a.w * mix(0.5, 1.9, h1(k + 5.7) * h1(k + 1.3)), way = h1(k + 8.8) * 2.0 - 1.0, sw = h1(k + 9.4) * 2.0 - 1.0;
      vec3 n = F * cos(an) + B * sin(an), s = cross(T, n);
      vec3 p = a.xyz + n * (a.w * 0.93 + len * t * (1.0 - 0.45 * t)) + T * way * len * t * 1.3 + s * sw * len * t * t * 1.2;
      float side = dot(n, N), d = c.z + side * 0.5, ao = c.z > 50.0 ? 1.0 : clamp(0.55 + 0.45 * d * sign(side), 0.42, 1.0);
      vec3 base = pow(st.rgb, vec3(2.2));
      vCol = vec4(pow(mix(base, vec3(1.0), 0.16) * ao * (0.72 + 0.28 * dot(n, uKey)), vec3(1.0 / 2.2)), uFuzz * (1.0 - t * 0.8) * (a.w > 0.0 ? 1.0 : 0.0));
      gl_Position = st.a < 0.1 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(p, 1.0);
    }`;
  const HAIR_FRAG = `precision mediump float; varying vec4 vCol; void main() { gl_FragColor = vCol; }`;

  const SOLID_VERT = `
    precision highp float; uniform mat4 uCast; attribute vec4 aMat; attribute vec3 aAxis; varying vec3 vN, vW, vAx; varying vec4 vMat;
    void main() { vN = normal; vW = position; vMat = aMat; vAx = aAxis;
    #ifdef CAST
      gl_Position = uCast * vec4(position, 1.0);
    #else
      gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
    #endif
    }`;
  // aMat: x material (0 wood, 1 cable, 2 metal), y cm along, z angle 0..1
  const SOLID_FRAG = LIGHT + `
    varying vec3 vN, vW, vAx; varying vec4 vMat;
    void main() {
      vec3 n = normalize(vN), V = normalize(cameraPosition - vW), H = normalize(V + uKey);
      float grain = noise(vec2(vMat.z * 26.0, vMat.y * 0.55)) * 0.6 + noise(vec2(vMat.z * 70.0 + 3.0, vMat.y * 1.7)) * 0.4;
      vec3 wood = mix(vec3(0.60, 0.36, 0.17), vec3(0.80, 0.56, 0.31), grain), cable = vec3(0.10, 0.16, 0.19), metal = vec3(0.55, 0.52, 0.48);
      float m1 = smoothstep(0.3, 0.7, vMat.x) * (1.0 - smoothstep(1.3, 1.7, vMat.x)), m2 = smoothstep(1.3, 1.7, vMat.x);
      vec3 alb = mix(mix(wood, cable, m1), metal, m2);
      float shade = shadowAt(vW, n), nl = max(0.0, dot(n, uKey)) * shade, sky = 0.5 + 0.5 * dot(n, uUp);
      vec3 R = reflect(-V, n); float window = smoothstep(0.55, 0.95, dot(R, uKey)) * 0.5 + pow(max(0.0, dot(n, H)), 90.0) * 1.1, fr = 0.04 + 0.5 * pow(1.0 - max(0.0, dot(n, V)), 5.0);
      vec3 col = alb * (nl * 1.05 + mix(vec3(0.26), vec3(0.50, 0.51, 0.54), sky)) + (window * shade * (0.16 + m2 * 0.5) + fr * (0.35 + 0.4 * sky)) * mix(vec3(1.0), metal * 1.8, m2);
      gl_FragColor = vec4(finish(col), 1.0);
    }`;

  const CAST_FRAG = `precision highp float; varying vec3 vW; uniform vec2 uFloorY; void main() { gl_FragColor = vec4(vec3(1.0 - clamp((vW.y - uFloorY.x) / uFloorY.y, 0.0, 1.0)), 1.0); }`;
  const QUAD_VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }`;
  const BLUR_FRAG = `precision highp float; varying vec2 vUv; uniform sampler2D tMap; uniform vec2 uStep;
    void main() { float s = 0.0, w = 0.0; for (int i = -8; i <= 8; i++) { float k = exp(-float(i * i) / 26.0); s += k * texture2D(tMap, vUv + uStep * float(i)).r; w += k; } gl_FragColor = vec4(vec3(s / w), 1.0); }`;
  const BACK_FRAG = LIGHT + `varying vec2 vUv; uniform float uAspect;
    void main() { vec2 p = (vUv - vec2(0.42, 0.62)) * vec2(uAspect, 1.0); float d = dot(p, p);
      vec3 c = uBg * (1.0 + 0.10 * exp(-d * 2.2)) * mix(1.0, 0.86, smoothstep(0.25, 1.7, d)); gl_FragColor = vec4(finish(c), 1.0); }`;
  // The floor is only light and shade laid over the background, so it has no edge and no horizon.
  const FLOOR_VERT = `varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
  const FLOOR_FRAG = `precision highp float; varying vec3 vW; uniform sampler2D tMap; uniform vec4 uArea; uniform vec3 uFloor, uShade; uniform float uFade;
    void main() { vec2 p = (vW.xz - uArea.xy) / uArea.zw; float e = 1.0 - smoothstep(0.35, 1.0, length(p)), g = max(abs(p.x), abs(p.y));
      float s = g < 1.0 ? texture2D(tMap, vec2(0.5 - p.x * 0.5, 0.5 - p.y * 0.5)).r : 0.0; s = 1.0 - pow(1.0 - s, 1.6);
      float a = s * 0.62 * e, l = 0.35 * e; float al = a + l * (1.0 - a);
      gl_FragColor = vec4(mix(uFloor, uShade, a / max(al, 1e-4)), al * uFade); }`;

  /* ------------------------------------------------------------------ small maths */

  const clamp = (x, a, b) => x < a ? a : x > b ? b : x, lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const wrapAngle = a => { a = (a + Math.PI) % (2 * Math.PI); return a < 0 ? a + Math.PI : a - Math.PI; };

  // Loops in needle order after stitch k. The machine knows best; this stands in for it.
  function liveAt(sim, k) {
    if (KNIT.liveAt) { const r = KNIT.liveAt(sim, k); if (r) return r; }
    const out = [], p = sim.piece[k], own = sim.row[k];
    for (let i = Math.min(k, sim.n - 1); i >= 0 && sim.piece[i] === p; i--) if (sim.consumedBy[i] < 0 || sim.consumedBy[i] > k) out.push(i);
    const now = out.filter(i => sim.row[i] === own).sort((a, b) => sim.col[a] - sim.col[b]);
    const before = out.filter(i => sim.row[i] !== own).sort((a, b) => sim.col[a] - sim.col[b]);
    return Int32Array.from(sim.dir[k] > 0 ? before.concat(now) : now.concat(before));
  }

  /* ================================================================== viewer */

  KNIT.createViewer = function (host, options) {
    options = options || {};
    if (typeof THREE === 'undefined') throw new Error('The 3D library did not load.');
    if (!host) throw new Error('createViewer needs an element to draw in.');
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;outline-offset:-3px;cursor:grab';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', 'The knitting in 3D. Arrow keys turn it, plus and minus zoom, Home shows all of it.');
    let renderer;
    try {
      const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
      if (!gl) throw new Error('no context');
      renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true });
    } catch (e) { throw new Error('This browser cannot show 3D right now. WebGL 2 is switched off or not supported.'); }
    host.appendChild(canvas);
    renderer.autoClear = false; renderer.sortObjects = true; renderer.info.autoReset = true;
    const maxTex = renderer.capabilities.maxTextureSize;

    const v = { canvas, grabEnabled: false, onPick: null, onGrabStart: null, onGrabMove: null, onGrabEnd: null, onViewChange: null };
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 1000);
    scene.matrixWorldAutoUpdate = true;
    let W = 0, H = 0, dpr = 1, disposed = false, frame = 0;
    // The part of the canvas that no overlay covers. Until setInsets is called it is all of it.
    let insets = null, free = { x: 0, y: 0, w: 1, h: 1 };
    function measureFree() {
      if (!insets) { free = { x: 0, y: 0, w: W || 1, h: H || 1 }; return; }
      // overlays may never leave less than 40% of the canvas in either direction
      const squeeze = (a, b, all) => { const f = Math.min(1, 0.6 * all / Math.max(1e-6, a + b)); return [a * f, b * f]; };
      const [l, r] = squeeze(insets.left, insets.right, W), [t, b] = squeeze(insets.top, insets.bottom, H);
      free = { x: l, y: t, w: Math.max(1, W - l - r), h: Math.max(1, H - t - b) };
    }

    /* ---------------------------------------------------------------- shared uniforms and materials */

    const shadowSize = Math.min(maxTex, 2048);
    const shadowRT = new THREE.WebGLRenderTarget(shadowSize, shadowSize, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    shadowRT.depthTexture = new THREE.DepthTexture(shadowSize, shadowSize, THREE.UnsignedIntType);
    const contactA = new THREE.WebGLRenderTarget(384, 384), contactB = new THREE.WebGLRenderTarget(384, 384);
    const U = {
      tShadow: { value: shadowRT.depthTexture }, uShadowM: { value: new THREE.Matrix4() }, uKey: { value: new THREE.Vector3(0, 0, 1) }, uUp: { value: new THREE.Vector3(0, 1, 0) },
      uShadowTexel: { value: new THREE.Vector2(1 / shadowSize, 0.01) }, uShadowDepth: { value: 1 }, uBg: { value: new THREE.Color(0.85, 0.83, 0.8) }, uCast: { value: new THREE.Matrix4() }, uFloorY: { value: new THREE.Vector2(0, 6) },
      tStitch: { value: null }, uHi: { value: 0 }, uYarnR: { value: 0.1 }, uHiCol: { value: new THREE.Color().setRGB(1.0, 0.55, 0.12, THREE.LinearSRGBColorSpace) }, uFuzz: { value: 0.3 }, uShrink: { value: 1 },
    };
    // three paths share the program: the fabric, the loops on the needles, the yarn that is still to be used
    const mats = [];
    function yarnMaterials(part) {
      const own = { tPath: { value: null }, uRings: { value: 2 } }, all = Object.assign({}, U, own), defines = part ? { PART: 1 } : {};
      const m = {
        own,
        show: new THREE.ShaderMaterial({ vertexShader: YARN_VERT, fragmentShader: YARN_FRAG, uniforms: all, defines }),
        cast: new THREE.ShaderMaterial({ vertexShader: YARN_VERT, fragmentShader: CAST_FRAG, uniforms: all, defines: Object.assign({ CAST: 1 }, defines) }),
        hair: new THREE.ShaderMaterial({ vertexShader: HAIR_VERT, fragmentShader: HAIR_FRAG, uniforms: all, transparent: true, depthWrite: false }),
      };
      mats.push(m.show, m.cast, m.hair);
      return m;
    }
    const fabricMat = yarnMaterials(false), liveMat = yarnMaterials(true), looseMat = yarnMaterials(true);
    const solidMat = new THREE.ShaderMaterial({ vertexShader: SOLID_VERT, fragmentShader: SOLID_FRAG, uniforms: U });
    const solidCast = new THREE.ShaderMaterial({ vertexShader: SOLID_VERT, fragmentShader: CAST_FRAG, uniforms: U, defines: { CAST: 1 } });
    mats.push(solidMat, solidCast);

    // full screen quad for the backdrop and the blur
    const quadScene = new THREE.Scene(), quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null); quad.frustumCulled = false; quadScene.add(quad);
    const backMat = new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: BACK_FRAG, uniforms: Object.assign({ uAspect: { value: 1 } }, U), depthTest: false, depthWrite: false });
    const blurMat = new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: BLUR_FRAG, uniforms: { tMap: { value: null }, uStep: { value: new THREE.Vector2() } }, depthTest: false, depthWrite: false });
    const floorMat = new THREE.ShaderMaterial({ vertexShader: FLOOR_VERT, fragmentShader: FLOOR_FRAG, transparent: true, depthWrite: false,
      uniforms: { tMap: { value: contactA.texture }, uArea: { value: new THREE.Vector4(0, 0, 10, 10) }, uFloor: { value: new THREE.Color() }, uShade: { value: new THREE.Color() }, uFade: { value: 1 } } });
    mats.push(backMat, blurMat, floorMat);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), floorMat); floor.rotation.x = -Math.PI / 2; floor.renderOrder = -1; floor.frustumCulled = false; floor.visible = false; scene.add(floor);

    /* ---------------------------------------------------------------- templates: one tube, one tuft of hairs */

    const templates = new Map();
    function tubeTemplate(rings, radial) {
      const key = rings + 'x' + radial; if (templates.has(key)) return templates.get(key);
      const pos = [], uv = [], idx = [];
      for (let j = 0; j < rings; j++) for (let a = 0; a <= radial; a++) { const t = 2 * Math.PI * a / radial; pos.push(j / (rings - 1), Math.cos(t), Math.sin(t)); uv.push(a / radial, 0); }
      for (let j = 0; j < rings - 1; j++) for (let a = 0; a < radial; a++) { const p = j * (radial + 1) + a, q = p + radial + 1; idx.push(p, p + 1, q, q, p + 1, q + 1); }
      const t = { position: new THREE.Float32BufferAttribute(pos, 3), uv: new THREE.Float32BufferAttribute(uv, 2), index: new THREE.Uint16BufferAttribute(idx, 1) };
      templates.set(key, t); return t;
    }
    const makeHairs = () => {
      const pos = []; for (let h = 0; h < HAIRS; h++) for (let s = 0; s < HAIR_SEG; s++) pos.push(h * 1.37 + 0.5, s / HAIR_SEG, 0, h * 1.37 + 0.5, (s + 1) / HAIR_SEG, 0);
      return new THREE.Float32BufferAttribute(pos, 3);
    };
    const hairTemplate = makeHairs();    // shared by the blocks; disposing of one drops its buffer, so the live loops have their own
    // Rings of a level of detail are taken from the samples that exist, so blocks of different detail still meet.
    const ringsFor = (lod, pps) => lod.share ? lod.share * pps + 1 : Math.min(lod.rings, pps + 1);
    function instanced(rings, radial, inst, part) {
      const g = new THREE.InstancedBufferGeometry(), t = tubeTemplate(rings, radial);
      g.setAttribute('position', t.position); g.setAttribute('uv', t.uv); g.setIndex(t.index); g.setAttribute('aInst', inst);
      if (part) g.setAttribute('aPart', part);
      g.instanceCount = 0; return g;
    }
    function dataTexture(w, h, data, type) {
      const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, type); t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; return t;
    }

    /* ---------------------------------------------------------------- model */

    let M = null;        // everything that belongs to the current simulation
    let k = 0, colors = null, mode = 'yarn', hiRow = -1, selected = -1;

    function dropModel() {
      if (!M) return;
      M.chunks.forEach(c => { scene.remove(c.mesh, c.hair); c.geos.forEach(g => g.dispose()); c.hair.geometry.dispose(); });
      M.path.dispose(); M.tint.dispose(); M = null;
    }

    v.setModel = function (sim, layout) {
      const first = !M, old = M && { center: M.center.clone(), radius: M.radius };
      dropModel();
      if (!sim || !sim.n || !layout) { floor.visible = false; hideWork(); invalidate(); return; }
      const plan = KNIT.createYarnPlan(sim, {}), n = sim.n, slots = plan.slots, pps = plan.pps;
      const texels = plan.points.length / 4, tintH = Math.ceil(n / TEXW), tint = new Uint8Array(TEXW * tintH * 4);
      M = {
        sim, layout, plan, n, slots, strain: layout.strain || null, chunks: [], center: new THREE.Vector3(), radius: 1, min: new THREE.Vector3(), max: new THREE.Vector3(),
        path: dataTexture(TEXW, texels / TEXW, plan.points, THREE.FloatType), tint: dataTexture(TEXW, tintH, tint, THREE.UnsignedByteType), tintData: tint, base: new Uint8Array(n), hidden: [], needle: needleSpec(sim),
      };
      fabricMat.own.tPath.value = M.path; fabricMat.own.uRings.value = liveMat.own.uRings.value = looseMat.own.uRings.value = pps + 1; U.tStitch.value = M.tint; U.uYarnR.value = plan.radius;
      for (let from = 0; from < slots;) {
        const to = Math.min(slots, from < n ? Math.min(n, from + CHUNK) : from + CHUNK), inst = new Float32Array(2 * (to - from));
        for (let s = from; s < to; s++) { inst[2 * (s - from)] = s; inst[2 * (s - from) + 1] = plan.owner[s]; }
        const attr = new THREE.InstancedBufferAttribute(inst, 2), sphere = new THREE.Sphere();
        const geos = LODS.concat(SHADOW_LOD).map(l => { const g = instanced(ringsFor(l, pps), l.radial, attr); g.boundingSphere = sphere; return g; });
        const mesh = new THREE.Mesh(geos[2], fabricMat.show), hg = new THREE.InstancedBufferGeometry();
        hg.setAttribute('position', hairTemplate); hg.setAttribute('aInst', attr); hg.instanceCount = 0; hg.boundingSphere = sphere;
        const hair = new THREE.LineSegments(hg, fabricMat.hair); hair.visible = false; hair.renderOrder = 2;
        scene.add(mesh, hair); M.chunks.push({ from, to, mesh, hair, geos, sphere, shown: 0 }); from = to;
      }
      takePose(layout); paint(); k = n; applyProgress(); makeBalls();
      floor.visible = true;
      const like = old && !first && Math.abs(old.radius - M.radius) < 0.22 * old.radius && old.center.distanceTo(M.center) < 0.25 * old.radius;
      if (!like || !cam.touched) frameView(view === 'follow' ? 'fit' : view, first);
      invalidate();
    };

    // Same knitting, new positions. layout may carry only pos, nrm, up and right (a pose from the relaxer).
    v.setPose = function (layout) {
      if (!M || !layout || layout.pos.length < 3 * M.n) return;
      M.layout = layout; if (layout.strain) M.strain = layout.strain;
      takePose(layout); if (mode === 'tension' && layout.strain) paint();
      applyProgress(); invalidate();
    };

    function takePose(L) {
      const { plan, chunks, n, min, max } = M, pos = L.pos;
      KNIT.yarnPath(plan, L); M.path.needsUpdate = true;
      min.set(1e9, 1e9, 1e9); max.set(-1e9, -1e9, -1e9);
      for (const c of chunks) {
        let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
        for (let s = c.from; s < c.to; s++) {
          const i = 3 * plan.owner[s], x = pos[i], y = pos[i + 1], z = pos[i + 2];
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
        }
        c.sphere.center.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
        c.sphere.radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 + 2.5 * plan.w;
        if (c.from < n) { min.x = Math.min(min.x, x0); min.y = Math.min(min.y, y0); min.z = Math.min(min.z, z0); max.x = Math.max(max.x, x1); max.y = Math.max(max.y, y1); max.z = Math.max(max.z, z1); }
      }
      min.addScalar(-0.6 * plan.w); max.addScalar(0.6 * plan.w); min.y -= 1.15 * plan.h;
      if (M.floor == null) M.floor = min.y;             // a piece that is lifted leaves the table where it was
      M.center.addVectors(min, max).multiplyScalar(0.5); M.radius = Math.max(1, min.distanceTo(max) / 2);
      contactDirty = true;
    }

    /* ---------------------------------------------------------------- colour */

    function paint() {
      if (!M) return;
      const { sim, n, tintData, base } = M, yarns = (sim.program && sim.program.yarns) || [], ramp = TENSION.map(hexRgb), F = KNIT.F;
      const pal = []; for (let y = 0; y < 256; y++) pal.push(null);
      const yarn = y => pal[y] || (pal[y] = hexRgb((colors && colors[y]) || (yarns[y] && yarns[y].color)));
      const kinds = KINDS.map(q => hexRgb(q.color)), row = hiRow >= 0 && sim.rows[hiRow] ? sim.rows[hiRow] : null;
      for (let i = 0; i < n; i++) {
        let c;
        if (mode === 'stitch') c = kinds[kindOf(sim, i)];
        else if (mode === 'tension') {
          const s = clamp(((M.strain ? M.strain[i] : 0) / 0.35 + 1) * 2, 0, 4) || 0, a = Math.min(3, Math.floor(s)), f = s - a;
          c = [0, 1, 2].map(e => lerp(ramp[a][e], ramp[a + 1][e], f));
        } else c = yarn(sim.yarn[i]);
        const o = 4 * i, on = (row && i >= row.first && i <= row.last) || i === selected;
        tintData[o] = c[0]; tintData[o + 1] = c[1]; tintData[o + 2] = c[2]; base[i] = on ? 255 : 128; tintData[o + 3] = base[i];
      }
      for (const i of M.hidden) tintData[4 * i + 3] = 0;
      M.tint.needsUpdate = true;
    }
    v.setColors = function (list) { colors = list && list.length ? list.slice() : null; paint(); invalidate(); };
    v.setMode = function (m) { mode = m === 'stitch' || m === 'tension' ? m : 'yarn'; paint(); invalidate(); };
    v.legend = () => KNIT.modeLegend(mode, M && M.sim);
    v.highlightRow = function (r) { r = r == null ? -1 : r | 0; if (r === hiRow) return; hiRow = r; if (r >= 0 || selected >= 0) paint(); invalidate(); };
    v.select = function (id) { id = id == null ? -1 : id | 0; if (id === selected) return; selected = id; paint(); invalidate(); };

    /* ---------------------------------------------------------------- needles and the loops on them */

    function needleSpec(sim) {
      const g = (sim.program && sim.program.gauge) || {}, w = 10 / (g.sts || 20), nd = sim.program && sim.program.needles;
      let mm = typeof nd === 'number' ? nd : nd && typeof nd === 'object' ? parseFloat(nd.mm || nd.size) : parseFloat(String(nd || '').replace(/^[^\d]*/, ''));
      if (!(mm > 0.9 && mm < 30)) mm = w * 8;
      return { R: clamp(mm / 20, 0.27 * w, 0.46 * w), modes: new Map() };
    }
    // Straight needles, or a circular one? Rounds need a cable, and so do flat rows that are far from straight.
    function circular(piece, live) {
      const { sim, layout, needle, plan } = M;
      if (needle.modes.has(piece)) return needle.modes.get(piece);
      const p = sim.pieces[piece] || {}; let bent = !!p.round;
      if (!bent) {
        let worst = 0;
        for (const r of sim.rows) {
          if (r.piece !== piece || r.last - r.first < 6) continue;
          if (r.round) { bent = true; break; }
          const a = 3 * r.first, b = 3 * r.last, c = 3 * ((r.first + r.last) >> 1), q = layout.pos;
          worst += Math.hypot(q[c] - (q[a] + q[b]) / 2, q[c + 1] - (q[a + 1] + q[b + 1]) / 2, q[c + 2] - (q[a + 2] + q[b + 2]) / 2) > Math.max(1.6, 5 * plan.h) ? 1 : -4;
        }
        bent = bent || worst > 0;
      }
      needle.modes.set(piece, bent); return bent;
    }

    // Dynamic mesh for everything solid: needles, knobs, cables.
    const solid = { cap: 0, geo: new THREE.BufferGeometry(), mesh: null, verts: 0, idx: 0, pos: null, nor: null, mat: null, index: null };
    solid.mesh = new THREE.Mesh(solid.geo, solidMat); solid.mesh.frustumCulled = false; solid.mesh.visible = false; scene.add(solid.mesh);
    function solidReserve(verts) {
      if (solid.cap >= verts) return;
      solid.cap = verts; solid.pos = new Float32Array(3 * verts); solid.nor = new Float32Array(3 * verts); solid.mat = new Float32Array(4 * verts); solid.index = new Uint32Array(6 * verts);
      solid.geo.dispose(); solid.geo = new THREE.BufferGeometry(); solid.mesh.geometry = solid.geo;
      const dyn = (a, s) => { const b = new THREE.BufferAttribute(a, s); b.setUsage(THREE.DynamicDrawUsage); return b; };
      solid.geo.setAttribute('position', dyn(solid.pos, 3)); solid.geo.setAttribute('normal', dyn(solid.nor, 3)); solid.geo.setAttribute('aMat', dyn(solid.mat, 4)); solid.geo.setIndex(dyn(solid.index, 1));
    }
    const RAD = 16;
    // rings: [{p:[x,y,z], r, m}] along a path
    function addTube(rings) {
      const base = solid.verts, t = [0, 0, 0], f = [0, 0, 0]; let along = 0;
      for (let j = 0; j < rings.length; j++) {
        const a = rings[Math.max(0, j - 1)], b = rings[Math.min(rings.length - 1, j + 1)], q = rings[j];
        const tx = b.p[0] - a.p[0], ty = b.p[1] - a.p[1], tz = b.p[2] - a.p[2], l = Math.hypot(tx, ty, tz) || 1; t[0] = tx / l; t[1] = ty / l; t[2] = tz / l;
        if (!j) { const up = Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]; f[0] = up[0]; f[1] = up[1]; f[2] = up[2]; }
        let d = f[0] * t[0] + f[1] * t[1] + f[2] * t[2]; f[0] -= d * t[0]; f[1] -= d * t[1]; f[2] -= d * t[2]; d = Math.hypot(f[0], f[1], f[2]) || 1; f[0] /= d; f[1] /= d; f[2] /= d;
        if (j) along += Math.hypot(q.p[0] - rings[j - 1].p[0], q.p[1] - rings[j - 1].p[1], q.p[2] - rings[j - 1].p[2]);
        const bx = t[1] * f[2] - t[2] * f[1], by = t[2] * f[0] - t[0] * f[2], bz = t[0] * f[1] - t[1] * f[0], slope = clamp(-(b.r - a.r) / l, -3, 3), sl = Math.hypot(1, slope);
        for (let a2 = 0; a2 <= RAD; a2++) {
          const c = Math.cos(2 * Math.PI * a2 / RAD), s = Math.sin(2 * Math.PI * a2 / RAD), i = solid.verts++, nx = f[0] * c + bx * s, ny = f[1] * c + by * s, nz = f[2] * c + bz * s;
          solid.pos[3 * i] = q.p[0] + nx * q.r; solid.pos[3 * i + 1] = q.p[1] + ny * q.r; solid.pos[3 * i + 2] = q.p[2] + nz * q.r;
          solid.nor[3 * i] = (nx + t[0] * slope) / sl; solid.nor[3 * i + 1] = (ny + t[1] * slope) / sl; solid.nor[3 * i + 2] = (nz + t[2] * slope) / sl;
          solid.mat[4 * i] = q.m; solid.mat[4 * i + 1] = along; solid.mat[4 * i + 2] = a2 / RAD; solid.mat[4 * i + 3] = 0;
        }
        if (j) for (let a2 = 0; a2 < RAD; a2++) { const p = base + (j - 1) * (RAD + 1) + a2, r = p + RAD + 1; solid.index[solid.idx++] = p; solid.index[solid.idx++] = p + 1; solid.index[solid.idx++] = r; solid.index[solid.idx++] = r; solid.index[solid.idx++] = p + 1; solid.index[solid.idx++] = r + 1; }
      }
    }

    // Loops on needles: their own path texture, rebuilt whenever progress moves.
    const live = { cap: 0, tex: null, data: null, inst: null, part: null, mesh: null, hair: null, geo: null, ids: null, axis: null, amount: null, count: 0 };
    function liveReserve(count) {
      const pps = M.plan.pps;
      if (live.cap >= count && live.pps === pps) return;
      if (live.mesh) { scene.remove(live.mesh, live.hair); live.geo.dispose(); live.hair.geometry.dispose(); live.tex.dispose(); }
      const cap = live.cap = Math.ceil(count * 1.3 + 16); live.pps = pps;
      const h = Math.ceil(cap * (pps + 1) * 3 / TEXW); live.data = new Float32Array(h * TEXW * 4); live.tex = dataTexture(TEXW, h, live.data, THREE.FloatType);
      live.inst = new THREE.InstancedBufferAttribute(new Float32Array(2 * cap), 2); live.part = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
      live.ids = new Int32Array(cap); live.axis = new Float32Array(7 * cap); live.amount = new Float32Array(cap);
      live.geo = instanced(2 * pps + 1, 14, live.inst, live.part); live.mesh = new THREE.Mesh(live.geo, liveMat.show); live.mesh.frustumCulled = false;
      const hg = new THREE.InstancedBufferGeometry(); hg.setAttribute('position', makeHairs()); hg.setAttribute('aInst', live.inst); live.hair = new THREE.LineSegments(hg, liveMat.hair); live.hair.frustumCulled = false; live.hair.visible = false; live.hair.renderOrder = 2;
      liveMat.own.tPath.value = live.tex; scene.add(live.mesh, live.hair);
    }
    function hideWork() { solid.mesh.visible = false; if (live.mesh) { live.mesh.visible = live.hair.visible = false; live.count = 0; } loose.mesh && (loose.mesh.visible = false); }

    const V3 = i => { const q = M.layout.pos; return [q[3 * i], q[3 * i + 1], q[3 * i + 2]]; };
    const axisOf = (name, i) => { const q = M.layout[name]; return [q[3 * i], q[3 * i + 1], q[3 * i + 2]]; };
    const add = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
    const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    // Where the needle runs through a loop.
    const anchor = i => add(V3(i), axisOf('up', i), 0.16 * M.plan.h);

    /*
     * A straight needle through some loops, given from the working point outwards. Least squares for p(t) = a + b t + c t^2,
     * held towards the direction dir so that a needle with one or two loops does not wobble. The bend is slight.
     */
    function fitNeedle(points, dir, at, step) {
      let s0 = 1e-6, s1 = 0, s2 = 0, s3 = 0, s4 = 0; const y0 = [0, 0, 0], y1 = [0, 0, 0], y2 = [0, 0, 0];
      const use = points.length ? points : [at];
      use.forEach((p, q) => { const t = (q + 0.5) * step; s0++; s1 += t; s2 += t * t; s3 += t * t * t; s4 += t * t * t * t; for (let e = 0; e < 3; e++) { y0[e] += p[e]; y1[e] += p[e] * t; y2[e] += p[e] * t * t; } });
      const lb = 1.5, lc = 300; s2 += lb; s4 += lc; for (let e = 0; e < 3; e++) y1[e] += lb * dir[e];
      const S2 = s2 - lb;                                        // the prior acts on b only
      const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * S2) + S2 * (s1 * s3 - s2 * S2);
      const a = [], b = [], c = [];
      for (let e = 0; e < 3; e++) {
        a[e] = (y0[e] * (s2 * s4 - s3 * s3) - s1 * (y1[e] * s4 - s3 * y2[e]) + S2 * (y1[e] * s3 - s2 * y2[e])) / det;
        b[e] = (s0 * (y1[e] * s4 - s3 * y2[e]) - y0[e] * (s1 * s4 - s3 * S2) + S2 * (s1 * y2[e] - y1[e] * S2)) / det;
        c[e] = (s0 * (s2 * y2[e] - y1[e] * s3) - s1 * (s1 * y2[e] - y1[e] * S2) + y0[e] * (s1 * s3 - s2 * S2)) / det;
      }
      const end = use.length * step;
      return { end, at: t => { const u = clamp(t, 0, end), o = t - u; return [0, 1, 2].map(e => a[e] + b[e] * u + c[e] * u * u + (b[e] + 2 * c[e] * u) * o); }, dir: t => norm([0, 1, 2].map(e => b[e] + 2 * c[e] * clamp(t, 0, end))) };
    }
    const tipRadius = (d, R) => { const t = clamp(d / (R * 6.5), 0, 1); return R * Math.max(0, Math.pow(t, 0.62)); };

    function straightNeedle(fit, R, ext, length, off) {
      const rings = [], tip = -ext, N = 30, put = (t, r, m) => { const g = Math.exp(-Math.pow((t - tip) / 2.2, 2)); rings.push({ p: add(fit.at(t), off, g), r, m }); };
      for (const d of [0, 0.04, 0.12, 0.25, 0.45, 0.7, 1, 1.5, 2.2, 3.2, 4.6, 6.5]) put(tip + d * R, Math.max(1e-3, tipRadius(d * R, R)), 0);
      const from = tip + 6.5 * R, to = tip + length;
      for (let q = 1; q <= N; q++) put(lerp(from, to, q / N), R, 0);
      // knob
      put(to + 0.01, R * 1.5, 0); put(to + 0.05, R * 2.0, 0); put(to + 0.2, R * 2.25, 0); put(to + 0.42, R * 2.0, 0); put(to + 0.56, R * 1.2, 0); put(to + 0.6, 1e-3, 0);
      addTube(rings);
    }

    // A circular needle: two stiff tips and a cable, following the loops all the way round.
    function smoothPath(points, passes) {
      let p = points.map(q => q.slice());
      for (let r = 0; r < passes; r++) p = p.map((q, i) => i === 0 || i === p.length - 1 ? q : [0, 1, 2].map(e => 0.25 * p[i - 1][e] + 0.5 * q[e] + 0.25 * p[i + 1][e]));
      return p;
    }
    function circularNeedle(points, R, ext, off0, off1, dir0, dir1) {
      const p = smoothPath(points, 6), last = p.length - 1, pts = [];
      for (let q = 5; q >= 1; q--) pts.push(add(add(p[0], dir0, ext * q / 5), off0, q / 5));
      p.forEach(q => pts.push(q));
      for (let q = 1; q <= 5; q++) pts.push(add(add(p[last], dir1, ext * q / 5), off1, q / 5));
      const len = [0]; for (let q = 1; q < pts.length; q++) len.push(len[q - 1] + Math.hypot(pts[q][0] - pts[q - 1][0], pts[q][1] - pts[q - 1][1], pts[q][2] - pts[q - 1][2]));
      const L = len[len.length - 1], tip = Math.min(8.5, 0.30 * L), cable = R * 0.42, at = d => { let a = 1; while (a < len.length - 1 && len[a] < d) a++; const t = clamp((d - len[a - 1]) / Math.max(1e-6, len[a] - len[a - 1]), 0, 1); return mix3(pts[a - 1], pts[a], t); };
      const stops = []; for (const d of [0, 0.04, 0.12, 0.25, 0.45, 0.7, 1, 1.5, 2.2, 3.2, 4.6, 6.5]) if (d * R < 0.45 * L) { stops.push(d * R); stops.push(L - d * R); }
      for (const d of [tip - 0.5, tip - 0.45, tip, tip + 0.08, tip + 0.3]) if (d > 6.6 * R && d < L / 2) { stops.push(d); stops.push(L - d); }
      const N = clamp(Math.round(L * 2.5), 16, 180); for (let q = 1; q < N; q++) { const d = L * q / N, e = Math.min(d, L - d); if (e > 6.6 * R && Math.abs(e - tip + 0.1) > 0.45) stops.push(d); }
      stops.sort((a, b) => a - b);
      addTube(stops.map(d => { const e = Math.min(d, L - d), thick = Math.max(1e-3, tipRadius(e, R)); return { p: at(d), r: e < tip - 0.01 ? thick : e < tip + 0.31 ? lerp(R * 0.8, cable, (e - tip) / 0.31) : cable, m: e < tip - 0.46 ? 0 : e < tip + 0.2 ? 2 : 1 }; }));
      return q => p[q];
    }

    /* Works out, for progress kk, which loops sit on which needle and where. Fills live.* and the solid mesh. */
    function placeWork(kk) {
      const { sim, plan, n, needle, layout } = M, F = KNIT.F, T = KNIT.T, w = plan.w, R = needle.R;
      for (const i of M.hidden) M.tintData[4 * i + 3] = M.base[i];
      if (M.hidden.length) M.tint.needsUpdate = true;
      M.hidden = []; M.work = null;
      const done = kk >= n - 1e-6, s = done ? n - 1 : Math.floor(kk), frac = done ? 1 : kk - s;
      const onNeedle = i => sim.type[i] !== T.BINDOFF && !(sim.flags[i] & (F.DRAWN | (done ? F.CUT : 0)));
      let list = Array.from(liveAt(sim, s)).filter(i => i >= 0 && i < n && (i === s || onNeedle(i)));
      if (done && (!list.length || sim.stats && sim.stats.liveAtEnd === 0 ||      // grafted loops are off the needle too
         !onNeedle(s) && list.length < 2)) { hideWork(); return; }
      const rs = sim.dir[s] <= 0, round = !!(sim.rows[sim.row[s]] && sim.rows[sim.row[s]].round);
      let at = list.indexOf(s); if (at < 0) { list = rs ? [s].concat(list) : list.concat([s]); at = rs ? 0 : list.length - 1; }
      // worked and waiting loops, both listed from the working point outwards
      let worked, waiting;
      if (rs) { worked = list.slice(0, at + 1).reverse(); waiting = list.slice(at + 1); } else { worked = list.slice(at); waiting = list.slice(0, at).reverse(); }
      const parents = []; for (let q = 0; q < 5; q++) { const p = sim.parents[5 * s + q]; if (p >= 0 && p < n && sim.consumedBy[p] === s) parents.push(p); }
      const x = i => { const a = layout.pos, r = layout.right; return (a[3 * i] - a[3 * s]) * r[3 * s] + (a[3 * i + 1] - a[3 * s + 1]) * r[3 * s + 1] + (a[3 * i + 2] - a[3 * s + 2]) * r[3 * s + 2]; };
      parents.sort((a, b) => rs ? x(b) - x(a) : x(a) - x(b));
      const release = done ? 1 : smooth(0.5, 0.95, frac), holdOn = 1 - release;
      if (!done) waiting = parents.concat(waiting); else if (!round) { worked = worked.concat(waiting); waiting = []; }

      const count = worked.length + waiting.length; liveReserve(count);
      solid.verts = solid.idx = 0; solidReserve(6000);
      const side = rs ? 1 : -1, right = axisOf('right', s), nrm = axisOf('nrm', s), up = axisOf('up', s), awayW = right.map(e => e * side), awayU = right.map(e => -e * side);
      // Slide the working needle on with the stitch being made.
      const here = anchor(s), prevA = sim.prev[s] >= 0 && sim.row[sim.prev[s]] === sim.row[s] ? anchor(sim.prev[s]) : add(here, awayW, w);
      const tipAt = done ? here : mix3(prevA, here, smooth(0.05, 0.6, frac)), dive = done ? 0 : Math.sin(Math.PI * clamp(frac * 1.15, 0, 1));
      const extW = 1.5 * w + 1.2 * R, extU = 1.1 * w + 1.4 * R;
      const offW = add(add([0, 0, 0], nrm, done ? 0 : -(0.55 + 0.35 * dive) * R), up, done ? 0 : -0.35 * R), offU = add(add([0, 0, 0], nrm, 0.75 * R), up, 0.45 * R);
      let c = 0;
      const seat = (id, p, d, r, amount) => {
        if (d[0] * layout.right[3 * id] + d[1] * layout.right[3 * id + 1] + d[2] * layout.right[3 * id + 2] < 0) d = [-d[0], -d[1], -d[2]];
        const o = 7 * c; live.ids[c] = id; live.axis[o] = p[0]; live.axis[o + 1] = p[1]; live.axis[o + 2] = p[2]; live.axis[o + 3] = d[0]; live.axis[o + 4] = d[1]; live.axis[o + 5] = d[2]; live.axis[o + 6] = r;
        // a needle that runs far from the loop (sharp corners) must not drag it along
        const far = Math.hypot(p[0] - layout.pos[3 * id], p[1] - layout.pos[3 * id + 1], p[2] - layout.pos[3 * id + 2]);
        live.amount[c] = amount * (1 - smooth(1.6 * w, 3.2 * w, far)); live.part.array[c] = id === s ? Math.max(0.001, frac) : 1; live.inst.array[2 * c] = c; live.inst.array[2 * c + 1] = id; c++;
      };
      const amountW = i => sim.type[i] === T.BINDOFF ? 1 - smooth(0.6, 1, frac) : 1, isParent = q => !done && q < parents.length;
      if (!circular(sim.piece[s])) {
        const L = needleLength(sim.piece[s]);
        const pw = worked.map(anchor); if (!done) pw[0] = tipAt;
        const fw = fitNeedle(pw, awayW, tipAt, w); worked.forEach((id, q) => seat(id, fw.at((q + 0.5) * w), fw.dir((q + 0.5) * w), R, amountW(id)));
        straightNeedle(fw, R, done ? 2.2 : extW, L, offW);
        if (!done) {
          const pu = waiting.map(anchor), from = parents.length ? null : add(add(here, awayU, w), up, -plan.h);
          const fu = fitNeedle(pu, awayU, from || here, w); waiting.forEach((id, q) => seat(id, fu.at((q + 0.5) * w), fu.dir((q + 0.5) * w), R, isParent(q) ? holdOn : 1));
          straightNeedle(fu, R, extU, L, offU);
        }
      } else {
        const ring = waiting.concat(worked.slice().reverse()), m = ring.length;
        if (round || sim.pieces[sim.piece[s]].round) {
          if (m * w < 4.6) {
            // Too narrow for a circular needle: a cord sits on one short needle with two points, always turned the same way.
            const mid = [0, 0, 0], ax = [0, 0, 0]; ring.forEach(i => { const p = anchor(i), u = axisOf('up', i); for (let e = 0; e < 3; e++) { mid[e] += p[e] / m; ax[e] += u[e]; } });
            const A = norm(ax), e0 = norm(add([0.94, 0, 0.34], A, -(0.94 * A[0] + 0.34 * A[2]))), step = Math.min(w, 0.62 * w + 0.4 / m), at4 = q => add(mid, e0, ((m - 1) / 2 - q) * step), len = 13, rings = [];
            const tips = [0, 0.04, 0.12, 0.25, 0.45, 0.7, 1, 1.5, 2.2, 3.2, 4.6, 6.5]; for (const d of tips) rings.push([d * R, tipRadius(d * R, R)]); for (let q = 1; q < 12; q++) rings.push([6.5 * R + (len - 13 * R) * q / 12, R]); for (const d of tips.slice().reverse()) rings.push([len - d * R, tipRadius(d * R, R)]);
            addTube(rings.map(([d, r]) => ({ p: add(mid, e0, d - len / 2), r: Math.max(1e-3, r), m: 0 })));
            ring.forEach((id, q) => seat(id, at4(q), e0, R, q < waiting.length && isParent(q) ? holdOn : amountW(id)));
          } else if (m >= 3) {
            const pts = ring.map(anchor); if (!done) pts[m - 1] = tipAt;
            const at2 = circularNeedle(pts, R, 1, offU, offW, waiting.length ? awayW.map((e, q) => e * extU) : [0, 0, 0], awayU.map(e => e * extW));
            const L = m * w, tip = Math.min(8.5, 0.3 * L) / w;
            ring.forEach((id, q) => { const a = at2(Math.max(0, q - 1)), b = at2(Math.min(m - 1, q + 1)), e = Math.min(q, m - 1 - q); seat(id, at2(q), norm(sub(b, a)), e < tip ? R : 0.62 * R, q < waiting.length && isParent(q) ? holdOn : amountW(id)); });
          } else ring.forEach((id, q) => seat(id, anchor(id), right, R, 0));
        } else {
          // flat work on a circular needle: a tip for each side and a cable hanging behind
          const lay = (ids, away, off, ext, first) => {
            if (!ids.length) return null;
            const pts = ids.map(anchor); if (first) pts[0] = first;
            const far = pts[pts.length - 1], b = pts[Math.max(0, pts.length - 4)], d = pts.length > 1 ? norm(sub(far, b)) : away;
            const path = smoothPath(pts, 5), rings = [], full = [add(add(path[0], away, -ext), off, 1), add(add(path[0], away, -ext * 0.5), off, 0.5)].concat(path); for (let q = 1; q <= 4; q++) full.push(add(add(far, d, q * 0.5), axisOf('nrm', ids[ids.length - 1]), -0.06 * q * q));
            const len = [0]; for (let q = 1; q < full.length; q++) len.push(len[q - 1] + Math.hypot(...sub(full[q], full[q - 1])));
            const total = len[len.length - 1], tip = Math.min(8.5, Math.max(3, 0.5 * total)), at3 = x2 => { let a = 1; while (a < len.length - 1 && len[a] < x2) a++; return mix3(full[a - 1], full[a], clamp((x2 - len[a - 1]) / Math.max(1e-6, len[a] - len[a - 1]), 0, 1)); };
            const stops = [0, 0.04, 0.12, 0.25, 0.45, 0.7, 1, 1.5, 2.2, 3.2, 4.6, 6.5].map(q => q * R); for (let q = 6.5 * R + 0.3; q < total; q += 0.45) stops.push(q); stops.push(total);
            stops.forEach(x2 => rings.push({ p: at3(x2), r: x2 < tip ? Math.max(1e-3, tipRadius(x2, R)) : lerp(R * 0.8, R * 0.42, clamp((x2 - tip) / 0.4, 0, 1)), m: x2 < tip - 0.4 ? 0 : x2 < tip + 0.2 ? 2 : 1 })); addTube(rings);
            ids.forEach((id, q) => { const a = path[Math.max(0, q - 1)], b2 = path[Math.min(path.length - 1, q + 1)]; seat(id, path[q], path.length > 1 ? norm(sub(b2, a)) : right, (q + 1) * w < tip ? R : 0.62 * R, ids === waiting && isParent(q) ? holdOn : amountW(id)); });
            return { p: full[full.length - 1], d };
          };
          const a = lay(worked, awayW, offW, extW, done ? null : tipAt), b = done ? null : lay(waiting, awayU, offU, extU);
          // The cable hangs behind the work; of a piece that is sewn to others, on the outside of the whole thing.
          const sewn = sim.links && sim.links.length > 0; let away = nrm;
          if (sewn) { const m = [0, 0, 0]; for (const i of list) { const e = axisOf('nrm', i); m[0] += e[0]; m[1] += e[1]; m[2] += e[2]; } away = norm(m); }
          if (a && b) { const g = 0.7 * Math.hypot(...sub(a.p, b.p)) + 2, rings = [], ctl = q => sewn ? add(add(q.p, q.d, 0.18 * g), away, 0.75 * g) : add(add(q.p, q.d, g), away, -0.3 * g), p1 = ctl(a), p2 = ctl(b);
            for (let q = 0; q <= 40; q++) { const t = q / 40, u = 1 - t, lowest = Math.min(M.floor + 0.5 * R, a.p[1], b.p[1]), e = [0, 1, 2].map(j => u * u * u * a.p[j] + 3 * u * u * t * p1[j] + 3 * u * t * t * p2[j] + t * t * t * b.p[j]); e[1] = Math.max(e[1], lowest); rings.push({ p: e, r: R * 0.42, m: 1 }); } addTube(rings); }   // the cable rests on the table
        }
      }
      live.count = c;
      KNIT.yarnOnNeedle(plan, layout, live.ids, c, live.axis, live.amount, live.data);
      live.tex.needsUpdate = live.inst.needsUpdate = live.part.needsUpdate = true; live.geo.instanceCount = c; live.mesh.visible = c > 0;
      for (let q = 0; q < c; q++) { const i = live.ids[q]; M.hidden.push(i); M.tintData[4 * i + 3] = 0; }
      M.tint.needsUpdate = true;
      const g = solid.geo; for (const a of ['position', 'normal', 'aMat']) g.attributes[a].needsUpdate = true; g.index.needsUpdate = true; g.setDrawRange(0, solid.idx); solid.mesh.visible = solid.idx > 0;
      M.work = { s, frac };
      drawWorkingYarn(done);
    }
    function needleLength(piece) {
      const { needle, sim, plan } = M; if (!needle.len) needle.len = new Map();   // room for the longest row, and something to hold
      if (!needle.len.has(piece)) { let m = 0; for (const r of sim.rows) if (r.piece === piece) m = Math.max(m, r.count || 0, r.last - r.first + 1); needle.len.set(piece, Math.min(45, m * plan.w + 3.5)); }
      return Math.max(12, needle.len.get(piece));
    }

    /* ---------------------------------------------------------------- the ball and the yarn that runs from it */

    const loose = { cap: 0, mesh: null, tex: null, data: null, geo: null, inst: null, part: null, balls: [] };
    const STRAND = 4, WIND = 46;             // slots for the running yarn, and per ball
    const enc = (x, y, z, out, o) => { const s = 1 / (Math.abs(x) + Math.abs(y) + Math.abs(z) || 1); let a = x * s, b = y * s; if (z < 0) { const t = (1 - Math.abs(b)) * (a >= 0 ? 1 : -1); b = (1 - Math.abs(a)) * (b >= 0 ? 1 : -1); a = t; } out[o] = a; out[o + 1] = b; };
    // samples of a free strand; fn(t) -> point, nf(p, t) -> outward normal, depth for the occlusion term
    function writeStrand(from, slots, fn, radius, nf, depth) {
      const pps = M.plan.pps, total = slots * pps, f = [0, 1, 0]; let len = 0, last = null;
      for (let q = 0; q <= total; q++) {
        const p = fn(q / total), a = fn(Math.max(0, q - 0.5) / total), b = fn(Math.min(total, q + 0.5) / total), t = norm(sub(b, a)); if (last) len += Math.hypot(...sub(p, last)); last = p;
        let d = f[0] * t[0] + f[1] * t[1] + f[2] * t[2]; f[0] -= d * t[0]; f[1] -= d * t[1]; f[2] -= d * t[2]; d = Math.hypot(...f); if (d < 1e-5) { f[0] = t[1]; f[1] = -t[0]; f[2] = 0.01; d = Math.hypot(...f); } f[0] /= d; f[1] /= d; f[2] /= d;
        const N = nf(p, q / total);
        for (const [s, j] of [[Math.min(slots - 1, Math.floor(q / pps)), 0], [Math.floor(q / pps) - 1, 1]]) {
          const ring = j ? (q % pps === 0 ? pps : -1) : q - s * pps; if (s < 0 || ring < 0 || ring > pps || (j && s === slots - 1)) continue;
          const o = ((from + s) * (pps + 1) + ring) * 12, D = loose.data; D[o] = p[0]; D[o + 1] = p[1]; D[o + 2] = p[2]; D[o + 3] = radius; enc(t[0], t[1], t[2], D, o + 4); enc(f[0], f[1], f[2], D, o + 6); enc(N[0], N[1], N[2], D, o + 8); D[o + 10] = depth; D[o + 11] = len;
        }
      }
    }
    function makeBalls() {
      const { sim, plan, n } = M, used = []; for (let i = 0; i < n && used.length < 4; i++) if (!used.includes(sim.yarn[i])) used.push(sim.yarn[i]);
      const slots = STRAND + WIND * used.length, h = Math.ceil(slots * (plan.pps + 1) * 3 / TEXW);
      if (loose.mesh) { scene.remove(loose.mesh); loose.geo.dispose(); loose.tex.dispose(); }
      loose.data = new Float32Array(h * TEXW * 4); loose.tex = dataTexture(TEXW, h, loose.data, THREE.FloatType);
      loose.inst = new THREE.InstancedBufferAttribute(new Float32Array(2 * slots), 2); loose.part = new THREE.InstancedBufferAttribute(new Float32Array(slots).fill(1), 1);
      loose.geo = instanced(plan.pps + 1, 9, loose.inst, loose.part); loose.geo.instanceCount = slots; loose.mesh = new THREE.Mesh(loose.geo, looseMat.show); loose.mesh.frustumCulled = false; loose.mesh.visible = false; scene.add(loose.mesh); looseMat.own.tPath.value = loose.tex;
      const total = new Map(); for (let i = 0; i < n; i++) total.set(sim.yarn[i], (total.get(sim.yarn[i]) || 0) + 1);
      // They lie to the right of the work, each a little nearer to the viewer than the last, so that a row of them takes little room.
      const size = clamp(0.13 * Math.max(M.max.y - M.min.y, 0.7 * (M.max.x - M.min.x)), 1.1, 3.4) / (1 + 0.12 * (used.length - 1));
      let x = M.max.x + size * 1.2, z = M.center.z - size * 0.4 * (used.length - 1), before = 0;
      loose.balls = used.map(y => {
        const R = size * (0.72 + 0.28 * Math.min(1, total.get(y) / n * used.length)); if (before) { const s = before + R; x += 0.34 * s; z += 0.98 * s; } before = R;
        return { yarn: y, R, x, z, first: sim.yarn.indexOf(y), id: sim.yarn.indexOf(y), scale: -1 };
      });
    }
    function windBall(b, scale) {
      const ball = loose.balls[b]; if (Math.abs(ball.scale - scale) < 0.012) return; ball.scale = scale;
      const R = ball.R * scale, y0 = M.floor + R, turns = 62, r = Math.max(M.plan.radius * 1.25, ball.R * 0.075), c = ball.c = [ball.x, y0, ball.z];
      writeStrand(STRAND + b * WIND, WIND, t => {
        // great circles whose plane slowly swings round, in three lays of different slant
        const lay = Math.floor(t * 2.999), a = 2 * Math.PI * turns * t, ph = 2 * Math.PI * (t * 3.0 * 0.97) + lay * 0.7, tilt = [1.52, 0.66, 1.12][lay], rr = R - r + (lay - 2) * r * 0.55 + 0.25 * r * Math.sin(a * 0.31);
        const ux = Math.cos(ph), uz = Math.sin(ph), vx = -Math.sin(ph) * Math.cos(tilt), vy = Math.sin(tilt), vz = Math.cos(ph) * Math.cos(tilt), ca = Math.cos(a) * rr, sa = Math.sin(a) * rr;
        return [c[0] + ux * ca + vx * sa, c[1] + vy * sa, c[2] + uz * ca + vz * sa];
      }, r, p => norm(sub(p, c)), 0.42);
    }
    function drawWorkingYarn(done) {
      const { sim, plan, n } = M, i = M.work.s;
      if (done || !loose.mesh || options.ball === false) { if (loose.mesh) loose.mesh.visible = false; return; }
      loose.mesh.visible = true;
      let bi = loose.balls.findIndex(b => b.yarn === sim.yarn[i]); if (bi < 0) bi = 0;
      loose.balls.forEach((b, q) => windBall(q, 1 - 0.42 * clamp(k / n, 0, 1)));
      const ball = loose.balls[bi], S = 12, rings = plan.pps + 1;
      // start exactly where the stitch being made ends
      let c = 0; while (c < live.count && live.ids[c] !== i) c++;
      const e = clamp(M.work.frac, 0.001, 1) * plan.pps, j = Math.floor(e), o = (c * rings + j) * S, o1 = (c * rings + Math.min(plan.pps, j + 1)) * S, D = live.data, f = e - j;
      const p0 = [0, 1, 2].map(q => lerp(D[o + q], D[o1 + q], f)), a = (c * rings + Math.max(0, j - 1)) * S, t0 = norm([0, 1, 2].map(q => D[o1 + q] - D[a + q]));
      const back = axisOf('nrm', i).map(e => e * (sim.face[i] < 0 ? -1 : 1)), end = [ball.c[0] - ball.R * ball.scale * 0.3, ball.c[1] + ball.R * ball.scale * 0.93, ball.c[2]], d = Math.hypot(...sub(end, p0));
      const bez = (A, B, C, E, t) => { const u = 1 - t; return [0, 1, 2].map(q => u * u * u * A[q] + 3 * u * u * t * B[q] + 3 * u * t * t * C[q] + t * t * t * E[q]); };
      // back: the side the yarn is held on, behind a knit stitch and in front of a purl
      // leaves the loop in the direction the yarn already has, swings round to the back, then hangs across to the ball
      const w = plan.w, over = norm(sub(end, p0)); let go = norm(add(add(over, back, -0.5), [0, 1, 0], -0.1)); const start = add(p0, t0, -0.05 * w), layout2 = M.layout, round2 = sim.rows[sim.row[i]].round || sim.pieces[sim.piece[i]].round;
      const lead = lerp(1.1, 0.2, clamp(1.6 * (t0[0] * back[0] + t0[1] * back[1] + t0[2] * back[2]), 0, 1)) * w;   // yarn that points at the viewer turns back at once
      let edge = null, mid = add(add(add(p0, t0, 0.6 * lead), back, -1.5 * w), over, 1.5 * w); const p2 = add(end, [0, 1, 0], 0.35 * d);
      // On its way back to the ball across a flat piece the yarn goes over the needle and passes behind the work, not across its face.
      if (!round2 && Math.hypot(end[0] - p0[0], end[2] - p0[2]) > 8 * w) {
        const nrm = axisOf('nrm', i), up = axisOf('up', i), row = sim.rows[sim.row[i]], q = layout2.pos, to = 3 * (sim.dir[i] > 0 ? row.first : row.last);
        const ahead = (q[to] - p0[0]) * over[0] + (q[to + 2] - p0[2]) * over[2];
        if (ahead > 4 * w || M.max.x - p0[0] > 6 * w && over[0] > 0.3) { mid = add(add(add(p0, nrm, -2.2 * w - M.needle.R), up, 0.9 * plan.h + 1.4 * M.needle.R), over, 0.8 * w); go = norm(add(add(over, nrm, -0.55), [0, 1, 0], -0.05));
          edge = [M.max.x + 1.5 * w, lerp(mid[1], end[1], 0.4), Math.min(M.min.z - w, end[2])]; }                                   // stays behind until it is past the last stitch
      }
      const turn = [0.86, -0.35, 0.37], hop = edge ? Math.hypot(...sub(edge, mid)) : 0, drop = edge ? Math.hypot(...sub(end, edge)) : 0;
      if (edge) writeStrand(0, STRAND, t => t < 0.25 ? bez(start, add(p0, t0, lead), add(mid, go, -1.0 * w), mid, t / 0.25) : t < 0.7 ? bez(mid, add(mid, go, 0.3 * hop), add(edge, turn, -0.3 * hop), edge, (t - 0.25) / 0.45)
        : bez(edge, add(edge, turn, 0.4 * drop), add(end, [0, 1, 0], 0.45 * drop), end, (t - 0.7) / 0.3), plan.radius * 0.96, () => [0, 1, 0], 99);
      else writeStrand(0, STRAND, t => t < 0.25 ? bez(start, add(p0, t0, lead), add(mid, go, -1.0 * w), mid, t / 0.25) : bez(mid, add(mid, go, 0.3 * d), p2, end, (t - 0.25) / 0.75), plan.radius * 0.96, () => [0, 1, 0], 99);
      const inst = loose.inst.array; for (let q = 0; q < STRAND; q++) { inst[2 * q] = q; inst[2 * q + 1] = ball.id; }
      loose.balls.forEach((b, q) => { for (let s = 0; s < WIND; s++) { const at = STRAND + q * WIND + s; inst[2 * at] = at; inst[2 * at + 1] = b.id; } });
      loose.inst.needsUpdate = true; loose.tex.needsUpdate = true;
    }

    /* ---------------------------------------------------------------- progress */

    function applyProgress() {
      if (!M) return;
      const { n, plan, chunks } = M, done = k >= n - 1e-6, s = done ? n : Math.floor(k);
      let extras = 0; if (done) extras = plan.extras; else { let a = 0, b = plan.extras; while (a < b) { const m = (a + b) >> 1; if (plan.owner[n + m] < s) a = m + 1; else b = m; } extras = a; }
      for (const c of chunks) c.shown = clamp((c.from < n ? s : n + extras) - c.from, 0, c.to - c.from);
      if (k <= 0) { M.hidden.forEach(i => { M.tintData[4 * i + 3] = M.base[i]; }); M.hidden = []; M.tint.needsUpdate = true; M.work = null; hideWork(); } else placeWork(k);
      contactDirty = true;
    }
    v.setProgress = function (kk) {
      if (!M) return;
      kk = clamp(+kk || 0, 0, M.n); if (kk === k) return;
      k = kk; applyProgress();
      if (view === 'follow') followTarget(false); else reframe();
      invalidate();
    };

    /* ---------------------------------------------------------------- camera */

    const cam = { target: new THREE.Vector3(), az: -0.4, el: 0.2, dist: 60, touched: false }, goal = { target: new THREE.Vector3(), az: -0.4, el: 0.2, dist: 60 };
    let view = 'fit', tween = null, chase = false;
    const still = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

    // Distance and centre so that the piece just fills the view from this direction.
    function fitFrom(az, el, fill, extra) {
      const { plan, n, layout, min, max } = M, q = layout.pos, step = Math.max(1, Math.floor(n / 900)), aspect = free.w / free.h || 1;
      const ty = Math.tan(FOV * DEG / 2) * fill, tx = ty * aspect, ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
      const f = [sa * ce, se, ca * ce], r = [ca, 0, -sa], u = [-sa * se, ce, -ca * se], c = M.center.toArray(), P = [];
      const take = (x, y, z) => { x -= c[0]; y -= c[1]; z -= c[2]; P.push(x * r[0] + z * r[2], x * u[0] + y * u[1] + z * u[2], x * f[0] + y * f[1] + z * f[2]); };
      for (let i = 0; i < n; i += step) take(q[3 * i], q[3 * i + 1], q[3 * i + 2]);
      for (const e of [0, 1, 2]) { let lo = 0, hi = 0; for (let i = 1; i < n; i++) { if (q[3 * i + e] < q[3 * lo + e]) lo = i; if (q[3 * i + e] > q[3 * hi + e]) hi = i; } take(q[3 * lo], q[3 * lo + 1], q[3 * lo + 2]); take(q[3 * hi], q[3 * hi + 1], q[3 * hi + 2]); }
      if (extra) for (const p of extra) take(p[0], p[1], p[2]);
      let cx = 0, cy = 0, d = M.radius * 4; const pad = 0.7 * plan.w;
      for (let it = 0; it < 14; it++) {
        let l = 1e9, h = -1e9, b = 1e9, t = -1e9, need = 0;
        for (let i = 0; i < P.length; i += 3) { const z = Math.max(0.1, d - P[i + 2]), x = (P[i] - cx) / z, y = (P[i + 1] - cy) / z; if (x < l) l = x; if (x > h) h = x; if (y < b) b = y; if (y > t) t = y; }
        cx += (l + h) / 2 * d; cy += (b + t) / 2 * d;
        for (let i = 0; i < P.length; i += 3) need = Math.max(need, (Math.abs(P[i] - cx) + pad) / tx + P[i + 2], (Math.abs(P[i + 1] - cy) + pad) / ty + P[i + 2]);
        d = need;
      }
      return { az, el, dist: Math.max(d, 3), target: new THREE.Vector3(c[0] + r[0] * cx + u[0] * cy, c[1] + u[1] * cy, c[2] + r[2] * cx + u[2] * cy) };
    }
    /*
     * While something is being knitted the balls of yarn and, as far as that is reasonable, the needles belong in the
     * picture too. A wide window has room for them beside the piece; in a narrow one the camera has to step back.
     */
    function withWork(az, el, fill) {
      const p0 = fitFrom(az, el, fill); if (!M.work || k >= M.n) return p0;
      const { sim, layout } = M, balls = [], needles = [], ca = Math.cos(az), sa = Math.sin(az), se = Math.sin(el), ce = Math.cos(el), q = layout.pos;
      if (options.ball !== false) for (const b of loose.balls) { const y = M.floor + b.R; for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) balls.push([b.x + (u * ca - v * sa * se) * b.R, y + v * ce * b.R, b.z + (-u * sa - v * ca * se) * b.R]); }
      const s = M.work.s, r = sim.rows[sim.row[s]];
      if (r && r.last > r.first && !r.round && !circular(sim.piece[s])) {
        const a = 3 * r.first, b = 3 * r.last, mid = [0, 1, 2].map(e => (q[a + e] + q[b + e]) / 2), d = norm([0, 1, 2].map(e => q[b + e] - q[a + e])), L = needleLength(sim.piece[s]);
        needles.push(add(mid, d, L), add(mid, d, -L));
      }
      const inside = list => {                                  // seen from p0
        const t = Math.tan(FOV * DEG / 2) * 0.98, tx = t * free.w / free.h, f = [sa * ce, se, ca * ce], c = p0.target;
        return list.every(p => { const x = p[0] - c.x, y = p[1] - c.y, z = p[2] - c.z, w = p0.dist - (x * f[0] + y * f[1] + z * f[2]); return w > 0 && Math.abs(x * ca - z * sa) <= tx * w && Math.abs(-x * sa * se + y * ce - z * ca * se) <= t * w; });
      };
      if (inside(balls.concat(needles))) return p0;
      const p1 = inside(balls) ? p0 : fitFrom(az, el, Math.min(0.94, fill + 0.04), balls); if (!needles.length) return p1;
      const p2 = fitFrom(az, el, Math.min(0.94, fill + 0.04), balls.concat(needles)), dist = Math.max(p1.dist, Math.min(p2.dist, 1.4 * p0.dist)), t = clamp((dist - p1.dist) / Math.max(1e-6, p2.dist - p1.dist), 0, 1);
      return { az, el, dist, target: p1.target.clone().lerp(p2.target, t) };
    }
    const workingStitch = () => { if (!M) return -1; if (k >= M.n || k <= 0) return -1; return Math.min(M.n - 1, Math.floor(k)); };
    // The stitch in the middle of what faces the camera.
    function middleStitch(az) {
      const { n, layout, center } = M, q = layout.pos, N = layout.nrm, d = [Math.sin(az), Math.cos(az)]; let best = 0, score = 1e9;
      for (let i = 0; i < n; i++) { const s = Math.hypot(q[3 * i] - center.x, 1.1 * (q[3 * i + 1] - center.y), q[3 * i + 2] - center.z) - 0.8 * M.radius * (N[3 * i] * d[0] + N[3 * i + 2] * d[1]); if (s < score) { score = s; best = i; } }
      return best;
    }
    const isFlat = () => !!M && (M.max.z - M.min.z) < 0.45 * Math.max(1, M.max.x - M.min.x);
    function pose(name) {
      const wide = clamp(((M.max.x - M.min.x) / Math.max(1, M.max.y - M.min.y) / (free.w / free.h || 1) - 1) / 2.5, 0, 1);
      const flat = isFlat(), az = -(flat ? 0.42 + 0.22 * wide : 0.5), el = flat ? 0.16 : 0.27;
      if (name === 'front') return withWork(0, 0.03, 0.92);
      if (name === 'back') return withWork(Math.PI - 0.12, 0.08, 0.92);
      if (name === 'top') return withWork(-0.25, flat ? 0.85 : 1.22, 0.90);
      if (name === 'close' || name === 'follow') {
        const i = name === 'follow' && workingStitch() < 0 ? M.n - 1 : workingStitch() >= 0 ? workingStitch() : middleStitch(cam.touched ? cam.az : -0.3), q = M.layout, N = [q.nrm[3 * i], q.nrm[3 * i + 1], q.nrm[3 * i + 2]];
        // Following every stitch round a cord or a thumb would only make the viewer dizzy.
        const row = q.pos.length && M.sim.rows[M.sim.row[i]], narrow = row && (row.round || M.sim.pieces[M.sim.piece[i]].round) && (row.last - row.first + 1) * M.plan.w < 14;
        const ox = q.pos[3 * i] - M.center.x, oz = q.pos[3 * i + 2] - M.center.z;       // from the side it stands out on, or from the front
        const a = narrow ? (Math.hypot(ox, oz) > 0.25 * M.radius ? Math.atan2(ox, oz) : 0) : Math.hypot(N[0], N[2]) > 0.25 ? Math.atan2(N[0], N[2]) : cam.az, e = Math.asin(clamp(N[1], -1, 1));
        const across = name === 'close' ? 9 : 15;
        return { az: a - (name === 'close' ? 0.30 : 0.22), el: clamp(e * 0.7 + 0.24, -0.2, 1.3), dist: across * M.plan.w / (2 * Math.tan(FOV * DEG / 2) * Math.min(1.15, free.w / free.h || 1)), target: new THREE.Vector3(q.pos[3 * i], q.pos[3 * i + 1], q.pos[3 * i + 2]) };
      }
      return withWork(az, el, 0.90);
    }
    // Going from finished to unfinished work, or on to the next piece, changes what has to be in the picture.
    let framed = '', settled = 0;
    const scene2 = () => !M || !M.work || k >= M.n || k <= 0 ? '' : 'work ' + M.sim.piece[M.work.s];
    function reframe() {
      const now = scene2(); if (now === framed) return; framed = now;
      if (!cam.touched && (view === 'fit' || view === 'front' || view === 'back' || view === 'top')) frameView(view, performance.now() - settled < 250);
    }
    function moveTo(p, instant) {
      const to = { az: cam.az + wrapAngle(p.az - cam.az), el: p.el, dist: p.dist, target: p.target.clone() };
      if (instant || still.matches || !W) { cam.az = p.az; cam.el = to.el; cam.dist = to.dist; cam.target.copy(to.target); tween = null; return; }
      tween = { from: { az: cam.az, el: cam.el, dist: cam.dist, target: cam.target.clone() }, to, t0: performance.now(), ms: 750 };
    }
    function frameView(name, instant) { chase = false; if (instant) settled = performance.now(); framed = scene2(); if (M) moveTo(pose(name), instant); }
    v.setView = function (name, instant) {
      if (name === view && name === 'follow' && !cam.touched) { followTarget(true); return; }
      view = name; cam.touched = false; if (!M) return;
      if (name === 'follow') followTarget(true); else frameView(name, instant === true);
      invalidate();
    };
    // Follow mode: glide after the working stitch, turning with a tube; the user's own zoom and tilt are kept.
    const follow = { az: -0.22, el: 0.24, dist: 0 };
    function followTarget(reset) {
      if (!M) return; const p = pose('follow');
      if (reset) { follow.dist = p.dist; follow.off = 0; follow.el = p.el; moveTo(p); }
      goal.target.copy(p.target); goal.az = p.az + (follow.off || 0); goal.el = follow.el; goal.dist = follow.dist; chase = true;
    }
    function stepCamera(now, dt) {
      let busy = false;
      if (tween) {
        const t = clamp((now - tween.t0) / tween.ms, 0, 1), e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2, a = tween.from, b = tween.to;
        cam.az = lerp(a.az, b.az, e); cam.el = lerp(a.el, b.el, e); cam.dist = Math.exp(lerp(Math.log(a.dist), Math.log(b.dist), e)); cam.target.lerpVectors(a.target, b.target, e);
        if (t >= 1) tween = null; busy = true;
      } else if (chase && view === 'follow') {
        const g = still.matches ? 1 : 1 - Math.exp(-dt * 3.2), d = wrapAngle(goal.az - cam.az);
        cam.target.lerp(goal.target, g); cam.az += d * g * 0.7; cam.el += (goal.el - cam.el) * g; cam.dist += (goal.dist - cam.dist) * g;
        if (cam.target.distanceTo(goal.target) > 0.004 || Math.abs(d) > 0.002 || Math.abs(goal.dist - cam.dist) > 0.01) busy = true;
      }
      if (Math.abs(spin.az) + Math.abs(spin.el) > 1e-4 && !pointers.size) { cam.az += spin.az * dt; cam.el = clampEl(cam.el + spin.el * dt); const f = Math.exp(-dt * 5); spin.az *= f; spin.el *= f; if (Math.abs(spin.az) + Math.abs(spin.el) < 0.01) spin.az = spin.el = 0; busy = true; }
      return busy;
    }
    const clampEl = e => clamp(e, -1.35, 1.5), spin = { az: 0, el: 0 }, right3 = new THREE.Vector3(), up3 = new THREE.Vector3(), back3 = new THREE.Vector3();
    function placeCamera() {
      const ce = Math.cos(cam.el);
      back3.set(Math.sin(cam.az) * ce, Math.sin(cam.el), Math.cos(cam.az) * ce);
      camera.position.copy(cam.target).addScaledVector(back3, cam.dist); camera.up.set(0, 1, 0); camera.lookAt(cam.target);
      const reach = M ? M.radius + camera.position.distanceTo(M.center) + 60 : 200; camera.near = Math.max(0.05, cam.dist * 0.04); camera.far = reach; camera.aspect = free.w / free.h || 1;
      if (insets) camera.setViewOffset(free.w, free.h, -free.x, -free.y, W, H);   // updates the projection too
      else camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      right3.setFromMatrixColumn(camera.matrixWorld, 0); up3.setFromMatrixColumn(camera.matrixWorld, 1);
      // Key light over the viewer's left shoulder, raking across the stitches. In front of (or behind) a flat piece it
      // stays nearer to the fabric's own normal, or a turned piece would be lit edge-on.
      const ca = Math.cos(cam.az), rel = wrapAngle(ca >= 0 ? cam.az : cam.az - Math.PI), held = isFlat() ? smooth(0.08, 0.5, Math.abs(ca)) : 0;
      const a0 = cam.az - 0.66, a1 = cam.az - rel + 0.35 * rel - 0.58, e = clamp(0.60 + 0.45 * cam.el, 0.22, 1.35), c = Math.cos(e);
      U.uKey.value.set(lerp(Math.sin(a0), Math.sin(a1), held) * c, Math.sin(e), lerp(Math.cos(a0), Math.cos(a1), held) * c).normalize();
    }

    /* ---------------------------------------------------------------- rendering */

    const lightCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), shadowAtV = new THREE.Vector3(), tmp = new THREE.Vector3(), clipLight = new THREE.Matrix4(); let contactDirty = true;
    const casters = [];
    function swapToCast(on) {
      if (on) {
        casters.length = 0; const put = (mesh, mat, geo) => { casters.push([mesh, mesh.material, mesh.geometry, mesh.visible]); mesh.material = mat; if (geo) mesh.geometry = geo; };
        for (const c of M.chunks) { c.geos[LODS.length].instanceCount = c.shown; put(c.mesh, fabricMat.cast, c.geos[LODS.length]); c.mesh.visible = c.shown > 0; casters.push([c.hair, c.hair.material, c.hair.geometry, c.hair.visible]); c.hair.visible = false; }
        if (live.mesh) { put(live.mesh, liveMat.cast); casters.push([live.hair, live.hair.material, live.hair.geometry, live.hair.visible]); live.hair.visible = false; }
        if (loose.mesh) put(loose.mesh, looseMat.cast); put(solid.mesh, solidCast); casters.push([floor, floor.material, floor.geometry, floor.visible]); floor.visible = false;
      } else for (const [m, a, g, s] of casters) { m.material = a; m.geometry = g; m.visible = s; }
    }
    function renderShadow() {
      // fitted to what is in view, so close-ups get crisp shadows between the loops
      const half = Math.tan(FOV * DEG / 2) * cam.dist, reach = half * Math.max(1, H / free.h, W / free.h) * 1.25 + 1.5, R = Math.min(M.radius * 1.15 + 3, reach), whole = M.radius * 2 + 12;
      shadowAtV.copy(R < M.radius + 2 ? cam.target : M.center);
      const d = tmp.copy(shadowAtV).sub(M.center).length() + whole;
      lightCam.left = lightCam.bottom = -R; lightCam.right = lightCam.top = R; lightCam.near = 0; lightCam.far = 2 * d; lightCam.position.copy(shadowAtV).addScaledVector(U.uKey.value, d); lightCam.up.set(0, 1, 0.001); lightCam.lookAt(shadowAtV);
      lightCam.updateProjectionMatrix(); lightCam.updateMatrixWorld(); clipLight.multiplyMatrices(lightCam.projectionMatrix, lightCam.matrixWorldInverse);
      U.uShadowM.value.copy(clipLight); U.uCast.value.copy(clipLight); U.uShadowTexel.value.set(1 / shadowSize, 2 * R / shadowSize); U.uShrink.value = 0.97; U.uShadowDepth.value = 2 * d;
      renderer.setRenderTarget(shadowRT); renderer.setClearColor(0xffffff, 1); renderer.clear(); renderer.render(scene, lightCam);
    }
    function renderContact() {
      // looking up from under the floor: the nearer, the darker
      const pad = 0.55 * M.radius + 4, hx = (M.max.x - M.min.x) / 2 + pad + 4, hz = (M.max.z - M.min.z) / 2 + pad + 4, y = Math.min(M.floor, M.min.y) - 0.02, tall = clamp(0.35 * (M.max.y - M.min.y), 3, 12);
      lightCam.left = -hx; lightCam.right = hx; lightCam.bottom = -hz; lightCam.top = hz; lightCam.near = 0; lightCam.far = tall + 2; lightCam.position.set(M.center.x, y - 1, M.center.z); lightCam.up.set(0, 0, -1); lightCam.lookAt(M.center.x, y + 10, M.center.z);
      lightCam.updateProjectionMatrix(); lightCam.updateMatrixWorld(); U.uCast.value.multiplyMatrices(lightCam.projectionMatrix, lightCam.matrixWorldInverse); U.uFloorY.value.set(y, tall); U.uShrink.value = 1.3;
      renderer.setRenderTarget(contactA); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene, lightCam);
      quad.material = blurMat;
      for (const [sx, sy] of [[2.2, 0], [0, 2.2], [1.2, 0], [0, 1.2]]) {
        const a = blurMat.uniforms.tMap.value === contactA.texture ? contactB : contactA, from = sx > 2 ? contactA : a, to = from === contactA ? contactB : contactA;
        blurMat.uniforms.tMap.value = from.texture; blurMat.uniforms.uStep.value.set(sx / 384, sy / 384 * hx / hz); renderer.setRenderTarget(to); renderer.render(quadScene, quadCam); blurMat.uniforms.tMap.value = to.texture;
      }
      floorMat.uniforms.tMap.value = blurMat.uniforms.tMap.value; blurMat.uniforms.tMap.value = null;
      floor.position.set(M.center.x, y, M.center.z); floor.scale.set(hx, hz, 1); floorMat.uniforms.uArea.value.set(M.center.x, M.center.z, hx, hz); contactDirty = false;
    }
    function chooseDetail() {
      // size of one stitch on the screen, in device pixels
      const scale = free.h * dpr / (2 * Math.tan(FOV * DEG / 2)) * M.plan.w, near = c => Math.max(cam.dist * 0.92, camera.position.distanceTo(c.sphere.center) - c.sphere.radius);
      let hairs = 0;
      for (const c of M.chunks) {
        const px = scale / near(c), l = Math.max(slow ? 3 : 0, LODS.findIndex(q => px >= q.px)), g = c.geos[l];
        if (c.mesh.geometry !== g) c.mesh.geometry = g; g.instanceCount = c.shown; c.mesh.visible = c.shown > 0;
        c.hair.visible = c.shown > 0 && px > 34 && !slow; if (c.hair.visible) { c.hair.geometry.instanceCount = c.shown; hairs = Math.max(hairs, px); }
      }
      const px = scale / Math.max(0.1, cam.dist); U.uFuzz.value = 0.6 * smooth(30, 75, px);
      if (live.mesh) { live.hair.visible = live.mesh.visible && live.count > 0 && px > 30 && !slow; live.hair.geometry.instanceCount = live.count; }
      U.uHi.value = hiRow >= 0 || selected >= 0 ? 1 : 0;
    }
    function draw() {
      if (!W || !H) return;
      placeCamera();
      if (M) {
        chooseDetail(); swapToCast(true); if (contactDirty) renderContact(); renderShadow(); swapToCast(false); U.uShrink.value = 1; chooseDetail();
        floorMat.uniforms.uFade.value = smooth(-0.06, 0.10, cam.el + 0.03);
      }
      renderer.setRenderTarget(null); renderer.setClearColor(U.uBg.value, 1); renderer.clear();
      quad.material = backMat; backMat.uniforms.uAspect.value = W / H; renderer.render(quadScene, quadCam); renderer.clearDepth();
      renderer.render(scene, camera);
    }

    // One frame at a time, and only when something changed. When the browser is slow to give us the next frame the
    // graphics chip is behind: draw coarser while things move, and finely again once they rest.
    let last = 0, asked = 0, slow = false, cost = 0, settle = 0;
    function tick(now) {
      frame = 0; if (disposed) return;
      const dt = clamp((now - last) / 1000, 0.001, 0.05); last = now;
      cost = cost * 0.8 + Math.min(200, performance.now() - asked) * 0.2;
      if (cost > 45 && !slow) { slow = true; applySize(); }
      const busy = stepCamera(now, dt) || pointers.size > 0;
      draw();
      if (slow) { clearTimeout(settle); settle = setTimeout(() => { slow = false; cost = 0; applySize(); invalidate(); }, 400); }
      if (busy) invalidate();
    }
    function invalidate() { if (!frame && !disposed) { asked = performance.now(); frame = requestAnimationFrame(tick); } }

    function applySize() {
      dpr = Math.min(2, globalThis.devicePixelRatio || 1); if (M && M.n > 20000) dpr = Math.min(dpr, 1.5); if (slow) dpr = Math.max(0.75, dpr * 0.6);
      renderer.setPixelRatio(dpr); renderer.setSize(W, H, false);
    }
    v.resize = function () {
      const r = host.getBoundingClientRect(), w = Math.round(r.width), h = Math.round(r.height); if (!w || !h || disposed) return;
      const was = W; if (w !== W || h !== H) { W = w; H = h; measureFree(); applySize(); if (M && !cam.touched && (view !== 'follow' || !was)) frameView(view === 'follow' ? 'fit' : view, true); if (view === 'follow' && M && was) followTarget(false); }
      const moving = !!frame; if (frame) { cancelAnimationFrame(frame); frame = 0; } draw();
      if (moving) invalidate();                                  // a camera move or glide under way goes on
    };

    /*
     * Pixels at each side of the host that are covered by titles and tools: pieces are framed clear of them, while the
     * picture itself still fills the whole canvas. setInsets(null) goes back to using everything.
     */
    v.setInsets = function (box) {
      const px = e => Math.max(0, Number.isFinite(+(box && box[e])) ? +box[e] : 0), next = box ? { top: px('top'), right: px('right'), bottom: px('bottom'), left: px('left') } : null;
      if (disposed || JSON.stringify(next) === JSON.stringify(insets)) return;
      if (insets && !next) camera.clearViewOffset();
      insets = next; if (!W || !H) return;
      measureFree(); if (M && !cam.touched) { if (view === 'follow') followTarget(false); else frameView(view, !tween); }
      invalidate();
    };

    /* ---------------------------------------------------------------- theme */

    v.setTheme = function (t) {
      t = t || {};
      const lin = hex => { const c = [0, 0, 0]; KNIT.hexToLinear(hex, c, 0); return c; };
      const bg = lin(t.bg || '#ece7df'), fl = lin(t.floor || t.bg || '#e2dbd0'), dark = bg[0] * 0.3 + bg[1] * 0.6 + bg[2] * 0.1 < 0.12;
      U.uBg.value.setRGB(bg[0], bg[1], bg[2], THREE.LinearSRGBColorSpace);
      const srgb = c => c.map(e => e <= 0.0031308 ? e * 12.92 : 1.055 * Math.pow(e, 1 / 2.4) - 0.055), f = srgb(fl), s = srgb(fl.map((e, i) => e * (dark ? 0.08 : [0.16, 0.14, 0.15][i])));
      floorMat.uniforms.uFloor.value.setRGB(f[0], f[1], f[2], THREE.LinearSRGBColorSpace); floorMat.uniforms.uShade.value.setRGB(s[0], s[1], s[2], THREE.LinearSRGBColorSpace);
      invalidate();
    };

    /* ---------------------------------------------------------------- picking */

    const ndc = new THREE.Vector2(), ray = new THREE.Raycaster();
    function pickAt(x, y) {
      if (!M || !W) return null;
      const r = canvas.getBoundingClientRect(); ndc.set((x - r.left) / r.width * 2 - 1, 1 - (y - r.top) / r.height * 2); placeCamera(); ray.setFromCamera(ndc, camera);
      const o = ray.ray.origin, d = ray.ray.direction, q = M.layout.pos, w = M.plan.w, top = Math.min(M.n, Math.ceil(k)), lim = 0.95 * w; let best = -1, score = 1e9, depth = 0;
      for (let i = 0; i < top; i++) {
        const ax = q[3 * i] - o.x, ay = q[3 * i + 1] - o.y, az = q[3 * i + 2] - o.z, t = ax * d.x + ay * d.y + az * d.z; if (t < 0) continue;
        const e2 = ax * ax + ay * ay + az * az - t * t; if (e2 > lim * lim) continue;
        const s = t + Math.sqrt(Math.max(0, e2)) * 2.2; if (s < score) { score = s; best = i; depth = t; }
      }
      return best < 0 ? null : { id: best, point: [o.x + d.x * depth, o.y + d.y * depth, o.z + d.z * depth], depth };
    }
    v.pick = (x, y) => { const p = pickAt(x, y); return p ? p.id : -1; };

    /* ---------------------------------------------------------------- mouse, touch, keyboard */

    const pointers = new Map(); let gesture = null, grab = null;
    const plane = new THREE.Plane(), hit = new THREE.Vector3();
    const pan = (dx, dy) => { const s = 2 * Math.tan(FOV * DEG / 2) * cam.dist / free.h; cam.target.addScaledVector(right3, -dx * s).addScaledVector(up3, dy * s); userMoved(); chase = false; };
    const zoom = (f, x, y) => {
      const d = clamp(cam.dist * f, 1.6, M ? M.radius * 14 + 20 : 400), r = canvas.getBoundingClientRect(), s = 2 * Math.tan(FOV * DEG / 2) * (cam.dist - d) / free.h;
      if (view === 'follow' && chase) { follow.dist = goal.dist = cam.dist = d; } else if (x != null) cam.target.addScaledVector(right3, (x - r.left - free.x - free.w / 2) * s).addScaledVector(up3, -(y - r.top - free.y - free.h / 2) * s);
      cam.dist = d; userMoved();
    };
    const orbit = (dx, dy) => { cam.az -= dx; cam.el = clampEl(cam.el + dy); if (view === 'follow' && chase) { follow.off = (follow.off || 0) - dx; goal.az -= dx; follow.el = goal.el = cam.el; } userMoved(); };
    function userMoved() { tween = null; cam.touched = true; if (v.onViewChange) v.onViewChange(); invalidate(); }

    function down(e) {
      if (e.pointerType === 'mouse' && e.button > 2) return;
      canvas.focus({ preventScroll: true }); try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); spin.az = spin.el = 0;
      if (pointers.size === 1) {
        gesture = { kind: e.button === 2 || e.button === 1 || e.shiftKey ? 'pan' : 'orbit', x: e.clientX, y: e.clientY, moved: 0, t: performance.now(), lastT: performance.now() };
        if (v.grabEnabled && gesture.kind === 'orbit') {
          const p = pickAt(e.clientX, e.clientY);
          if (p) { gesture.kind = 'grab'; grab = p; plane.setFromNormalAndCoplanarPoint(back3, hit.fromArray(p.point)); canvas.style.cursor = 'grabbing'; if (v.onGrabStart) v.onGrabStart(p.id, p.point.slice()); }
        }
      } else if (pointers.size === 2) { endGrab(); const [a, b] = Array.from(pointers.values()); gesture = { kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, moved: 99 }; }
      if (gesture.kind === 'orbit') canvas.style.cursor = 'grabbing';
      e.preventDefault(); invalidate();
    }
    function move(e) {
      const p = pointers.get(e.pointerId); if (!p) { hover(e); return; }
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; if (!gesture) return;
      if (gesture.kind === 'pinch') {
        const [a, b] = Array.from(pointers.values()); if (!b) return; const d = Math.hypot(a.x - b.x, a.y - b.y), x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
        pan(x - gesture.x, y - gesture.y); if (d > 5) zoom(gesture.d / d, x, y); gesture.d = d; gesture.x = x; gesture.y = y; return;
      }
      gesture.moved += Math.abs(dx) + Math.abs(dy);
      if (gesture.kind === 'grab') {
        const r = canvas.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2); ray.setFromCamera(ndc, camera);
        if (ray.ray.intersectPlane(plane, hit) && v.onGrabMove) v.onGrabMove([hit.x, hit.y, hit.z]);
      } else if (gesture.moved > 4) {
        if (gesture.kind === 'pan') pan(dx, dy);
        else { const s = 5.2 / Math.max(300, Math.min(W, H)), now = performance.now(), dt = Math.max(8, now - gesture.lastT) / 1000; gesture.lastT = now; orbit(dx * s, dy * s); spin.az = clamp(lerp(spin.az, -dx * s / dt, 0.4), -2.5, 2.5); spin.el = clamp(lerp(spin.el, dy * s / dt, 0.4), -1.5, 1.5); }
      }
    }
    function endGrab() { if (!grab) return; grab = null; if (v.onGrabEnd) v.onGrabEnd(); }
    function up(e) {
      if (!pointers.delete(e.pointerId)) return;
      const g = gesture; canvas.style.cursor = 'grab';
      if (g && g.kind === 'grab') endGrab();
      if (g && g.moved <= 4 && e.type === 'pointerup' && g.kind !== 'pinch' && performance.now() - g.t < 600 && v.onPick) v.onPick(v.pick(e.clientX, e.clientY));
      if (g && g.kind === 'orbit' && performance.now() - g.lastT > 60) spin.az = spin.el = 0;
      if (still.matches) spin.az = spin.el = 0;
      if (g && g.kind === 'pinch' && pointers.size === 1) { const p = Array.from(pointers.values())[0]; gesture = { kind: 'orbit', x: p.x, y: p.y, moved: 99, t: 0, lastT: performance.now() }; } else if (!pointers.size) gesture = null;
      invalidate();
    }
    let hoverAt = 0;
    function hover(e) { if (!v.grabEnabled || e.pointerType !== 'mouse' || performance.now() - hoverAt < 60) return; hoverAt = performance.now(); canvas.style.cursor = v.pick(e.clientX, e.clientY) >= 0 ? 'pointer' : 'grab'; }
    function wheel(e) { e.preventDefault(); const u = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 300 : 1; zoom(Math.exp(clamp(e.deltaY * u, -240, 240) * (e.ctrlKey ? 0.008 : 0.0016)), e.clientX, e.clientY); }
    function dbl(e) { const p = pickAt(e.clientX, e.clientY); if (!p) { v.setView('fit'); return; } const near = 14 * M.plan.w / (2 * Math.tan(FOV * DEG / 2)); cam.touched = true; chase = false; moveTo({ az: cam.az, el: cam.el, dist: Math.min(cam.dist, near), target: new THREE.Vector3().fromArray(p.point) }); invalidate(); }
    function key(e) {
      if (e.altKey || e.ctrlKey || e.metaKey) return; const s = 0.12, K = e.key;
      if (/^Arrow/.test(K)) { const x = K === 'ArrowLeft' ? -1 : K === 'ArrowRight' ? 1 : 0, y = K === 'ArrowUp' ? 1 : K === 'ArrowDown' ? -1 : 0; if (e.shiftKey) pan(-x * 40, y * 40); else orbit(x * s, y * s); }
      else if (K === '+' || K === '=') zoom(0.86); else if (K === '-' || K === '_') zoom(1 / 0.86); else if (K === 'Home') v.setView('fit'); else return;
      e.preventDefault(); e.stopPropagation();
    }
    const menu = e => e.preventDefault(), lost = e => { e.preventDefault(); if (frame) cancelAnimationFrame(frame); frame = 0; }, restored = () => { if (M) { M.path.needsUpdate = M.tint.needsUpdate = true; if (live.tex) live.tex.needsUpdate = true; if (loose.tex) loose.tex.needsUpdate = true; } contactDirty = true; invalidate(); };
    const listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['lostpointercapture', up], ['wheel', wheel, { passive: false }], ['dblclick', dbl], ['keydown', key], ['contextmenu', menu], ['webglcontextlost', lost], ['webglcontextrestored', restored]];
    listeners.forEach(([n, f, o]) => canvas.addEventListener(n, f, o));
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => v.resize()) : null; if (watch) watch.observe(host);

    /* ---------------------------------------------------------------- pictures and goodbye */

    v.snapshot = function (opts) {
      opts = opts || {};
      return new Promise((ok, fail) => {
        if (disposed) { fail(new Error('The 3D view is closed.')); return; }
        if (!W) v.resize(); if (tween) { const t = tween.to; cam.az = t.az; cam.el = t.el; cam.dist = t.dist; cam.target.copy(t.target); tween = null; }
        // Nothing lies over a saved picture, so the work moves to the middle of it.
        const { x, y } = free; free.x = (W - free.w) / 2; free.y = (H - free.h) / 2;
        draw(); canvas.toBlob(b => b ? ok(b) : fail(new Error('The picture could not be made.')), opts.type || 'image/png', opts.quality);
        free.x = x; free.y = y; if (insets) draw();
      });
    };
    v.dispose = function () {
      if (disposed) return; disposed = true; if (frame) cancelAnimationFrame(frame); clearTimeout(settle); if (watch) watch.disconnect(); listeners.forEach(([n, f, o]) => canvas.removeEventListener(n, f, o));
      dropModel(); if (live.mesh) { live.geo.dispose(); live.hair.geometry.dispose(); live.tex.dispose(); } if (loose.mesh) { loose.geo.dispose(); loose.tex.dispose(); }
      solid.geo.dispose(); floor.geometry.dispose(); quad.geometry.dispose(); mats.forEach(m => m.dispose()); shadowRT.depthTexture.dispose(); shadowRT.dispose(); contactA.dispose(); contactB.dispose();
      renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    };
    v._cam = cam;        // used by the test pages
    v.stats = () => ({ triangles: renderer.info.render.triangles, calls: renderer.info.render.calls, dpr, slow, view, az: cam.az, el: cam.el, dist: cam.dist, progress: k });
    v.setTheme({}); v.resize();
    return v;
  };

  /*
   * A still picture of a piece, for lists. One hidden viewer is kept and shared; it goes away after a while.
   * renderThumb(sim, layout, {width, height, colors, theme, view, progress}) -> Promise<Blob>
   */
  let thumb = null, queue = Promise.resolve();
  KNIT.renderThumb = function (sim, layout, opts) {
    opts = opts || {};
    const job = queue.then(async () => {
      const w = opts.width || 320, h = opts.height || 240;
      if (!thumb) { const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-9999px;top:0;pointer-events:none'; host.setAttribute('aria-hidden', 'true'); document.body.appendChild(host); thumb = { host, timer: 0, v: null }; }
      clearTimeout(thumb.timer); thumb.host.style.width = w + 'px'; thumb.host.style.height = h + 'px';
      if (!thumb.v) thumb.v = KNIT.createViewer(thumb.host, { ball: false }); else thumb.v.resize();
      const v = thumb.v; v.setTheme(opts.theme || {}); v.setColors(opts.colors || null); v.setModel(sim, layout); if (opts.progress != null) v.setProgress(opts.progress); v.setView(opts.view || 'fit', true);
      const blob = await v.snapshot();
      thumb.timer = setTimeout(() => { if (thumb) { thumb.v.dispose(); thumb.host.remove(); thumb = null; } }, 8000);
      return blob;
    });
    queue = job.catch(() => {}); return job;
  };
})();
