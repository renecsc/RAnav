// Solo para las pruebas en un Mac virtual. Ahí el simulador de iPhone se cae cuando WebGL usa bloques de uniformes
// (UBO), y MapLibre los usa en todos sus sombreadores. Esto los reemplaza por uniformes sueltos con los mismos
// valores: el mapa que se dibuja es el mismo. La app que se instala en un teléfono no lo lleva.
(() => {
  const P = WebGL2RenderingContext.prototype, UB = 0x8a11;
  const blocks = {}; // nombre → [{ name, type, at }], con las posiciones de std140
  const names = [];
  const size = { float: [1, 1], int: [1, 1], vec2: [2, 2], vec4: [4, 4], mat4: [16, 4] };
  const real = {};
  const wrap = (n, f) => { real[n] = P[n]; P[n] = f; };
  const state = (gl) => (gl.__ubo ??= { bound: null, slots: [], at: [], program: null, data: new WeakMap(), sent: new WeakMap(), where: new WeakMap() });
  wrap('shaderSource', function (sh, src) {
    real.shaderSource.call(this, sh, src.replace(/layout\s*\(\s*std140\s*\)\s*uniform\s+(\w+)\s*\{([^}]*)\}\s*;/g, (_, name, body) => {
      let at = 0;
      blocks[name] = body.split(';').map((m) => m.trim()).filter(Boolean).map((m) => {
        const [type, id] = m.split(/\s+/).slice(-2);
        const [n, align] = size[type];
        at = Math.ceil(at / align) * align;
        const r = { name: id, type, at, n };
        at += n;
        return r;
      });
      if (!names.includes(name)) names.push(name);
      return body.split(';').filter((m) => m.trim()).map((m) => `uniform ${m.trim()};`).join('\n');
    }));
  });
  wrap('getUniformBlockIndex', function (_, name) { const i = names.indexOf(name); return i < 0 ? 0xffffffff : i; });
  wrap('uniformBlockBinding', function (_, i, slot) { state(this).at[slot] = names[i]; });
  wrap('bindBuffer', function (t, b) { if (t === UB) state(this).bound = b; else real.bindBuffer.call(this, t, b); });
  wrap('bindBufferBase', function (t, slot, b) { if (t !== UB) return real.bindBufferBase.call(this, t, slot, b); const s = state(this); s.bound = b; s.slots[slot] = b; });
  wrap('bufferData', function (t, d, ...a) { if (t !== UB) return real.bufferData.call(this, t, d, ...a); const s = state(this); s.data.set(s.bound, new Float32Array(d)); });
  wrap('useProgram', function (p) { state(this).program = p; real.useProgram.call(this, p); });
  const send = (gl) => {
    const s = state(gl), p = s.program;
    if (!p) return;
    let sent = s.sent.get(p), where = s.where.get(p);
    if (!sent) { s.sent.set(p, sent = []); s.where.set(p, where = {}); }
    s.slots.forEach((b, slot) => {
      const d = b && s.data.get(b), members = blocks[s.at[slot]];
      if (!d || !members || sent[slot] === d) return;
      sent[slot] = d;
      for (const m of members) {
        const l = m.name in where ? where[m.name] : (where[m.name] = gl.getUniformLocation(p, m.name));
        if (!l) continue;
        const v = d.subarray(m.at, m.at + m.n);
        if (m.type === 'mat4') gl.uniformMatrix4fv(l, false, v);
        else if (m.type === 'int') gl.uniform1i(l, new Int32Array(d.buffer)[m.at]);
        else gl[`uniform${m.n}fv`](l, v);
      }
    });
  };
  for (const n of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) wrap(n, function (...a) { send(this); real[n].apply(this, a); });
})();
