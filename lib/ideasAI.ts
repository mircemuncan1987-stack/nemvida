// Predlozi (AI): kompanije koje investitor još NEMA, a koje su veliki svetski
// brendovi sa potencijalom da podstaknu rast portfolija. Sajt prvo besplatno
// skenira listu brendova sveobuhvatnim modelom (fundamenti, multiplikatori,
// moat, rast), a ovde Claude — na klik — spaja te brojeve sa stanjem tržišta,
// vestima o svakoj kompaniji i sastavom portfolija (šta mu fali), i daje
// rangiran predlog. Pravila u kodu ograničavaju AI: kompanije sa slabim
// ocenama modela ne mogu biti "Predlog za kupovinu".

import { unstable_cache } from "next/cache";
import { callClaude, describeClaudeError, diagnoseMissingKey, resolveApiKey } from "@/lib/newsDigest";
import { companyNews, fmtItem, marketLines, MARKET_QUERIES, recent } from "@/lib/marketContext";
import { dedupeAndSort, fetchGoogleNewsFeed, type FeedItem } from "@/lib/rss";

export interface IdeaCandidate {
  ticker: string;
  name: string;
  group: string;
  sector: string | null;
  currency: string;
  marketCapB: number | null; // milijarde u valuti kotiranja
  compositeScore: number | null; // 1-5
  modelVerdict: string; // Kupovina / Čekaj — preskupo / Držanje / Preskoči — rast izostaje / Nedovoljno podataka
  fundamentalsRating: string;
  redFlagCount: number;
  moatScore: number | null; // 1-10 (pravilima iz marži i prinosa na kapital)
  growthLabel: string | null;
  revenueGrowth: number | null; // decimalno
  analystLongTermGrowth: number | null; // decimalno
  peRatio: number | null;
  pegRatio: number | null;
  evToEbitda: number | null;
  fcfYield: number | null; // decimalno
  operatingMargin: number | null;
  returnOnEquity: number | null;
  debtToEquity: number | null;
  targetUpside: number | null; // decimalno
  fromHigh52w: number | null; // decimalno, <= 0
  earningsBeats: string | null;
  nextEarnings: string | null; // YYYY-MM-DD
}

export interface IdeaHolding {
  name: string;
  category: string;
  weightPct: number;
}

export interface IdeasRequest {
  candidates: IdeaCandidate[];
  holdings: IdeaHolding[];
}

export type IdeaVerdict = "Predlog za kupovinu" | "Na listi za praćenje" | "Preskoči";

export interface IdeaPick {
  ticker: string;
  name: string;
  verdict: IdeaVerdict;
  llmVerdict: IdeaVerdict;
  ruleNote: string | null;
  thesis: string;
  brandAndMoat: string;
  fundamentalsAndValuation: string;
  earningsOutlook: string;
  marketEffect: "pojačava" | "neutralno" | "slabi";
  portfolioFit: string;
  risks: string[];
  scenarios: { label: "Povoljan" | "Nepovoljan"; probability: "niska" | "umerena" | "visoka"; what: string }[];
  entryPlan: string;
  changeTrigger: string;
  confidence: "niska" | "umerena" | "visoka";
}

export interface IdeasData {
  marketContext: string;
  portfolioGap: string;
  summary: string;
  topPicks: string[];
  picks: IdeaPick[];
}

export type IdeasOutcome =
  | { status: "ok"; generatedAt: string; data: IdeasData; newsCount: number }
  | { status: "unavailable"; reason: string };

const VERDICTS = ["Predlog za kupovinu", "Na listi za praćenje", "Preskoči"] as const;
const PROB = { type: "string", enum: ["niska", "umerena", "visoka"] } as const;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["marketContext", "portfolioGap", "summary", "topPicks", "picks"],
  properties: {
    marketContext: { type: "string", description: "3-4 rečenice: stanje tržišta sada (sa brojevima iz ulaza) i verovatan razvoj u narednih 1-3 meseca, i šta to znači za ulazak u nove pozicije." },
    portfolioGap: { type: "string", description: "2-3 rečenice: šta portfoliju trenutno nedostaje (sektori, regioni, tipovi rasta) i koji bi novi brendovi to najbolje popunili." },
    summary: { type: "string", description: "2-3 rečenice: najvažniji zaključak." },
    topPicks: { type: "array", items: { type: "string" }, description: "Do 3 tikera sa najboljim predlogom, najbolji prvi; prazno ako nema dovoljno dobrog." },
    picks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ticker", "verdict", "thesis", "brandAndMoat", "fundamentalsAndValuation", "earningsOutlook", "marketEffect", "portfolioFit", "risks", "scenarios", "entryPlan", "changeTrigger", "confidence"],
        properties: {
          ticker: { type: "string" },
          verdict: { type: "string", enum: VERDICTS },
          thesis: { type: "string", description: "2-3 rečenice: zašto ova kompanija (ili zašto ne) kao pokretač rasta portfolija." },
          brandAndMoat: { type: "string", description: "2-3 rečenice: snaga brenda i ekonomski rov (moat); razlikuj ono što daju brojevi od opšteg znanja o brendu." },
          fundamentalsAndValuation: { type: "string", description: "2-3 rečenice: fundamenti i multiplikatori (sa brojevima iz ulaza) i da li je cena razumna." },
          earningsOutlook: { type: "string", description: "1-3 rečenice: izgledi buduće zarade (analitičarska procena rasta, rast prihoda, rezultati naspram očekivanja, sledeći izveštaj)." },
          marketEffect: { type: "string", enum: ["pojačava", "neutralno", "slabi"], description: "Da li trenutno stanje tržišta i vesti pojačavaju ili slabe argument za ulazak sada." },
          portfolioFit: { type: "string", description: "1-2 rečenice: kako se uklapa u portfolio (diversifikacija, preklapanje sa postojećim pozicijama)." },
          risks: { type: "array", items: { type: "string" }, description: "2-3 konkretna rizika." },
          scenarios: {
            type: "array",
            description: "Tačno dva: Povoljan i Nepovoljan scenario za narednih 6-12 meseci.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["label", "probability", "what"],
              properties: { label: { type: "string", enum: ["Povoljan", "Nepovoljan"] }, probability: PROB, what: { type: "string" } },
            },
          },
          entryPlan: { type: "string", description: "Za predlog: kako ući (odmah ili u tranšama, na šta čekati, okvirna veličina pozicije u % portfolija). Inače prazan string." },
          changeTrigger: { type: "string", description: "Šta bi promenilo ocenu." },
          confidence: PROB,
        },
      },
    },
  },
} as const;

const SYSTEM = `Ti si portfolio analitičar koji savetuje privatnog dugoročnog investitora iz Norveške. Investitor želi da pojača i oplemeni portfolio kompanijama koje mogu da podstaknu rast i koje još NEMA. Kandidati su kompanije iz svetskih berzanskih indeksa koje su prošle strogi filter modela; velikim, globalno prepoznatljivim brendovima daj prednost kad su ostali argumenti slični. Dobijaš: (1) njegov postojeći portfolio, (2) listu kandidata sa brojevima iz sveobuhvatnog modela (fundamenti, multiplikatori, moat proxy, rast), (3) tržišne podatke i (4) naslove vesti o tržištu i o svakom kandidatu.

Za SVAKOG kandidata odluči: "Predlog za kupovinu" (najviše 4 kandidata ukupno), "Na listi za praćenje" ili "Preskoči". Oceni spajanjem: fundamenti, multiplikatori, snaga brenda i ekonomski rov, izgledi buduće zarade, stanje tržišta i vesti, i uklapanje u portfolio (šta mu fali; izbegavaj preklapanje sa onim što već ima u velikom udelu).

Pravila:
- Piši na srpskom jeziku (latinica), jasno i bez žargona.
- Oslanjaj se na dostavljene brojeve i naslove. Moat score iz modela je samo aproksimacija iz marži i prinosa na kapital; snagu brenda možeš da proceniš i iz opšteg znanja, ali to jasno naznači. Ne izmišljaj brojeve, datume, vesti ni izjave. Ako o kandidatu nema vesti, reci to.
- Budućnost je neizvesna: piši u terminima verovatnoće i uvek navedi šta bi promenilo ocenu. "Visoka" pouzdanost samo kad se više nezavisnih signala slaže.
- Kandidat sa slabom ocenom modela, crvenim zastavicama ili cenom koju model smatra previsokom ne može biti "Predlog za kupovinu" (sistem to proverava) — objasni zašto je na listi za praćenje.
- Ne daješ garancije ni lični finansijski savet; to je procena smera i uslova.
- Vrati tačno po jedan unos za svakog dostavljenog kandidata, sa istim tikerom.`;

const pct = (x: number | null, d = 1) => (x == null ? "n/a" : `${(x * 100).toFixed(d)}%`);
const num = (x: number | null, d = 1) => (x == null ? "n/a" : x.toFixed(d));

function candidateText(c: IdeaCandidate, news: FeedItem[]): string {
  return [
    `### ${c.name} (${c.ticker}) — ${c.group}${c.sector ? `, ${c.sector}` : ""}`,
    `Tržišna kapitalizacija: ${c.marketCapB == null ? "n/a" : `${c.marketCapB.toFixed(0)} mlrd ${c.currency}`}`,
    `Ocena modela: kompozitni skor ${num(c.compositeScore)} / 5, sud modela: ${c.modelVerdict}, fundamenti: ${c.fundamentalsRating}, crvene zastavice: ${c.redFlagCount}`,
    `Moat proxy: ${c.moatScore == null ? "n/a" : `${c.moatScore}/10`} | rast: ${c.growthLabel ?? "n/a"} (prihodi ${pct(c.revenueGrowth)}, analitičarska procena dugoročnog rasta ${pct(c.analystLongTermGrowth)})`,
    `Multiplikatori: P/E ${num(c.peRatio)}, PEG ${num(c.pegRatio, 2)}, EV/EBITDA ${num(c.evToEbitda)}, FCF prinos ${pct(c.fcfYield)}`,
    `Profitabilnost: operativna marža ${pct(c.operatingMargin)}, ROE ${pct(c.returnOnEquity)}, dug/kapital ${num(c.debtToEquity)}`,
    `Cena: ${pct(c.fromHigh52w)} u odnosu na 52-nedeljni maksimum; ciljna cena analitičara ${pct(c.targetUpside)} iznad trenutne`,
    `Zarada: ${c.earningsBeats ?? "n/a"}; sledeći izveštaj: ${c.nextEarnings ?? "n/a"}`,
    news.length ? `Vesti (poslednjih 21 dan):\n${news.map(fmtItem).join("\n")}` : "Vesti: nema dostupnih naslova u poslednjih 21 dan.",
  ].join("\n");
}

async function build(payload: string): Promise<{ data: IdeasData; newsCount: number }> {
  const req = JSON.parse(payload) as IdeasRequest;
  const [market, mFeeds, cFeeds] = await Promise.all([
    marketLines(),
    Promise.all(MARKET_QUERIES.slice(0, 8).map((q) => fetchGoogleNewsFeed(q, q, q).catch(() => [] as FeedItem[]))),
    Promise.all(req.candidates.map((c) => companyNews(c))),
  ]);
  const marketNews = dedupeAndSort(recent(mFeeds.flat(), 10)).slice(0, 45);
  const newsCount = marketNews.length + cFeeds.reduce((s, x) => s + x.length, 0);

  const holdingsText = req.holdings.map((h) => `${h.name} (${h.category}) ${h.weightPct.toFixed(1)}%`).join(", ");
  const user = `Predloži kompanije koje bi pojačale portfolio u narednih 6-12 meseci.

POSTOJEĆI PORTFOLIO (investitor ove kompanije već ima, ne predlaži ih):
${holdingsText}
Napomena: investitor trenutno smanjuje izloženost Microsoftu i ne želi preizloženost nijednoj kompaniji.

TRŽIŠNI PODACI:
${market || "nisu dostupni"}

VESTI O TRŽIŠTU (poslednjih 10 dana):
${marketNews.length ? marketNews.map(fmtItem).join("\n") : "nema dostupnih vesti"}

KANDIDATI:
${req.candidates.map((c, i) => candidateText(c, cFeeds[i])).join("\n\n")}`;

  const raw = await callClaude<{ marketContext: string; portfolioGap: string; summary: string; topPicks: string[]; picks: Array<Partial<IdeaPick> & { ticker: string; verdict: IdeaVerdict }> }>(SYSTEM, SCHEMA, "high", user);
  const byTicker = new Map(raw.picks.map((p) => [p.ticker.toUpperCase(), p]));

  const picks: IdeaPick[] = req.candidates.map((c) => {
    const r = byTicker.get(c.ticker.toUpperCase());
    const llm = (r?.verdict ?? "Na listi za praćenje") as IdeaVerdict;
    let verdict = llm;
    let note: string | null = null;
    if (llm === "Predlog za kupovinu") {
      if (c.compositeScore == null || c.compositeScore < 3) {
        verdict = "Na listi za praćenje";
        note = `kompozitni skor modela je ${c.compositeScore == null ? "nepoznat" : c.compositeScore.toFixed(1)} (ispod 3,0)`;
      } else if (c.modelVerdict.startsWith("Preskoči") || c.redFlagCount >= 3) {
        verdict = "Na listi za praćenje";
        note = c.modelVerdict.startsWith("Preskoči") ? "model ocenjuje da rast izostaje (procenjen rast 0% ili manje)" : `${c.redFlagCount} crvenih zastavica u modelu`;
      } else if (c.modelVerdict === "Čekaj — preskupo") {
        verdict = "Na listi za praćenje";
        note = "model ocenjuje da je cena trenutno previsoka (Čekaj — preskupo)";
      }
    }
    return {
      ticker: c.ticker,
      name: c.name,
      verdict,
      llmVerdict: llm,
      ruleNote: note,
      thesis: r?.thesis ?? "Model nije vratio obrazloženje za ovu kompaniju.",
      brandAndMoat: r?.brandAndMoat ?? "",
      fundamentalsAndValuation: r?.fundamentalsAndValuation ?? "",
      earningsOutlook: r?.earningsOutlook ?? "",
      marketEffect: r?.marketEffect ?? "neutralno",
      portfolioFit: r?.portfolioFit ?? "",
      risks: r?.risks ?? [],
      scenarios: (r?.scenarios as IdeaPick["scenarios"]) ?? [],
      entryPlan: verdict === "Predlog za kupovinu" ? r?.entryPlan ?? "" : "",
      changeTrigger: r?.changeTrigger ?? "",
      confidence: r?.confidence ?? "niska",
    };
  });
  // najviše 4 predloga: višak se spušta na listu za praćenje (po redosledu koji je AI naveo u topPicks, zatim po skoru)
  const suggested = picks.filter((p) => p.verdict === "Predlog za kupovinu");
  if (suggested.length > 4) {
    const order = new Map(raw.topPicks.map((t, i) => [t.toUpperCase(), i]));
    const score = new Map(req.candidates.map((c) => [c.ticker, c.compositeScore ?? 0]));
    suggested.sort((a, b) => (order.get(a.ticker.toUpperCase()) ?? 99) - (order.get(b.ticker.toUpperCase()) ?? 99) || (score.get(b.ticker) ?? 0) - (score.get(a.ticker) ?? 0));
    for (const p of suggested.slice(4)) {
      p.verdict = "Na listi za praćenje";
      p.ruleNote = "najviše 4 predloga odjednom — ova kompanija je prva na listi za praćenje";
    }
  }
  const finalTop = suggested.filter((p) => p.verdict === "Predlog za kupovinu").map((p) => p.ticker);
  return { data: { marketContext: raw.marketContext, portfolioGap: raw.portfolioGap, summary: raw.summary, topPicks: finalTop, picks }, newsCount };
}

const cachedBuild = unstable_cache(build, ["ideas-ai", "v1"], { revalidate: 10 * 60 });

export async function ideasAI(req: IdeasRequest): Promise<IdeasOutcome> {
  if (!resolveApiKey()) return { status: "unavailable", reason: diagnoseMissingKey() };
  try {
    const { data, newsCount } = await cachedBuild(JSON.stringify(req));
    return { status: "ok", generatedAt: new Date().toISOString(), data, newsCount };
  } catch (e) {
    return { status: "unavailable", reason: describeClaudeError(e) };
  }
}
