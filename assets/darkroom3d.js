/*
 * Darkroom Lab の詳細ページの3D演出（three.js r128）
 *  1. .journey  スクロールに合わせて フィルム → 引き伸ばし機 → 現像液 → 完成したプリント
 *  2. .dodge    覆い焼きの体験。光を当てている間、手の影を落とした所だけ明るく仕上がる
 *  3. .drying   乾燥ロープに吊るしたプリント。マウスや指で風が起きる
 * 見えている間だけ描画する。WebGL が使えないときは、HTML の写真がそのまま並ぶ。
 */
(function () {
  if (!window.THREE) return;
  var T = THREE;
  var script = document.currentScript;
  var BASE = (script && script.getAttribute('data-assets')) || 'assets/';
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function seg(x, a, b) { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }
  function lerp(a, b, x) { return a + (b - a) * x; }

  var loader = new T.TextureLoader();
  function texture(name, done) {
    return loader.load(BASE + name, function (t) { if (done) done(t); });
  }

  // 画面に近づいたら用意し、見えている間だけ動かす
  function mount(el, build) {
    var view = null, visible = false, raf = 0, last = 0;
    function tick(now) {
      raf = 0;
      if (!visible || document.hidden || !view) return;
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      view.frame(dt);
      raf = requestAnimationFrame(tick);
    }
    function wake() { last = 0; if (!raf && visible && view) raf = requestAnimationFrame(tick); }
    new IntersectionObserver(function (es) {
      visible = es[es.length - 1].isIntersecting;
      if (visible && !view) view = build();
      wake();
    }, { rootMargin: '30% 0px' }).observe(el);
    document.addEventListener('visibilitychange', wake);
  }

  function makeRenderer(holder) {
    var r = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.setClearColor(0x000000, 0);
    r.domElement.setAttribute('aria-hidden', 'true');
    holder.appendChild(r.domElement);
    return r;
  }
  function fitTo(holder, renderer, onSize) {
    function go() {
      var w = holder.clientWidth, h = holder.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      onSize(w, h);
    }
    new ResizeObserver(go).observe(holder);
    go();
  }

  var webgl = (function () {
    try { var c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); }
    catch (e) { return false; }
  })();
  if (!webgl || !('IntersectionObserver' in window) || !('ResizeObserver' in window)) return;
  document.documentElement.classList.add('gl');

  var NOISE = [
    'float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }',
    'float noise(vec2 p) {',
    '  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);',
    '}'
  ].join('\n');
  var UV_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';

  /* ------------------------------------------------------------------ */
  /* 1. フィルムからプリントまで                                          */
  /* ------------------------------------------------------------------ */
  var journey = document.querySelector('.journey');
  if (journey) {
    var steps = [].slice.call(journey.querySelectorAll('.j-step'));
    var dots = [].slice.call(journey.querySelectorAll('.j-dots a'));
    var current = -1;
    var rawProgress = function () {
      var r = journey.getBoundingClientRect();
      return clamp(-r.top / Math.max(1, r.height - window.innerHeight), 0, 1) * 4;
    };
    var markStep = function () {
      var i = Math.min(3, Math.floor(rawProgress()));
      if (i === current) return;
      current = i;
      steps.forEach(function (s, k) { s.classList.toggle('on', k === i); });
      dots.forEach(function (d, k) {
        d.classList.toggle('on', k <= i);
        if (k === i) d.setAttribute('aria-current', 'step'); else d.removeAttribute('aria-current');
      });
    };
    dots.forEach(function (d, k) {
      d.addEventListener('click', function (e) {
        e.preventDefault();
        var top = journey.getBoundingClientRect().top + window.pageYOffset;
        var len = journey.offsetHeight - window.innerHeight;
        window.scrollTo({ top: top + len * (k + 0.5) / 4, behavior: still ? 'auto' : 'smooth' });
      });
    });
    window.addEventListener('scroll', markStep, { passive: true });
    markStep();

    mount(journey, function () {
      var holder = journey.querySelector('.j-stage');
      var renderer = makeRenderer(holder);
      var scene = new T.Scene();
      var camera = new T.PerspectiveCamera(35, 1, 0.1, 60);
      camera.position.z = 8;
      var root = new T.Group();
      scene.add(root);
      var time = { value: 0 };
      var portrait = texture('photo_portrait.jpg');

      // 後ろの灯り
      var glow = new T.Mesh(new T.PlaneGeometry(13, 13), new T.ShaderMaterial({
        transparent: true, depthWrite: false, depthTest: false,
        uniforms: { uColor: { value: new T.Color(0.6, 0.14, 0.06) }, uPow: { value: 1 } },
        vertexShader: UV_VERT,
        fragmentShader: 'varying vec2 vUv; uniform vec3 uColor; uniform float uPow;' + NOISE +
          'void main() { float d = length(vUv - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 1.8) * uPow;' +
          ' a += (hash(gl_FragCoord.xy) - 0.5) * 0.012 * step(0.01, a); gl_FragColor = vec4(uColor, a); }'
      }));
      glow.position.z = -2.5; glow.renderOrder = -10;
      root.add(glow);

      /* --- フィルム --- */
      var filmCanvas = document.createElement('canvas');
      filmCanvas.width = 2048; filmCanvas.height = 628;
      var filmTex = new T.CanvasTexture(filmCanvas);
      filmTex.wrapS = T.RepeatWrapping;
      filmTex.anisotropy = 8;
      // R=コマの中かどうか G=写真の明るさ B=フチの文字 A=穴
      function drawFilm(images) {
        var g = filmCanvas.getContext('2d'), W = 2048, H = 628, u = H / 35, n = 3, pitch = W / n;
        g.clearRect(0, 0, W, H);
        g.fillStyle = 'rgb(0,0,0)'; g.fillRect(0, 0, W, H);
        g.font = '600 ' + Math.round(u * 1.7) + 'px ui-monospace, Menlo, monospace';
        g.fillStyle = 'rgb(0,0,255)';
        for (var i = 0; i < n; i++) {
          g.fillText('DARKROOM LAB 400', pitch * i + u * 3, u * 1.75);
          g.fillText((i + 11) + '   ▸ ' + (i + 11) + 'A', pitch * i + u * 12, H - u * 0.45);
        }
        for (i = 0; i < n; i++) {
          var im = images[i], x = pitch * i + u, w = pitch - u * 2, y = u * 5.4, h = H - u * 10.8;
          var ih = im.width * h / w, iy = (im.height - ih) * [0.16, 0.62, 0.5][i];
          g.drawImage(im, 0, iy, im.width, ih, x, y, w, h);
          var d = g.getImageData(x, y, w, h), a = d.data;
          for (var k = 0; k < a.length; k += 4) { a[k + 1] = (a[k] + a[k + 1] + a[k + 2]) / 3; a[k] = 255; a[k + 2] = 0; }
          g.putImageData(d, x, y);
        }
        g.globalCompositeOperation = 'destination-out';
        var holes = 24, hp = W / holes;
        for (i = 0; i < holes; i++) {
          [u * 2.3, H - u * 4.5].forEach(function (hy) {
            var hx = i * hp + hp * 0.25, hw = u * 2.5, hh = u * 2.2, r = u * 0.5;
            g.beginPath(); g.moveTo(hx + r, hy);
            g.arcTo(hx + hw, hy, hx + hw, hy + hh, r); g.arcTo(hx + hw, hy + hh, hx, hy + hh, r);
            g.arcTo(hx, hy + hh, hx, hy, r); g.arcTo(hx, hy, hx + hw, hy, r); g.fill();
          });
        }
        g.globalCompositeOperation = 'source-over';
        filmTex.needsUpdate = true;
      }
      var filmImgs = [], left = 3;
      ['photo_portrait.jpg', 'photo_castle.jpg', 'photo_lighthouse.jpg'].forEach(function (n, i) {
        var im = new Image();
        im.onload = function () { filmImgs[i] = im; if (--left === 0) drawFilm(filmImgs); };
        im.src = BASE + n;
      });
      var filmU = { uTex: { value: filmTex }, uTime: time, uShift: { value: 0 }, uNeg: { value: 0 }, uAlpha: { value: 1 }, uEdge: { value: new T.Vector2(0, 1) } };
      var film = new T.Mesh(new T.PlaneGeometry(16, 2.15, 220, 1), new T.ShaderMaterial({
        uniforms: filmU, transparent: true, side: T.DoubleSide,
        vertexShader: [
          'varying vec2 vUv; varying float vX; varying float vSlope; uniform float uTime;',
          'void main() {',
          '  vUv = uv; vec3 p = position; float s = p.x;',
          '  float ph = s * 0.62 + uTime * 0.22;',
          '  p.z += sin(ph) * 0.95; vSlope = cos(ph);',
          '  p.y += sin(s * 0.4 + uTime * 0.16) * 0.28 + position.y * 0.0;',
          '  float tw = sin(s * 0.35 + 0.6) * 0.30; p.z += position.y * tw;',
          '  vec4 w = modelMatrix * vec4(p, 1.0); vX = s;',
          '  gl_Position = projectionMatrix * viewMatrix * w;',
          '}'].join('\n'),
        fragmentShader: [
          'varying vec2 vUv; varying float vX; varying float vSlope;',
          'uniform sampler2D uTex; uniform float uShift, uNeg, uAlpha; uniform vec2 uEdge;',
          'void main() {',
          '  vec4 t = texture2D(uTex, vec2(vUv.x * 2.28 + uShift, vUv.y));',
          '  if (t.a < 0.5) discard;',
          '  float front = mix(-5.0, 5.0, uNeg);',
          '  float neg = smoothstep(0.25, -0.25, vX - front);',
          '  vec3 pos = vec3(t.g);',
          '  vec3 ng = (1.0 - t.g) * vec3(1.0, 0.66, 0.38) * 0.95 + vec3(0.10, 0.04, 0.015);',
          '  vec3 col = mix(vec3(0.085, 0.045, 0.03), mix(pos, ng, neg), t.r);',
          '  col += t.b * vec3(0.95, 0.60, 0.22) * 0.8 * (1.0 - t.r);',
          '  col += exp(-pow((vX - front) * 3.2, 2.0)) * vec3(1.0, 0.62, 0.28) * 0.75 * step(0.001, uNeg) * step(uNeg, 0.999);',
          '  col *= 0.82 + 0.22 * vSlope;',
          '  col += pow(max(0.0, vSlope), 14.0) * 0.07;',
          '  gl_FragColor = vec4(col, uAlpha * (uEdge.x > 0.0 ? smoothstep(uEdge.x, uEdge.y, gl_FragCoord.x) : 1.0));',
          '}'].join('\n')
      }));
      film.rotation.z = 0.16;
      root.add(film);

      /* --- 引き伸ばし機（写真）と光 --- */
      var enlarger = new T.Group();
      var EH = 4.3, K = EH / 825;
      function ep(x, y) { return [(x - 246) * K, (452.5 - y) * K]; }   // 元の写真の座標 → 3D
      var bodyU = { uTex: { value: texture('enlarger.webp') }, uAlpha: { value: 0 }, uOn: { value: 0 } };
      var body = new T.Mesh(new T.PlaneGeometry(412 * K, EH), new T.ShaderMaterial({
        uniforms: bodyU, transparent: true, depthWrite: false,
        vertexShader: UV_VERT,
        fragmentShader: [
          'varying vec2 vUv; uniform sampler2D uTex; uniform float uAlpha, uOn;',
          'void main() {',
          '  vec4 t = texture2D(uTex, vUv);',
          '  float l = dot(t.rgb, vec3(0.333));',
          '  vec3 c = vec3(0.012, 0.007, 0.006) + pow(l, 1.15) * vec3(1.0, 0.42, 0.24) * 0.85;',
          '  float near = exp(-pow(length((vUv - vec2(0.60, 0.22)) * vec2(1.0, 1.7)) * 2.6, 2.0));',
          '  c += l * near * uOn * vec3(1.0, 0.74, 0.42) * 1.6;',
          '  gl_FragColor = vec4(c, smoothstep(0.0, 0.55, t.a) * uAlpha);',
          '}'].join('\n')
      }));
      enlarger.add(body);

      // 4つの角の間を細かく分けた板
      function patch(tl, tr, br, bl, nx, ny) {
        var pos = [], uv = [], idx = [];
        for (var j = 0; j <= ny; j++) for (var i = 0; i <= nx; i++) {
          var u = i / nx, v = j / ny;
          pos.push(lerp(lerp(tl[0], tr[0], u), lerp(bl[0], br[0], u), v), lerp(lerp(tl[1], tr[1], u), lerp(bl[1], br[1], u), v), 0);
          uv.push(u, 1 - v);
          if (i < nx && j < ny) { var a = j * (nx + 1) + i, b = a + nx + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
        }
        var g = new T.BufferGeometry();
        g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
        g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
        g.setIndex(idx);
        return g;
      }
      var onU = { value: 0 };
      var beam = new T.Mesh(patch(ep(262, 476), ep(312, 476), ep(428, 770), ep(186, 792), 10, 24), new T.ShaderMaterial({
        uniforms: { uOn: onU, uTime: time }, transparent: true, depthWrite: false, depthTest: false, blending: T.AdditiveBlending, side: T.DoubleSide,
        vertexShader: UV_VERT,
        fragmentShader: 'varying vec2 vUv; uniform float uOn, uTime;' + NOISE +
          'void main() { float e = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);' +
          ' float s = noise(vec2(vUv.x * 5.0, vUv.y * 3.0 + uTime * 0.25)) * 0.35 + noise(vUv * 11.0 - uTime * 0.15) * 0.15;' +
          ' float a = e * mix(0.30, 0.78, pow(vUv.y, 1.3)) * (0.65 + s) * uOn * smoothstep(1.0, 0.80, vUv.y);' +
          ' gl_FragColor = vec4(vec3(1.0, 0.78, 0.48) * a, a); }'
      }));
      beam.position.z = 0.02; beam.renderOrder = 3;
      enlarger.add(beam);
      var proj = new T.Mesh(patch(ep(214, 723), ep(349, 714), ep(424, 767), ep(192, 791), 14, 14), new T.ShaderMaterial({
        uniforms: { uOn: onU, uTex: { value: portrait }, uAlpha: bodyU.uAlpha }, transparent: true, depthWrite: false, depthTest: false, side: T.DoubleSide,
        vertexShader: UV_VERT,
        fragmentShader: 'varying vec2 vUv; uniform sampler2D uTex; uniform float uOn, uAlpha;' +
          'void main() { float l = texture2D(uTex, vec2(vUv.y, 1.0 - vUv.x)).g;' +
          ' vec3 c = mix(vec3(0.34, 0.11, 0.06), vec3(1.0, 0.80, 0.50) * (0.10 + 0.86 * pow(1.0 - l, 1.5)), uOn);' +
          ' gl_FragColor = vec4(c, uAlpha); }'
      }));
      proj.position.z = 0.01; proj.renderOrder = 2;
      enlarger.add(proj);
      root.add(enlarger);

      /* --- バットとプリント --- */
      var tray = new T.Group();
      function rounded(w, h, r, Cls) {
        var s = new Cls(), x = -w / 2, y = -h / 2;
        s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
        s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
        s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
        return s;
      }
      var plastic = new T.MeshStandardMaterial({ color: 0xd8d2c8, roughness: 0.30, metalness: 0.02 });
      var wallShape = rounded(3.05, 4.05, 0.3, T.Shape);
      wallShape.holes.push(rounded(2.75, 3.75, 0.2, T.Path));
      var wall = new T.Mesh(new T.ExtrudeGeometry(wallShape, { depth: 0.62, bevelEnabled: true, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 4, curveSegments: 10 }), plastic);
      var rimShape = rounded(3.32, 4.32, 0.36, T.Shape);
      rimShape.holes.push(rounded(2.82, 3.82, 0.22, T.Path));
      var rim = new T.Mesh(new T.ExtrudeGeometry(rimShape, { depth: 0.05, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3, curveSegments: 10 }), plastic);
      rim.position.z = 0.62;
      var floor = new T.Mesh(new T.PlaneGeometry(2.9, 3.9), plastic);
      floor.position.z = 0.02;
      tray.add(wall, rim, floor);
      var lightCol = { value: new T.Color(1, 0.3, 0.17) };
      var waterU = { uTime: time, uLight: lightCol, uAlpha: { value: 1 } };
      var water = new T.Mesh(new T.PlaneGeometry(2.8, 3.8), new T.ShaderMaterial({
        uniforms: waterU, transparent: true, depthWrite: false, blending: T.AdditiveBlending,
        vertexShader: UV_VERT,
        fragmentShader: 'varying vec2 vUv; uniform float uTime, uAlpha; uniform vec3 uLight;' + NOISE + [
          'float h(vec2 p) { return noise(p * 1.7 + uTime * 0.22) + 0.42 * noise(p * 3.6 - uTime * 0.31) + 0.10 * noise(p * 8.0 + uTime * 0.4); }',
          'void main() {',
          '  vec2 p = vUv * vec2(2.8, 3.8); float e = 0.03;',
          '  vec2 g = vec2(h(p + vec2(e, 0.0)) - h(p - vec2(e, 0.0)), h(p + vec2(0.0, e)) - h(p - vec2(0.0, e))) / (2.0 * e);',
          '  vec3 n = normalize(vec3(-g * 0.20, 1.0));',
          '  vec3 hv = normalize(vec3((vUv.x - 0.62) * 0.9, (vUv.y - 0.78) * 0.9, 1.0));',
          '  float sp = pow(max(0.0, dot(n, hv)), 170.0) * 0.55 + pow(max(0.0, dot(n, hv)), 40.0) * 0.07;',
          '  gl_FragColor = vec4((uLight * 0.7 + 0.3) * sp * uAlpha, 1.0);',
          '}'].join('\n')
      }));
      water.position.z = 0.42; water.renderOrder = 6;
      tray.add(water);
      tray.rotation.set(-0.78, 0, 0.42, 'XYZ');
      root.add(tray);

      var ambient = new T.AmbientLight(0xffffff, 0.4);
      var key = new T.PointLight(0xffffff, 1.2, 30);
      key.position.set(2.4, 3.0, 2.6);
      var fill = new T.PointLight(0xffffff, 0.4, 30);
      fill.position.set(-4, 0.5, 4);
      scene.add(ambient, key, fill);

      var printU = { uTex: { value: portrait }, uDev: { value: 0 }, uTime: time, uLight: lightCol, uWet: { value: 1 }, uAlpha: { value: 1 } };
      var print = new T.Mesh(new T.PlaneGeometry(2.2, 3.2, 1, 30), new T.ShaderMaterial({
        extensions: { derivatives: true }, uniforms: printU, transparent: true, side: T.DoubleSide,
        vertexShader: UV_VERT,
        fragmentShader: 'varying vec2 vUv; uniform sampler2D uTex; uniform float uDev, uTime, uWet, uAlpha; uniform vec3 uLight;' + NOISE + [
          'void main() {',
          '  vec2 b = vec2(0.055, 0.0378 + 0.0);',
          '  vec2 q = (vUv - b) / (1.0 - 2.0 * b);',
          '  vec2 aa = fwidth(q) * 0.75 + 1e-5; vec2 ed = smoothstep(-aa, aa, q) * smoothstep(-aa, aa, 1.0 - q); float inside = ed.x * ed.y;',
          '  vec2 w = (vec2(noise(vUv * 6.0 + uTime * 0.35), noise(vUv * 6.0 - uTime * 0.3)) - 0.5) * 0.016 * uWet;',
          '  float l = texture2D(uTex, clamp(q + w, 0.0, 1.0)).g;',
          '  float a = clamp(uDev * 2.15 - l * 0.6 - noise(vUv * 5.0) * 0.45, 0.0, 1.0); a = a * a * (3.0 - 2.0 * a);',
          '  float tone = mix(0.92, mix(0.92, l * 0.90 + 0.03, a), inside);',
          '  float c = 1.0 - abs(noise(vUv * 7.0 + uTime * 0.3) - noise(vUv * 7.6 + 4.0 - uTime * 0.26)) * 5.0;',
          '  tone += pow(max(0.0, c), 2.0) * 0.045 * uWet;',
          '  gl_FragColor = vec4(tone * uLight, uAlpha);',
          '}'].join('\n')
      }));
      print.renderOrder = 4;
      root.add(print);

      var qTray = new T.Quaternion(), qFace = new T.Quaternion(), vTray = new T.Vector3(), vFace = new T.Vector3();
      var RED = new T.Color(1.0, 0.27, 0.14), WHITE = new T.Color(1.0, 0.97, 0.92), AMB = new T.Color(0.62, 0.22, 0.08);
      var GLOWRED = new T.Color(0.56, 0.11, 0.045), GLOWWHITE = new T.Color(0.40, 0.35, 0.31);

      // 宙に舞う塵
      var N = 160, dp = new Float32Array(N * 3), ds = new Float32Array(N);
      for (var i = 0; i < N; i++) { dp[i * 3] = (Math.random() - 0.5) * 9; dp[i * 3 + 1] = (Math.random() - 0.5) * 6; dp[i * 3 + 2] = (Math.random() - 0.4) * 4; ds[i] = Math.random(); }
      var dg = new T.BufferGeometry();
      dg.setAttribute('position', new T.BufferAttribute(dp, 3)); dg.setAttribute('seed', new T.BufferAttribute(ds, 1));
      var dust = new T.Points(dg, new T.ShaderMaterial({
        uniforms: { uTime: time, uLight: lightCol, uPx: { value: renderer.getPixelRatio() } }, transparent: true, depthWrite: false, blending: T.AdditiveBlending,
        vertexShader: 'attribute float seed; uniform float uTime, uPx; varying float vA; void main() { vec3 p = position; p.y = mod(p.y + 3.0 + uTime * (0.04 + seed * 0.07), 6.0) - 3.0; p.x += sin(uTime * 0.3 + seed * 40.0) * 0.2; vA = 0.3 + 0.7 * seed; vec4 m = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * m; gl_PointSize = (6.0 + seed * 16.0) * uPx / -m.z; }',
        fragmentShader: 'uniform vec3 uLight; varying float vA; void main() { float a = smoothstep(0.5, 0.0, length(gl_PointCoord - 0.5)) * vA * 0.32; gl_FragColor = vec4((uLight * 0.6 + vec3(0.4, 0.25, 0.14)) * a, a); }'
      }));
      dust.renderOrder = 8;
      root.add(dust);

      var mx = 0, my = 0, tx = 0, ty = 0;
      holder.addEventListener('pointermove', function (e) {
        if (e.pointerType === 'touch') return;
        mx = e.clientX / window.innerWidth - 0.5; my = e.clientY / window.innerHeight - 0.5;
      }, { passive: true });

      fitTo(holder, renderer, function (w, h) {
        camera.aspect = w / h; camera.updateProjectionMatrix();
        var vh = 2 * 8 * Math.tan(35 * Math.PI / 360), vw = vh * camera.aspect;
        var bw = renderer.domElement.width; filmU.uEdge.value.set(w < 820 ? 0 : bw * 0.42, bw * 0.62);
        if (w < 820) { root.scale.setScalar(clamp(vw / 3.5, 0.5, 0.82)); root.position.set(0, vh * 0.15, 0); }
        else { root.scale.setScalar(clamp(vw / 7.6, 0.75, 1.02)); root.position.set(vw * 0.2, 0, 0); }
      });

      var p = rawProgress();
      return {
        frame: function (dt) {
          if (!still) time.value += dt;
          var goal = rawProgress();
          p = still ? goal : p + (goal - p) * (1 - Math.exp(-dt * 7));
          tx += (mx - tx) * Math.min(1, dt * 4); ty += (my - ty) * Math.min(1, dt * 4);
          if (!still) { root.rotation.y = tx * 0.22; root.rotation.x = ty * 0.12; }

          // フィルム
          var fo = seg(p, 0.82, 1.1);
          film.visible = fo < 1;
          filmU.uShift.value = p * 0.5;
          filmU.uNeg.value = seg(p, 0.22, 0.72);
          filmU.uAlpha.value = 1 - fo;
          film.position.y = fo * 2.2; film.position.z = fo * 1.5;

          // 引き伸ばし機
          var ei = seg(p, 0.92, 1.2), eo = seg(p, 1.84, 2.06);
          enlarger.visible = ei > 0 && eo < 1;
          bodyU.uAlpha.value = ei * (1 - eo);
          var lamp = seg(p, 1.3, 1.38) * (1 - seg(p, 1.8, 1.86));
          onU.value = lamp; bodyU.uOn.value = lamp;
          enlarger.position.y = (1 - ei) * -0.5 + eo * 0.9;
          enlarger.scale.setScalar(lerp(0.94, 1.04, seg(p, 1, 2)));

          // バット
          var ti = seg(p, 1.94, 2.22), lift = seg(p, 3.38, 3.8), white = seg(p, 3.02, 3.2);
          tray.visible = print.visible = ti > 0;
          tray.scale.setScalar(0.86);
          tray.position.set(-0.1, lerp(-5, -0.1, ti) - lift * 7, 0);
          tray.rotation.z = 0.42 - seg(p, 2, 3.4) * 0.16 + Math.sin(time.value * 0.5) * 0.012;
          waterU.uAlpha.value = 1 - lift;
          printU.uDev.value = seg(p, 2.16, 2.98) ;
          printU.uWet.value = 1 - lift;
          lightCol.value.copy(RED).lerp(WHITE, white);
          if (p < 1.95) lightCol.value.copy(AMB);
          ambient.color.copy(lightCol.value); key.color.copy(lightCol.value); fill.color.copy(lightCol.value);
          ambient.intensity = lerp(0.10, 0.36, white); key.intensity = lerp(0.82, 0.92, white); fill.intensity = lerp(0.12, 0.4, white);
          glow.material.uniforms.uColor.value.copy(GLOWRED).lerp(GLOWWHITE, white);
          glow.material.uniforms.uPow.value = enlarger.visible ? 1.15 : 0.9;

          // プリント：バットの中 → 引き上げてこちらを向く
          tray.updateMatrix();
          vTray.set(0, 0, 0.16).applyMatrix4(tray.matrix);
          vTray.y += lift * 7;
          qTray.setFromEuler(tray.rotation);
          qFace.setFromEuler(new T.Euler(Math.sin(time.value * 0.7) * 0.03, -0.16 + Math.sin(time.value * 0.5) * 0.05, 0.035));
          vFace.set(0, -0.16, 0.3);
          print.position.copy(vTray).lerp(vFace, lift);
          print.position.z += Math.sin(lift * Math.PI) * 0.9;
          print.quaternion.slerpQuaternions(qTray, qFace, lift);
          print.scale.setScalar(lerp(0.86, 1.06, lift));
          renderer.render(scene, camera);
        }
      };
    });
  }

  /* ------------------------------------------------------------------ */
  /* 2. 覆い焼き                                                         */
  /* ------------------------------------------------------------------ */
  var dodge = document.querySelector('.dodge');
  if (dodge) {
    mount(dodge, function () {
      var holder = dodge.querySelector('.d-paper'), btn = dodge.querySelector('.d-btn'), note = dodge.querySelector('.d-note');
      var clock = dodge.querySelector('.d-clock');
      var renderer = makeRenderer(holder);
      var scene = new T.Scene(), camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      var GW = 96, GH = 144, SEC = 7;
      var expo = new Float32Array(GW * GH), bytes = new Uint8Array(GW * GH * 4);
      var etex = new T.DataTexture(bytes, GW, GH, T.RGBAFormat);
      etex.minFilter = etex.magFilter = T.LinearFilter;
      var U = { uTex: { value: texture('photo_portrait.jpg') }, uExp: { value: etex }, uHand: { value: new T.Vector3(0.5, 0.55, 0) }, uLamp: { value: 0 }, uDev: { value: 1 }, uTime: { value: 0 } };
      function fillExpo(v) { for (var i = 0; i < expo.length; i++) expo[i] = v; upload(); }
      function upload() {
        for (var i = 0; i < expo.length; i++) { var b = clamp(expo[i], 0, 1) * 255; bytes[i * 4] = bytes[i * 4 + 1] = bytes[i * 4 + 2] = b; bytes[i * 4 + 3] = 255; }
        etex.needsUpdate = true;
      }
      fillExpo(1);
      scene.add(new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({
        extensions: { derivatives: true }, uniforms: U,
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: 'varying vec2 vUv; uniform sampler2D uTex, uExp; uniform vec3 uHand; uniform float uLamp, uDev, uTime;' + NOISE + [
          'void main() {',
          '  vec2 b = vec2(0.045, 0.03); vec2 q = (vUv - b) / (1.0 - 2.0 * b);',
          '  vec2 aa = fwidth(q) * 0.75 + 1e-5; vec2 ed = smoothstep(-aa, aa, q) * smoothstep(-aa, aa, 1.0 - q); float inside = ed.x * ed.y;',
          '  float l = texture2D(uTex, clamp(q, 0.0, 1.0)).g;',
          '  float e = texture2D(uExp, clamp(q, 0.0, 1.0)).r;',
          // 焼き上がり：光が当たるほど暗い。影を落とした所は明るく残る
          '  float tone = pow(max(l, 0.012), 0.34 + 1.16 * e) * 0.94;',
          '  float a = clamp(uDev * 2.1 - l * 0.6 - noise(vUv * 6.0) * 0.45, 0.0, 1.0); a = a * a * (3.0 - 2.0 * a);',
          '  vec3 safe = mix(vec3(1.0, 0.30, 0.17), vec3(1.0, 0.975, 0.94), smoothstep(0.8, 1.0, uDev));',
          '  vec3 done = mix(0.93, mix(0.93, tone, a), inside) * safe;',
          // 露光中：紙の上には、ネガの像と手の影が映る
          '  vec2 d = (q - uHand.xy) * vec2(1.0, 1.5);',
          '  float sh = smoothstep(0.24, 0.10, length(d * vec2(1.0, 0.86))) * uHand.z;',
          '  vec3 neg = vec3(1.0, 0.84, 0.56) * (0.10 + 0.95 * (1.0 - l)) * inside + vec3(0.16, 0.05, 0.03) * (1.0 - inside);',
          '  neg = mix(neg, vec3(0.10, 0.03, 0.02), sh * 0.93);',
          '  gl_FragColor = vec4(mix(done, neg, uLamp), 1.0);',
          '}'].join('\n')
      })));
      fitTo(holder, renderer, function () {});

      var state = 'idle', clk = 0;
      function setHand(e) {
        var r = holder.getBoundingClientRect();
        var x = ((e.clientX - r.left) / r.width - 0.045) / 0.91, y = (1 - (e.clientY - r.top) / r.height - 0.03) / 0.94;
        U.uHand.value.set(x, y, 1);
      }
      holder.addEventListener('pointermove', setHand, { passive: true });
      holder.addEventListener('pointerdown', setHand, { passive: true });
      holder.addEventListener('pointerleave', function () { U.uHand.value.z = 0; });
      holder.addEventListener('pointercancel', function () { U.uHand.value.z = 0; });
      function say(k) { btn.textContent = btn.getAttribute('data-' + k) || btn.textContent; note.textContent = note.getAttribute('data-' + k) || note.textContent; }
      btn.addEventListener('click', function () {
        if (state === 'expose' || state === 'develop') return;
        fillExpo(0); clk = 0; state = 'expose'; U.uHand.value.z = 0;
        btn.setAttribute('aria-disabled', 'true'); holder.classList.add('lit'); say('expose');
        var r = holder.getBoundingClientRect();
        if (r.top < 60 || r.bottom > window.innerHeight) holder.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
      });
      return {
        frame: function (dt) {
          U.uTime.value += dt;
          if (state === 'expose') {
            clk += dt; U.uLamp.value = Math.min(1, U.uLamp.value + dt * 8); U.uDev.value = 0;
            var h = U.uHand.value, add = dt / SEC;
            for (var j = 0; j < GH; j++) for (var i = 0; i < GW; i++) {
              var dx = (i + 0.5) / GW - h.x, dy = ((j + 0.5) / GH - h.y) * 1.5 * 0.86;
              var s = h.z ? clamp((0.24 - Math.sqrt(dx * dx + dy * dy)) / 0.14, 0, 1) : 0;
              expo[j * GW + i] += add * (1 - s * s * (3 - 2 * s));
            }
            upload();
            if (clk >= SEC) { clk = 0; state = 'develop'; holder.classList.remove('lit'); say('develop'); }
            clock.textContent = Math.max(0, SEC - (state === 'expose' ? clk : SEC)).toFixed(1);
          } else if (state === 'develop') {
            clk += dt; U.uLamp.value = Math.max(0, U.uLamp.value - dt * 8);
            U.uDev.value = clamp(clk / 3.6, 0, 1);
            if (clk >= 3.6) { state = 'done'; btn.removeAttribute('aria-disabled'); say('done'); clock.textContent = SEC.toFixed(1); }
          }
          renderer.render(scene, camera);
        }
      };
    });
  }

  /* ------------------------------------------------------------------ */
  /* 3. 乾燥ロープ                                                       */
  /* ------------------------------------------------------------------ */
  var drying = document.querySelector('.drying');
  if (drying) {
    mount(drying, function () {
      var holder = drying.querySelector('.dry-stage');
      var renderer = makeRenderer(holder);
      var scene = new T.Scene(), camera = new T.PerspectiveCamera(32, 1, 0.1, 60);
      var time = { value: 0 };
      function ropeY(x) { return 1.62 + x * x * 0.013; }
      var pts = [];
      for (var i = -16; i <= 16; i++) pts.push(new T.Vector3(i * 0.6, ropeY(i * 0.6), 0));
      scene.add(new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3(pts), 120, 0.014, 8), new T.MeshStandardMaterial({ color: 0xb79a78, roughness: 0.9 })));
      scene.add(new T.AmbientLight(0xff7a50, 0.45));
      var lamp = new T.PointLight(0xffb070, 1.3, 30); lamp.position.set(0, 4, 4); scene.add(lamp);

      // 写真、切り取り（左下 x,y と幅・高さ）、紙の大きさ、ロープ上の位置
      var P = [
        ['photo_castle.jpg', [0.05, 0.34, 0.90, 0.40], 1.95, 1.35, -5.05],
        ['photo_lighthouse.jpg', [0, 0, 1, 1], 1.55, 2.3, -2.72],
        ['photo_portrait.jpg', [0, 0, 1, 1], 1.8, 2.66, -0.35],
        ['photo_castle.jpg', [0, 0, 1, 1], 1.55, 2.3, 2.1],
        ['photo_lighthouse.jpg', [0.10, 0.18, 0.90, 0.40], 1.95, 1.35, 4.5]
      ];
      var tex = {};
      var items = P.map(function (d, k) {
        var t = tex[d[0]] || (tex[d[0]] = texture(d[0]));
        var w = d[2], h = d[3], x = d[4], g = new T.Group();
        g.position.set(x, ropeY(x) - 0.03, 0.03);
        var bend = { value: 0 };
        var U = { uTex: { value: t }, uCrop: { value: new T.Vector4(d[1][0], d[1][1], d[1][2], d[1][3]) }, uSize: { value: new T.Vector2(w, h) }, uBend: bend, uTime: time, uSeed: { value: k * 1.7 } };
        var geo = new T.PlaneGeometry(w, h, 10, 24); geo.translate(0, -h / 2 + 0.05, 0);
        var m = new T.Mesh(geo, new T.ShaderMaterial({
          extensions: { derivatives: true }, uniforms: U, side: T.DoubleSide,
          vertexShader: [
            'varying vec2 vUv; varying float vS; uniform float uBend, uTime, uSeed; uniform vec2 uSize;',
            'void main() { vUv = uv; vec3 p = position; float d = 1.0 - uv.y;',
            '  float c = (uv.x - 0.5);',
            '  p.z += uBend * d * d * 0.9 + c * c * 0.34 * d + sin(uTime * 1.3 + uSeed + d * 3.0 + c * 2.0) * 0.035 * d;',
            '  p.y += uBend * uBend * d * 0.25;',
            '  vS = -uBend * d * 0.55 + c * 0.42 * d + cos(uTime * 1.3 + uSeed + d * 3.0 + c * 2.0) * 0.05 * d;',
            '  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }'].join('\n'),
          fragmentShader: [
            'varying vec2 vUv; varying float vS; uniform sampler2D uTex; uniform vec4 uCrop; uniform vec2 uSize;',
            'void main() { vec2 b = vec2(0.075) / uSize; vec2 q = (vUv - b) / (1.0 - 2.0 * b);',
            '  vec2 aa = fwidth(q) * 0.75 + 1e-5; vec2 ed = smoothstep(-aa, aa, q) * smoothstep(-aa, aa, 1.0 - q); float inside = ed.x * ed.y;',
            '  float l = texture2D(uTex, uCrop.xy + clamp(q, 0.0, 1.0) * uCrop.zw).g;',
            '  float tone = mix(0.90, l * 0.90 + 0.025, inside) * (0.92 + vS * 0.8);',
            '  vec3 light = mix(vec3(1.0, 0.80, 0.66), vec3(1.0, 0.95, 0.88), vUv.y);',
            '  if (!gl_FrontFacing) tone = 0.5;',
            '  gl_FragColor = vec4(tone * light, 1.0); }'].join('\n')
        }));
        g.add(m);
        // 壁に落ちる影
        var sh = new T.Mesh(new T.PlaneGeometry(w + 1.2, h + 1.2), new T.ShaderMaterial({
          transparent: true, depthWrite: false, uniforms: { uSize: { value: new T.Vector2(w, h) } }, vertexShader: UV_VERT,
          fragmentShader: 'varying vec2 vUv; uniform vec2 uSize; void main() { vec2 p = abs((vUv - 0.5) * (uSize + 1.2)) - uSize * 0.5 + 0.15; float d = length(max(p, 0.0)); gl_FragColor = vec4(0.0, 0.0, 0.0, 0.6 * smoothstep(0.62, 0.0, d)); }'
        }));
        sh.position.set(0.22, -h / 2 - 0.28, -0.7); sh.renderOrder = -1;
        g.add(sh);
        // 木のクリップ
        [-1, 1].forEach(function (s) {
          var c = new T.Mesh(new T.BoxGeometry(0.055, 0.26, 0.09), new T.MeshStandardMaterial({ color: 0x8f7a5c, roughness: 0.85 }));
          c.position.set(s * w * 0.36, 0.03 + (ropeY(x + s * w * 0.36) - ropeY(x)), 0.01); c.rotation.z = s * 0.04; g.add(c);
        });
        scene.add(g);
        return { g: g, x: x, bend: bend, v: 0, seed: k * 1.7 };
      });

      var dist = 9, span = 0, narrow = false;
      fitTo(holder, renderer, function (w, h) {
        camera.aspect = w / h; narrow = camera.aspect < 1.25;
        var t = Math.tan(16 * Math.PI / 180);
        dist = narrow ? 3.7 / (2 * t) : clamp(11.6 / (2 * t * camera.aspect), 7.2, 13);
        span = Math.max(0, 6.1 - dist * t * camera.aspect);
        camera.updateProjectionMatrix();
      });

      var ray = new T.Vector3(), px = null, lastX = 0, cx = null;
      holder.addEventListener('pointermove', function (e) {
        var r = holder.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 2 - 1;
        ray.set(x, 0, 0.5).unproject(camera).sub(camera.position);
        var wx = camera.position.x + ray.x * (-camera.position.z / ray.z);
        var sp = clamp(Math.abs(e.clientX - lastX) / 26, 0, 1); lastX = e.clientX;
        items.forEach(function (it) { var d = (it.x - wx) / 1.1; it.v -= sp * Math.exp(-d * d) * 1.1; });
      }, { passive: true });

      return {
        frame: function (dt) {
          if (!still) time.value += dt;
          items.forEach(function (it) {
            var wind = still ? 0 : Math.sin(time.value * 0.8 + it.x * 0.5) * 0.07 + Math.sin(time.value * 1.9 + it.seed) * 0.025;
            it.v += ((wind - it.bend.value) * 16 - it.v * 2.1) * dt;
            it.bend.value = clamp(it.bend.value + it.v * dt, -0.75, 0.75);
            it.g.rotation.x = it.bend.value * -0.12;
          });
          var r = holder.getBoundingClientRect();
          var k = clamp((window.innerHeight - r.top) / (window.innerHeight + r.height), 0, 1);
          var goal = lerp(-span, span, seg(k, 0.15, 0.85)) - 0.28 * (narrow ? 0 : 1);
          cx = cx === null || still ? goal : cx + (goal - cx) * Math.min(1, dt * 5);
          camera.position.set(cx, 0.42, dist); camera.lookAt(cx, 0.36, 0);
          renderer.render(scene, camera);
        }
      };
    });
  }
})();
