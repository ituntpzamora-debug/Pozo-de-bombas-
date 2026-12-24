/* VISOR 3D — línea UNITEC (pestaña "BOM de la máquina")
   Dibuja la copia del modelo (assets/unitec-3d.js) con three.js (js/three.min.js): colores por pieza, transparente, despiece,
   corte, medición, mecanismos, etapas y las tres simulaciones del modelo original.
   Los tres archivos se cargan recién al abrir la pestaña. Medidas en mm, eje Z hacia arriba.
   window.crearVisor3D({ caja, canvas, capa, alTocar, alMedir, alSimular }) → { poner, vista, enfocar, acercar, rotular, sim…, cerrar } */
'use strict';
window.crearVisor3D = function ({ caja, canvas, capa, alTocar, alMedir, alSimular }) {
  const T = window.THREE, M = window.UNITEC_3D;
  const V = (x, y, z) => new T.Vector3(x, y, z);
  const chico = window.matchMedia('(pointer: coarse)').matches;   // teléfonos: sin sombras y con menos fruta
  const rend = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  rend.setPixelRatio(Math.min(window.devicePixelRatio || 1, chico ? 1.5 : 2));
  rend.shadowMap.enabled = !chico; rend.shadowMap.type = T.PCFShadowMap;
  const esc = new T.Scene(), cam = new T.PerspectiveCamera(32, 1, 10, 200000);
  cam.up.set(0, 0, 1);
  // Luces calibradas para que cada pieza se vea del color que tiene en el modelo (sin lavarlo).
  const cielo = new T.HemisphereLight(0xffffff, 0x9a9a98, 2); cielo.position.set(0, 0, 1); esc.add(cielo);
  const sol = new T.DirectionalLight(0xffffff, 1.6); esc.add(sol, sol.target);
  let entorno = null;                                           // reflejos del aspecto realista

  /* ---------- Piezas ---------- */
  const txt = atob(M.bin), b = new Uint8Array(txt.length);
  for (let i = 0; i < txt.length; i++) b[i] = txt.charCodeAt(i);
  // Cada forma: [inicio, vértices, índices, mínimo (mm), paso (mm)] → posiciones de 16 bits, índices y normales de 8 bits.
  const geos = M.formas.map(([o, nv, ni, min, paso]) => {
    const q = new Uint16Array(b.buffer, o, nv * 3), pos = new Float32Array(nv * 3);
    for (let i = 0; i < pos.length; i++) pos[i] = min[i % 3] + q[i] * paso;
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.BufferAttribute(new Int8Array(b.buffer, o + nv * 6 + ni * 2, nv * 3), 3, true));
    g.setIndex(new T.BufferAttribute(new Uint16Array(b.buffer, o + nv * 6, ni), 1));
    g.computeBoundingBox();
    return g;
  });
  const plano = new T.Plane(V(-1, 0, 0), 0), corte = [];        // "corte" lleva el plano cuando hay un corte activo
  const mats = {};
  function material(color, op, modo) {
    const k = [color, op, modo].join('|');
    if (!mats[k]) {
      mats[k] = new T.MeshStandardMaterial({ color, side: T.DoubleSide, roughness: 0.62, metalness: 0, clippingPlanes: corte });
      if (op < 1) Object.assign(mats[k], { transparent: true, opacity: op, depthWrite: false });
      if (modo === 'realista') Object.assign(mats[k], { roughness: 0.42, envMap: entorno, envMapIntensity: 0.18 });
      if (modo === 'marca') { mats[k].emissive.set(0xff8a00); mats[k].emissiveIntensity = 0.55; }
    }
    return mats[k];
  }
  const matBorde = new T.LineBasicMaterial({ color: 0x14181c, transparent: true, opacity: 0.38, clippingPlanes: corte });
  const bordes = {};                                            // aristas de cada forma, calculadas la primera vez que se muestran
  const porId = {};
  const piezas = M.piezas.map(([f, color, m, id], i) => {
    const malla = new T.Mesh(geos[f], material(color, 1, ''));
    malla.matrixAutoUpdate = false; malla.matrix.fromArray(m); malla.userData.i = i; malla.castShadow = malla.receiveShadow = true;
    esc.add(malla); porId[id] = i;
    return { f, id, malla, color, base: malla.matrix.clone(), centro: V(0, 0, 0), firme: true };
  });
  const todas = piezas.map((_, i) => i);
  const esquinasDe = (ids) => ids.flatMap((i) => {              // las 8 esquinas de cada pieza, en su posición actual
    const { min, max } = piezas[i].malla.geometry.boundingBox, r = [];
    for (let k = 0; k < 8; k++) r.push(V(k & 1 ? max.x : min.x, k & 2 ? max.y : min.y, k & 4 ? max.z : min.z).applyMatrix4(piezas[i].malla.matrix));
    return r;
  });
  piezas.forEach((p, i) => { new T.Box3().setFromPoints(esquinasDe([i])).getCenter(p.centro); });
  const caja3 = new T.Box3().setFromPoints(esquinasDe(todas));
  const centro = caja3.getCenter(V(0, 0, 0)), largo = caja3.getSize(V(0, 0, 0)).length();
  sol.target.position.copy(centro); cam.near = largo / 800; cam.far = largo * 14;
  const luz = V(-0.45, -0.7, 1.5).normalize(); sol.position.copy(centro).addScaledVector(luz, largo);
  if (!chico) {
    sol.castShadow = true; sol.shadow.mapSize.set(4096, 4096); sol.shadow.bias = -0.0004; sol.shadow.normalBias = 12;
    const s = sol.shadow.camera, r = largo * 0.56; Object.assign(s, { left: -r, right: r, top: r, bottom: -r, near: largo * 0.3, far: largo * 1.8 }); s.up.set(0, 1, 0);
  }

  /* ---------- Piso de planta (aspecto realista y simulación) ---------- */
  const FONDO = new T.Color('#c4c3bd'), NIEBLA = new T.Fog('#c4c3bd', largo * 1.3, largo * 4);
  let piso = null;
  function armarPiso() {
    if (piso) return;
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const x = c.getContext('2d'); x.fillStyle = '#a5a299'; x.fillRect(0, 0, 256, 256);
    let s = 7; const azar = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 5000; i++) { x.fillStyle = azar() > 0.5 ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.05)'; x.fillRect(azar() * 256, azar() * 256, 1 + azar() * 3, 1 + azar() * 3); }
    const t = new T.CanvasTexture(c); t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(70, 70); t.colorSpace = T.SRGBColorSpace;
    piso = new T.Mesh(new T.PlaneGeometry(largo * 8, largo * 8), new T.MeshStandardMaterial({ map: t, roughness: 0.95 }));
    piso.position.set(centro.x, centro.y, caja3.min.z - 2); piso.receiveShadow = true;
    const linea = new T.Mesh(new T.PlaneGeometry(largo * 8, 90), new T.MeshStandardMaterial({ color: '#d9a92e', roughness: 0.9 }));
    linea.position.set(0, caja3.max.y - centro.y + 900, 2); linea.receiveShadow = true; piso.add(linea);
    const otra = linea.clone(); otra.position.y = caja3.min.y - centro.y - 900; piso.add(otra);
    esc.add(piso);
  }

  /* ---------- Estado ---------- */
  const inicial = () => ({ aspecto: 'estandar', firmes: null, pinta: null, transparente: false, despiece: 0, movs: M.movs.map((m) => m.v0), ocultas: [], marca: null, corte: null, paso: 0, escena: null });
  let est = inicial(), delta = {}, sucio = true;
  const PALIDO = '#d3d6d8', PARES = ['#4e79a7', '#f28e2b', '#59a14f', '#b07aa1', '#e15759', '#76b7b2', '#edc948', '#9c755f'];
  // Giro o desplazamiento de cada mecanismo respecto de la posición guardada en el modelo.
  function moverMecanismos(movs) {
    delta = {};
    M.movs.forEach((m, k) => {
      const d = movs[k] - m.v0; if (!d) return;
      m.ejes.forEach(([id, o, dir, s]) => {
        const eje = V(...dir), x = new T.Matrix4();
        if (m.u === 'mm') x.makeTranslation(eje.x * d * s, eje.y * d * s, eje.z * d * s);
        else x.makeTranslation(o[0], o[1], o[2]).multiply(new T.Matrix4().makeRotationAxis(eje, (d * s * Math.PI) / 180)).multiply(new T.Matrix4().makeTranslation(-o[0], -o[1], -o[2]));
        delta[id] = delta[id] ? delta[id].multiply(x) : x;
      });
    });
  }
  function aplicar() {
    const enSim = est.escena != null && sim, movs = enSim ? sim.movs : est.movs;
    moverMecanismos(movs);
    const firmes = est.firmes && new Set(est.firmes), realista = enSim || est.aspecto === 'realista', ocultas = new Set(est.ocultas), subida = {};
    if (est.paso && !enSim) M.pasos.forEach((p, k) => { const z = 2600 * Math.min(1, Math.max(0, est.paso - k)); if (z) p.p.forEach((id) => { subida[id] = (subida[id] || 0) + z; }); });
    if (realista) {
      armarPiso();
      if (!entorno) { const g = new T.PMREMGenerator(rend), r = new T.RoomEnvironment(); entorno = g.fromScene(r, 0.04).texture; g.dispose(); }
    }
    if (piso) piso.visible = !!realista && !corte.length;
    esc.background = piso && piso.visible ? FONDO : null; esc.fog = esc.background ? NIEBLA : null;
    cielo.intensity = realista ? 1.35 : 1.75; sol.intensity = realista ? 1.7 : 1.35;
    const conBordes = !realista && est.aspecto === 'estandar';
    piezas.forEach((p, i) => {
      const x = p.malla.matrix; x.copy(p.base);
      if (delta[p.id]) x.premultiply(delta[p.id]);
      const k = enSim ? 0 : est.despiece / 100;
      if (k || subida[p.id]) x.premultiply(new T.Matrix4().makeTranslation((p.centro.x - centro.x) * 0.5 * k, (p.centro.y - centro.y) * 1.4 * k, (p.centro.z - caja3.min.z) * 1.6 * k + (subida[p.id] || 0)));
      p.malla.matrixWorldNeedsUpdate = true;
      p.firme = !firmes || firmes.has(p.id);
      let op = p.firme ? (est.transparente && !firmes && !enSim ? 0.16 : 1) : 0.08, color = p.color;
      if (enSim && sim.opac[p.id] != null) op = Math.round(sim.opac[p.id] * 20) / 20;
      if (!enSim && est.aspecto === 'piezas') color = PARES[i % PARES.length];
      if (!enSim && est.pinta) color = est.pinta[p.id] || PALIDO;
      p.malla.visible = (enSim || !ocultas.has(i)) && op > 0;
      p.malla.castShadow = realista && op === 1;
      p.malla.material = material(color, op, i === est.marca ? 'marca' : realista ? 'realista' : '');
      if (conBordes && op === 1 && !p.borde) {
        p.borde = new T.LineSegments(bordes[p.f] || (bordes[p.f] = new T.EdgesGeometry(geos[p.f], 28)), matBorde);
        p.malla.add(p.borde);
      }
      if (p.borde) p.borde.visible = conBordes && op === 1;
    });
    rend.shadowMap.needsUpdate = true;
  }
  rend.shadowMap.autoUpdate = false;

  /* ---------- Cámara ---------- */
  const ctl = new T.OrbitControls(cam, canvas);
  ctl.minDistance = largo / 100; ctl.maxDistance = largo * 4; ctl.zoomToCursor = true;
  const DIRS = { home: [0.55, -1, 0.7], front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0], top: [0, -0.001, 1], bottom: [0, -0.001, -1] };
  let general = 'home', rotulos = [];
  // Encuadra las piezas pedidas: centradas en lo que se ve y a la distancia justa para que entren.
  function encuadrar(ids, dir) {
    const pts = esquinasDe(ids), c = new T.Box3().setFromPoints(pts).getCenter(V(0, 0, 0));
    cam.position.copy(c).add(dir); cam.lookAt(c); cam.updateMatrixWorld();
    const x = V(0, 0, 0), y = V(0, 0, 0), z = V(0, 0, 0); cam.matrixWorld.extractBasis(x, y, z);
    const tv = Math.tan((cam.fov * Math.PI) / 360), th = tv * cam.aspect, meta = c.clone();
    let d = largo;
    for (let n = 0; n < 6; n++) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;   // qué parte de la pantalla ocupa (de -1 a 1)
      pts.forEach((e) => {
        const v = e.clone().sub(meta), f = Math.max(d - v.dot(z), 1), px = v.dot(x) / f / th, py = v.dot(y) / f / tv;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      });
      meta.addScaledVector(x, ((x0 + x1) / 2) * d * th).addScaledVector(y, ((y0 + y1) / 2) * d * tv);
      d = Math.max(ctl.minDistance, d * (Math.max(x1 - x0, y1 - y0) / 2 / 0.9));
    }
    cam.position.copy(meta).addScaledVector(dir, d);
    ctl.target.copy(meta); ctl.update(); dibujar();
  }
  function vista(k) {
    if (est.escena != null) { camLibre = false; camaraSim(); dibujar(); return; }
    general = k || 'home'; encuadrar(todas, V(...DIRS[general]).normalize());
  }
  function acercar(k) {
    const v = cam.position.clone().sub(ctl.target);
    v.setLength(Math.min(ctl.maxDistance, Math.max(ctl.minDistance, v.length() * k)));
    general = null; camLibre = true; cam.position.copy(ctl.target).add(v); ctl.update(); dibujar();
  }
  const tomar = () => { general = null; camLibre = true; };     // el usuario movió la cámara: la simulación deja de llevarla
  ctl.addEventListener('start', tomar);

  /* ---------- Simulaciones ----------
     Todo se calcula a partir del tiempo: se puede pausar, volver y adelantar. Los pasos vienen del modelo original:
     carry (lleva una caja), change (aparece o desaparece), drive (mueve un mecanismo) y camera. */
  let sim = null, camLibre = false, reloj = 0, corriendo = false, hasta = 0;
  const suave = (k) => k * k * (3 - 2 * k), tope = (k) => Math.min(1, Math.max(0, k));
  const giro = (t) => new T.Quaternion().setFromEuler(new T.Euler(...(t || [0, 0, 0]).map((g) => (g * Math.PI) / 180), 'ZYX'));
  function mallaDeProp(p) {
    const g = new T.Group(), tubos = p.formas.filter((f) => f.tube), solidos = p.formas.filter((f) => !f.tube);
    if (solidos.length) {                                       // cajas y frutas en una sola malla con color por vértice
      const pos = [], nor = [], col = [], c = new T.Color();
      solidos.forEach((f) => {
        let q = f.box ? new T.BoxGeometry(...f.box) : new T.IcosahedronGeometry(f.ball / 2, 1);
        if (q.index) q = q.toNonIndexed();
        const a = q.attributes.position.array, n = q.attributes.normal.array; c.set(f.color);
        for (let i = 0; i < a.length; i += 3) {
          pos.push(a[i] + f.at[0], a[i + 1] + f.at[1], a[i + 2] + f.at[2]);
          if (f.ball) { const l = Math.hypot(a[i], a[i + 1], a[i + 2]); nor.push(a[i] / l, a[i + 1] / l, a[i + 2] / l); } else nor.push(n[i], n[i + 1], n[i + 2]);
          col.push(c.r, c.g, c.b);
        }
        q.dispose();
      });
      const q = new T.BufferGeometry();
      q.setAttribute('position', new T.BufferAttribute(new Float32Array(pos), 3)); q.setAttribute('normal', new T.BufferAttribute(new Float32Array(nor), 3)); q.setAttribute('color', new T.BufferAttribute(new Float32Array(col), 3));
      const m = new T.Mesh(q, new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, transparent: true })); m.castShadow = m.receiveShadow = true; g.add(m);
    }
    const flujos = [];
    if (tubos.length) {                                         // fruta que corre por un recorrido
      const N = 120, granos = [];
      tubos.forEach((f) => {
        const cv = new T.CatmullRomCurve3(f.tube.map((q) => V(...q)), false, 'centripetal'); cv.arcLengthDivisions = 300;
        const L = cv.getLength(), tabla = cv.getSpacedPoints(N), n = Math.max(2, Math.round(L / (chico ? 180 : 75))), cols = [].concat(f.color), ds = [].concat(f.d);
        let s = 13; const azar = () => (s = (s * 16807) % 2147483647) / 2147483647 - 0.5;
        for (let i = 0; i < n; i++) granos.push({ tabla, L, v: f.flow, u0: (i + azar() * 0.7 + 1) / n, dx: azar(), dy: azar(), dz: azar(), d: ds[0], cols, r: f.grain, k: -1 });
      });
      const im = new T.InstancedMesh(new T.IcosahedronGeometry(1, 1), new T.MeshStandardMaterial({ roughness: 0.7, transparent: true }), granos.length);
      im.frustumCulled = false; im.castShadow = !chico; g.add(im); flujos.push({ im, granos, N });
    }
    esc.add(g);
    return { g, flujos };
  }
  const m4 = new T.Matrix4(), cg = new T.Color();
  function correr(fl, t) {
    fl.granos.forEach((p, i) => {
      const u = (p.u0 + (t * p.v) / p.L) % 1, x = u * fl.N, j = Math.min(fl.N - 1, Math.floor(x)), k = x - j, a = p.tabla[j], c = p.tabla[j + 1], r = p.r * 0.62, e = Math.max(0, p.d - p.r);
      m4.makeScale(r, r, r).setPosition(a.x + (c.x - a.x) * k + p.dx * e, a.y + (c.y - a.y) * k + p.dy * e, a.z + (c.z - a.z) * k + p.dz * e * 0.5);
      fl.im.setMatrixAt(i, m4);
      const q = Math.min(p.cols.length - 1, Math.floor(u * p.cols.length));
      if (q !== p.k) { p.k = q; fl.im.setColorAt(i, cg.set(p.cols[q])); }
    });
    fl.im.instanceMatrix.needsUpdate = true; if (fl.im.instanceColor) fl.im.instanceColor.needsUpdate = true;
  }
  function quitarSim() {
    corriendo = false;
    if (sim) Object.values(sim.props).forEach(({ malla }) => { esc.remove(malla.g); malla.g.traverse((o) => { if (o.geometry) { o.geometry.dispose(); o.material.dispose(); if (o.dispose) o.dispose(); } }); });
    sim = null;
  }
  function cargarSim(i) {
    quitarSim();
    const e = M.sim.escenas[i], defs = Object.assign({}, e.props), props = {};
    e.comunes.forEach((k) => { defs[k] = M.sim.props[k]; });
    Object.keys(defs).forEach((k) => { props[k] = { def: defs[k], malla: mallaDeProp(defs[k]), pasos: e.pasos.filter((p) => p.carry === k) }; });
    // Las paradas son los botones de la escena: corre hasta el próximo y espera.
    const botones = e.pasos.filter((p) => p.button).map((p) => ({ t: p.t, n: p.button }));
    sim = { e, props, botones, t: 0, movs: M.movs.map((m) => m.v0), opac: {} };
    camLibre = false; ponerTiempo(0);
    hasta = botones.length ? botones[0].t : e.dura;
    if (hasta > 0) correrSim(hasta); else avisar();
  }
  function valorEn(pasos, campo, v0, t, forma) {                // último valor alcanzado, interpolando el paso en curso
    let v = v0;
    pasos.forEach((p) => { if (t >= p.t) v = v + (p[campo] - v) * forma(tope((t - p.t) / Math.max(p.for || 0, 0.001))); });
    return v;
  }
  function ponerTiempo(t) {
    const { e, props } = sim; sim.t = t;
    M.sim.movs.forEach((n, k) => { sim.movs[k] = valorEn(e.pasos.filter((p) => p.drive === n), 'to', M.movs[k].v0, t, n.startsWith('giro') ? (k2) => k2 : suave); });
    sim.opac = {};
    new Set(e.pasos.filter((p) => p.change && !props[p.change]).map((p) => p.change)).forEach((id) => { sim.opac[id] = valorEn(e.pasos.filter((p) => p.change === id), 'opacity', 1, t, suave); });
    aplicar();
    Object.keys(props).forEach((k) => {
      const { def, malla, pasos } = props[k];
      const op = valorEn(e.pasos.filter((p) => p.change === k), 'opacity', def.opacity == null ? 1 : def.opacity, t, suave);
      malla.g.visible = op > 0.01;
      if (!malla.g.visible) return;
      malla.g.children.forEach((o) => { const llena = op > 0.99; if (o.material.transparent === llena) { o.material.transparent = !llena; o.material.needsUpdate = true; } o.material.opacity = op; });
      const pos = V(...def.at), q = giro(def.turn);
      pasos.forEach((p) => { if (t >= p.t) { const x = tope((t - p.t) / p.for); pos.lerp(V(...p.to), x); if (p.turn) q.slerp(giro(p.turn), x); } });
      malla.g.position.copy(pos); malla.g.quaternion.copy(q); malla.g.scale.set(1, 1, 1);
      if (def.on) { malla.g.updateMatrix(); malla.g.matrix.premultiply(piezas[porId[def.on]].malla.matrix); malla.g.matrix.decompose(malla.g.position, malla.g.quaternion, malla.g.scale); }
      malla.flujos.forEach((f) => correr(f, t));
    });
    if (!camLibre) camaraSim();
  }
  function camaraSim() {
    const c = sim.e.cam; let az = c.from[0], el = c.from[1], span = c.span; const at = V(...c.at);
    sim.e.pasos.filter((p) => p.camera && sim.t >= p.t).forEach((p) => {
      const k = suave(tope((sim.t - p.t) / p.for)), n = p.camera;
      az += (n.from[0] - az) * k; el += (n.from[1] - el) * k; span += (n.span - span) * k; at.lerp(V(...n.at), k);
    });
    const a = (az * Math.PI) / 180, h = (el * Math.PI) / 180, tv = Math.tan((cam.fov * Math.PI) / 360);
    const d = Math.max(span / 2 / (tv * cam.aspect), span / 3.2 / tv);
    cam.position.set(at.x + Math.sin(a) * Math.cos(h) * d, at.y - Math.cos(a) * Math.cos(h) * d, at.z + Math.sin(h) * d);
    ctl.target.copy(at); ctl.update();
  }
  const avisar = () => alSimular(sim && { t: sim.t, dura: sim.e.dura, corriendo, botones: sim.botones, fin: sim.t >= sim.e.dura });
  function correrSim(fin) { hasta = fin == null ? sim.e.dura : fin; corriendo = true; reloj = performance.now(); avisar(); dibujar(); }
  let ultimoAviso = 0;
  function avanzar(ahora) {
    const dt = Math.min(0.1, Math.max(0, (ahora - reloj) / 1000)); reloj = ahora;
    const t = Math.min(hasta, sim.t + dt);
    ponerTiempo(t);
    if (t >= hasta) corriendo = false;
    if (!corriendo || ahora - ultimoAviso > 100) { ultimoAviso = ahora; avisar(); }
  }
  const proxima = (t) => { const s = sim.botones.find((x) => x.t > t + 1e-6); return s ? s.t : sim.e.dura; };
  const ordenes = {
    boton: (t) => { if (t === sim.botones[0].t) camLibre = false; ponerTiempo(t); correrSim(proxima(t)); },   // toca un botón de la escena
    seguir: () => { if (sim.t >= sim.e.dura) { camLibre = false; ponerTiempo(0); } correrSim(sim.e.dura); },
    pausar: () => { corriendo = false; avisar(); },
    ir: (t) => { corriendo = false; ponerTiempo(t); avisar(); dibujar(); },
  };

  /* ---------- Medir ---------- */
  let midiendo = false, puntos = [];
  const matMedida = new T.LineBasicMaterial({ color: 0xff7a00, depthTest: false }), lineaMedida = new T.Line(new T.BufferGeometry(), matMedida);
  lineaMedida.renderOrder = 10; lineaMedida.frustumCulled = false; lineaMedida.visible = false; esc.add(lineaMedida);
  const matPunto = new T.MeshBasicMaterial({ color: 0xff7a00, depthTest: false, transparent: true }), geoPunto = new T.IcosahedronGeometry(1, 2);
  const bolas = [0, 1].map(() => { const m = new T.Mesh(geoPunto, matPunto); m.visible = false; m.renderOrder = 11; esc.add(m); return m; });
  function mostrarMedida() {
    bolas.forEach((m, i) => { m.visible = !!puntos[i]; if (puntos[i]) m.position.copy(puntos[i]); });
    lineaMedida.visible = puntos.length === 2;
    if (puntos.length === 2) lineaMedida.geometry.setFromPoints(puntos);
    const [p, q] = puntos;
    alMedir(q ? { d: p.distanceTo(q), x: Math.abs(q.x - p.x), y: Math.abs(q.y - p.y), z: Math.abs(q.z - p.z) } : { puntos: puntos.length });
    dibujar();
  }

  /* ---------- Tocar ---------- */
  let baja = null, dedos = 0;
  function rayoEn(e) {
    const r = canvas.getBoundingClientRect(), rayo = new T.Raycaster();
    rayo.setFromCamera(new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), cam);
    return rayo.intersectObjects(piezas.filter((p) => p.malla.visible && p.firme).map((p) => p.malla), false).find((h) => !corte.length || plano.distanceToPoint(h.point) >= 0);
  }
  const alBajar = (e) => { dedos++; baja = dedos === 1 && e.button === 0 ? [e.clientX, e.clientY] : null; };
  const alSubir = (e) => {
    dedos = Math.max(0, dedos - 1);
    if (!baja || Math.hypot(e.clientX - baja[0], e.clientY - baja[1]) > 6) return;
    baja = null;
    const h = rayoEn(e);
    if (midiendo) { if (h) { puntos = puntos.length === 2 ? [h.point] : puntos.concat(h.point); mostrarMedida(); } return; }
    alTocar(h ? h.object.userData.i : null);
  };
  const alCancelar = () => { dedos = 0; baja = null; };
  canvas.addEventListener('pointerdown', alBajar); canvas.addEventListener('pointerup', alSubir); canvas.addEventListener('pointercancel', alCancelar);
  canvas.addEventListener('wheel', tomar, { passive: true });

  /* ---------- Dibujo: solo cuando algo cambia (o mientras corre una simulación) ---------- */
  let pend = 0;
  function pintar(ahora) {
    pend = 0;
    if (corriendo && sim) avanzar(ahora);
    if (sucio) { sucio = false; if (sim) ponerTiempo(sim.t); else aplicar(); }
    bolas.forEach((m) => { if (m.visible) m.scale.setScalar(cam.position.distanceTo(m.position) * 0.0045); });
    rend.render(esc, cam);
    const w = caja.clientWidth, h = caja.clientHeight, v = V(0, 0, 0);
    rotulos.forEach(({ e, en }) => {
      v.copy(en).project(cam);
      e.style.display = v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1 ? '' : 'none';
      e.style.left = ((v.x + 1) / 2) * w + 'px'; e.style.top = ((1 - v.y) / 2) * h + 'px';
    });
    if (corriendo) dibujar();
  }
  function dibujar() { if (!pend) pend = requestAnimationFrame(pintar); }
  ctl.addEventListener('change', dibujar);
  const medir = () => {
    const w = caja.clientWidth, h = caja.clientHeight; if (!w || !h) return;
    rend.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
    if (sim && !camLibre) camaraSim(); else if (general && !sim) vista(general);
    dibujar();
  };
  const ro = new ResizeObserver(medir); ro.observe(caja);
  aplicar(); medir();

  return {
    vista, acercar,
    poner: (e) => {
      const antes = est; est = Object.assign(inicial(), e);
      if (est.escena !== antes.escena) { if (est.escena == null) { quitarSim(); alSimular(null); } else cargarSim(est.escena); }
      const c = est.escena == null && est.corte;
      if (!!c !== !!corte.length) { corte.length = 0; if (c) corte.push(plano); Object.values(mats).concat(matBorde).forEach((m) => { m.needsUpdate = true; }); }
      if (c) { const n = [0, 0, 0]; n['xyz'.indexOf(c.eje)] = c.eje === 'y' ? 1 : -1; plano.normal.set(...n); const a = caja3.min[c.eje], z = caja3.max[c.eje]; plano.constant = -n['xyz'.indexOf(c.eje)] * (a + (z - a) * c.en); }
      rend.localClippingEnabled = !!c;
      if (!!est.midiendo !== midiendo) { midiendo = !!est.midiendo; puntos = []; mostrarMedida(); }
      sucio = true;
      if (general && !sim && est.paso !== antes.paso) { sucio = false; aplicar(); vista(general); }   // en el desarme la vista general sigue a los sectores que suben
      dibujar();
    },
    enfocar: (ids) => { general = null; aplicar(); encuadrar(ids.map((x) => (typeof x === 'number' ? x : porId[x])), cam.position.clone().sub(ctl.target).normalize()); },
    rotular: (marcas) => {                                      // [[texto, [x, y, z]]] — carteles sobre el modelo
      capa.textContent = '';
      rotulos = (marcas || []).map(([t, at]) => { const e = document.createElement('span'); e.textContent = t; capa.appendChild(e); return { e, en: V(...at) }; });
      dibujar();
    },
    centroDe: (ids) => { const c = new T.Box3().setFromPoints(esquinasDe(ids.map((x) => porId[x]))); return [(c.min.x + c.max.x) / 2, (c.min.y + c.max.y) / 2, c.max.z]; },
    sim: ordenes,
    cerrar: () => {
      cancelAnimationFrame(pend); pend = -1; ro.disconnect(); ctl.dispose(); quitarSim(); capa.textContent = '';
      canvas.removeEventListener('pointerdown', alBajar); canvas.removeEventListener('pointerup', alSubir); canvas.removeEventListener('pointercancel', alCancelar); canvas.removeEventListener('wheel', tomar);
      geos.concat(Object.values(bordes), geoPunto, lineaMedida.geometry).forEach((g) => g.dispose());
      Object.values(mats).concat(matBorde, matMedida, matPunto).forEach((m) => m.dispose());
      if (piso) { piso.geometry.dispose(); piso.material.map.dispose(); piso.material.dispose(); }
      if (entorno) entorno.dispose();
      rend.dispose(); rend.forceContextLoss();
    },
  };
};
