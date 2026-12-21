"use client";

import { useRef, useState } from "react";
import { VERDICT_EXPLANATION } from "@/lib/model";
import { BENCHMARK_HORIZONS, INDEXES, SCREENER_CACHE_TTL_MS, fetchAndScore, screenerCacheKey, type IndexKey, type Row } from "@/lib/screenerScan";

const CONCURRENCY = 6;

const fmtPct = (x: number | null, digits = 1) => (x == null ? "—" : `${(x * 100).toFixed(digits)}%`);

function compositeColor(x: number | null): string {
  if (x == null) return "text-zinc-400";
  const r = Math.round(x * 10) / 10;
  if (r >= 4) return "text-emerald-600 dark:text-emerald-400";
  if (r >= 3) return "text-amber-600 dark:text-amber-400";
  return "text-red-600 dark:text-red-400";
}

function fmtMarketCap(x: number | null, currency: string): string {
  if (x == null) return "—";
  const abs = Math.abs(x);
  if (abs >= 1e12) return `${(x / 1e12).toFixed(2)}T ${currency}`;
  if (abs >= 1e9) return `${(x / 1e9).toFixed(1)}B ${currency}`;
  if (abs >= 1e6) return `${(x / 1e6).toFixed(0)}M ${currency}`;
  return `${x.toLocaleString("en-US")} ${currency}`;
}

interface SectorGroup {
  sector: string;
  totalMarketCap: number;
  rows: Row[];
}

// Grupiše po sektoru, sortira sektore po ukupnoj tržišnoj kapitalizaciji
// (najveći prvo), a kompanije unutar svakog sektora po sopstvenoj tržišnoj
// kapitalizaciji (najveće prvo).
function groupBySector(rowsIn: Row[]): SectorGroup[] {
  const map = new Map<string, Row[]>();
  for (const r of rowsIn) {
    const key = r.sector || "Nepoznat sektor";
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(r);
  }
  const groups: SectorGroup[] = Array.from(map.entries()).map(([sector, groupRows]) => ({
    sector,
    totalMarketCap: groupRows.reduce((sum, r) => sum + (r.marketCap ?? 0), 0),
    rows: [...groupRows].sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0)),
  }));
  return groups.sort((a, b) => b.totalMarketCap - a.totalMarketCap);
}

const VERDICT_ORDER: Record<string, number> = {
  "Kupovina": 0,
  "Čekaj — preskupo": 1,
  "Držanje": 2,
  "Preskoči — rast izostaje": 3,
  "Nedovoljno podataka": 4,
  "—": 5,
};

const fmtMoney = (x: number, currency: string) => `${x.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currency}`;

export default function Sp500Screener() {
  const [indexKey, setIndexKey] = useState<IndexKey>("sp500");
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<"verdict" | "composite" | "outperformance" | "growth" | "ticker" | "sector">("verdict");
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const stopRef = useRef(false);

  const cacheKeyFor = (idx: IndexKey) => screenerCacheKey(idx);

  function loadFromCache(idx: IndexKey): boolean {
    try {
      const raw = localStorage.getItem(cacheKeyFor(idx));
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      // eslint-disable-next-line react-hooks/purity -- poziva se iz event handlera, ne iz render-a
      if (!parsed.timestamp || Date.now() - parsed.timestamp > SCREENER_CACHE_TTL_MS) return false;
      setRows(parsed.rows);
      setLastUpdated(parsed.timestamp);
      return true;
    } catch {
      return false;
    }
  }

  function saveToCache(idx: IndexKey, finalRows: Row[]) {
    try {
      // eslint-disable-next-line react-hooks/purity -- poziva se iz event handlera, ne iz render-a
      const timestamp = Date.now();
      localStorage.setItem(cacheKeyFor(idx), JSON.stringify({ rows: finalRows, timestamp }));
      setLastUpdated(timestamp);
    } catch {
      /* nije kritično ako localStorage nije dostupan */
    }
  }

  function switchIndex(idx: IndexKey) {
    setIndexKey(idx);
    setRows([]);
    setLastUpdated(null);
    setProgress(0);
    loadFromCache(idx);
  }

  async function runScreener(force: boolean) {
    if (!force && loadFromCache(indexKey)) return;

    setRunning(true);
    stopRef.current = false;
    setRows([]);
    setProgress(0);
    const results: Row[] = [];
    const tickers = INDEXES[indexKey].tickers;
    // eslint-disable-next-line react-hooks/purity -- poziva se iz event handlera, ne iz render-a
    const nowSeconds = Math.floor(Date.now() / 1000);

    for (let i = 0; i < tickers.length; i += CONCURRENCY) {
      if (stopRef.current) break;
      const batch = tickers.slice(i, i + CONCURRENCY);
      const settled = await Promise.allSettled(batch.map((t) => fetchAndScore(t, nowSeconds)));
      settled.forEach((s, idx) => {
        if (s.status === "fulfilled") {
          results.push(s.value);
        } else {
          results.push({
            ticker: batch[idx],
            companyName: batch[idx],
            currentPrice: 0,
            currency: "",
            verdictLabel: "—",
            fundamentalsRating: "Nedovoljno podataka",
            fundamentalsDetail: "Podaci nisu dostupni za ovaj tiker.",
            redFlagCount: 0,
            vsSpy: {},
            outperformance5y: null,
            sector: null,
            marketCap: null,
            fcfYield: null,
            evToEbitda: null,
            compositeScore: null,
            revenueGrowth: null,
            error: s.reason instanceof Error ? s.reason.message : "Greška",
          });
        }
      });
      setRows([...results]);
      setProgress(Math.min(100, Math.round(((i + batch.length) / tickers.length) * 100)));
    }

    setRunning(false);
    if (!stopRef.current) saveToCache(indexKey, results);
  }

  function stopScreener() {
    stopRef.current = true;
    setRunning(false);
  }

  const filteredRows = rows
    .filter((r) => !r.error)
    .filter((r) => !search || r.ticker.includes(search.toUpperCase()) || r.companyName.toUpperCase().includes(search.toUpperCase()))
    .sort((a, b) => {
      if (sortKey === "ticker") return a.ticker.localeCompare(b.ticker);
      if (sortKey === "composite") return (b.compositeScore ?? -1) - (a.compositeScore ?? -1);
      if (sortKey === "outperformance") return (b.outperformance5y ?? -Infinity) - (a.outperformance5y ?? -Infinity);
      if (sortKey === "growth") return (b.revenueGrowth ?? -Infinity) - (a.revenueGrowth ?? -Infinity);
      if (sortKey === "sector") return (b.marketCap ?? 0) - (a.marketCap ?? 0);
      return (VERDICT_ORDER[a.verdictLabel] ?? 5) - (VERDICT_ORDER[b.verdictLabel] ?? 5);
    });

  const sectorGroups = sortKey === "sector" ? groupBySector(filteredRows) : null;

  const failedCount = rows.filter((r) => r.error).length;

  return (
    <div className="max-w-5xl mx-auto px-4 pb-16">
      <div className="border border-zinc-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/50 rounded-xl p-4 mb-4 mt-4 flex flex-wrap gap-3 items-center">
        <div className="flex flex-wrap gap-1 rounded-lg border border-zinc-300 dark:border-zinc-700 p-1">
          {(Object.keys(INDEXES) as IndexKey[]).map((k) => (
            <button
              key={k}
              onClick={() => !running && switchIndex(k)}
              disabled={running}
              className={`px-3 py-1.5 rounded-md text-sm font-medium ${
                indexKey === k ? "bg-blue-600 text-white" : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              {INDEXES[k].label}
            </button>
          ))}
        </div>
        {!running ? (
          <button onClick={() => runScreener(false)} className="bg-blue-600 text-white font-semibold px-5 py-2 rounded-lg text-sm">
            {rows.length ? "Osveži analizu" : "Pokreni analizu"}
          </button>
        ) : (
          <button onClick={stopScreener} className="bg-red-600 text-white font-semibold px-5 py-2 rounded-lg text-sm">
            Zaustavi ({progress}%)
          </button>
        )}
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Pretraži ticker ili ime..."
          className="flex-1 min-w-[160px] px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-transparent text-sm"
        />
        <select
          value={sortKey}
          onChange={(e) => setSortKey(e.target.value as "verdict" | "composite" | "outperformance" | "growth" | "ticker" | "sector")}
          className="px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-transparent text-sm"
        >
          <option value="verdict">Sortiraj: kupovina prvo</option>
          <option value="composite">Sortiraj: kompozitni skor (najviši prvo)</option>
          <option value="outperformance">Sortiraj: rast iznad SPY (5g, najveći prvo)</option>
          <option value="growth">Sortiraj: rast prihoda (ekspanzija prvo, opadanje na dnu)</option>
          <option value="ticker">Sortiraj: abecedno</option>
          <option value="sector">Sortiraj: po sektoru (tržišna kap.)</option>
        </select>
        {lastUpdated && (
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            Osveženo: {new Date(lastUpdated).toLocaleString("sr-RS")}
          </span>
        )}
      </div>

      {running && (
        <div className="mb-4 h-2 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
          <div className="h-full bg-blue-600 transition-all" style={{ width: `${progress}%` }} />
        </div>
      )}

      {failedCount > 0 && !running && (
        <div className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">{failedCount} tikera nije uspelo da se učita (preskočeno).</div>
      )}

      {filteredRows.length > 0 && sectorGroups && (
        <div className="space-y-4">
          {sectorGroups.map((g) => (
            <div key={g.sector} className="border border-zinc-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/50 rounded-xl overflow-hidden">
              <div className="px-3 py-2 bg-zinc-100 dark:bg-zinc-800/60 flex justify-between items-baseline">
                <h3 className="text-sm font-semibold">{g.sector}</h3>
                <span className="text-xs text-zinc-500 dark:text-zinc-400">{g.rows.length} kompanija · ukupna tržišna kap. {fmtMarketCap(g.totalMarketCap, g.rows[0]?.currency || "")}</span>
              </div>
              <div className="overflow-x-auto">
                <ScreenerTable rows={g.rows} />
              </div>
            </div>
          ))}
        </div>
      )}

      {filteredRows.length > 0 && !sectorGroups && (
        <div className="border border-zinc-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/50 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <ScreenerTable rows={filteredRows} />
          </div>
        </div>
      )}

      {!running && !rows.length && (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Klikni &quot;Pokreni analizu&quot; — obrađuje se {INDEXES[indexKey].tickers.length} kompanija u grupama, traje otprilike
          2-4 minuta (uključuje i istoriju cene za poređenje sa SPY). Rezultat se pamti lokalno 12 sati, tako da sledeći put učitavanje bude trenutno.
        </p>
      )}
    </div>
  );
}

function ScreenerTable({ rows }: { rows: Row[] }) {
  return (
    <table className="w-full text-sm border-collapse">
      <thead>
        <tr>
          <th className="text-left text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">Ticker</th>
          <th className="text-left text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">Kompanija</th>
          <th className="text-right text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">Cena</th>
          <th className="text-right text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">FCF prinos</th>
          <th className="text-right text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">Kompozitni skor</th>
          <th className="text-left text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">Sud</th>
          <th className="text-left text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">Fundamenti</th>
          <th className="text-center text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800" title="Broji samo ozbiljne/umerene zastavice, ne čisto informativne napomene">🚩</th>
          <th className="text-right text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">Rast prihoda</th>
          {BENCHMARK_HORIZONS.map((y) => (
            <th key={y} className="text-center text-xs uppercase text-zinc-500 dark:text-zinc-400 py-2 px-3 border-b border-zinc-200 dark:border-zinc-800">vs SPY {y}g</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.ticker}>
            <td className="py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 font-semibold">
              <a href={`/pregled?ticker=${r.ticker}`} className="hover:underline">{r.ticker}</a>
            </td>
            <td className="py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400">{r.companyName}</td>
            <td className="py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums">{fmtMoney(r.currentPrice, r.currency)}</td>
            <td
              className={`py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums ${
                r.fcfYield != null && r.fcfYield < 0 ? "text-red-600 dark:text-red-400" : ""
              }`}
            >
              {fmtPct(r.fcfYield)}
            </td>
            <td className={`py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums font-semibold ${compositeColor(r.compositeScore)}`}>
              {r.compositeScore != null ? `${r.compositeScore.toFixed(1)}/5` : "—"}
            </td>
            <td
              title={VERDICT_EXPLANATION[r.verdictLabel]}
              className={`py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-xs font-medium ${
                r.verdictLabel === "Kupovina"
                  ? "text-emerald-600 dark:text-emerald-400"
                  : r.verdictLabel === "Preskoči — rast izostaje"
                    ? "text-red-600 dark:text-red-400"
                    : r.verdictLabel === "Čekaj — preskupo"
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              {r.verdictLabel}
            </td>
            <td
              className={`py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-xs font-medium ${
                r.fundamentalsRating === "Jaki"
                  ? "text-emerald-600 dark:text-emerald-400"
                  : r.fundamentalsRating === "Slabi"
                    ? "text-red-600 dark:text-red-400"
                    : "text-zinc-600 dark:text-zinc-400"
              }`}
              title={r.fundamentalsDetail}
            >
              {r.fundamentalsRating}
            </td>
            <td className="py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-center">
              {r.redFlagCount > 0 ? <span className="text-red-600 dark:text-red-400 font-semibold">{r.redFlagCount}</span> : <span className="text-zinc-400">0</span>}
            </td>
            <td
              className={`py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-right tabular-nums font-medium ${
                r.revenueGrowth == null ? "text-zinc-400" : r.revenueGrowth > 0 ? "text-emerald-600 dark:text-emerald-400" : r.revenueGrowth < 0 ? "text-red-600 dark:text-red-400" : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              {fmtPct(r.revenueGrowth)}
            </td>
            {BENCHMARK_HORIZONS.map((y) => (
              <td key={y} className="py-2 px-3 border-b border-zinc-200 dark:border-zinc-800 text-center">
                {r.vsSpy[y] === "outperform" ? (
                  <span className="text-emerald-600 dark:text-emerald-400 font-bold">▲</span>
                ) : r.vsSpy[y] === "underperform" ? (
                  <span className="text-red-600 dark:text-red-400 font-bold">▼</span>
                ) : (
                  <span className="text-zinc-400">—</span>
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
