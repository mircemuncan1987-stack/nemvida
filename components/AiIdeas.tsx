"use client";

import { useEffect, useRef, useState } from "react";
import { VERDICT_EXPLANATION } from "@/lib/model";
import { INDEXES, SCREENER_CACHE_TTL_MS, fetchAndScore, screenerCacheKey, type IndexKey, type Row } from "@/lib/screenerScan";
import { DEFAULT_HOLDINGS, DEFAULT_HOLDINGS_VERSION, totalValueNok, type PortfolioHolding } from "@/lib/portfolio";
import type { IdeaCandidate, IdeaPick, IdeaVerdict, IdeasOutcome } from "@/lib/ideasAI";

// Predlozi (AI): 1) besplatno skeniranje liste velikih svetskih brendova koje
// još nemaš sveobuhvatnim modelom, 2) AI (na klik, troši kredit) spaja brojeve
// sa stanjem tržišta, vestima i sastavom portfolija u rangiran predlog.

const CONCURRENCY = 6;
const AI_KEY = "nemvida_ideas_ai_v1";
const MAX_CANDIDATES = 14;
const MAX_PER_SECTOR = 3;
const UNIVERSE_KEY = "nemvida_ideas_universe_v1";
// Približni kursevi prema USD, samo za grubu proveru "velika kompanija" (tržišna kap. u valuti kotiranja).
const USD_PER: Record<string, number> = { USD: 1, EUR: 1.05, GBP: 1.25, CHF: 1.1, NOK: 0.09, SEK: 0.095, DKK: 0.14, PLN: 0.25, JPY: 0.0065, GBp: 0.0125 };
const BIG_CAP_USD = 50e9;

type StoredAi = Extract<IdeasOutcome, { status: "ok" }>;

function loadJson<T>(key: string): T | null {
  try {
    const r = localStorage.getItem(key);
    return r ? (JSON.parse(r) as T) : null;
  } catch {
    return null;
  }
}
function saveJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {}
}

function loadHoldings(): PortfolioHolding[] {
  try {
    if (localStorage.getItem("nemvida_portfolio_version") !== DEFAULT_HOLDINGS_VERSION) return DEFAULT_HOLDINGS;
    const raw = localStorage.getItem("nemvida_portfolio_v1");
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) && parsed.length ? parsed : DEFAULT_HOLDINGS;
  } catch {
    return DEFAULT_HOLDINGS;
  }
}

const pct = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${(x * 100).toFixed(d)}%`);
const num = (x: number | null | undefined, d = 1) => (x == null ? "—" : x.toFixed(d));

type Strictness = "strogo" | "blaze";

// Kriterijumi za ulazak na listu kandidata (svi moraju biti ispunjeni).
const CRITERIA: Record<Strictness, { composite: number; moat: number; growth: number; maxRedFlags: number }> = {
  strogo: { composite: 4.0, moat: 7, growth: 0.08, maxRedFlags: 0 },
  blaze: { composite: 3.5, moat: 6, growth: 0.05, maxRedFlags: 1 },
};

const bestGrowth = (r: Row): number | null => {
  const v = [r.revenueGrowth, r.analystLongTermGrowth].filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return v.length ? Math.max(...v) : null;
};

const capUsd = (r: Row): number | null => (r.marketCap != null && USD_PER[r.currency] != null ? r.marketCap * USD_PER[r.currency] : null);

interface FunnelStep {
  label: string;
  count: number;
}

// Primenjuje uslove redom i beleži koliko kompanija ostane posle svakog,
// da se vidi gde ispadaju. Isti uslovi određuju i konačnu listu.
function applyFilter(all: Row[], k: Strictness, bigOnly: boolean): { steps: FunnelStep[]; passed: Row[] } {
  const c = CRITERIA[k];
  const steps: FunnelStep[] = [];
  let cur = all.filter((r) => !r.error);
  steps.push({ label: "Uspešno skenirano (bez tvojih pozicija)", count: cur.length });
  const step = (label: string, fn: (r: Row) => boolean) => {
    cur = cur.filter(fn);
    steps.push({ label, count: cur.length });
  };
  if (bigOnly) step("Velika kompanija (tržišna kapitalizacija preko ~50 mlrd USD)", (r) => (capUsd(r) ?? 0) >= BIG_CAP_USD);
  step(`Kompozitni skor ≥ ${c.composite.toFixed(1).replace(".", ",")}`, (r) => r.compositeScore != null && r.compositeScore >= c.composite);
  step(`Moat ≥ ${c.moat}/10`, (r) => r.moatScore != null && r.moatScore >= c.moat);
  step(`Rast ≥ ${Math.round(c.growth * 100)}% godišnje`, (r) => {
    const g = bestGrowth(r);
    return g != null && g >= c.growth;
  });
  step(c.maxRedFlags === 0 ? "Bez crvenih zastavica" : `Najviše ${c.maxRedFlags} crvena zastavica`, (r) => r.redFlagCount <= c.maxRedFlags);
  step("Sud modela nije „Preskoči — rast izostaje“ i fundamenti nisu slabi", (r) => !r.verdictLabel.startsWith("Preskoči") && r.verdictLabel !== "Izbegavanje" && r.fundamentalsRating !== "Slabi");
  return { steps, passed: cur };
}

// Do MAX_CANDIDATES najboljih po skoru, najviše MAX_PER_SECTOR iz istog sektora (raznovrsnost).
function topCandidates(passed: Row[]): Row[] {
  const sorted = [...passed].sort((a, b) => (b.compositeScore ?? 0) - (a.compositeScore ?? 0) || (b.moatScore ?? 0) - (a.moatScore ?? 0));
  const count = new Map<string, number>();
  const out: Row[] = [];
  for (const r of sorted) {
    const g = r.sector ?? "Nepoznat sektor";
    if ((count.get(g) ?? 0) >= MAX_PER_SECTOR) continue;
    count.set(g, (count.get(g) ?? 0) + 1);
    out.push(r);
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

// Zašto je kompanija prošla filter: najjači razlozi, sa brojevima.
function reasons(r: Row): string {
  const g = bestGrowth(r);
  const parts: string[] = [];
  if (r.moatScore != null) parts.push(`moat ${r.moatScore}/10`);
  if (r.revenueGrowth != null) parts.push(`prihodi ${pct(r.revenueGrowth)}`);
  if (r.analystLongTermGrowth != null) parts.push(`analitičari: rast ${pct(r.analystLongTermGrowth)}`);
  else if (g != null && r.revenueGrowth == null) parts.push(`rast ${pct(g)}`);
  if (r.fcfYield != null) parts.push(`FCF prinos ${pct(r.fcfYield)}`);
  if (r.targetUpside != null) parts.push(`cilj analitičara ${r.targetUpside >= 0 ? "+" : ""}${pct(r.targetUpside, 0)}`);
  if (r.fromHigh52w != null && r.fromHigh52w <= -0.1) parts.push(`${pct(Math.abs(r.fromHigh52w), 0)} ispod 52-ned. maksimuma`);
  return parts.join(" · ");
}

const VERDICT_STYLE: Record<IdeaVerdict, string> = {
  "Predlog za kupovinu": "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  "Na listi za praćenje": "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  Preskoči: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
};
const ORDER: IdeaVerdict[] = ["Predlog za kupovinu", "Na listi za praćenje", "Preskoči"];
const EFFECT: Record<string, string> = { pojačava: "▲ tržište i vesti pojačavaju argument", neutralno: "● tržište i vesti ne menjaju ocenu", slabi: "▼ tržište i vesti slabe argument" };

export default function AiIdeas() {
  const [selected, setSelected] = useState<IndexKey[]>(["sp500"]);
  const [rows, setRows] = useState<Row[]>([]);
  const [cacheAt, setCacheAt] = useState<Record<string, number>>({});
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [ai, setAi] = useState<StoredAi | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState("");
  const [strict, setStrict] = useState<Strictness>("strogo");
  const [bigOnly, setBigOnly] = useState(false);
  const [owned, setOwned] = useState<Set<string>>(new Set());
  const stopRef = useRef(false);

  // Sačuvani izbor, keševi skeniranja (isti kao u Skeneru) i AI rezultat iz pregledača —
  // učitava se posle prikaza, da se izbegne razlika servera i klijenta.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- jednokratno učitavanje iz localStorage pri montiranju */
    const sel = loadJson<IndexKey[]>(UNIVERSE_KEY);
    const valid = sel?.filter((k) => k in INDEXES);
    if (valid?.length) setSelected(valid);
    refreshCacheInfo();
    setAi(loadJson<StoredAi>(AI_KEY));
    setOwned(new Set(loadHoldings().map((h) => (h.ticker ?? "").toUpperCase()).filter(Boolean)));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  function refreshCacheInfo() {
    const info: Record<string, number> = {};
    for (const k of Object.keys(INDEXES) as IndexKey[]) {
      const c = loadJson<{ timestamp: number }>(screenerCacheKey(k));
      if (c && Date.now() - c.timestamp < SCREENER_CACHE_TTL_MS) info[k] = c.timestamp;
    }
    setCacheAt(info);
  }

  function toggleIndex(k: IndexKey) {
    setSelected((prev) => {
      const next = prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k];
      saveJson(UNIVERSE_KEY, next);
      return next;
    });
  }

  const selectedTickers = Array.from(new Set(selected.flatMap((k) => INDEXES[k].tickers)));
  const uncachedTickers = Array.from(new Set(selected.filter((k) => !cacheAt[k]).flatMap((k) => INDEXES[k].tickers)));

  async function scan() {
    if (selected.length === 0) return;
    setScanning(true);
    setError("");
    stopRef.current = false;
    setProgress(0);
    const byTicker = new Map<string, Row>();
    const now = Math.floor(Date.now() / 1000);
    // 1) što je već sačuvano (Skener ili prethodno skeniranje) — bez ponovnog povlačenja
    const toScan: IndexKey[] = [];
    for (const k of selected) {
      const c = loadJson<{ timestamp: number; rows: Row[] }>(screenerCacheKey(k));
      if (c && Date.now() - c.timestamp < SCREENER_CACHE_TTL_MS) c.rows.forEach((r) => byTicker.set(r.ticker, r));
      else toScan.push(k);
    }
    setRows([...byTicker.values()]);
    // 2) ostalo se skenira, indeks po indeks; sačuvano pod istim ključem kao u Skeneru
    const needed = Array.from(new Set(toScan.flatMap((k) => INDEXES[k].tickers))).filter((t) => !byTicker.has(t));
    let done = 0;
    for (const k of toScan) {
      const todo = INDEXES[k].tickers.filter((t) => !byTicker.has(t));
      for (let i = 0; i < todo.length; i += CONCURRENCY) {
        if (stopRef.current) break;
        const batch = todo.slice(i, i + CONCURRENCY);
        const settled = await Promise.allSettled(batch.map((t) => fetchAndScore(t, now)));
        settled.forEach((st, j) => {
          if (st.status === "fulfilled") byTicker.set(batch[j], st.value);
          else byTicker.set(batch[j], { ticker: batch[j], companyName: batch[j], currentPrice: 0, currency: "", verdictLabel: "—", fundamentalsRating: "Nedovoljno podataka", fundamentalsDetail: "", redFlagCount: 0, vsSpy: {}, outperformance5y: null, sector: null, marketCap: null, fcfYield: null, evToEbitda: null, compositeScore: null, revenueGrowth: null, error: "Podaci nisu dostupni" });
        });
        done += batch.length;
        setRows([...byTicker.values()]);
        setProgress(Math.min(100, Math.round((done / Math.max(1, needed.length)) * 100)));
      }
      if (stopRef.current) break;
      saveJson(screenerCacheKey(k), { rows: INDEXES[k].tickers.map((t) => byTicker.get(t)).filter((r): r is Row => !!r), timestamp: Date.now() });
    }
    setScanning(false);
    refreshCacheInfo();
  }

  // Samo kompanije izabranih indeksa, bez tvojih pozicija.
  const universeSet = new Set(selectedTickers);
  const scannedRows = rows.filter((r) => universeSet.has(r.ticker) && !owned.has(r.ticker.toUpperCase()));
  const scannedOk = scannedRows.filter((r) => !r.error).length;
  const funnel = applyFilter(scannedRows, strict, bigOnly);
  const candidates = topCandidates(funnel.passed);
  const allSorted = [...scannedRows].filter((r) => !r.error).sort((a, b) => (b.compositeScore ?? -1) - (a.compositeScore ?? -1));
  const failed = scannedRows.filter((r) => r.error).length;

  async function runAi() {
    setAiBusy(true);
    setError("");
    try {
      const cands: IdeaCandidate[] = candidates.map((r) => ({
        ticker: r.ticker,
        name: r.companyName,
        group: r.sector ?? "",
        sector: r.sector,
        currency: r.currency,
        marketCapB: r.marketCap != null ? r.marketCap / 1e9 : null,
        compositeScore: r.compositeScore,
        modelVerdict: r.verdictLabel,
        fundamentalsRating: r.fundamentalsRating,
        redFlagCount: r.redFlagCount,
        moatScore: r.moatScore ?? null,
        growthLabel: r.growthLabel ?? null,
        revenueGrowth: r.revenueGrowth,
        analystLongTermGrowth: r.analystLongTermGrowth ?? null,
        peRatio: r.peRatio ?? null,
        pegRatio: r.pegRatio ?? null,
        evToEbitda: r.evToEbitda,
        fcfYield: r.fcfYield,
        operatingMargin: r.operatingMargin ?? null,
        returnOnEquity: r.returnOnEquity ?? null,
        debtToEquity: r.debtToEquity ?? null,
        targetUpside: r.targetUpside ?? null,
        fromHigh52w: r.fromHigh52w ?? null,
        earningsBeats: r.earningsBeats ?? null,
        nextEarnings: r.nextEarningsDate ? new Date(r.nextEarningsDate * 1000).toISOString().slice(0, 10) : null,
      }));
      const hs = loadHoldings();
      const total = totalValueNok(hs) || 1;
      const holdings = [...hs].sort((a, b) => b.marketValueNok - a.marketValueNok).map((h) => ({ name: h.name, category: h.category, weightPct: (h.marketValueNok / total) * 100 }));
      const res = await fetch("/api/ideas", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ candidates: cands, holdings }) });
      const json = (await res.json()) as IdeasOutcome;
      if (json.status !== "ok") throw new Error(json.reason);
      setAi(json);
      saveJson(AI_KEY, json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Greška");
    } finally {
      setAiBusy(false);
    }
  }

  const sorted: IdeaPick[] = ai ? [...ai.data.picks].sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict)) : [];

  const ago = (ts: number) => {
    const h = Math.round((Date.now() - ts) / 3600000);
    return h < 1 ? "pre manje od sat" : `pre ${h} h`;
  };

  return (
    <div className="max-w-5xl mx-auto px-4 pb-16">
      <details className="mb-4 rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 text-sm">
        <summary className="cursor-pointer font-semibold">Odakle su podaci i koliko su sveži?</summary>
        <ul className="list-disc pl-5 mt-2 space-y-1 text-zinc-600 dark:text-zinc-300 text-xs">
          <li><b>Cene:</b> Yahoo Finance, osvežene do ~5 minuta na serveru; berze van SAD kasne do ~15 minuta.</li>
          <li><b>Fundamenti i multiplikatori:</b> Yahoo računa ih iz poslednjih objavljenih izveštaja, pa se menjaju tek kad kompanija objavi rezultate (često sa kašnjenjem od nekoliko dana do par nedelja). Nisu uživo.</li>
          <li><b>Procene analitičara (rast, ciljna cena):</b> Yahoo ih preuzima od analitičara i mogu kasniti nekoliko dana.</li>
          <li><b>Moat i ocene modela:</b> računaju se pravilima iz tih istih podataka, ne iz vesti. Vesti ulaze samo u AI deo.</li>
          <li><b>Skeniranje:</b> rezultat se pamti u pregledaču do 12 sati. Vreme poslednjeg skeniranja piše ispod. Podaci nisu garantovano tačni (Yahoo je neslužben izvor): proveri ključne brojeve pre kupovine.</li>
        </ul>
      </details>

      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 mb-4">
        <h2 className="font-bold">1. Skeniranje i filter (besplatno)</h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 max-w-2xl">
          Izaberi indekse iz Skenera. Svaka njihova kompanija koju još nemaš u portfoliju se ocenjuje istim sveobuhvatnim modelom kao na Pregledu i prolazi kroz filter ispod. Već sačuvana skeniranja iz Skenera se koriste bez ponovnog učitavanja (do 12 sati), pa se skenira samo ono što nedostaje.
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {(Object.keys(INDEXES) as IndexKey[]).map((k) => (
            <button key={k} disabled={scanning} onClick={() => toggleIndex(k)}
              className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${selected.includes(k) ? "bg-blue-600 text-white border-blue-600" : "border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-blue-400"}`}
              title={cacheAt[k] ? `Sačuvano skeniranje (${ago(cacheAt[k])})` : "Nije skenirano ili je skeniranje starije od 12 sati"}>
              {INDEXES[k].label} · {INDEXES[k].tickers.length}{cacheAt[k] ? " ✓" : ""}
            </button>
          ))}
        </div>
        <p className="text-xs text-zinc-500 mt-2">
          Izabrano: {selected.length} indeksa, {selectedTickers.length} kompanija. Za skeniranje je potrebno povući {uncachedTickers.length} kompanija{uncachedTickers.length > 0 ? ` (oko ${Math.max(1, Math.round((uncachedTickers.length * 1.1) / 60))} min)` : " — sve je već sačuvano (✓)"}.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {!scanning ? (
            <button onClick={scan} disabled={selected.length === 0} className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60">{rows.length ? "Skeniraj / primeni izbor" : "Pokreni skeniranje"}</button>
          ) : (
            <button onClick={() => { stopRef.current = true; setScanning(false); }} className="px-3 py-1.5 rounded-md text-xs font-medium bg-red-600 text-white">Zaustavi ({progress}%)</button>
          )}
          <label className="flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer">
            <input type="checkbox" checked={bigOnly} onChange={(e) => setBigOnly(e.target.checked)} />
            Samo velike kompanije (tržišna kap. preko ~50 mlrd USD, približno)
          </label>
        </div>
        {scanning && <div className="mt-3 h-2 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden"><div className="h-full bg-blue-600 transition-all" style={{ width: `${progress}%` }} /></div>}

        <details className="mt-4 rounded-lg bg-zinc-50 dark:bg-zinc-800/40 p-3 text-xs">
          <summary className="cursor-pointer font-semibold text-sm">Kako filter bira kompanije — šta znači svaki uslov</summary>
          <ul className="list-disc pl-5 mt-2 space-y-1.5 text-zinc-600 dark:text-zinc-300">
            <li><b>Kompozitni skor (1–5):</b> prosek šest ocena iz Pregleda kompanije: poslovanje, ekonomski rov (moat), rast, menadžment, rizik i valuacija (da li multiplikatori izgledaju jeftino ili skupo). Isti broj vidiš na Pregledu i u Skeneru.</li>
            <li><b>Moat (1–10):</b> aproksimacija ekonomskog rova iz bruto marže, operativne marže i prinosa na kapital (ROIC/ROE). Visok moat znači da kompanija zarađuje znatno iznad proseka i da to verovatno može dugo da održi.</li>
            <li><b>Rast:</b> bolji od dva podatka — rast prihoda u poslednjih 12 meseci ili procena analitičara za dugoročni rast zarade.</li>
            <li><b>Crvene zastavice:</b> ozbiljniji upozoravajući signali iz modela: negativan slobodni novčani tok, gubitna operativna marža, veoma visok dug, kratkoročne obaveze veće od imovine, dividenda veća od dobiti, visok short interes ili pad prihoda. Sitne napomene se ne računaju.</li>
            <li><b>Sud modela:</b> kompanije sa ocenom „Preskoči — rast izostaje“ (procenjen rast 0% ili manje) i one sa slabim fundamentima ispadaju.</li>
            <li><b>Zašto samo do 14:</b> iz onih koje prođu uzima se najviše 14 sa najvećim skorom, najviše 3 iz istog sektora, da lista ne bude jednolična. Sve što prođe filter vidiš u tabeli „sve skenirane“ ispod (kolona „Prolazi?“).</li>
          </ul>
        </details>

        {scannedOk > 0 && (
          <div className="mt-4">
            <div className="flex flex-wrap items-center gap-3 mb-2">
              <div className="text-xs font-semibold uppercase text-zinc-500">Filter</div>
              <div className="flex gap-1 rounded-md border border-zinc-300 dark:border-zinc-700 p-0.5 text-xs">
                {(["strogo", "blaze"] as Strictness[]).map((k) => (
                  <button key={k} onClick={() => setStrict(k)} className={`px-2 py-0.5 rounded ${strict === k ? "bg-blue-600 text-white" : "text-zinc-600 dark:text-zinc-300"}`}>{k === "strogo" ? "Strogi" : "Blaži"}</button>
                ))}
              </div>
              {failed > 0 && <span className="text-[11px] text-zinc-400">{failed} tikera bez podataka</span>}
            </div>

            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 mb-3">
              <div className="text-xs font-semibold text-zinc-500 mb-1.5">Koliko kompanija ostaje posle svakog uslova</div>
              <ol className="space-y-1">
                {funnel.steps.map((st, i) => {
                  const w = Math.max(2, Math.round((st.count / Math.max(1, funnel.steps[0].count)) * 100));
                  return (
                    <li key={i} className="flex items-center gap-2 text-xs">
                      <div className="w-8 text-right tabular-nums font-semibold">{st.count}</div>
                      <div className="h-2 w-40 sm:w-64 rounded bg-zinc-200 dark:bg-zinc-800 shrink-0"><div className="h-2 rounded bg-blue-500/80" style={{ width: `${w}%` }} /></div>
                      <div className="text-zinc-600 dark:text-zinc-300">{st.label}</div>
                    </li>
                  );
                })}
              </ol>
            </div>

            {candidates.length > 0 ? (
              <div className="overflow-x-auto">
                <div className="text-xs font-semibold uppercase text-zinc-500 mb-1">Kandidati koji idu u AI analizu ({candidates.length} od {funnel.passed.length} koji su prošli)</div>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="text-left text-zinc-500 uppercase">
                      <th className="py-1 pr-2">Kompanija</th><th className="pr-2">Skor</th><th className="pr-2">Sud modela</th><th className="pr-2">Zašto je na listi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {candidates.map((r) => (
                      <tr key={r.ticker} className="border-t border-zinc-100 dark:border-zinc-800 align-top">
                        <td className="py-1.5 pr-2 whitespace-nowrap"><a href={`/pregled?ticker=${r.ticker}`} className="hover:underline font-medium">{r.companyName}</a> <span className="text-zinc-400">{r.ticker}</span></td>
                        <td className="pr-2 tabular-nums font-semibold">{num(r.compositeScore)}</td>
                        <td className="pr-2" title={VERDICT_EXPLANATION[r.verdictLabel]}>{r.verdictLabel}</td>
                        <td className="pr-2 text-zinc-600 dark:text-zinc-300">{reasons(r)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-zinc-500">Nijedna kompanija ne prolazi sve uslove. Pogledaj gore na kom uslovu ispadaju, ili probaj „Blaži“ filter.</p>
            )}

            <details className="mt-3">
              <summary className="cursor-pointer text-xs text-blue-600 dark:text-blue-400">Prikaži sve skenirane kompanije ({scannedOk}) sa skorovima i oznakom da li prolaze</summary>
              <div className="overflow-x-auto mt-2 max-h-[480px] overflow-y-auto">
                <table className="w-full text-xs border-collapse">
                  <thead className="sticky top-0 bg-white dark:bg-zinc-950">
                    <tr className="text-left text-zinc-500 uppercase">
                      <th className="py-1 pr-2">Kompanija</th><th className="pr-2">Skor</th><th className="pr-2">Moat</th><th className="pr-2">Rast</th><th className="pr-2">Zastavice</th><th className="pr-2">Sud modela</th><th className="pr-2">Prolazi?</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allSorted.map((r) => {
                      const pass = new Set(funnel.passed.map((x) => x.ticker)).has(r.ticker);
                      return (
                        <tr key={r.ticker} className="border-t border-zinc-100 dark:border-zinc-800">
                          <td className="py-1 pr-2">{r.companyName} <span className="text-zinc-400">{r.ticker}</span></td>
                          <td className="pr-2 tabular-nums">{num(r.compositeScore)}</td>
                          <td className="pr-2 tabular-nums">{r.moatScore != null ? `${r.moatScore}/10` : "—"}</td>
                          <td className="pr-2 tabular-nums">{pct(bestGrowth(r))}</td>
                          <td className="pr-2 tabular-nums">{r.redFlagCount}</td>
                          <td className="pr-2">{r.verdictLabel}</td>
                          <td className="pr-2">{pass ? `${strict === "strogo" ? "strogi" : "blaži"} ✓` : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-bold">2. AI predlog — šta bi pojačalo tvoj portfolio</h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 max-w-2xl">
              Claude spaja brojeve kandidata iznad sa trenutnim stanjem tržišta, vestima o svakoj kompaniji i sastavom tvog portfolija (šta ti fali), i daje rangiran predlog sa izgledima zarade i scenarijima. Radi samo na klik i troši API kredit (procena oko 0,3–1 USD). Kompanije sa slabom ocenom modela ne mogu biti „Predlog za kupovinu“.
            </p>
          </div>
          <button onClick={runAi} disabled={aiBusy || candidates.length === 0} className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60">
            {aiBusy ? "Claude analizira… (do par minuta)" : candidates.length === 0 ? (scannedOk > 0 ? "Nijedna kompanija ne prolazi filter" : "Prvo pokreni skeniranje") : ai ? "Osveži predlog (AI)" : "Predloži kompanije (AI)"}
          </button>
        </div>
        {error && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}

        {ai && (
          <div className="mt-4 space-y-4">
            <div className="p-3 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 text-sm space-y-2">
              <div className="text-[11px] text-zinc-500">stanje od {new Date(ai.generatedAt).toLocaleString("sr-Latn-RS")} · pročitano oko {ai.newsCount} naslova vesti</div>
              <p><b>Tržište:</b> {ai.data.marketContext}</p>
              <p><b>Šta portfoliju fali:</b> {ai.data.portfolioGap}</p>
              <p className="font-medium">{ai.data.summary}</p>
              {ai.data.topPicks.length > 0 && <p><b>Najbolji predlozi:</b> {ai.data.topPicks.map((t) => ai.data.picks.find((p) => p.ticker === t)?.name ?? t).join(", ")}</p>}
            </div>
            {sorted.map((p) => (
              <div key={p.ticker} className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="text-sm font-bold"><a href={`/pregled?ticker=${p.ticker}`} className="hover:underline">{p.name}</a> <span className="text-xs font-normal text-zinc-400">{p.ticker}</span></div>
                  <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${VERDICT_STYLE[p.verdict]}`}>{p.verdict}</span>
                </div>
                <div className="text-[11px] text-zinc-500 mt-0.5">{EFFECT[p.marketEffect]} · pouzdanost: {p.confidence}</div>
                {p.ruleNote && <p className="mt-1.5 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 rounded px-2 py-1">Ograničeno pravilom: {p.ruleNote}. {p.llmVerdict !== p.verdict ? `(AI je predložio: ${p.llmVerdict}.)` : ""}</p>}
                <p className="text-sm mt-2">{p.thesis}</p>
                <dl className="mt-2 space-y-1 text-xs text-zinc-700 dark:text-zinc-300">
                  {p.brandAndMoat && <div><dt className="inline font-semibold">Brend i moat: </dt><dd className="inline">{p.brandAndMoat}</dd></div>}
                  {p.fundamentalsAndValuation && <div><dt className="inline font-semibold">Fundamenti i cena: </dt><dd className="inline">{p.fundamentalsAndValuation}</dd></div>}
                  {p.earningsOutlook && <div><dt className="inline font-semibold">Izgledi zarade: </dt><dd className="inline">{p.earningsOutlook}</dd></div>}
                  {p.portfolioFit && <div><dt className="inline font-semibold">Uklapanje u portfolio: </dt><dd className="inline">{p.portfolioFit}</dd></div>}
                </dl>
                {p.risks.length > 0 && <ul className="mt-1.5 list-disc pl-5 text-xs text-zinc-600 dark:text-zinc-400">{p.risks.map((r, i) => <li key={i}>{r}</li>)}</ul>}
                {p.scenarios.length > 0 && (
                  <div className="grid sm:grid-cols-2 gap-2 mt-2">
                    {p.scenarios.map((s, i) => (
                      <div key={i} className={`rounded border p-2 text-xs ${s.label === "Povoljan" ? "border-emerald-200 dark:border-emerald-900" : "border-red-200 dark:border-red-900"}`}>
                        <div className={`font-semibold ${s.label === "Povoljan" ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}>{s.label === "Povoljan" ? "▲" : "▼"} {s.label} scenario — verovatnoća: {s.probability}</div>
                        <p className="mt-0.5">{s.what}</p>
                      </div>
                    ))}
                  </div>
                )}
                {p.entryPlan && <p className="text-xs mt-2"><b>Kako ući:</b> {p.entryPlan}</p>}
                {p.changeTrigger && <p className="text-xs text-zinc-500 mt-1"><b>Ocena bi se promenila ako:</b> {p.changeTrigger}</p>}
              </div>
            ))}
            <p className="text-[11px] text-zinc-400 italic">Procene su verovatnoće koje je AI izveo iz brojeva modela, cena i naslova vesti (Google News), ne garancija ni lični finansijski savet. Brojeve iz Yahoo-a i naslove proveri u originalnim izvorima pre kupovine.</p>
          </div>
        )}
      </div>
    </div>
  );
}
