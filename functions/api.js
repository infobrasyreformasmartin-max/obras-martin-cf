// vPControl · TecnoViPi — API del gestor y de la web de Obras y Reformas Martín
// Cloudflare Pages Functions + base de datos D1 (enlace con el nombre DB).

const COLS = ["docs", "partes", "config"];
const TROZO = 1500000; // D1 guarda filas de hasta 2 MB: las fotos se parten en trozos
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const idOk = (s) => typeof s === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(s);
const keyOk = (s) => typeof s === "string" && /^[a-z0-9]{6,12}-[a-f0-9]{8}$/.test(s);
const SRC = /^\/api\?a=img&k=([a-z0-9]{6,12}-[a-f0-9]{8})$/;
const ytOk = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{6,20}$/.test(s);
const txt = (s) => (typeof s === "string" ? s.replace(/<[^>]*>/g, "").trim().slice(0, 200) : "");
const hoy = (d = 0) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);

function igual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function tipo(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return "";
}

let listo = false;
async function preparar(db) {
  if (listo) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS datos (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (col, id))"),
    db.prepare("CREATE TABLE IF NOT EXISTS ajustes (k TEXT PRIMARY KEY, v TEXT NOT NULL)"),
    db.prepare("CREATE TABLE IF NOT EXISTS fotos (k TEXT NOT NULL, n INTEGER NOT NULL, tipo TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (k, n))"),
    db.prepare("CREATE TABLE IF NOT EXISTS copias (dia TEXT NOT NULL, col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (dia, col, id))"),
  ]);
  listo = true;
}

export async function onRequest(ctx) {
  const req = ctx.request, db = ctx.env.DB;
  if (!db) return J({ error: "Falta enlazar la base de datos D1 con el nombre DB" }, 500);
  await preparar(db);
  const url = new URL(req.url);
  const a = url.searchParams.get("a") || "";

  // ---- públicos: lo que ve la web ----
  if (a === "lista") {
    const r = await db.prepare("SELECT v FROM ajustes WHERE k = 'web'").first();
    return J(r ? JSON.parse(r.v) : { items: [] });
  }
  if (a === "img") {
    const k = url.searchParams.get("k") || "";
    if (!keyOk(k)) return new Response("No encontrado", { status: 404 });
    const cache = caches.default;
    const hit = await cache.match(req);
    if (hit) return hit;
    const { results } = await db.prepare("SELECT tipo, data FROM fotos WHERE k = ? ORDER BY n").bind(k).all();
    if (!results || !results.length) return new Response("No encontrado", { status: 404 });
    const partes = results.map((r) => new Uint8Array(r.data));
    const out = new Uint8Array(partes.reduce((s, p) => s + p.length, 0));
    let o = 0; for (const p of partes) { out.set(p, o); o += p.length; }
    const res = new Response(out, { headers: { "content-type": results[0].tipo, "cache-control": "public, max-age=31536000, immutable" } });
    ctx.waitUntil(cache.put(req, res.clone()));
    return res;
  }

  // ---- privados: solo con la contraseña ----
  const CLAVE = (ctx.env.CLAVE || "").toString();
  if (CLAVE.length < 6 || !igual(CLAVE, req.headers.get("x-clave") || "")) {
    await new Promise((r) => setTimeout(r, 700));
    return J({ error: "clave" }, 401);
  }

  if (a === "all") {
    const out = {}; for (const c of COLS) out[c] = {};
    const { results } = await db.prepare("SELECT col, id, data FROM datos").all();
    for (const r of results || []) if (out[r.col]) out[r.col][r.id] = JSON.parse(r.data);
    return J(out);
  }
  if (req.method !== "POST") return J({ error: "POST" }, 400);

  if (a === "foto") {
    let f;
    try { f = (await req.formData()).get("f"); } catch (e) { return J({ error: "grande" }, 413); }
    if (!f || typeof f === "string") return J({ error: "Falta la foto" }, 400);
    const buf = new Uint8Array(await f.arrayBuffer());
    if (buf.length > 5 * 1024 * 1024) return J({ error: "grande" }, 413);
    const t = tipo(buf);
    if (!t) return J({ error: "No es una foto válida" }, 400);
    const k = Date.now().toString(36) + "-" + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const ins = [];
    for (let i = 0, n = 0; i < buf.length; i += TROZO, n++)
      ins.push(db.prepare("INSERT INTO fotos (k, n, tipo, data) VALUES (?, ?, ?, ?)").bind(k, n, t, buf.slice(i, i + TROZO)));
    await db.batch(ins);
    return J({ src: "/api?a=img&k=" + k });
  }

  let b;
  try { b = await req.json(); } catch (e) { return J({ error: "Datos no válidos" }, 400); }

  if (a === "set" || a === "del") {
    if (!b || !COLS.includes(b.col) || !idOk(b.id)) return J({ error: "Datos no válidos" }, 400);
    if (a === "set" && (!b.data || typeof b.data !== "object")) return J({ error: "Datos no válidos" }, 400);
    if (a === "set") await db.prepare("INSERT INTO datos (col, id, data) VALUES (?, ?, ?) ON CONFLICT (col, id) DO UPDATE SET data = excluded.data").bind(b.col, b.id, JSON.stringify(b.data)).run();
    else await db.prepare("DELETE FROM datos WHERE col = ? AND id = ?").bind(b.col, b.id).run();
    // copia de seguridad: una por día y colección; se guardan 30 días
    try {
      const d = hoy();
      const ya = await db.prepare("SELECT 1 FROM copias WHERE dia = ? AND col = ? LIMIT 1").bind(d, b.col).first();
      if (!ya) await db.batch([
        db.prepare("INSERT OR IGNORE INTO copias (dia, col, id, data) SELECT ?, col, id, data FROM datos WHERE col = ?").bind(d, b.col),
        db.prepare("DELETE FROM copias WHERE dia < ?").bind(hoy(30)),
      ]);
    } catch (e) {}
    return J({ ok: true });
  }

  if (a === "web") {
    if (!b || !Array.isArray(b.items) || b.items.length > 500) return J({ error: "Datos no válidos" }, 400);
    const items = [], usadas = new Set();
    for (const it of b.items) {
      if (!it || !idOk(it.id)) continue;
      const o = { id: it.id, t: it.t, d: txt(it.d), c: txt(it.c) };
      const m = it.t === "i" && typeof it.src === "string" && it.src.match(SRC);
      if (m) { o.src = it.src; usadas.add(m[1]); }
      else if (it.t === "y" && ytOk(it.yt)) o.yt = it.yt;
      else continue;
      items.push(o);
    }
    await db.prepare("INSERT INTO ajustes (k, v) VALUES ('web', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(JSON.stringify({ items, upd: Date.now() })).run();
    // borra fotos que ya no se usan y tienen más de 2 días (por si hay subidas a medias)
    try {
      const { results } = await db.prepare("SELECT DISTINCT k FROM fotos").all();
      const borrar = [];
      for (const r of results || []) {
        const t = parseInt(r.k.split("-")[0], 36);
        if (!usadas.has(r.k) && t && Date.now() - t > 2 * 86400000) borrar.push(db.prepare("DELETE FROM fotos WHERE k = ?").bind(r.k));
      }
      if (borrar.length) await db.batch(borrar);
    } catch (e) {}
    return J({ ok: true, n: items.length });
  }
  return J({ error: "Acción no válida" }, 400);
}
