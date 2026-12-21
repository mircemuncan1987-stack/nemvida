// Zajedničko skeniranje akcija modelom sajta (koristi ga Skener i Predlozi (AI)):
// za svaki tiker povlači Yahoo podatke preko /api/stock, računa sveobuhvatni
// model i vraća sažet red sa ocenama. Radi u pregledaču.

import { SP500_TICKERS } from "@/lib/sp500";
import { DOW30_TICKERS } from "@/lib/dow30";
import { NASDAQ100_TICKERS } from "@/lib/nasdaq100";
import { DAX40_TICKERS } from "@/lib/dax40";
import { CAC40_TICKERS } from "@/lib/cac40";
import { IBEX35_TICKERS } from "@/lib/ibex35";
import { FTSE100_TICKERS } from "@/lib/ftse100";
import { AEX_TICKERS } from "@/lib/aex";
import { OBX_TICKERS } from "@/lib/obx";
import { OMXS30_TICKERS } from "@/lib/omxs30";
import { FTSEMIB_TICKERS } from "@/lib/ftsemib";
import { WIG20_TICKERS } from "@/lib/wig20";
import { SMI_TICKERS } from "@/lib/smi";
import {
  DEFAULT_ASSUMPTIONS,
  compareToBenchmark,
  computeModel,
  computeOverviewScores,
  computeOwnHistoricalAverages,
  extractModelData,
  resolveFcfForYield,
} from "@/lib/buildModel";
import { computeFcfYield } from "@/lib/valuation";
import { describeFundamentalsRating, significantRedFlagCount, type FundamentalsRating } from "@/lib/model";
import { fetchPriceHistory, fetchSpyHistory, fetchStockAnalysisFcf } from "@/lib/clientData";

// v11: dodata polja za AI predloge (moat, P/E, PEG, rast, cilj analitičara...).
export const SCREENER_CACHE_VERSION = "v11";
export const screenerCacheKey = (idx: string) => `nemvida_screener_${SCREENER_CACHE_VERSION}_${idx}`;
export const SCREENER_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export type IndexKey = "sp500" | "dow30" | "nasdaq100" | "dax40" | "cac40" | "ibex35" | "ftse100" | "aex" | "obx" | "omxs30" | "ftsemib" | "wig20" | "smi";

export const INDEXES: Record<IndexKey, { label: string; tickers: string[] }> = {
  sp500: { label: "S&P 500", tickers: SP500_TICKERS },
  dow30: { label: "Dow Jones (30)", tickers: DOW30_TICKERS },
  nasdaq100: { label: "Nasdaq-100", tickers: NASDAQ100_TICKERS },
  dax40: { label: "DAX 40 (Frankfurt)", tickers: DAX40_TICKERS },
  cac40: { label: "CAC 40 (Pariz)", tickers: CAC40_TICKERS },
  ibex35: { label: "IBEX 35 (Madrid)", tickers: IBEX35_TICKERS },
  ftse100: { label: "FTSE 100 (London)", tickers: FTSE100_TICKERS },
  aex: { label: "AEX (Amsterdam)", tickers: AEX_TICKERS },
  obx: { label: "OBX (Oslo)", tickers: OBX_TICKERS },
  omxs30: { label: "OMXS30 (Stokholm)", tickers: OMXS30_TICKERS },
  ftsemib: { label: "FTSE MIB (Rim/Milano)", tickers: FTSEMIB_TICKERS },
  wig20: { label: "WIG20 (Varšava)", tickers: WIG20_TICKERS },
  smi: { label: "SMI (Cirih)", tickers: SMI_TICKERS },
};

export interface Row {
  ticker: string;
  companyName: string;
  currentPrice: number;
  currency: string;
  verdictLabel: string;
  fundamentalsRating: FundamentalsRating;
  fundamentalsDetail: string;
  redFlagCount: number;
  vsSpy: Record<number, "outperform" | "underperform" | "na">;
  outperformance5y: number | null; // rast iznad SPY na 5g (ukupan prinos akcije − ukupan prinos SPY), za sortiranje
  sector: string | null;
  marketCap: number | null;
  fcfYield: number | null;
  evToEbitda: number | null;
  compositeScore: number | null; // 1-5, isti kao na /pregled (computeOverviewScores)
  revenueGrowth: number | null; // rast prihoda u poslednjih 12 meseci, ili istorijski CAGR kad TTM nije dostupan — ekspanzija/opadanje
  // dodatno, za AI predloge (sva polja opciona zbog starijih keševa)
  moatScore?: number | null; // 1-10
  moatDetail?: string;
  growthLabel?: string;
  peRatio?: number | null;
  pegRatio?: number | null;
  analystLongTermGrowth?: number | null;
  targetUpside?: number | null; // srednja ciljna cena analitičara / cena − 1
  operatingMargin?: number | null;
  returnOnEquity?: number | null;
  debtToEquity?: number | null;
  nextEarningsDate?: number | null; // unix sekunde
  earningsBeats?: string | null; // npr. "4 od 4 poslednja kvartala iznad očekivanja"
  fromHigh52w?: number | null; // cena / 52-nedeljni maksimum − 1
  error?: string;
}

export const BENCHMARK_HORIZONS = [3, 5, 10, 20];

export async function fetchAndScore(ticker: string, nowSeconds: number): Promise<Row> {
  const res = await fetch(`/api/stock?symbol=${encodeURIComponent(ticker)}&type=valuation&full=1`, { cache: "no-store" });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);

  const modelData = extractModelData(data, ticker);
  const computed = computeModel(modelData, DEFAULT_ASSUMPTIONS);

  const [priceHistory, spyHistory] = await Promise.all([fetchPriceHistory(ticker), fetchSpyHistory()]);
  const benchmark = compareToBenchmark(priceHistory, spyHistory, nowSeconds, BENCHMARK_HORIZONS);
  const vsSpy: Row["vsSpy"] = {};
  for (const row of benchmark) {
    vsSpy[row.years] = row.verdict === "Nadmašuje SPY" ? "outperform" : row.verdict === "Ispod SPY" ? "underperform" : "na";
  }
  const outperformance5y = benchmark.find((row) => row.years === 5)?.outperformance ?? null;

  // Kad Yahoo nema FCF ni za TTM ni za poslednju godinu, proba se
  // stockanalysis.com kao poslednja rezerva (samo za američke tikere).
  const yahooFcf = resolveFcfForYield(modelData);
  const fallbackFcf = yahooFcf == null ? await fetchStockAnalysisFcf(ticker) : null;
  const fcf = yahooFcf ?? fallbackFcf;
  const compositeScore = computeOverviewScores(computed, computeOwnHistoricalAverages(computed, priceHistory), fallbackFcf).scores.composite;
  const revenueGrowth = modelData.revenueGrowthTtm ?? computed.breakdown.revenueCagr;

  return {
    ticker,
    companyName: modelData.companyName,
    currentPrice: modelData.currentPrice,
    currency: modelData.currency,
    verdictLabel: computed.finalVerdict.verdict,
    fundamentalsRating: computed.fundamentalsRating.rating,
    fundamentalsDetail: describeFundamentalsRating(computed.fundamentalsRating),
    redFlagCount: significantRedFlagCount(computed.redFlags),
    vsSpy,
    outperformance5y,
    sector: modelData.sector,
    marketCap: modelData.marketCap,
    fcfYield: computeFcfYield(fcf, modelData.marketCap),
    evToEbitda: modelData.evToEbitda,
    compositeScore,
    revenueGrowth,
    moatScore: computed.moat?.score ?? null,
    moatDetail: computed.moat?.detail,
    growthLabel: computed.growthPotential?.label,
    peRatio: modelData.peRatio,
    pegRatio: modelData.pegRatio,
    analystLongTermGrowth: modelData.analystLongTermGrowth,
    targetUpside: modelData.targetMeanPrice && modelData.currentPrice ? modelData.targetMeanPrice / modelData.currentPrice - 1 : null,
    operatingMargin: modelData.operatingMargins,
    returnOnEquity: modelData.returnOnEquity,
    debtToEquity: modelData.debtToEquity,
    nextEarningsDate: modelData.nextEarningsDate,
    earningsBeats: modelData.earningsBeats && modelData.earningsBeats.length ? `${modelData.earningsBeats.filter((b) => b.beat).length} od ${modelData.earningsBeats.length} poslednjih kvartala iznad očekivanja` : null,
    fromHigh52w: modelData.fiftyTwoWeekHigh ? modelData.currentPrice / modelData.fiftyTwoWeekHigh - 1 : null,
  };
}

