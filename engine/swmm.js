// Runs EPA SWMM 5.2 (compiled to WebAssembly by engine/build.sh) in the browser or in Node.
// A tiny in-memory WASI layer gives the engine one folder, /work, for its .inp, .rpt and scratch files.
//
//   const swmm = await loadSwmm();                      // browser: fetches ./swmm5.wasm next to this file
//   const res = swmm.run(inpText, { every: 60, watch }); // see run() below

const ERR = { ok: 0, badf: 8, inval: 28, noent: 44, notdir: 54, exist: 20 };

function makeWasi(log = () => {}) {
  const files = new Map();           // "model.inp" -> { data: Uint8Array, size }
  const fds = new Map();             // fd -> { name, pos } ; 3 = the /work folder
  let nextFd = 4, mem = null;
  const PRE = "/work";
  const view = () => new DataView(mem.buffer);
  const bytes = () => new Uint8Array(mem.buffer);
  const str = (p, n) => new TextDecoder().decode(bytes().subarray(p, p + n));
  const clean = (p) => p.replace(/^\/?work\//, "").replace(/^\.\//, "").replace(/^\//, "");
  let out = "";

  function grow(f, need) {
    if (need <= f.data.length) return;
    const d = new Uint8Array(Math.max(need, f.data.length * 2, 4096));
    d.set(f.data.subarray(0, f.size)); f.data = d;
  }

  const imports = {
    fd_prestat_get(fd, p) {
      if (fd !== 3) return ERR.badf;
      view().setUint8(p, 0); view().setUint32(p + 4, PRE.length, true); return 0;
    },
    fd_prestat_dir_name(fd, p, n) {
      if (fd !== 3) return ERR.badf;
      bytes().set(new TextEncoder().encode(PRE).subarray(0, n), p); return 0;
    },
    fd_fdstat_get(fd, p) {
      const v = view();
      v.setUint8(p, fd <= 2 ? 2 : fd === 3 ? 3 : 4);
      v.setUint16(p + 2, 0, true);
      v.setBigUint64(p + 8, 0xffffffffffffffffn, true);
      v.setBigUint64(p + 16, 0xffffffffffffffffn, true);
      return fd <= 3 || fds.has(fd) ? 0 : ERR.badf;
    },
    fd_fdstat_set_flags: () => 0,
    path_open(dirfd, _df, pp, pl, oflags, _rb, _ri, _fdf, outp) {
      const name = clean(str(pp, pl));
      if (oflags & 2) return ERR.notdir;
      let f = files.get(name);
      if (!f) {
        if (!(oflags & 1)) return ERR.noent;
        f = { data: new Uint8Array(0), size: 0 }; files.set(name, f);
      } else if (oflags & 4) return ERR.exist;
      if (oflags & 8) f.size = 0;
      const fd = nextFd++;
      fds.set(fd, { name, pos: 0 });
      view().setUint32(outp, fd, true);
      return 0;
    },
    fd_close(fd) { fds.delete(fd); return 0; },
    fd_read(fd, iovs, n, outp) {
      const h = fds.get(fd); if (!h) { view().setUint32(outp, 0, true); return fd === 0 ? 0 : ERR.badf; }
      const f = files.get(h.name); let total = 0; const v = view();
      for (let i = 0; i < n; i++) {
        const ptr = v.getUint32(iovs + i * 8, true), len = v.getUint32(iovs + i * 8 + 4, true);
        const k = Math.max(0, Math.min(len, f.size - h.pos));
        bytes().set(f.data.subarray(h.pos, h.pos + k), ptr); h.pos += k; total += k;
        if (k < len) break;
      }
      v.setUint32(outp, total, true); return 0;
    },
    fd_write(fd, iovs, n, outp) {
      const v = view(); let total = 0;
      for (let i = 0; i < n; i++) {
        const ptr = v.getUint32(iovs + i * 8, true), len = v.getUint32(iovs + i * 8 + 4, true);
        if (fd === 1 || fd === 2) { out += str(ptr, len); }
        else {
          const h = fds.get(fd); if (!h) return ERR.badf;
          const f = files.get(h.name);
          grow(f, h.pos + len);
          f.data.set(bytes().subarray(ptr, ptr + len), h.pos);
          h.pos += len; f.size = Math.max(f.size, h.pos);
        }
        total += len;
      }
      if (out.includes("\n")) { const lines = out.split("\n"); out = lines.pop(); lines.forEach((l) => l && log(l)); }
      view().setUint32(outp, total, true); return 0;
    },
    fd_seek(fd, off, whence, outp) {
      const h = fds.get(fd); if (!h) return ERR.badf;
      const f = files.get(h.name); const o = Number(off);
      h.pos = whence === 0 ? o : whence === 1 ? h.pos + o : f.size + o;
      if (h.pos < 0) h.pos = 0;
      view().setBigUint64(outp, BigInt(h.pos), true); return 0;
    },
    path_unlink_file(_fd, pp, pl) { files.delete(clean(str(pp, pl))); return 0; },
    path_remove_directory: () => ERR.noent,
    path_readlink: () => ERR.noent,
    clock_time_get(_id, _prec, outp) {
      view().setBigUint64(outp, BigInt(Math.round(Date.now() * 1e6)), true); return 0;
    },
    proc_exit(code) { throw new Error(`SWMM exited (${code})`); },
  };
  return {
    imports, files,
    attach(m) { mem = m; },
    write(name, text) { const d = new TextEncoder().encode(text); files.set(name, { data: d, size: d.length }); },
    read(name) { const f = files.get(name); return f ? new TextDecoder().decode(f.data.subarray(0, f.size)) : ""; },
    reset() { files.clear(); fds.clear(); nextFd = 4; },
  };
}

// swmm5.h enums used by the game
export const P = {
  SUBCATCH: 1, NODE: 2, LINK: 3,
  SUB_RAINFALL: 202, SUB_INFIL: 204, SUB_RUNOFF: 205,
  NODE_DEPTH: 303, NODE_HEAD: 304, NODE_VOLUME: 305, NODE_INFLOW: 307, NODE_OVERFLOW: 308,
  LINK_FLOW: 410, LINK_DEPTH: 411,
};

export async function loadSwmm(source, { log } = {}) {
  let buf = source;
  if (!buf) buf = new URL("./swmm5.wasm", import.meta.url);
  if (buf instanceof URL || typeof buf === "string") {
    if (typeof fetch === "function" && !String(buf).startsWith("file:")) buf = await (await fetch(buf)).arrayBuffer();
    else { const fs = await import("node:fs"); buf = fs.readFileSync(buf); }
  }
  const wasi = makeWasi(log);
  const { instance } = await WebAssembly.instantiate(buf, { wasi_snapshot_preview1: wasi.imports });
  const x = instance.exports;
  wasi.attach(x.memory);
  x._initialize();

  const cstr = (s) => {
    const b = new TextEncoder().encode(s + "\0");
    const p = x.malloc(b.length); new Uint8Array(x.memory.buffer).set(b, p); return p;
  };
  const errText = () => {
    const p = x.malloc(512); x.swmm_getError(p, 511);
    const m = new Uint8Array(x.memory.buffer, p, 511); const s = new TextDecoder().decode(m.subarray(0, m.indexOf(0)));
    x.free(p); return s.trim();
  };

  /**
   * Run a model.
   * inp   — the .inp text
   * watch — { subcatch: [names], node: [names], link: [names] } to record over time
   * every — seconds between recorded frames (default 300)
   * Returns { ok, error, frames: [{t, sub:{name:{runoff,rain}}, node:{name:{depth,overflow,volume,inflow}}, link:{name:{flow}}}],
   *           peak, total: {flood, runoff, vol (signed link volume)}, final: {node}, report,
   *           massBalance: {runoff, flow} (continuity errors, %) }
   */
  function run(inp, { watch = {}, every = 300 } = {}) {
    wasi.reset();
    wasi.write("model.inp", inp);
    const a = cstr("/work/model.inp"), b = cstr("/work/model.rpt"), c = cstr("/work/model.out");
    let ok = true, error = "";
    const frames = [];
    const peak = { node: {}, link: {}, sub: {} };
    const total = { flood: {}, runoff: {}, vol: {} };   // ft3 over the storm (vol: signed link volume)
    const final = { node: {} };
    try {
      let rc = x.swmm_open(a, b, c);
      if (rc) throw new Error(errText() || `swmm_open error ${rc}`);
      rc = x.swmm_start(1);
      if (rc) throw new Error(errText() || `swmm_start error ${rc}`);
      const idx = (type, names) => (names || []).map((n) => {
        const p = cstr(n); const i = x.swmm_getIndex(type, p); x.free(p);
        if (i < 0) throw new Error(`No such object: ${n}`);
        return [n, i];
      });
      const subs = idx(P.SUBCATCH, watch.subcatch), nodes = idx(P.NODE, watch.node), links = idx(P.LINK, watch.link);
      for (const [n] of nodes) { peak.node[n] = { depth: 0, overflow: 0 }; total.flood[n] = 0; }
      for (const [n] of links) { peak.link[n] = { flow: 0 }; total.vol[n] = 0; }
      for (const [n] of subs) { peak.sub[n] = { runoff: 0 }; total.runoff[n] = 0; }
      const tp = x.malloc(8); let last = 0, nextFrame = 0;
      for (;;) {
        rc = x.swmm_step(tp);
        if (rc) throw new Error(errText() || `swmm_step error ${rc}`);
        const days = new DataView(x.memory.buffer).getFloat64(tp, true);
        if (days === 0) break;
        const t = days * 86400, dt = t - last; last = t;
        const fr = { t, sub: {}, node: {}, link: {} };
        for (const [n, i] of subs) {
          const r = x.swmm_getValue(P.SUB_RUNOFF, i);
          total.runoff[n] += r * dt; peak.sub[n].runoff = Math.max(peak.sub[n].runoff, r);
          fr.sub[n] = { runoff: r, rain: x.swmm_getValue(P.SUB_RAINFALL, i) };
        }
        for (const [n, i] of nodes) {
          const d = x.swmm_getValue(P.NODE_DEPTH, i), o = x.swmm_getValue(P.NODE_OVERFLOW, i);
          total.flood[n] += o * dt;
          const pk = peak.node[n]; pk.depth = Math.max(pk.depth, d); pk.overflow = Math.max(pk.overflow, o);
          fr.node[n] = { depth: d, overflow: o, volume: x.swmm_getValue(P.NODE_VOLUME, i), inflow: x.swmm_getValue(P.NODE_INFLOW, i) };
          pk.inflow = Math.max(pk.inflow || 0, fr.node[n].inflow);
          final.node[n] = fr.node[n];
        }
        for (const [n, i] of links) {
          const q = x.swmm_getValue(P.LINK_FLOW, i);
          peak.link[n].flow = Math.max(peak.link[n].flow, Math.abs(q));
          total.vol[n] += q * dt;
          fr.link[n] = { flow: q };
        }
        if (t >= nextFrame) { frames.push(fr); nextFrame += every; }
      }
      x.free(tp);
      x.swmm_end();
      // continuity errors are only computed once the run has ended
      const mb = x.malloc(12); x.swmm_getMassBalErr(mb, mb + 4, mb + 8);
      const dv = new DataView(x.memory.buffer);
      var massBalance = { runoff: dv.getFloat32(mb, true), flow: dv.getFloat32(mb + 4, true) };
      x.free(mb);
      x.swmm_report();
    } catch (e) { ok = false; error = e.message; }
    finally { x.swmm_close(); [a, b, c].forEach((p) => x.free(p)); }
    return { ok, error, frames, peak, total, final, massBalance, report: wasi.read("model.rpt") };
  }

  return { run, version: x.swmm_getVersion() };
}
