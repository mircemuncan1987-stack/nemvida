"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  computeModel,
  computeOverviewScores,
  computeOwnHistoricalAverages,
  computeReturnSince,
  computeTotalReturn,
  extractModelData,
  resolveFcfForYield,
  type ComputedModel,
  type HistoricalPricePoint,
} from "@/lib/buildModel";
import { fetchPriceHistory, fetchSpyHistory, fetchStockAnalysisFcf } from "@/lib/clientData";
import { computeFcfYield } from "@/lib/valuation";
import { describeFundamentalsRating, getSectorPeMedian, significantRedFlagCount } from "@/lib/model";
import {
  analyzeConcentration,
  buildPortfolioConclusion,
  DEFAULT_HOLDINGS,
  stressTestPortfolio,
  totalValueNok,
  computeTechnicalSnapshot,
  DEFAULT_HOLDINGS_VERSION,
  type PortfolioHolding,
} from "@/lib/portfolio";
import { buildBuyRecommendation, type BuyCandidateInput, type BuyCandidateResult } from "@/lib/buyAttractiveness";
import ContextualBuy from "@/components/ContextualBuy";
import PortfolioDeepDive from "@/components/PortfolioDeepDive";
import { analyzePortfolioBalance, type BalanceInputPosition } from "@/lib/portfolioBalance";

const STORAGE_KEY = "nemvida_portfolio_v1";
const VERSION_KEY = "nemvida_portfolio_version";
const VERDICT_RANK: Record<BuyCandidateResult["verdict"], number> = {
  "Atraktivno za dokup": 0,
  "Fer vrednovano": 1,
  Skupo: 2,
  "Nedovoljno podataka": 3,
};
const CONCURRENCY = 4;
const BENCHMARK_YEARS = [1, 3, 5];

const fmtNok = (x: number) => `${x.toLocaleString("nb-NO", { maximumFractionDigits: 0 })} NOK`;
const fmtPct = (x: number | null, digits = 1) =>
  x === null || Number.isNaN(x) ? "—" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(digits)}%`;

// Isti pragovi koji se koriste na /lista (compositeColor) za bojenje
// kompozitnog skora — da isti broj izgleda isto na obe stranice.
function qualityColor(score: number | null): string {
  if (score == null) return "text-zinc-400";
  if (score >= 4) return "text-emerald-600 dark:text-emerald-400";
  if (score >= 3) return "text-amber-600 dark:text-amber-400";
  return "text-red-600 dark:text-red-400";
}
function qualityLabel(score: number | null): string {
  if (score == null) return "Nedovoljno podataka";
  if (score >= 4) return "Visok kvalitet";
  if (score >= 3) return "Srednji kvalitet";
  return "Nizak kvalitet";
}
function ratingBarColor(rating: string): string {
  if (rating === "Jaki") return "bg-emerald-500";
  if (rating === "Slabi") return "bg-red-500";
  if (rating === "Osrednji") return "bg-amber-500";
  return "bg-zinc-400";
}

interface HoldingResult {
  computed: ComputedModel | null;
  priceHistory: HistoricalPricePoint[];
  resolvedFcf: number | null; // Yahoo (TTM ili poslednja godina), uz stockanalysis.com kao poslednju rezervu
  // Ocena KVALITETA KOMPANIJE (1-5), ne kompozitni skor sa /pregled — namerno
  // isključuje rast, rizik i valuaciju (to su dimenzije cene/momentuma/makro
  // rizika, ne kvaliteta samog biznisa). Prosek tri dimenzije koje najbliže
  // odgovaraju pitanju "da li je ovo dobra kompanija": poslovanje (fundamenti
  // koji prolaze kvalitativne provere), moat (konkurentska prednost) i
  // menadžment (vlasnička struktura, insajderske transakcije, disciplina).
  qualityScore: number | null;
  error?: string;
}

function loadHoldings(): PortfolioHolding[] {
  try {
    // Sačuvane pozicije iz starijeg izveštaja se odbacuju (vidi DEFAULT_HOLDINGS_VERSION).
    if (localStorage.getItem(VERSION_KEY) !== DEFAULT_HOLDINGS_VERSION) return DEFAULT_HOLDINGS;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_HOLDINGS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    return DEFAULT_HOLDINGS;
  } catch {
    return DEFAULT_HOLDINGS;
  }
}

export default function PortfolioAnalysis() {
  const [holdings, setHoldings] = useState<PortfolioHolding[]>(DEFAULT_HOLDINGS);
  const [loaded, setLoaded] = useState(false);
  const [results, setResults] = useState<Map<string, HoldingResult>>(new Map());
  const [spyHistory, setSpyHistory] = useState<HistoricalPricePoint[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [startDate, setStartDate] = useState("2024-01-01");
  const [reportedReturn, setReportedReturn] = useState("12.73");
  const [nowSeconds] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- jednokratno učitavanje iz localStorage pri montiranju
    setHoldings(loadHoldings());
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(holdings));
      localStorage.setItem(VERSION_KEY, DEFAULT_HOLDINGS_VERSION);
    } catch {
      /* nije kritično ako localStorage nije dostupan */
    }
  }, [holdings, loaded]);

  function updateHolding(id: string, patch: Partial<PortfolioHolding>) {
    setHoldings((prev) => prev.map((h) => (h.id === id ? { ...h, ...patch } : h)));
  }

  function removeHolding(id: string) {
    setHoldings((prev) => prev.filter((h) => h.id !== id));
  }

  function addHolding() {
    setHoldings((prev) => [
      ...prev,
      { id: `custom-${Date.now()}`, ticker: "", name: "Nova pozicija", category: "akcija", shares: 0, currency: "USD", marketValueNok: 0 },
    ]);
  }

  function resetToReport() {
    setHoldings(DEFAULT_HOLDINGS);
  }

  async function runAnalysis() {
    setRunning(true);
    setProgress(0);
    const tickers = Array.from(new Set(holdings.map((h) => h.ticker).filter((t): t is string => !!t)));
    const newResults = new Map<string, HoldingResult>();

    const spy = await fetchSpyHistory();
    setSpyHistory(spy);

    for (let i = 0; i < tickers.length; i += CONCURRENCY) {
      const batch = tickers.slice(i, i + CONCURRENCY);
      const settled = await Promise.allSettled(
        batch.map(async (ticker) => {
          const res = await fetch(`/api/stock?symbol=${encodeURIComponent(ticker)}&type=valuation&full=1`, { cache: "no-store" });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
          const modelData = extractModelData(data, ticker);
          const computed = computeModel(modelData);
          const priceHistory = await fetchPriceHistory(ticker);
          let resolvedFcf = resolveFcfForYield(modelData);
          if (resolvedFcf == null) resolvedFcf = await fetchStockAnalysisFcf(ticker);
          const ownAvg = computeOwnHistoricalAverages(computed, priceHistory);
          const dims = computeOverviewScores(computed, ownAvg, resolvedFcf).scores;
          const qualityDims = [dims.business.score, dims.moat.score, dims.management.score].filter((v): v is number => v != null);
          const qualityScore = qualityDims.length ? qualityDims.reduce((a, b) => a + b, 0) / qualityDims.length : null;
          return { ticker, computed, priceHistory, resolvedFcf, qualityScore };
        })
      );
      settled.forEach((s, idx) => {
        const ticker = batch[idx];
        if (s.status === "fulfilled") {
          newResults.set(ticker, {
            computed: s.value.computed,
            priceHistory: s.value.priceHistory,
            resolvedFcf: s.value.resolvedFcf,
            qualityScore: s.value.qualityScore,
          });
        } else {
          newResults.set(ticker, { computed: null, priceHistory: [], resolvedFcf: null, qualityScore: null, error: s.reason instanceof Error ? s.reason.message : "Greška" });
        }
      });
      setResults(new Map(newResults));
      setProgress(Math.min(100, Math.round(((i + batch.length) / Math.max(1, tickers.length)) * 100)));
    }

    setRunning(false);
  }

  const total = totalValueNok(holdings);

  const sectorByTicker = useMemo(() => {
    const m = new Map<string, string | null>();
    results.forEach((r, ticker) => m.set(ticker, r.computed?.data.sector ?? null));
    return m;
  }, [results]);

  const betaByTicker = useMemo(() => {
    const m = new Map<string, number | null>();
    results.forEach((r, ticker) => m.set(ticker, r.computed?.data.beta ?? null));
    return m;
  }, [results]);

  const concentration = useMemo(() => analyzeConcentration(holdings, sectorByTicker), [holdings, sectorByTicker]);
  const stressTest = useMemo(() => stressTestPortfolio(holdings, betaByTicker), [holdings, betaByTicker]);

  const hasResults = results.size > 0;

  // Preporuka za dokup — nova, samostalna valuacija (lib/buyAttractiveness.ts),
  // odvojena od sveobuhvatnog modela gore; rangira SAMO pozicije koje već
  // postoje u portfelju, uzimajući u obzir sektor (preko sektorske medijane
  // P/E), ključne multiplikatore i procenu rasta.
  const buyRecommendation = useMemo(() => {
    if (!hasResults || total <= 0) return null;
    const candidates: BuyCandidateInput[] = [];
    for (const h of holdings) {
      if (!h.ticker) continue;
      const r = results.get(h.ticker);
      const c = r?.computed;
      if (!c) continue;
      const closes = r.priceHistory.map((p) => p.close).filter((v): v is number => v != null);
      candidates.push({
        ticker: h.ticker,
        name: h.name,
        sector: c.data.sector,
        currentPrice: c.data.currentPrice,
        peRatio: c.data.peRatio,
        pegRatio: c.data.pegRatio,
        evToEbitda: c.data.evToEbitda,
        freeCashflowTtm: r.resolvedFcf,
        marketCap: c.data.marketCap,
        analystLongTermGrowth: c.data.analystLongTermGrowth,
        revenueGrowthTtm: c.data.revenueGrowthTtm,
        sectorPeMedian: getSectorPeMedian(c.data.sector),
        historicalHighPrice: closes.length ? Math.max(...closes) : null,
        weightInPortfolio: h.marketValueNok / total,
      });
    }
    if (candidates.length === 0) return null;
    return buildBuyRecommendation(candidates);
  }, [hasResults, holdings, results, total]);

  // Balans portfelja (rast naspram zaštite) — lib/portfolioBalance.ts.
  // Koristi istu rezoluciju bete kao stres-test (gotovina=0, fond=1, akcija
  // = stvarna beta), i buyVerdict iz preporuke za dokup iznad kao
  // tie-breaker za predloge (ne gura dokup nečega skupog samo zato što mu
  // beta odgovara cilju).
  const portfolioBalance = useMemo(() => {
    if (total <= 0) return null;
    const buyVerdictByTicker = new Map<string, BalanceInputPosition["buyVerdict"]>();
    buyRecommendation?.ranked.forEach((c) => buyVerdictByTicker.set(c.ticker, c.verdict));
    const positions: BalanceInputPosition[] = holdings.map((h) => ({
      id: h.id,
      name: h.name,
      ticker: h.ticker,
      weight: h.marketValueNok,
      category: h.category,
      beta: h.ticker ? betaByTicker.get(h.ticker) ?? null : null,
      buyVerdict: h.ticker ? buyVerdictByTicker.get(h.ticker) ?? "Nedovoljno podataka" : "Nedovoljno podataka",
    }));
    return analyzePortfolioBalance(positions);
  }, [holdings, betaByTicker, buyRecommendation, total]);

  // Kvalitet portfelja — ponderisan prosek ocene KVALITETA KOMPANIJA (vidi
  // napomenu kod HoldingResult.qualityScore — poslovanje/moat/menadžment, bez
  // rasta/rizika/valuacije), plus ponderisan presek fundamenata i crvenih
  // zastavica po pozicijama — ne novi, nezavisan sud, samo agregacija već
  // izračunatih, dokumentovanih brojeva na nivou cele pozicije.
  const portfolioQuality = useMemo(() => {
    if (!hasResults || total <= 0) return null;
    let weightedScore = 0;
    let scoreCoveredWeight = 0;
    let coveredWeight = 0;
    let flaggedWeight = 0;
    let weightedFlags = 0;
    const ratingMap = new Map<string, number>();
    const positions: { name: string; weight: number; rating: string; qualityScore: number | null }[] = [];
    for (const h of holdings) {
      if (!h.ticker) continue;
      const r = results.get(h.ticker);
      const c = r?.computed;
      if (!c) continue;
      const weight = h.marketValueNok / total;
      coveredWeight += weight;
      if (r.qualityScore != null) {
        weightedScore += weight * r.qualityScore;
        scoreCoveredWeight += weight;
      }
      ratingMap.set(c.fundamentalsRating.rating, (ratingMap.get(c.fundamentalsRating.rating) || 0) + weight);
      const sigFlags = significantRedFlagCount(c.redFlags);
      if (sigFlags > 0) flaggedWeight += weight;
      weightedFlags += weight * sigFlags;
      positions.push({ name: h.name, weight, rating: c.fundamentalsRating.rating, qualityScore: r.qualityScore });
    }
    if (coveredWeight === 0) return null;
    return {
      score: scoreCoveredWeight > 0 ? weightedScore / scoreCoveredWeight : null,
      coveredWeight,
      ratingWeights: Array.from(ratingMap.entries())
        .map(([rating, weight]) => ({ rating, weight: weight / coveredWeight }))
        .sort((a, b) => b.weight - a.weight),
      flaggedWeight: flaggedWeight / coveredWeight,
      weightedRedFlags: weightedFlags / coveredWeight,
      positions,
    };
  }, [hasResults, holdings, results, total]);

  const portfolioConclusion = useMemo(() => {
    if (!hasResults) return null;
    const bearScenario = stressTest.scenarios.find((s) => s.marketMovePercent === -20);
    return buildPortfolioConclusion({
      qualityScore: portfolioQuality?.score ?? null,
      qualityCoveredWeight: portfolioQuality?.coveredWeight ?? 0,
      flaggedWeight: portfolioQuality?.flaggedWeight ?? 0,
      weightedRedFlags: portfolioQuality?.weightedRedFlags ?? 0,
      concentrationFlags: concentration.flags,
      portfolioBeta: stressTest.portfolioBeta,
      bearMarketImpactPercent: bearScenario?.portfolioImpactPercent ?? null,
      positions: portfolioQuality?.positions ?? [],
    });
  }, [hasResults, portfolioQuality, concentration, stressTest]);

  const portfolioVsSpySinceStart = useMemo(() => {
    if (!hasResults || spyHistory.length === 0) return null;
    const startTs = Math.floor(new Date(startDate + "T00:00:00Z").getTime() / 1000);
    let weightedReturn = 0;
    let coveredWeight = 0;
    for (const h of holdings) {
      if (!h.ticker) continue;
      const r = results.get(h.ticker);
      if (!r?.priceHistory.length) continue;
      const ret = computeReturnSince(r.priceHistory, startTs, nowSeconds);
      if (ret == null) continue;
      const weight = h.marketValueNok / total;
      weightedReturn += weight * ret;
      coveredWeight += weight;
    }
    if (coveredWeight === 0) return null;
    const portfolioReturn = weightedReturn / coveredWeight;
    const spyReturn = computeReturnSince(spyHistory, startTs, nowSeconds);
    return { portfolioReturn, spyReturn, coveredWeight };
  }, [hasResults, spyHistory, holdings, results, total, startDate, nowSeconds]);

  const benchmarkByHorizon = useMemo(() => {
    if (!hasResults || spyHistory.length === 0) return [];
    return BENCHMARK_YEARS.map((years) => {
      let weightedReturn = 0;
      let coveredWeight = 0;
      for (const h of holdings) {
        if (!h.ticker) continue;
        const r = results.get(h.ticker);
        if (!r?.priceHistory.length) continue;
        const ret = computeTotalReturn(r.priceHistory, years, nowSeconds);
        if (ret == null) continue;
        const weight = h.marketValueNok / total;
        weightedReturn += weight * ret;
        coveredWeight += weight;
      }
      const spyReturn = computeTotalReturn(spyHistory, years, nowSeconds);
      return {
        years,
        portfolioReturn: coveredWeight > 0 ? weightedReturn / coveredWeight : null,
        spyReturn,
        coveredWeight,
      };
    });
  }, [hasResults, spyHistory, holdings, results, total, nowSeconds]);

  return (
    <div className="max-w-5xl mx-auto px-4 pb-16">
      <Section title="Pozicije u portfelju">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr>
                <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Naziv</th>
                <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Ticker</th>
                <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Vrsta</th>
                <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Valuta</th>
                <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Broj</th>
                <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Vrednost (NOK)</th>
                <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Udeo</th>
                <th className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800"></th>
              </tr>
            </thead>
            <tbody>
              {holdings.map((h) => (
                <tr key={h.id}>
                  <td className="py-1 px-2 border-b border-zinc-200 dark:border-zinc-800">
                    <input value={h.name} onChange={(e) => updateHolding(h.id, { name: e.target.value })} className="w-full min-w-[120px] bg-transparent border-b border-transparent focus:border-zinc-400 text-sm" />
                  </td>
                  <td className="py-1 px-2 border-b border-zinc-200 dark:border-zinc-800">
                    <input value={h.ticker ?? ""} onChange={(e) => updateHolding(h.id, { ticker: e.target.value.toUpperCase() || null })} placeholder="—" className="w-20 bg-transparent border-b border-transparent focus:border-zinc-400 text-sm" />
                  </td>
                  <td className="py-1 px-2 border-b border-zinc-200 dark:border-zinc-800">
                    <select value={h.category} onChange={(e) => updateHolding(h.id, { category: e.target.value as PortfolioHolding["category"] })} className="bg-transparent text-sm">
                      <option value="akcija">Akcija</option>
                      <option value="fond">Fond</option>
                      <option value="gotovina">Gotovina</option>
                    </select>
                  </td>
                  <td className="py-1 px-2 border-b border-zinc-200 dark:border-zinc-800">
                    <input value={h.currency} onChange={(e) => updateHolding(h.id, { currency: e.target.value.toUpperCase() })} className="w-14 bg-transparent border-b border-transparent focus:border-zinc-400 text-sm" />
                  </td>
                  <td className="py-1 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right">
                    <input type="number" value={h.shares} onChange={(e) => updateHolding(h.id, { shares: parseFloat(e.target.value) || 0 })} className="w-20 bg-transparent border-b border-transparent focus:border-zinc-400 text-sm text-right tabular-nums" />
                  </td>
                  <td className="py-1 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right">
                    <input type="number" value={h.marketValueNok} onChange={(e) => updateHolding(h.id, { marketValueNok: parseFloat(e.target.value) || 0 })} className="w-24 bg-transparent border-b border-transparent focus:border-zinc-400 text-sm text-right tabular-nums" />
                  </td>
                  <td className="py-1 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums text-zinc-500 dark:text-zinc-400">
                    {total > 0 ? `${((h.marketValueNok / total) * 100).toFixed(1)}%` : "—"}
                  </td>
                  <td className="py-1 px-2 border-b border-zinc-200 dark:border-zinc-800">
                    <button onClick={() => removeHolding(h.id)} className="text-xs text-red-600 dark:text-red-400">✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={5} className="py-2 px-2 font-semibold">Ukupno</td>
                <td className="py-2 px-2 text-right font-semibold tabular-nums">{fmtNok(total)}</td>
                <td colSpan={2}></td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={addHolding} className="text-sm px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700">+ Dodaj poziciju</button>
          <button onClick={resetToReport} className="text-sm px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700">Resetuj na izveštaj</button>
          <button onClick={runAnalysis} disabled={running} className="text-sm px-4 py-1.5 rounded-lg bg-blue-600 disabled:opacity-60 text-white font-semibold">
            {running ? `Analiziram... (${progress}%)` : hasResults ? "Osveži analizu" : "Pokreni analizu"}
          </button>
        </div>
      </Section>

      {hasResults && (
        <>
          <Section title="Kvalitet portfelja">
            {portfolioQuality ? (
              <>
                <div className="flex flex-wrap items-center gap-4 mb-4">
                  <div className="text-center px-4 py-2 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900">
                    <div className="text-[10px] uppercase tracking-wide opacity-70">Kvalitet kompanija</div>
                    <div className={`text-2xl font-bold ${qualityColor(portfolioQuality.score)}`}>
                      {portfolioQuality.score != null ? portfolioQuality.score.toFixed(1) : "—"}
                    </div>
                    <div className="text-xs font-bold">{qualityLabel(portfolioQuality.score)}</div>
                  </div>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 flex-1 min-w-[220px]">
                    Prosek ocena poslovanja, konkurentske prednosti (moat) i menadžmenta (1-5, isti pokazatelji kao na
                    stranici Pregled) — namerno BEZ rasta, rizika i valuacije, jer to su dimenzije cene i makro rizika,
                    ne kvaliteta same kompanije. Ponderisano udelom svake pozicije u portfelju — pokriva{" "}
                    {(portfolioQuality.coveredWeight * 100).toFixed(0)}% portfelja po vrednosti (fondovi bez tikera i
                    gotovina su isključeni).
                  </p>
                </div>
                <div className="grid sm:grid-cols-2 gap-6">
                  <div>
                    <h4 className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400 mb-2">
                      Ocena fundamenata (ponderisano udelom)
                    </h4>
                    <div className="space-y-1.5">
                      {portfolioQuality.ratingWeights.map((r) => (
                        <div key={r.rating} className="text-sm">
                          <div className="flex justify-between">
                            <span>{r.rating}</span>
                            <span className="tabular-nums">{(r.weight * 100).toFixed(1)}%</span>
                          </div>
                          <div className="h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden mt-0.5">
                            <div className={`h-full ${ratingBarColor(r.rating)}`} style={{ width: `${Math.min(100, r.weight * 100)}%` }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <h4 className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400 mb-2">Izloženost crvenim zastavicama</h4>
                    <p className="text-sm">
                      <span className={`font-semibold ${portfolioQuality.flaggedWeight > 0.3 ? "text-red-600 dark:text-red-400" : portfolioQuality.flaggedWeight > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                        {(portfolioQuality.flaggedWeight * 100).toFixed(0)}%
                      </span>{" "}
                      portfelja (po vrednosti, od pokrivenog dela) ima bar jednu ozbiljnu ili umerenu crvenu zastavicu iz modela.
                    </p>
                    <p className="text-sm mt-1 text-zinc-600 dark:text-zinc-400">
                      Ponderisan broj (ozbiljnih/umerenih) crvenih zastavica po poziciji: <b>{portfolioQuality.weightedRedFlags.toFixed(2)}</b>.
                    </p>
                    <p className="text-[11px] text-zinc-400 mt-2 italic">
                      Čisto informativne napomene (npr. širok raspon ciljnih cena analitičara) se ne broje ovde — vide se samo u detaljnom prikazu na Pregledu te kompanije, jer nisu pouzdan signal rizika. Detalji po poziciji (koja zastavica, za koji tiker) su u tabeli &quot;Sud po poziciji&quot; ispod.
                    </p>
                  </div>
                </div>
                <p className="text-[11px] text-zinc-400 mt-3 italic">
                  Ovo nije nov, nezavisan sud — samo ponderisan prosek/presek već izračunatih brojeva (ocena
                  kvaliteta kompanije, ocena fundamenata, crvene zastavice) po svakoj pojedinačnoj poziciji, otežan
                  njenim udelom u portfelju.
                </p>
              </>
            ) : (
              <p className="text-sm text-zinc-500 dark:text-zinc-400">Nema dovoljno pokrivenih pozicija (sa tikerom i uspešnom analizom) za procenu kvaliteta.</p>
            )}
          </Section>

          <Section title="Koncentracija i diverzifikacija">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
              <WeightList title="Po vrsti imovine" rows={concentration.categoryWeights} />
              <WeightList title="Po sektoru" rows={concentration.sectorWeights} />
              <WeightList title="Po valuti" rows={concentration.currencyWeights} />
            </div>
            {concentration.flags.length > 0 ? (
              <div className="mt-4 pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                <h4 className="text-xs font-semibold uppercase text-amber-600 dark:text-amber-400 mb-1">Upozorenja o koncentraciji</h4>
                {concentration.flags.map((f, i) => (
                  <div key={i} className="text-sm">
                    <span className={`font-medium ${f.severity >= 3 ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400"}`}>{f.label}</span>
                    <span className="text-zinc-500 dark:text-zinc-400"> — {f.detail}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">Nema upozorenja o koncentraciji iznad pragova modela.</p>
            )}
          </Section>

          <Section title="Sud po poziciji — šta tržište već uračunava u cenu">
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Pozicija</th>
                    <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Udeo</th>
                    <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">FCF prinos</th>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Sud</th>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Fundamenti</th>
                    <th className="text-center text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800" title="Broji samo ozbiljne/umerene zastavice, ne čisto informativne napomene">🚩</th>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Uračunato u cenu?</th>
                  </tr>
                </thead>
                <tbody>
                  {holdings.filter((h) => h.ticker).map((h) => {
                    const r = results.get(h.ticker!);
                    const c = r?.computed;
                    const fcfYield = c ? computeFcfYield(r?.resolvedFcf ?? null, c.data.marketCap) : null;
                    return (
                      <tr key={h.id}>
                        <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">
                          <a href={`/pregled?ticker=${h.ticker}`} className="hover:underline font-medium">{h.name}</a>
                        </td>
                        <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums">{total > 0 ? `${((h.marketValueNok / total) * 100).toFixed(1)}%` : "—"}</td>
                        {r?.error ? (
                          <td colSpan={5} className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400 italic">Greška: {r.error}</td>
                        ) : c ? (
                          <>
                            <td className={`py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums ${fcfYield != null && fcfYield < 0 ? "text-red-600 dark:text-red-400" : ""}`}>
                              {fcfYield != null ? `${(fcfYield * 100).toFixed(1)}%` : "—"}
                            </td>
                            <td title={c.finalVerdict.detail} className={`py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-xs font-medium ${c.finalVerdict.verdict === "Kupovina" ? "text-emerald-600 dark:text-emerald-400" : c.finalVerdict.verdict === "Preskoči — rast izostaje" ? "text-red-600 dark:text-red-400" : c.finalVerdict.verdict === "Čekaj — preskupo" ? "text-amber-600 dark:text-amber-400" : "text-zinc-600 dark:text-zinc-400"}`}>
                              {c.finalVerdict.verdict}
                            </td>
                            <td
                              className={`py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-xs font-medium ${c.fundamentalsRating.rating === "Jaki" ? "text-emerald-600 dark:text-emerald-400" : c.fundamentalsRating.rating === "Slabi" ? "text-red-600 dark:text-red-400" : "text-zinc-600 dark:text-zinc-400"}`}
                              title={describeFundamentalsRating(c.fundamentalsRating)}
                            >
                              {c.fundamentalsRating.rating}
                            </td>
                            <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-center" title="Broji samo ozbiljne/umerene zastavice, ne čisto informativne napomene">
                              {significantRedFlagCount(c.redFlags) > 0 ? (
                                <span className="text-red-600 dark:text-red-400 font-semibold">{significantRedFlagCount(c.redFlags)}</span>
                              ) : (
                                <span className="text-zinc-400">0</span>
                              )}
                            </td>
                            <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-600 dark:text-zinc-400">
                              {c.valuationFilter.pricedForPerfection ? "Da — cena uključuje visoka očekivanja" : "Ne — nema ekstremnih očekivanja u ceni"}
                            </td>
                          </>
                        ) : (
                          <td colSpan={5} className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-xs italic text-zinc-500 dark:text-zinc-400">…</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>

          {buyRecommendation && (
            <Section title="Preporuka za dokup ovog meseca">
              <div
                className={`inline-block mb-3 px-3 py-1 rounded-full text-xs font-bold ${
                  buyRecommendation.verdict === "Postoji atraktivna prilika"
                    ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400"
                    : buyRecommendation.verdict === "Nedovoljno podataka"
                      ? "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
                      : "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
                }`}
              >
                {buyRecommendation.verdict}
              </div>
              <p className="text-sm text-zinc-700 dark:text-zinc-300 mb-4">{buyRecommendation.note}</p>

              {buyRecommendation.topPick && (
                <div className="mb-4 p-3 rounded border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20">
                  <div className="text-sm font-bold text-emerald-800 dark:text-emerald-300">
                    Najatraktivnije za dokup: {buyRecommendation.topPick.name}
                    {buyRecommendation.topPick.sector ? ` (${buyRecommendation.topPick.sector})` : ""}
                  </div>
                  <div className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                    Trenutni udeo u portfelju: {(buyRecommendation.topPick.weightInPortfolio * 100).toFixed(1)}%
                  </div>
                </div>
              )}

              <div className="space-y-3">
                {buyRecommendation.ranked
                  .slice()
                  .sort((a, b) => {
                    // Prvo po verdiktu (atraktivno na vrhu), tek onda po skoru unutar
                    // iste grupe — sprečava da pozicija sa cikličnim upozorenjem
                    // (visok skor, ali spuštena na "Fer vrednovano") ispadne iznad
                    // stvarno atraktivnih pozicija samo zato što joj je skor viši.
                    const rankDiff = VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict];
                    if (rankDiff !== 0) return rankDiff;
                    return (b.combinedScore ?? -2) - (a.combinedScore ?? -2);
                  })
                  .map((cand) => {
                    const toneClass = (tone: string) =>
                      tone === "povoljno"
                        ? "text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/20"
                        : tone === "skupo"
                          ? "text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/20"
                          : tone === "neutralno"
                            ? "text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20"
                            : "text-zinc-400 bg-zinc-50 dark:bg-zinc-800/40";
                    const verdictTone = cand.verdict === "Atraktivno za dokup" ? "povoljno" : cand.verdict === "Skupo" ? "skupo" : cand.verdict === "Fer vrednovano" ? "neutralno" : "nepoznato";
                    const isTop = cand.ticker === buyRecommendation.topPick?.ticker;
                    return (
                      <div
                        key={cand.ticker}
                        className={`p-3 rounded border ${isTop ? "border-emerald-300 dark:border-emerald-700" : "border-zinc-200 dark:border-zinc-800"}`}
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1.5">
                          <div className="text-sm font-bold">
                            <a href={`/pregled?ticker=${cand.ticker}`} className="hover:underline">{cand.name}</a>
                            {cand.sector && <span className="ml-1.5 text-xs font-normal text-zinc-500 dark:text-zinc-400">({cand.sector})</span>}
                            {cand.isHoldingCompany && <span className="ml-1.5 text-[10px] font-normal uppercase text-blue-600 dark:text-blue-400">holding — valuacija preko NAV</span>}
                          </div>
                          <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${toneClass(verdictTone)}`}>{cand.verdict}</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {cand.valuationComponents.map((comp) => (
                            <span key={comp.label} className={`text-xs px-1.5 py-0.5 rounded ${toneClass(comp.tone)}`} title={comp.detail}>
                              {comp.label}: {comp.value}
                            </span>
                          ))}
                          <span className={`text-xs px-1.5 py-0.5 rounded ${toneClass(cand.growthComponent.tone)}`} title={cand.growthComponent.detail}>
                            {cand.growthComponent.label}: {cand.growthComponent.value}
                          </span>
                        </div>
                        <dl className="text-sm text-zinc-700 dark:text-zinc-300 space-y-1">
                          <div className="flex gap-1.5">
                            <dt className="font-semibold shrink-0">Cena:</dt>
                            <dd>{cand.narrative.pricing}</dd>
                          </div>
                          <div className="flex gap-1.5">
                            <dt className="font-semibold shrink-0">Rast:</dt>
                            <dd>{cand.narrative.growth}</dd>
                          </div>
                          <div className="flex gap-1.5">
                            <dt className="font-semibold shrink-0">Zaključak:</dt>
                            <dd>{cand.narrative.conclusion}</dd>
                          </div>
                        </dl>
                      </div>
                    );
                  })}
              </div>
              <p className="text-[11px] text-zinc-400 mt-3 italic">
                Nova, samostalna valuacija (odvojena od sveobuhvatnog modela gore) napravljena samo za poređenje POZICIJA KOJE VEĆ POSEDUJEŠ — standardno P/E naspram sektorske medijane, PEG, EV/EBITDA i FCF prinos, uz dve korekcije: (1) kod sektora čija je zarada vezana za cenu robe (energetika, sirovine), cena blizu višegodišnjeg maksimuma sprečava ocenu &ldquo;atraktivno&rdquo; bez obzira na nizak trailing P/E — da se ne bi niska zarada na vrhu ciklusa pogrešno protumačila kao jeftina akcija; (2) za holding kompanije (Aker, Investor) umesto P/E koristi se diskont/premija na poslednju ručno uneti NAV po akciji (izvor i datum su deo podatka u lib/buyAttractiveness.ts), jer standardni multiplikatori za njih nisu merodavni. Sve se kombinuje sa procenom rasta (analitičarska 5G procena ili rast prihoda) po fiksnim pragovima. Ne uzima u obzir trenutnu težinu pozicije u portfelju niti kvalitet kompanije — to je već pokriveno sekcijama iznad.
              </p>
            </Section>
          )}

          {buyRecommendation && portfolioBalance && (
            <Section title="Preporuka za dokup sa tržišnim kontekstom (AI)">
              <ContextualBuy
                candidates={buyRecommendation.ranked}
                positions={portfolioBalance.classifiedPositions}
                portfolioBeta={portfolioBalance.portfolioBeta}
                concentrated={portfolioBalance.concentratedPositions}
                holdings={holdings}
              />
            </Section>
          )}

          {portfolioBalance && (
            <Section title="Detaljna analiza svih pozicija — šta se dešava, zašto su cene ovakve i izgledi za 2027 (AI)">
              <PortfolioDeepDive
                holdings={holdings}
                results={results}
                positions={portfolioBalance.classifiedPositions}
                buyRanked={buyRecommendation?.ranked ?? []}
                portfolioBeta={portfolioBalance.portfolioBeta}
                total={total}
              />
            </Section>
          )}

          {portfolioBalance && (
            <Section title="Balans portfelja — rast, zaštita i koncentracija">
              <div className="flex flex-wrap gap-6 items-start mb-4">
                <div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">Beta portfelja</div>
                  <div className="text-2xl font-bold tabular-nums">{portfolioBalance.portfolioBeta != null ? portfolioBalance.portfolioBeta.toFixed(2) : "—"}</div>
                  <div className="text-xs text-zinc-400">
                    Cilj: {portfolioBalance.targetBetaRange[0].toFixed(1)}–{portfolioBalance.targetBetaRange[1].toFixed(1)}
                  </div>
                </div>
                <div
                  className={`inline-block px-3 py-1 rounded-full text-xs font-bold self-center ${
                    portfolioBalance.verdict === "Balansiran"
                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400"
                      : portfolioBalance.verdict === "Nedovoljno podataka"
                        ? "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
                        : portfolioBalance.verdict === "Nedovoljno diverzifikovan — prevelika izloženost jednoj kompaniji"
                          ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400"
                          : "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
                  }`}
                >
                  {portfolioBalance.verdict}
                </div>
              </div>
              {portfolioBalance.concentratedPositions.length > 0 && (
                <p className="text-sm text-red-600 dark:text-red-400 mb-4">
                  Preko 20% portfelja u jednoj poziciji:{" "}
                  {portfolioBalance.concentratedPositions.map((c) => `${c.name} (${(c.weight * 100).toFixed(1)}%)`).join(", ")}. Ovo se tretira kao
                  ozbiljniji rizik od blage neravnoteže bete — pad baš te kompanije nesrazmerno pogađa ceo portfolio.
                </p>
              )}
              <div className="max-w-sm mb-4">
                <WeightList title="Po tipu rizika (po beti)" rows={portfolioBalance.weightByTier.map((t) => ({ label: t.tier, weight: t.weight }))} />
              </div>
              {portfolioBalance.classifiedPositions.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
                  {(["rastuća", "neutralna", "zaštitna"] as const).map((tier) => {
                    const rows = portfolioBalance.classifiedPositions.filter((p) => p.tier === tier);
                    if (rows.length === 0) return null;
                    const tierColor =
                      tier === "rastuća"
                        ? "text-red-700 dark:text-red-400"
                        : tier === "zaštitna"
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-amber-700 dark:text-amber-400";
                    return (
                      <div key={tier}>
                        <h4 className={`text-xs font-semibold uppercase mb-1.5 ${tierColor}`}>
                          {tier === "rastuća" ? "Rastuće/cikličke (beta > 1,15)" : tier === "zaštitna" ? "Zaštitne (beta < 0,8)" : "Neutralne (beta 0,8–1,15)"}
                        </h4>
                        <ul className="space-y-1 text-sm text-zinc-700 dark:text-zinc-300">
                          {rows.map((p) => (
                            <li key={p.id} className="flex justify-between gap-2 tabular-nums">
                              <span className="truncate">{p.name}</span>
                              <span className="text-zinc-500 dark:text-zinc-400 shrink-0">
                                β {p.resolvedBeta.toFixed(2)} · {(p.weight * 100).toFixed(1)}%
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
              {portfolioBalance.suggestions.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase text-blue-700 dark:text-blue-400 mb-1.5">Šta dokupiti da se balans popravi</h4>
                  <ul className="space-y-1.5">
                    {portfolioBalance.suggestions.map((s) => (
                      <li key={s.id} className="text-sm text-zinc-700 dark:text-zinc-300 flex gap-2">
                        <span className="text-zinc-400 shrink-0">•</span>
                        <span>
                          <b>{s.name}</b> ({(s.weight * 100).toFixed(1)}% portfelja) — {s.reason}
                          {s.buyVerdict && s.buyVerdict !== "Nedovoljno podataka" && (
                            <span className="text-xs text-zinc-500 dark:text-zinc-400"> Trenutna cena: {s.buyVerdict}.</span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-[11px] text-zinc-400 mt-3 italic">
                Dva ravnopravna kriterijuma balansa: (1) rizik, meren preko bete (gotovina=0, fond=1, akcija=stvarna beta, isti princip kao
                stres-test iznad) — zaštitna pozicija beta ispod 0,8, rastuća/ciklična iznad 1,15, ciljni raspon bete portfelja 0,9–1,1; (2)
                koncentracija — preko 20% portfelja u jednoj poziciji je ozbiljan rizik bez obzira na betu (isti prag kao &ldquo;Koncentracija i
                diverzifikacija&rdquo; sekcija), i uvek se tretira kao prioritetniji problem od neravnoteže bete. Predlozi dokupa biraju SAMO
                među pozicijama koje već poseduješ, nikad nešto što je već preko 20%. Trenutni udeo pozicije je PRIMARNI kriterijum ranga (najmanje
                zastupljene prve) — da se ne bi predložila pozicija koja je, iako ispod 20%, već jedna od najvećih u portfelju. Cena (iz sekcije
                iznad) je tek tie-breaker između pozicija sa sličnim udelom — ne predlaže kupovinu novih, neposedovanih akcija.
              </p>
            </Section>
          )}

          <Section title="Tehnički pregled (mesečni trend)">
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Pozicija</th>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Trend</th>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Detalj</th>
                  </tr>
                </thead>
                <tbody>
                  {holdings.filter((h) => h.ticker).map((h) => {
                    const r = results.get(h.ticker!);
                    if (!r || r.error) return null;
                    const snapshot = computeTechnicalSnapshot(r.priceHistory);
                    return (
                      <tr key={h.id}>
                        <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 font-medium">{h.name}</td>
                        <td className={`py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-xs font-medium ${snapshot.trend === "rastući" ? "text-emerald-600 dark:text-emerald-400" : snapshot.trend === "opadajući" ? "text-red-600 dark:text-red-400" : "text-zinc-600 dark:text-zinc-400"}`}>
                          {snapshot.trend}
                        </td>
                        <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">{snapshot.detail}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              Trend je izveden iz mesečnih zaključnih cena (prosek poslednja ~3 meseca naspram ~12 meseci) — jednostavan, deterministički signal, ne zamena za dnevni tehnički grafikon.
            </p>
          </Section>

          <Section title="Stres-test portfelja">
            <p className="text-sm mb-3">
              Ponderisana beta portfelja: <b>{stressTest.portfolioBeta != null ? stressTest.portfolioBeta.toFixed(2) : "—"}</b> (fondovi ≈ 1, gotovina = 0, akcije po stvarnoj beta vrednosti).
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Scenario</th>
                    <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Procenjen uticaj</th>
                    <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">U NOK</th>
                  </tr>
                </thead>
                <tbody>
                  {stressTest.scenarios.map((s) => (
                    <tr key={s.label}>
                      <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">{s.label}</td>
                      <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums text-red-600 dark:text-red-400">{fmtPct(s.portfolioImpactPercent ? s.portfolioImpactPercent / 100 : null)}</td>
                      <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums text-red-600 dark:text-red-400">{s.portfolioImpactNok != null ? fmtNok(s.portfolioImpactNok) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              Procena je linearna (beta × pad tržišta) — pojednostavljenje koje ne uzima u obzir da korelacije rastu u panici (pozicije koje inače nisu povezane mogu pasti zajedno), niti specifične rizike po kompaniji iz sekcije rizika/crvenih zastavica iznad.
            </p>
          </Section>

          {portfolioConclusion && (
            <Section title="Zaključak o kvalitetu portfelja">
              <div
                className={`inline-block mb-3 px-3 py-1 rounded-full text-xs font-bold ${
                  portfolioConclusion.verdict === "Snažan portfolio"
                    ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400"
                    : portfolioConclusion.verdict === "Solidan portfolio, uz par tačaka pažnje"
                      ? "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
                      : portfolioConclusion.verdict === "Portfolio zahteva pažnju"
                        ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400"
                        : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
                }`}
              >
                {portfolioConclusion.verdict}
              </div>
              <ul className="space-y-1.5">
                {portfolioConclusion.points.map((p, i) => (
                  <li key={i} className="text-sm text-zinc-700 dark:text-zinc-300 flex gap-2">
                    <span className="text-zinc-400 shrink-0">•</span>
                    <span>{p}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-4 pt-3 border-t border-zinc-200 dark:border-zinc-800">
                <h4 className="text-xs font-semibold uppercase text-blue-700 dark:text-blue-400 mb-1.5">Konkretan predlog za poboljšanje</h4>
                <p className="text-sm text-zinc-700 dark:text-zinc-300">{portfolioConclusion.suggestion}</p>
              </div>
              <p className="text-[11px] text-zinc-400 mt-3 italic">
                Zaključak i predlog su agregacija već prikazanih brojeva iznad (kvalitet kompanija, koncentracija, stres-test) po fiksnim pravilima — nije nov, nezavisan sud ni preporuka za kupovinu/prodaju, već polazna tačka za sopstvenu odluku.
              </p>
            </Section>
          )}

          <Section title="Istorijski učinak naspram SPY">
            <div className="flex flex-wrap gap-4 items-end mb-4">
              <div>
                <label className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">Datum početka (npr. otvaranje portfelja)</label>
                <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-transparent text-sm" />
              </div>
              <div>
                <label className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">Prijavljeni ukupan prinos od tog datuma (iz izveštaja brokera, %)</label>
                <input type="text" value={reportedReturn} onChange={(e) => setReportedReturn(e.target.value)} className="w-24 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-transparent text-sm" />
              </div>
            </div>
            {portfolioVsSpySinceStart && (
              <p className="text-sm mb-3">
                Prijavljeni prinos portfelja (svi računi, iz izveštaja): <b>{reportedReturn}%</b>. Ponderisani prinos samo pozicija sa dostupnim tikerom ({(portfolioVsSpySinceStart.coveredWeight * 100).toFixed(0)}% portfelja) za isti period: <b>{fmtPct(portfolioVsSpySinceStart.portfolioReturn)}</b>, naspram SPY: <b>{fmtPct(portfolioVsSpySinceStart.spyReturn)}</b>.
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Period</th>
                    <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Portfolio (ponderisano)</th>
                    <th className="text-right text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">SPY</th>
                    <th className="text-left text-xs uppercase text-zinc-500 py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">Pokriveno</th>
                  </tr>
                </thead>
                <tbody>
                  {benchmarkByHorizon.map((row) => (
                    <tr key={row.years}>
                      <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800">{row.years} god.</td>
                      <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums">{fmtPct(row.portfolioReturn, 0)}</td>
                      <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums">{fmtPct(row.spyReturn, 0)}</td>
                      <td className="py-1.5 px-2 border-b border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">{(row.coveredWeight * 100).toFixed(0)}% portfelja</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              &quot;Ponderisano&quot; znači prosek prinosa pojedinačnih pozicija otežan njihovim udelom u portfelju — pokriva samo pozicije sa Yahoo tikerom (fondovi bez tikera i gotovina su isključeni, otud &quot;Pokriveno&quot; kolona).
            </p>
          </Section>

          <div className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed border border-zinc-200 dark:border-zinc-800 rounded-xl p-4">
            Automatska analiza vesti po pojedinačnoj poziciji (koja vest utiče na koju akciju i koliko) nije još
            integrisana na sajtu — za opšti pregled tržišta pogledaj <Link href="/trziste" className="underline">Tržište</Link>. Model
            pokriva samo američka i evropska tržišta; svi zaključci su automatski izvedeni iz javno dostupnih podataka
            prema fiksnim pravilima.
          </div>
        </>
      )}
    </div>
  );
}

function WeightList({ title, rows }: { title: string; rows: { label: string; weight: number }[] }) {
  return (
    <div>
      <h4 className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400 mb-2">{title}</h4>
      <div className="space-y-1.5">
        {rows.map((r) => (
          <div key={r.label} className="text-sm">
            <div className="flex justify-between">
              <span>{r.label}</span>
              <span className="tabular-nums">{(r.weight * 100).toFixed(1)}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden mt-0.5">
              <div className="h-full bg-blue-600" style={{ width: `${Math.min(100, r.weight * 100)}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border border-zinc-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/50 rounded-xl p-5 mb-4">
      <h3 className="text-sm font-semibold pb-2 mb-3 border-b border-zinc-200 dark:border-zinc-800">{title}</h3>
      {children}
    </div>
  );
}
