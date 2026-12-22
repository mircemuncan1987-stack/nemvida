// Detaljna AI analiza kompanija u portfoliju: šta se trenutno dešava, zašto su
// cene ovakve, i verovatan razvoj u 2027. Dva tipa poziva (klijent ih šalje
// odvojeno da svaki ostane kratak i da delimični rezultati prežive grešku):
//   - "companies": do 3 akcije po pozivu — situacija, uzroci cene, teza i scenariji za 2027;
//   - "portfolio": ceo portfolio (uključujući fondove) — makro scenariji za 2027 i šta znače za portfolio.
// Cene i promene (1M, 3M, YTD, 1G, naspram S&P 500) računa server iz Yahoo-a;
// fundamenti dolaze iz modela sajta; vesti iz Google News-a. AI ne sme da
// izmišlja brojeve: sve što navodi mora biti iz ulaza ili jasno označeno kao procena.

import { callClaude, describeClaudeError, diagnoseMissingKey, resolveApiKey } from "@/lib/newsDigest";
import { companyNews, fmtItem, marketLines, MARKET_QUERIES, recent } from "@/lib/marketContext";
import { fetchUpstream } from "@/lib/yahooServer";
import { dedupeAndSort, fetchGoogleNewsFeed, type FeedItem } from "@/lib/rss";

export interface DeepCompanyInput {
  ticker: string;
  name: string;
  sector: string | null;
  currency: string;
  weightPct: number;
  beta: number | null;
  compositeScore: number | null;
  modelVerdict: string;
  moatScore: number | null;
  growthLabel: string | null;
  peRatio: number | null;
  pegRatio: number | null;
  evToEbitda: number | null;
  fcfYield: number | null;
  revenueGrowth: number | null;
  analystLongTermGrowth: number | null;
  operatingMargin: number | null;
  returnOnEquity: number | null;
  debtToEquity: number | null;
  targetUpside: number | null;
  earningsBeats: string | null;
  nextEarnings: string | null;
  navNote: string | null; // za holding kompanije (Aker, Investor): poslednji NAV i diskont/premija
}

export interface DeepPortfolioInput {
  totalBeta: number | null;
  positions: { name: string; category: string; weightPct: number; region: string | null; stance2027?: string | null; headline?: string | null; action?: string | null }[];
}

export interface ScenarioOut {
  probability: "niska" | "umerena" | "visoka";
  what: string;
  drivers: string;
  returnRange: string; // ilustrativan raspon ukupnog prinosa u 2027 sa pretpostavkama
}

export interface ArgumentSide {
  argument: string;
  evidence: "jak" | "umeren" | "slab"; // koliko je argument potkrepljen dokazima iz ulaza
}

export interface ArgumentBalance {
  bullCase: ArgumentSide[];
  bearCase: ArgumentSide[];
  stronger: "Jači su bull (rast) argumenti" | "Jači su bear (pad) argumenti" | "Približna ravnoteža";
  margin: "jasna prednost" | "blaga prednost" | "tesno";
  reasoning: string;
}

export type PositionAction = "Dokupi postepeno" | "Zadrži" | "Zadrži, ne dokupljuj" | "Smanji";

export interface PositionConclusion {
  action: PositionAction;
  llmAction: PositionAction; // šta je AI predložio pre primene pravila izloženosti
  ruleNote: string | null;
  reasoning: string;
  sizingNote: string; // npr. okvirni ciljni udeo ili uslov za promenu
}

export interface DeepCompanyOut {
  ticker: string;
  headline: string;
  plainSummary: string; // jednostavnim rečima, za čitaoca sa osnovnim znanjem iz finansija
  glossary: { term: string; meaning: string }[];
  argumentBalance: ArgumentBalance;
  dataGaps: string; // šta nedostaje ili je nesigurno u ovoj proceni
  currentSituation: string;
  priceDrivers: { driver: string; effect: "podiže cenu" | "spušta cenu" | "neutralno"; explanation: string; basis: "vesti" | "podaci" | "tumačenje" }[];
  valuationView: string;
  thesis2027: string;
  bull: ScenarioOut;
  base: ScenarioOut;
  bear: ScenarioOut;
  catalysts: string[];
  risks: string[];
  stance2027: "pozitivan" | "neutralan" | "oprezan";
  conclusion: PositionConclusion;
  confidence: "niska" | "umerena" | "visoka";
  monitor: string;
  priceFacts: string; // izračunate promene cene iz Yahoo-a (nije AI)
}

export interface DeepPortfolioOut {
  marketNow: string; // tržišna slika sada
  plainSummary: string;
  summary: string;
  overallConclusion: string;
  argumentBalance: ArgumentBalance;
  macroScenarios: { label: string; probability: "niska" | "umerena" | "visoka"; what: string; portfolioImpact: string }[];
  returnDrivers: string[];
  concentrationAndRisk: string;
  fundsOutlook: string;
  keyDates: string[];
  confidence: "niska" | "umerena" | "visoka";
}

export type DeepOutcome<T> = { status: "ok"; generatedAt: string; data: T } | { status: "unavailable"; reason: string };

const PROB = { type: "string", enum: ["niska", "umerena", "visoka"] } as const;
const SIDE = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["argument", "evidence"],
    properties: {
      argument: { type: "string", description: "Jedan konkretan argument, 1-2 rečenice, sa brojem iz ulaza kad postoji." },
      evidence: { type: "string", enum: ["jak", "umeren", "slab"], description: "jak = potkrepljeno brojevima ili više nezavisnih izvora iz ulaza; umeren = delimično potkrepljeno; slab = pretpostavka ili tumačenje." },
    },
  },
} as const;

const ARGUMENT_BALANCE = {
  type: "object",
  additionalProperties: false,
  required: ["bullCase", "bearCase", "stronger", "margin", "reasoning"],
  description: "Pošteno vaganje argumenata za rast (bull) i za pad (bear), i ocena čiji su argumenti jači.",
  properties: {
    bullCase: { ...SIDE, description: "3-4 najjača argumenta ZA rast." },
    bearCase: { ...SIDE, description: "3-4 najjača argumenta ZA pad ili oprez." },
    stronger: { type: "string", enum: ["Jači su bull (rast) argumenti", "Jači su bear (pad) argumenti", "Približna ravnoteža"] },
    margin: { type: "string", enum: ["jasna prednost", "blaga prednost", "tesno"] },
    reasoning: { type: "string", description: "3-5 rečenica: koji argumenti su presudni i ZAŠTO nadjačavaju drugu stranu. Vagaj KVALITET dokaza, ne broj argumenata; navedi šta bi moralo da se desi da druga strana pobedi." },
  },
} as const;

const SCENARIO = {
  type: "object",
  additionalProperties: false,
  required: ["probability", "what", "drivers", "returnRange"],
  properties: {
    probability: PROB,
    what: { type: "string", description: "2-3 rečenice: šta se dešava sa kompanijom u ovom scenariju." },
    drivers: { type: "string", description: "Šta konkretno pokreće ovaj scenario (zarada, marže, kamate, regulativa, potražnja...)." },
    returnRange: { type: "string", description: "Ilustrativan raspon ukupnog prinosa akcije u 2027 (npr. „+8% do +18%“) sa navedenim pretpostavkama o zaradi i multiplikatoru, izvedenim isključivo iz dostavljenih brojeva. Ako to nije moguće, piši „nije moguće proceniti iz dostupnih podataka“." },
  },
} as const;

const COMPANY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["companies"],
  properties: {
    companies: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ticker", "headline", "plainSummary", "glossary", "currentSituation", "priceDrivers", "valuationView", "thesis2027", "bull", "base", "bear", "catalysts", "risks", "stance2027", "conclusion", "argumentBalance", "dataGaps", "confidence", "monitor"],
        properties: {
          ticker: { type: "string" },
          headline: { type: "string", description: "Jedna rečenica: glavna poruka o kompaniji danas." },
          plainSummary: { type: "string", description: "3-4 rečenice JEDNOSTAVNIM rečima, bez stručnih izraza: šta je ovo za kompaniju, kako joj ide, zašto je cena ovakva i šta se očekuje u 2027." },
          glossary: {
            type: "array",
            description: "2-4 stručna izraza koje si upotrebio u ovoj analizi (npr. P/E, FCF, marža, beta, PEG), svaki sa objašnjenjem od jedne rečenice na jeziku početnika, vezano za OVU kompaniju (sa njenim brojem).",
            items: { type: "object", additionalProperties: false, required: ["term", "meaning"], properties: { term: { type: "string" }, meaning: { type: "string" } } },
          },
          currentSituation: { type: "string", description: "5-8 rečenica: šta se trenutno dešava sa kompanijom (poslovanje, rezultati, proizvodi, regulativa, vesti iz ulaza). Prvo činjenice iz ulaza, zatim tumačenje, jasno razdvojeno." },
          priceDrivers: {
            type: "array",
            description: "3-5 UZROKA zašto je cena ovakva i zašto se kretala kako jeste (poslednji mesec, tri meseca, od početka godine), povezano sa dostavljenim promenama cene.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["driver", "effect", "explanation", "basis"],
              properties: {
                driver: { type: "string", description: "Naziv uzroka, do 8 reči." },
                effect: { type: "string", enum: ["podiže cenu", "spušta cenu", "neutralno"] },
                explanation: { type: "string", description: "2-3 rečenice: mehanizam (zašto to pomera cenu)." },
                basis: { type: "string", enum: ["vesti", "podaci", "tumačenje"], description: "vesti = navedeno u dostavljenim naslovima; podaci = vidi se iz dostavljenih brojeva; tumačenje = tvoj zaključak." },
              },
            },
          },
          valuationView: { type: "string", description: "2-3 rečenice: da li je cena razumna u odnosu na rast, marže i istoriju, sa brojevima iz ulaza." },
          thesis2027: { type: "string", description: "5-8 rečenica: teza za 2027 — kuda zarada i cena verovatno idu i zašto; šta mora da se desi da teza važi." },
          bull: SCENARIO,
          base: SCENARIO,
          bear: SCENARIO,
          catalysts: { type: "array", items: { type: "string" }, description: "2-4 događaja koji mogu pomeriti cenu (sa vremenom ako je poznato iz ulaza)." },
          risks: { type: "array", items: { type: "string" }, description: "2-4 konkretna rizika." },
          stance2027: { type: "string", enum: ["pozitivan", "neutralan", "oprezan"] },
          conclusion: {
            type: "object",
            additionalProperties: false,
            required: ["action", "reasoning", "sizingNote"],
            description: "Zaključak o poziciji: šta u portfoliju raditi sa ovom pozicijom, na osnovu cele analize iznad i udela pozicije u portfoliju.",
            properties: {
              action: { type: "string", enum: ["Dokupi postepeno", "Zadrži", "Zadrži, ne dokupljuj", "Smanji"] },
              reasoning: { type: "string", description: "3-5 rečenica: zašto baš ovo, spajanjem uzroka cene, valuacije, izgleda za 2027 i mesta pozicije u portfoliju (udeo, koncentracija)." },
              sizingNote: { type: "string", description: "1-2 rečenice: okvirni ciljni udeo ili uslov pod kojim bi zaključak promenio (konkretan podatak ili događaj)." },
            },
          },
          argumentBalance: ARGUMENT_BALANCE,
          dataGaps: { type: "string", description: "1-2 rečenice: šta nedostaje ili je nesigurno u ovoj proceni (npr. malo vesti, zastareli podaci, neizvesna uzročnost kretanja cene)." },
          confidence: PROB,
          monitor: { type: "string", description: "Jedna rečenica: koji podatak ili događaj najviše menja procenu." },
        },
      },
    },
  },
} as const;

const PORTFOLIO_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["marketNow", "plainSummary", "summary", "overallConclusion", "argumentBalance", "macroScenarios", "returnDrivers", "concentrationAndRisk", "fundsOutlook", "keyDates", "confidence"],
  properties: {
    marketNow: { type: "string", description: "4-6 rečenica: tržišna slika SADA (indeksi, kamate, VIX, nafta, kruna, sa brojevima iz ulaza) i šta tržište trenutno uračunava; razdvoji činjenice od tumačenja." },
    plainSummary: { type: "string", description: "3-5 rečenica JEDNOSTAVNIM rečima, bez stručnih izraza: gde je portfolio sada, šta ga najviše pokreće i šta se očekuje u 2027." },
    summary: { type: "string", description: "5-7 rečenica: stručna procena kuda ide ovaj portfolio u 2027 i šta ga najviše određuje." },
    overallConclusion: { type: "string", description: "4-6 rečenica: ukupni zaključak o portfoliju na osnovu zaključaka o pojedinačnim pozicijama — gde dodati, šta ne dirati, gde smanjiti, i redosled prioriteta; poštuj udele i koncentraciju." },
    macroScenarios: {
      type: "array",
      description: "Tačno tri makro scenarija za 2027 (osnovni, povoljan, nepovoljan) i šta bi svaki značio za OVAJ portfolio.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "probability", "what", "portfolioImpact"],
        properties: { label: { type: "string", enum: ["Osnovni", "Povoljan", "Nepovoljan"] }, probability: PROB, what: { type: "string" }, portfolioImpact: { type: "string", description: "Koje pozicije profitiraju a koje trpe, i okvirno koliko." } },
      },
    },
    returnDrivers: { type: "array", items: { type: "string" }, description: "3-5 stvari koje će najviše odrediti prinos portfolija u 2027." },
    argumentBalance: ARGUMENT_BALANCE,
    concentrationAndRisk: { type: "string", description: "3-4 rečenice: koncentracija (npr. SAD tehnologija, pojedinačne pozicije), valutni rizik (NOK naspram USD/SEK) i beta." },
    fundsOutlook: { type: "string", description: "3-4 rečenice: izgledi za fondove u portfoliju (Azija, tržišta u razvoju, Norveška, globalno) u 2027." },
    keyDates: { type: "array", items: { type: "string" }, description: "Poznati datumi ili događaji u narednih 6-12 meseci iz ulaza (izveštaji, sastanci centralnih banaka); ne izmišljaj datume." },
    confidence: PROB,
  },
} as const;

const COMMON_RULES = `Pišeš na srpskom jeziku (latinica). Čitalac je privatni investitor iz Norveške sa znanjem iz OSNOVA finansija (zna šta je akcija, dividenda, P/E, marža), ali nije profesionalac. Piši opširno i temeljno, ali razumljivo: svaki stručniji izraz (npr. PEG, EV/EBITDA, FCF prinos, beta, moat, multiplikator, NAV) objasni u pola rečenice kad ga prvi put upotrebiš, uz konkretan broj kompanije. Ne uprošćavaj zaključke, samo jezik. Investitor ulaže dugoročno i želi KVALITETNE I OBJEKTIVNE procene, ne prepričavanje vesti i ne navijanje.

OBJEKTIVNOST (važi uvek):
- Razdvoji činjenice (brojevi i naslovi iz ulaza) od mišljenja (procene analitičara) i od tvog tumačenja. Označi šta je šta.
- Uzročnost kretanja cene retko je sigurna: kad objašnjavaš zašto je cena pala ili porasla, reci koliko si siguran i koji su alternativni razlozi. Ne izmišljaj jedno "pravo" objašnjenje.
- Ne ekstrapoliraj nedavno kretanje cene u budućnost. Kompanija koja je rasla nije zbog toga bolja, a koja je pala nije zbog toga jeftina.
- Procene analitičara i ciljne cene tretiraj sa oprezom: analitičari su u proseku optimističniji od ishoda. Ne uzimaj ih kao činjenicu.
- Za svaku kompaniju (i za ceo portfolio) iskreno izvaži argumente za rast (bull) i za pad (bear) i oceni čiji su JAČI, vagajući kvalitet dokaza a ne broj argumenata. Ocena mora biti u skladu sa zaključkom o poziciji i pogledom za 2027; ako nije, objasni zašto. Uvek navedi šta nedostaje ili je nesigurno u proceni. Ako dokazi nisu dovoljni, reci da je zaključak slab, umesto da deluješ sigurno.
- Pozitivni i negativni scenariji moraju biti jednako ozbiljno razrađeni; ne umanjuj rizike i ne preuveličavaj prilike.

Pravila:
- Oslanjaj se na dostavljene brojeve (promene cene, fundamenti, multiplikatori, procene analitičara) i naslove vesti. Ne izmišljaj brojeve, datume, vesti, izjave ni rezultate. Za svaki uzrok označi da li dolazi iz vesti, iz podataka ili je tvoje tumačenje.
- Buduće procene su verovatnoće, ne sigurnosti: nijedan scenario nema 100%, a "visoka" pouzdanost samo kad se više nezavisnih signala slaže. Scenariji treba da budu međusobno različiti i realni (osnovni najverovatniji; povoljan i nepovoljan sa jasnim uzrokom).
- Raspon prinosa u 2027 je ilustracija izvedena iz dostavljenih brojeva (rast zarade, multiplikator, dividenda), uz navedene pretpostavke; nije predviđanje cene.
- Ne daješ garancije ni lični finansijski savet; daješ analizu i procenu smera.`;

const COMPANY_SYSTEM = `Ti si iskusan analitičar akcija koji piše detaljnu analizu kompanija iz portfolija privatnog investitora.

${COMMON_RULES}
- Objasni ZAŠTO je cena ovakva: poveži kretanje cene (1M, 3M, od početka godine, 1G, naspram S&P 500) sa uzrocima: rezultati, prognoze, kamate i makro, rotacija sektora, regulativa, valuacija, vesti. Ako je kompanija pala dok je tržište raslo (ili obrnuto), objasni zašto.
- Za svaku kompaniju daj tezu za 2027 i tri scenarija. Za holding kompanije (Aker, Investor) osnova je NAV i diskont, ne P/E.
- Za svaku poziciju daj ZAKLJUČAK: Dokupi postepeno / Zadrži / Zadrži, ne dokupljuj / Smanji. Zaključak mora da proistekne iz cele analize (uzroci cene, valuacija, izgledi za 2027) I iz mesta pozicije u portfoliju. Investitor ne želi da postane preizložen nijednoj kompaniji i trenutno aktivno smanjuje izloženost Microsoftu: pozicija sa velikim udelom ne sme biti "Dokupi", a atraktivna cena ne poništava problem koncentracije. "Dokupi postepeno" samo za pozicije sa malim ili umerenim udelom i jasno pozitivnim izgledima.
- Vrati tačno po jedan unos za svaku dostavljenu kompaniju, sa istim tikerom.`;

const PORTFOLIO_SYSTEM = `Ti si portfolio strateg koji piše procenu za 2027 za konkretan portfolio privatnog investitora.

${COMMON_RULES}
- Poveži makro (kamate, inflacija, dolar i kruna, energija, Kina, geopolitika) sa konkretnim pozicijama i fondovima. Navedi koje pozicije najviše zavise od kojih faktora.
- Tri makro scenarija (osnovni, povoljan, nepovoljan) sa verovatnoćama koje zajedno daju približno 100%.
- Tržišnu sliku sada (marketNow) napiši na osnovu dostavljenih brojeva i vesti, jasno razdvajajući činjenice od tumačenja.
- Ukupni zaključak mora da se osloni na zaključke o pojedinačnim pozicijama koji su dati uz svaku poziciju, i da poštuje koncentraciju.`;

// ----------------------------------------------------------- cene iz Yahoo-a

interface Bars { ts: number[]; close: number[] }

async function chart1y(symbol: string): Promise<Bars | null> {
  try {
    const json = await fetchUpstream((crumb) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d&crumb=${encodeURIComponent(crumb)}`, false, 600);
    const r = json?.chart?.result?.[0];
    const ts: number[] = r?.timestamp ?? [];
    const cl: (number | null)[] = r?.indicators?.quote?.[0]?.close ?? [];
    const out: Bars = { ts: [], close: [] };
    for (let i = 0; i < ts.length; i++) if (cl[i] != null) { out.ts.push(ts[i]); out.close.push(cl[i] as number); }
    return out.close.length > 20 ? out : null;
  } catch {
    return null;
  }
}

interface Changes { m1: number; m3: number; ytd: number | null; y1: number; fromHigh: number; fromLow: number; last: number }

function changes(b: Bars): Changes {
  const n = b.close.length;
  const last = b.close[n - 1];
  const at = (k: number) => b.close[Math.max(0, n - 1 - k)];
  const yStart = Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000;
  const yi = b.ts.findIndex((t) => t >= yStart);
  return {
    m1: last / at(21) - 1,
    m3: last / at(63) - 1,
    ytd: yi >= 0 ? last / b.close[yi] - 1 : null,
    y1: last / b.close[0] - 1,
    fromHigh: last / Math.max(...b.close) - 1,
    fromLow: last / Math.min(...b.close) - 1,
    last,
  };
}

const fp = (x: number | null) => (x == null ? "n/a" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`);

function priceFactsLine(c: Changes, spx: Changes | null): string {
  const rel = spx ? ` | S&P 500: 1M ${fp(spx.m1)}, 3M ${fp(spx.m3)}, YTD ${fp(spx.ytd)}, 1G ${fp(spx.y1)}` : "";
  return `1M ${fp(c.m1)}, 3M ${fp(c.m3)}, od početka godine ${fp(c.ytd)}, 1 god. ${fp(c.y1)}; ${fp(c.fromHigh)} od 52-ned. maksimuma, ${fp(c.fromLow)} od 52-ned. minimuma${rel}`;
}

const pc = (x: number | null, d = 1) => (x == null ? "n/a" : `${(x * 100).toFixed(d)}%`);
const nm = (x: number | null, d = 1) => (x == null ? "n/a" : x.toFixed(d));

// Pravila izloženosti koja AI ne može da zaobiđe (isti pragovi kao Balans portfelja: 12% i 20%).
export function applyExposureRules(action: PositionAction, weightPct: number): { action: PositionAction; note: string | null } {
  if (weightPct > 20 && (action === "Dokupi postepeno" || action === "Zadrži")) {
    return { action: "Zadrži, ne dokupljuj", note: `pozicija je ${weightPct.toFixed(1)}% portfolija (preko 20%) — dokup se ne predlaže zbog koncentracije` };
  }
  if (weightPct > 12 && action === "Dokupi postepeno") {
    return { action: "Zadrži, ne dokupljuj", note: `pozicija je ${weightPct.toFixed(1)}% portfolija (preko 12%) — dokup se ne predlaže zbog izloženosti` };
  }
  return { action, note: null };
}

// ----------------------------------------------------------------- kompanije

export async function analyzeCompanies(companies: DeepCompanyInput[]): Promise<DeepOutcome<{ companies: DeepCompanyOut[] }>> {
  if (!resolveApiKey()) return { status: "unavailable", reason: diagnoseMissingKey() };
  try {
    const [market, mFeeds, spxBars, bars, cNews] = await Promise.all([
      marketLines(),
      Promise.all(MARKET_QUERIES.slice(0, 6).map((q) => fetchGoogleNewsFeed(q, q, q).catch(() => [] as FeedItem[]))),
      chart1y("^GSPC"),
      Promise.all(companies.map((c) => chart1y(c.ticker))),
      Promise.all(companies.map((c) => companyNews(c))),
    ]);
    const spx = spxBars ? changes(spxBars) : null;
    const marketNews = dedupeAndSort(recent(mFeeds.flat(), 10)).slice(0, 30);
    const facts = companies.map((c, i) => (bars[i] ? priceFactsLine(changes(bars[i] as Bars), spx) : "nisu dostupne"));

    const text = companies
      .map((c, i) =>
        [
          `### ${c.name} (${c.ticker})${c.sector ? ` — ${c.sector}` : ""}`,
          `Udeo u portfoliju: ${c.weightPct.toFixed(1)}% | beta ${nm(c.beta, 2)} | valuta ${c.currency}`,
          `Promene cene: ${facts[i]}`,
          `Model sajta: skor ${nm(c.compositeScore)}/5, sud: ${c.modelVerdict}, moat ${c.moatScore ?? "n/a"}/10, rast: ${c.growthLabel ?? "n/a"}`,
          `Multiplikatori: P/E ${nm(c.peRatio)}, PEG ${nm(c.pegRatio, 2)}, EV/EBITDA ${nm(c.evToEbitda)}, FCF prinos ${pc(c.fcfYield)}`,
          `Rast i profitabilnost: prihodi ${pc(c.revenueGrowth)}, analitičarska procena dugoročnog rasta ${pc(c.analystLongTermGrowth)}, operativna marža ${pc(c.operatingMargin)}, ROE ${pc(c.returnOnEquity)}, dug/kapital ${nm(c.debtToEquity)}`,
          `Analitičari: cilj ${c.targetUpside == null ? "n/a" : `${c.targetUpside >= 0 ? "+" : ""}${pc(c.targetUpside, 0)}`} naspram trenutne cene; zarada: ${c.earningsBeats ?? "n/a"}; sledeći izveštaj: ${c.nextEarnings ?? "n/a"}`,
          c.navNote ? `Holding kompanija: ${c.navNote}` : "",
          cNews[i].length ? `Vesti (poslednjih 21 dan):\n${cNews[i].map(fmtItem).join("\n")}` : "Vesti: nema dostupnih naslova u poslednjih 21 dan.",
        ]
          .filter(Boolean)
          .join("\n")
      )
      .join("\n\n");

    const user = `Napravi detaljnu analizu sledećih kompanija iz portfolija: šta se trenutno dešava, zašto su cene ovakve, i verovatan razvoj u 2027.

TRŽIŠNI PODACI:
${market || "nisu dostupni"}

VESTI O TRŽIŠTU (poslednjih 10 dana):
${marketNews.length ? marketNews.map(fmtItem).join("\n") : "nema dostupnih vesti"}

KOMPANIJE:
${text}`;

    const raw = await callClaude<{ companies: Array<Omit<DeepCompanyOut, "priceFacts" | "conclusion"> & { conclusion: { action: PositionAction; reasoning: string; sizingNote: string } }> }>(COMPANY_SYSTEM, COMPANY_SCHEMA, "high", user);
    const byTicker = new Map(raw.companies.map((c) => [c.ticker.toUpperCase(), c]));
    const out: DeepCompanyOut[] = [];
    companies.forEach((c, i) => {
      const r = byTicker.get(c.ticker.toUpperCase());
      if (r) {
        const { action, note } = applyExposureRules(r.conclusion.action, c.weightPct);
        out.push({ ...r, ticker: c.ticker, priceFacts: facts[i], conclusion: { action, llmAction: r.conclusion.action, ruleNote: note, reasoning: r.conclusion.reasoning, sizingNote: r.conclusion.sizingNote } });
      }
    });
    if (out.length === 0) throw new Error("Model nije vratio analizu");
    return { status: "ok", generatedAt: new Date().toISOString(), data: { companies: out } };
  } catch (e) {
    return { status: "unavailable", reason: describeClaudeError(e) };
  }
}

// ----------------------------------------------------------------- portfolio

export async function analyzePortfolio(p: DeepPortfolioInput): Promise<DeepOutcome<DeepPortfolioOut>> {
  if (!resolveApiKey()) return { status: "unavailable", reason: diagnoseMissingKey() };
  try {
    const [market, mFeeds] = await Promise.all([
      marketLines(),
      Promise.all(MARKET_QUERIES.map((q) => fetchGoogleNewsFeed(q, q, q).catch(() => [] as FeedItem[]))),
    ]);
    const marketNews = dedupeAndSort(recent(mFeeds.flat(), 10)).slice(0, 50);
    const posText = p.positions
      .map((x) => `- ${x.name} (${x.category}${x.region ? `, ${x.region}` : ""}) ${x.weightPct.toFixed(1)}%${x.stance2027 ? ` — pogled za 2027: ${x.stance2027}` : ""}${x.action ? ` — zaključak o poziciji: ${x.action}` : ""}${x.headline ? ` — ${x.headline}` : ""}`)
      .join("\n");
    const user = `Napiši procenu za 2027 za ovaj portfolio.

PORTFOLIO (ukupna beta ${nm(p.totalBeta, 2)}):
${posText}

TRŽIŠNI PODACI:
${market || "nisu dostupni"}

VESTI O TRŽIŠTU (poslednjih 10 dana):
${marketNews.length ? marketNews.map(fmtItem).join("\n") : "nema dostupnih vesti"}`;
    const data = await callClaude<DeepPortfolioOut>(PORTFOLIO_SYSTEM, PORTFOLIO_SCHEMA, "high", user);
    return { status: "ok", generatedAt: new Date().toISOString(), data };
  } catch (e) {
    return { status: "unavailable", reason: describeClaudeError(e) };
  }
}
