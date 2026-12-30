// Brojanje preuzimanja liste. Čuva samo zbir po jeziku i po nedelji.
// Ne čuva i ne beleži IP adresu, uređaj, stranicu sa koje je neko došao ni tačno vreme.

const JEZICI = new Set(["sr", "no"]);
const POKUSAJA = 20;

// ISO nedelja (UTC), npr. "2027-W01"
export function nedelja(d = new Date()) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const prvi = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const n = Math.ceil(((t - prvi) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(n).padStart(2, "0")}`;
}

const odgovor = (status, headers = {}) =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", ...headers } });

// Poveća zbir za jezik i tekuću nedelju. Prima samo POST sa telom "sr" ili "no".
export async function obradi(req, context, store, sada = new Date()) {
  if (req.method !== "POST") return odgovor(405, { Allow: "POST" });

  // Broji samo na pravom sajtu, da probne verzije ne menjaju zbir.
  if (context?.deploy?.context !== "production") return odgovor(204);

  if (Number(req.headers.get("content-length") || 0) > 16) return odgovor(400);
  const jezik = (await req.text()).trim();
  if (!JEZICI.has(jezik)) return odgovor(400);

  const kljuc = `${jezik}/${nedelja(sada)}`;
  for (let i = 0; i < POKUSAJA; i++) {
    const trenutno = await store.getWithMetadata(kljuc);
    if (trenutno === null) {
      // prvi klik te nedelje: upiši samo ako ključ još ne postoji
      const r = await store.set(kljuc, "1", { onlyIfNew: true });
      if (r.modified) return odgovor(204);
    } else {
      const novo = (parseInt(trenutno.data, 10) || 0) + 1;
      // upiši samo ako se vrednost u međuvremenu nije promenila (dva klika istovremeno)
      const r = await store.set(kljuc, String(novo), { onlyIfMatch: trenutno.etag });
      if (r.modified) return odgovor(204);
    }
    // neko je upisao pre nas: kratka nasumična pauza pa ponovo
    await new Promise((res) => setTimeout(res, Math.random() * 40));
  }
  return odgovor(503, { "Retry-After": "1" });
}

// Vraća zbir po jeziku i po nedelji (za stranicu /brojac).
export async function izvestaj(req, store, context) {
  if (req.method !== "GET") return odgovor(405, { Allow: "GET" });
  const { blobs } = await store.list();
  const redovi = {};
  const zbir = { sr: 0, no: 0 };
  for (const { key } of blobs) {
    const [jezik, ned] = key.split("/");
    if (!JEZICI.has(jezik) || !ned) continue;
    const n = parseInt(await store.get(key), 10) || 0;
    (redovi[ned] ??= { sr: 0, no: 0 })[jezik] = n;
    zbir[jezik] += n;
  }
  const lista = Object.keys(redovi).sort().reverse().map((ned) => ({ nedelja: ned, ...redovi[ned] }));
  return new Response(JSON.stringify({ zbir, nedelje: lista, kontekst: context?.deploy?.context ?? null }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}
