// Preporuka za dokup SA tržišnim kontekstom. Osnova ostaje deterministička
// ocena po multiplikatorima (lib/buyAttractiveness.ts); ovde se dodaju
// (1) trenutno stanje tržišta (cene, VIX, prinosi, nafta, kruna...),
// (2) naslovi vesti o tržištu i o svakoj kompaniji,
// (3) sastav portfelja (udeo pozicije, beta, koncentracija),
// pa Claude daje konačan sud i verovatne scenarije. Granice koje AI ne sme da
// pređe su pravila u kodu (clampVerdict): izloženost pozicije i pomak od
// najviše jednog nivoa u odnosu na ocenu iz multiplikatora.
// Pokreće se samo klikom (troši API kredit).

import { unstable_cache } from "next/cache";
import { callClaude, describeClaudeError, diagnoseMissingKey, resolveApiKey } from "@/lib/newsDigest";
import { fetchAllQuotes } from "@/lib/marketData";
import { MARKET_GROUPS } from "@/lib/marketInstruments";
import { LADDER, clampVerdict } from "@/lib/buyRules";
import { dedupeAndSort, fetchGoogleNewsFeed, type FeedItem } from "@/lib/rss";

export type { MultiplesVerdict, FinalVerdict } from "@/lib/buyRules";
import type { MultiplesVerdict, FinalVerdict } from "@/lib/buyRules";

export interface ContextCandidate {
  ticker: string;
  name: string;
  sector: string | null;
  weightPct: number; // udeo u celom portfelju, 0-100
  beta: number | null;
  tier: string | null; // zaštitna / neutralna / rastuća
  multiplesVerdict: MultiplesVerdict;
  multiplesSummary: string; // npr. "P/E: 24× | PEG: 1.4× | ..." + zaključak iz multiplikatora
}

export interface ContextPortfolio {
  totalBeta: number | null;
  stocksPct: number;
  fundsPct: number;
  cashPct: number;
  concentrated: { name: string; weightPct: number }[]; // preko 20%
  topPositions: { name: string; weightPct: number }[];
}

export interface ContextRequest {
  candidates: ContextCandidate[];
  portfolio: ContextPortfolio;
}

export interface CandidateContextResult {
  ticker: string;
  name: string;
  multiplesVerdict: MultiplesVerdict;
  finalVerdict: FinalVerdict;
  llmVerdict: FinalVerdict; // šta je model predložio pre primene pravila
  ruleNote: string | null; // zašto je konačna ocena ograničena pravilom (ako jeste)
  contextEffect: "pojačava" | "neutralno" | "slabi";
  reasoning: string;
  newsDrivers: string[];
  sectorContext: string;
  scenarios: { label: "Povoljan" | "Nepovoljan"; probability: "niska" | "umerena" | "visoka"; what: string }[];
  howToBuy: string;
  changeTrigger: string;
  confidence: "niska" | "umerena" | "visoka";
}

export interface ContextBuyData {
  marketContext: string;
  marketStance: "rizik-on" | "neutralno" | "oprez";
  summary: string;
  topPick: string | null;
  candidates: CandidateContextResult[];
}

export type ContextBuyOutcome =
  | { status: "ok"; generatedAt: string; data: ContextBuyData; newsCount: number }
  | { status: "unavailable"; reason: string };

// ----------------------------------------------------------- šema i uputstvo

const VERDICT_ENUM = ["Dokup odmah", "Dokup postepeno", "Sačekaj", "Ne dokupljuj"] as const;
const PROB = { type: "string", enum: ["niska", "umerena", "visoka"] } as const;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["marketContext", "marketStance", "summary", "topPick", "candidates"],
  properties: {
    marketContext: { type: "string", description: "3-5 rečenica: stanje na tržištu sada (sa brojevima iz ulaza) i najverovatniji razvoj u narednih 1-3 meseca, uz izjave analitičara iz vesti ako ih ima." },
    marketStance: { type: "string", enum: ["rizik-on", "neutralno", "oprez"], description: "Ukupan stav prema dokupu u ovakvom tržištu." },
    summary: { type: "string", description: "2-3 rečenice: šta je najvažnije za odluku o dokupu ovog meseca." },
    topPick: { type: ["string", "null"], description: "Tiker najboljeg dokupa ili null ako nijedna pozicija ne zaslužuje dokup." },
    candidates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ticker", "finalVerdict", "contextEffect", "reasoning", "newsDrivers", "sectorContext", "scenarios", "howToBuy", "changeTrigger", "confidence"],
        properties: {
          ticker: { type: "string" },
          finalVerdict: { type: "string", enum: VERDICT_ENUM },
          contextEffect: { type: "string", enum: ["pojačava", "neutralno", "slabi"], description: "Da li tržišni kontekst i vesti pojačavaju ili slabe ocenu iz multiplikatora." },
          reasoning: { type: "string", description: "3-5 rečenica: kako se spajaju multiplikatori, tržišni kontekst, vesti i mesto u portfoliju." },
          newsDrivers: { type: "array", items: { type: "string" }, description: "0-3 konkretne vesti ili signala iz ulaza koji utiču na ocenu (sažeto, sa datumom ako je poznat)." },
          sectorContext: { type: "string", description: "1-2 rečenice: u kakvom je stanju sektor/tržište u kome kompanija posluje." },
          scenarios: {
            type: "array",
            description: "Tačno dva: Povoljan i Nepovoljan scenario za narednih 1-3 meseca.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["label", "probability", "what"],
              properties: {
                label: { type: "string", enum: ["Povoljan", "Nepovoljan"] },
                probability: PROB,
                what: { type: "string", description: "1-2 rečenice: šta bi se desilo i zašto." },
              },
            },
          },
          howToBuy: { type: "string", description: "Za dokup: jedna rečenica kako (odmah ili u 2-3 tranše i na šta čekati). Za Sačekaj/Ne dokupljuj: prazan string." },
          changeTrigger: { type: "string", description: "Šta bi promenilo ocenu (konkretan nivo, događaj ili podatak)." },
          confidence: PROB,
        },
      },
    },
  },
} as const;

const SYSTEM = `Ti si iskusan portfolio analitičar koji savetuje privatnog dugoročnog investitora iz Norveške. Dobijaš (1) sastav njegovog portfolija, (2) ocenu svake pozicije po multiplikatorima, (3) trenutne tržišne podatke i (4) naslove najnovijih vesti o tržištu i o svakoj kompaniji.

Cilj: za SVAKU poziciju daj konačnu preporuku za dokup u narednih 1-3 meseca koja spaja multiplikatore, stanje na tržištu i u sektoru, vesti i verovatan razvoj, i mesto pozicije u portfoliju.

Pravila:
- Piši na srpskom jeziku (latinica), jasno i bez žargona.
- Multiplikatori su osnova. Tržišni kontekst i vesti smeju da pomere ocenu najviše za JEDAN nivo (lestvica: Ne dokupljuj < Sačekaj < Dokup postepeno < Dokup odmah) u odnosu na ocenu iz multiplikatora (Atraktivno = Dokup odmah, Fer vrednovano = Dokup postepeno, Skupo ili nedovoljno podataka = Sačekaj). Pozicije sa udelom preko 12% ne mogu biti bolje od "Sačekaj", a preko 20% su "Ne dokupljuj" (sistem to ionako proverava).
- Oslanjaj se isključivo na dostavljene brojeve i naslove. Ne izmišljaj vesti, datume, brojeve, izjave analitičara ni rezultate. Ako o kompaniji nema vesti, reci to i osloni se na multiplikatore i tržište.
- Budućnost je neizvesna: piši u terminima verovatnoće. "Visoka" pouzdanost samo kad se više nezavisnih signala slaže. Daj odlučan smer, ali uvek navedi šta bi ga poništilo.
- Svaki sud mora da poveže bar dva od četiri izvora (multiplikatori, tržište, vesti, portfolio), a ne da ponavlja samo jedan.
- Ne daješ garancije. Preporuka je procena smera i uslova, ne obećanje.
- Vrati tačno po jedan unos za svaku dostavljenu poziciju, sa istim tikerom.`;

// ------------------------------------------------------------------- ulaz

const fmtPct = (x: number | null) => (x == null ? "n/a" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)}%`);

export async function marketLines(): Promise<string> {
  const quotes = await fetchAllQuotes();
  const byId = new Map(quotes.map((q) => [q.id, q]));
  const out: string[] = [];
  for (const g of MARKET_GROUPS) {
    const rows = g.instruments
      .map((inst) => {
        const q = byId.get(inst.id);
        if (!q || q.price == null) return null;
        const monthRef = q.spark.length > 1 ? q.spark[0] : null;
        if (inst.kind === "yield") {
          const m = monthRef != null ? q.price - monthRef : null;
          return `${inst.name}: ${q.price.toFixed(2)}% (nedelja ${q.weekChange == null ? "n/a" : `${(q.weekChange * 100).toFixed(0)} b.p.`}, mesec ${m == null ? "n/a" : `${(m * 100).toFixed(0)} b.p.`})`;
        }
        const mp = monthRef ? (q.price - monthRef) / monthRef : null;
        return `${inst.name}: ${q.price.toFixed(inst.kind === "fx" ? 4 : 2)} (dan ${fmtPct(q.dayChangePercent)}, nedelja ${fmtPct(q.weekChangePercent)}, mesec ${fmtPct(mp)})`;
      })
      .filter(Boolean);
    if (rows.length) out.push(`${g.title}:\n${rows.join("\n")}`);
  }
  return out.join("\n\n");
}

export const MARKET_QUERIES = [
  "stock market today",
  "Federal Reserve interest rates outlook",
  "inflation CPI report",
  "Treasury yields bond market",
  "oil price OPEC outlook",
  "stock market outlook forecast strategists",
  "Goldman Sachs Morgan Stanley JPMorgan S&P 500 target",
  "earnings season results guidance",
  "Oslo Børs",
  "Stockholmsbörsen",
];

export function recent(items: FeedItem[], days: number): FeedItem[] {
  const cutoff = Date.now() - days * 86400_000;
  return items.filter((i) => new Date(i.isoDate).getTime() >= cutoff);
}

export const fmtItem = (i: FeedItem) => `- ${i.isoDate.slice(0, 10)} (${i.source}) ${i.title}`;

export async function companyNews(c: { ticker: string; name: string }): Promise<FeedItem[]> {
  const q = `${c.name.replace(/\s+(ASA|AB|Inc\.?|Corp\.?)$/i, "")} stock`;
  const items = await fetchGoogleNewsFeed(q, c.ticker, c.name).catch(() => [] as FeedItem[]);
  return dedupeAndSort(recent(items, 21)).slice(0, 8);
}

async function build(payload: string): Promise<{ data: ContextBuyData; newsCount: number }> {
  const req = JSON.parse(payload) as ContextRequest;
  const [market, mFeeds, cFeeds] = await Promise.all([
    marketLines(),
    Promise.all(MARKET_QUERIES.map((q) => fetchGoogleNewsFeed(q, q, q).catch(() => [] as FeedItem[]))),
    Promise.all(req.candidates.map(companyNews)),
  ]);
  const marketNews = dedupeAndSort(recent(mFeeds.flat(), 10)).slice(0, 60);
  const newsCount = marketNews.length + cFeeds.reduce((s, x) => s + x.length, 0);

  const p = req.portfolio;
  const portfolioText = [
    `Ukupna beta portfolija: ${p.totalBeta == null ? "n/a" : p.totalBeta.toFixed(2)} (cilj 0,9–1,1)`,
    `Sastav: akcije ${p.stocksPct.toFixed(1)}%, fondovi ${p.fundsPct.toFixed(1)}%, gotovina ${p.cashPct.toFixed(1)}%`,
    `Najveće pozicije: ${p.topPositions.map((t) => `${t.name} ${t.weightPct.toFixed(1)}%`).join(", ")}`,
    p.concentrated.length ? `Prekomerna koncentracija (>20%): ${p.concentrated.map((c) => `${c.name} ${c.weightPct.toFixed(1)}%`).join(", ")}` : "Nema pozicije preko 20%.",
    "Investitor trenutno aktivno smanjuje izloženost Microsoftu i ne želi da postane preizložen nijednoj kompaniji.",
  ].join("\n");

  const candText = req.candidates
    .map((c, i) => {
      const news = cFeeds[i];
      return [
        `### ${c.name} (${c.ticker})${c.sector ? ` — ${c.sector}` : ""}`,
        `Udeo u portfoliju: ${c.weightPct.toFixed(1)}% | beta: ${c.beta == null ? "n/a" : c.beta.toFixed(2)} | kategorija rizika: ${c.tier ?? "n/a"}`,
        `Ocena po multiplikatorima: ${c.multiplesVerdict}`,
        `Multiplikatori: ${c.multiplesSummary}`,
        news.length ? `Vesti (poslednjih 21 dan):\n${news.map(fmtItem).join("\n")}` : "Vesti: nema dostupnih naslova u poslednjih 21 dan.",
      ].join("\n");
    })
    .join("\n\n");

  const user = `Napravi preporuku za dokup za narednih 1-3 meseca.

PORTFOLIO:
${portfolioText}

TRŽIŠNI PODACI (stvarne cene; promena za dan, nedelju i mesec):
${market || "nisu dostupni"}

VESTI O TRŽIŠTU (poslednjih 10 dana, najnovije prve):
${marketNews.length ? marketNews.map(fmtItem).join("\n") : "nema dostupnih vesti"}

POZICIJE ZA OCENU:
${candText}`;

  const raw = await callClaude<Omit<ContextBuyData, "candidates"> & { candidates: Array<Partial<CandidateContextResult> & { ticker: string; finalVerdict: FinalVerdict }> }>(SYSTEM, SCHEMA, "high", user);

  const byTicker = new Map(raw.candidates.map((c) => [c.ticker.toUpperCase(), c]));
  const candidates: CandidateContextResult[] = req.candidates.map((c) => {
    const r = byTicker.get(c.ticker.toUpperCase());
    const llm = (r?.finalVerdict ?? "Sačekaj") as FinalVerdict;
    const { verdict, note } = clampVerdict(llm, c.multiplesVerdict, c.weightPct);
    return {
      ticker: c.ticker,
      name: c.name,
      multiplesVerdict: c.multiplesVerdict,
      finalVerdict: verdict,
      llmVerdict: llm,
      ruleNote: note,
      contextEffect: r?.contextEffect ?? "neutralno",
      reasoning: r?.reasoning ?? "Model nije vratio obrazloženje za ovu poziciju.",
      newsDrivers: r?.newsDrivers ?? [],
      sectorContext: r?.sectorContext ?? "",
      scenarios: (r?.scenarios as CandidateContextResult["scenarios"]) ?? [],
      howToBuy: verdict === "Dokup odmah" || verdict === "Dokup postepeno" ? r?.howToBuy ?? "" : "",
      changeTrigger: r?.changeTrigger ?? "",
      confidence: r?.confidence ?? "niska",
    };
  });
  // topPick mora ostati usklađen sa konačnim ocenama posle pravila
  const rank = (v: FinalVerdict) => LADDER.indexOf(v);
  const best = [...candidates].sort((a, b) => rank(b.finalVerdict) - rank(a.finalVerdict))[0];
  const topPick = raw.topPick && candidates.some((c) => c.ticker.toUpperCase() === raw.topPick!.toUpperCase() && rank(c.finalVerdict) >= 2) ? raw.topPick.toUpperCase() : best && rank(best.finalVerdict) >= 2 ? best.ticker : null;
  return { data: { marketContext: raw.marketContext, marketStance: raw.marketStance, summary: raw.summary, topPick, candidates }, newsCount };
}

// Kratak keš samo protiv slučajnog dvostrukog klika (rezultat se pravi na zahtev).
const cachedBuild = unstable_cache(build, ["buy-context", "v1"], { revalidate: 10 * 60 });

export async function contextualBuy(req: ContextRequest): Promise<ContextBuyOutcome> {
  if (!resolveApiKey()) return { status: "unavailable", reason: diagnoseMissingKey() };
  try {
    const { data, newsCount } = await cachedBuild(JSON.stringify(req));
    return { status: "ok", generatedAt: new Date().toISOString(), data, newsCount };
  } catch (e) {
    return { status: "unavailable", reason: describeClaudeError(e) };
  }
}
