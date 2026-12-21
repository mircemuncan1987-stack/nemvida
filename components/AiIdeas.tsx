"use client";

import { useEffect, useRef, useState } from "react";
import { GLOBAL_BRANDS } from "@/lib/globalBrands";
import { VERDICT_EXPLANATION } from "@/lib/model";
import { fetchAndScore, type Row } from "@/lib/screenerScan";
import { DEFAULT_HOLDINGS, DEFAULT_HOLDINGS_VERSION, totalValueNok, type PortfolioHolding } from "@/lib/portfolio";
import type { IdeaCandidate, IdeaPick, IdeaVerdict, IdeasOutcome } from "@/lib/ideasAI";

// Predlozi (AI): 1) besplatno skeniranje liste velikih svetskih brendova koje
// još nemaš sveobuhvatnim modelom, 2) AI (na klik, troši kredit) spaja brojeve
// sa stanjem tržišta, vestima i sastavom portfolija u rangiran predlog.

const CONCURRENCY = 6;
const SCAN_KEY = "nemvida_ideas_scan_v2";
const AI_KEY = "nemvida_ideas_ai_v1";
const TTL_MS = 12 * 60 * 60 * 1000;
const MAX_CANDIDATES = 14;
const MAX_PER_GROUP = 3;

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
const CRITERIA: Record<Strictness, { composite: number; moat: number; growth: number; maxRedFlags: number; label: string }> = {
  strogo: { composite: 4.0, moat: 7, growth: 0.08, maxRedFlags: 0, label: "kompozitni skor ≥ 4,0 · moat ≥ 7/10 · rast ≥ 8% godišnje (prihodi ili procena analitičara) · bez crvenih zastavica" },
  blaze: { composite: 3.5, moat: 6, growth: 0.05, maxRedFlags: 1, label: "kompozitni skor ≥ 3,5 · moat ≥ 6/10 · rast ≥ 5% godišnje · najviše 1 crvena zastavica" },
};

const bestGrowth = (r: Row): number | null => {
  const v = [r.revenueGrowth, r.analystLongTermGrowth].filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return v.length ? Math.max(...v) : null;
};

function passes(r: Row, k: Strictness): boolean {
  const c = CRITERIA[k];
  const g = bestGrowth(r);
  return (
    !r.error &&
    r.compositeScore != null && r.compositeScore >= c.composite &&
    r.moatScore != null && r.moatScore >= c.moat &&
    g != null && g >= c.growth &&
    r.redFlagCount <= c.maxRedFlags &&
    !r.verdictLabel.startsWith("Preskoči") && r.verdictLabel !== "Izbegavanje" &&
    r.fundamentalsRating !== "Slabi"
  );
}

function pickCandidates(rows: Row[], k: Strictness): Row[] {
  const valid = rows.filter((r) => passes(r, k));
  valid.sort((a, b) => (b.compositeScore ?? 0) - (a.compositeScore ?? 0) || (b.moatScore ?? 0) - (a.moatScore ?? 0));
  const groupOf = new Map(GLOBAL_BRANDS.map((b) => [b.ticker, b.group]));
  const count = new Map<string, number>();
  const out: Row[] = [];
  for (const r of valid) {
    const g = groupOf.get(r.ticker) ?? "Ostalo";
    if ((count.get(g) ?? 0) >= MAX_PER_GROUP) continue;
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
  const [rows, setRows] = useState<Row[]>([]);
  const [scannedAt, setScannedAt] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [ai, setAi] = useState<StoredAi | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [error, setError] = useState("");
  const [strict, setStrict] = useState<Strictness>("strogo");
  const stopRef = useRef(false);

  // Sačuvano skeniranje i AI rezultat iz pregledača (učitava se posle prikaza, da se izbegne razlika servera i klijenta).
  useEffect(() => {
    const c = loadJson<{ timestamp: number; rows: Row[] }>(SCAN_KEY);
    /* eslint-disable react-hooks/set-state-in-effect -- jednokratno učitavanje iz localStorage pri montiranju */
    if (c && Date.now() - c.timestamp < TTL_MS) {
      setRows(c.rows);
      setScannedAt(c.timestamp);
    }
    setAi(loadJson<StoredAi>(AI_KEY));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  async function scan() {
    setScanning(true);
    setError("");
    stopRef.current = false;
    setRows([]);
    setProgress(0);
    const holdings = loadHoldings();
    const owned = new Set(holdings.map((h) => (h.ticker ?? "").toUpperCase()).filter(Boolean));
    const brands = GLOBAL_BRANDS.filter((b) => !owned.has(b.ticker.toUpperCase()));
    const now = Math.floor(Date.now() / 1000);
    const results: Row[] = [];
    for (let i = 0; i < brands.length; i += CONCURRENCY) {
      if (stopRef.current) break;
      const batch = brands.slice(i, i + CONCURRENCY);
      const settled = await Promise.allSettled(batch.map((b) => fetchAndScore(b.ticker, now)));
      settled.forEach((s, k) => {
        if (s.status === "fulfilled") results.push(s.value);
        else results.push({ ticker: batch[k].ticker, companyName: batch[k].name, currentPrice: 0, currency: "", verdictLabel: "—", fundamentalsRating: "Nedovoljno podataka", fundamentalsDetail: "", redFlagCount: 0, vsSpy: {}, outperformance5y: null, sector: null, marketCap: null, fcfYield: null, evToEbitda: null, compositeScore: null, revenueGrowth: null, error: "Podaci nisu dostupni" });
      });
      setRows([...results]);
      setProgress(Math.min(100, Math.round(((i + batch.length) / brands.length) * 100)));
    }
    setScanning(false);
    if (!stopRef.current) {
      const ts = Date.now();
      setScannedAt(ts);
      saveJson(SCAN_KEY, { timestamp: ts, rows: results });
    }
  }

  const candidates = pickCandidates(rows, strict);
  const scannedOk = rows.filter((r) => !r.error).length;
  const allSorted = [...rows].filter((r) => !r.error).sort((a, b) => (b.compositeScore ?? -1) - (a.compositeScore ?? -1));

  async function runAi() {
    setAiBusy(true);
    setError("");
    try {
      const brandOf = new Map(GLOBAL_BRANDS.map((b) => [b.ticker, b]));
      const cands: IdeaCandidate[] = candidates.map((r) => ({
        ticker: r.ticker,
        name: brandOf.get(r.ticker)?.name ?? r.companyName,
        group: brandOf.get(r.ticker)?.group ?? "",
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
  const failed = rows.filter((r) => r.error).length;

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
        <h2 className="font-bold">1. Skeniranje velikih svetskih brendova (besplatno)</h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 max-w-2xl">
          Prolazi kroz oko {GLOBAL_BRANDS.length} velikih svetskih brendova koje još nemaš u portfoliju (tvoje pozicije se same izostavljaju) i ocenjuje ih sveobuhvatnim modelom sajta: fundamenti, multiplikatori, moat, rast. Traje oko minut-dva.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {!scanning ? (
            <button onClick={scan} className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700">{rows.length ? "Skeniraj ponovo" : "Pokreni skeniranje"}</button>
          ) : (
            <button onClick={() => { stopRef.current = true; setScanning(false); }} className="px-3 py-1.5 rounded-md text-xs font-medium bg-red-600 text-white">Zaustavi ({progress}%)</button>
          )}
          {scannedAt && <span className="text-xs text-zinc-500">Podaci skenirani: {new Date(scannedAt).toLocaleString("sr-Latn-RS")}{failed ? ` · ${failed} tikera bez podataka` : ""}</span>}
        </div>
        {scanning && <div className="mt-3 h-2 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden"><div className="h-full bg-blue-600 transition-all" style={{ width: `${progress}%` }} /></div>}

        {scannedOk > 0 && (
          <div className="mt-4">
            <div className="flex flex-wrap items-center gap-3 mb-1">
              <div className="text-xs font-semibold uppercase text-zinc-500">Kandidati koji prolaze filter (idu u AI analizu)</div>
              <div className="flex gap-1 rounded-md border border-zinc-300 dark:border-zinc-700 p-0.5 text-xs">
                {(["strogo", "blaze"] as Strictness[]).map((k) => (
                  <button key={k} onClick={() => setStrict(k)} className={`px-2 py-0.5 rounded ${strict === k ? "bg-blue-600 text-white" : "text-zinc-600 dark:text-zinc-300"}`}>{k === "strogo" ? "Strogi filter" : "Blaži filter"}</button>
                ))}
              </div>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">
              Od {scannedOk} skeniranih brendova filter prolazi <b>{candidates.length}</b>. Uslovi: {CRITERIA[strict].label}.
              {candidates.length < 5 && strict === "strogo" ? " Malo ih je jer je filter strog — pokušaj „Blaži filter“ ako želiš širi izbor." : ""}
            </p>
            {candidates.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="text-left text-zinc-500 uppercase">
                      <th className="py-1 pr-2">Kompanija</th><th className="pr-2">Skor</th><th className="pr-2">Sud modela</th><th className="pr-2">Zašto je na listi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {candidates.map((r) => (
                      <tr key={r.ticker} className="border-t border-zinc-100 dark:border-zinc-800 align-top">
                        <td className="py-1.5 pr-2 whitespace-nowrap"><a href={`/pregled?ticker=${r.ticker}`} className="hover:underline font-medium">{GLOBAL_BRANDS.find((b) => b.ticker === r.ticker)?.name ?? r.companyName}</a> <span className="text-zinc-400">{r.ticker}</span></td>
                        <td className="pr-2 tabular-nums font-semibold">{num(r.compositeScore)}</td>
                        <td className="pr-2" title={VERDICT_EXPLANATION[r.verdictLabel]}>{r.verdictLabel}</td>
                        <td className="pr-2 text-zinc-600 dark:text-zinc-300">{reasons(r)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <details className="mt-3">
              <summary className="cursor-pointer text-xs text-blue-600 dark:text-blue-400">Prikaži sve skenirane brendove ({scannedOk}) sa skorovima</summary>
              <div className="overflow-x-auto mt-2">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="text-left text-zinc-500 uppercase">
                      <th className="py-1 pr-2">Kompanija</th><th className="pr-2">Skor</th><th className="pr-2">Moat</th><th className="pr-2">Rast</th><th className="pr-2">Zastavice</th><th className="pr-2">Sud modela</th><th className="pr-2">Prolazi?</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allSorted.map((r) => (
                      <tr key={r.ticker} className="border-t border-zinc-100 dark:border-zinc-800">
                        <td className="py-1 pr-2">{GLOBAL_BRANDS.find((b) => b.ticker === r.ticker)?.name ?? r.companyName} <span className="text-zinc-400">{r.ticker}</span></td>
                        <td className="pr-2 tabular-nums">{num(r.compositeScore)}</td>
                        <td className="pr-2 tabular-nums">{r.moatScore != null ? `${r.moatScore}/10` : "—"}</td>
                        <td className="pr-2 tabular-nums">{pct(bestGrowth(r))}</td>
                        <td className="pr-2 tabular-nums">{r.redFlagCount}</td>
                        <td className="pr-2">{r.verdictLabel}</td>
                        <td className="pr-2">{passes(r, "strogo") ? "strogo ✓" : passes(r, "blaze") ? "blaže ✓" : "—"}</td>
                      </tr>
                    ))}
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
