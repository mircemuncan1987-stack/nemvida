// Sveobuhvatni finansijski model za američke i evropske akcije.
//
// Prati istu filozofiju kao lib/qualitative.ts i lib/valuation.ts: svaka
// dimenzija se izvodi iz merljivih podataka sa fiksnim, unapred određenim
// pragovima — nema slobodnog AI teksta niti subjektivnih ocena koje se ne
// mogu proveriti iz podataka. Kad podatak nedostaje, to se jasno kaže umesto
// da se nagađa.

// ---------- Konsenzus preporuka analitičara (kontekst pre otvaranja pozicije) ----------

export interface RecommendationCounts {
  strongBuy: number;
  buy: number;
  hold: number;
  sell: number;
  strongSell: number;
}

export interface RecommendationSummary {
  label: string;
  score: number; // 1 (snažna kupovina) - 5 (snažna prodaja)
  total: number;
  counts: RecommendationCounts;
}

// Vraća strukturovan rezultat (ne gotov tekst) da bi prikaz mogao da bude
// vizuelan (traka + legenda) umesto jedne guste rečenice koja nabraja svih
// pet brojeva — isti podatak, čitljiviji format.
export function summarizeRecommendation(rec: RecommendationCounts | null): RecommendationSummary | null {
  if (!rec) return null;
  const total = rec.strongBuy + rec.buy + rec.hold + rec.sell + rec.strongSell;
  if (total === 0) return null;
  const score = (rec.strongBuy * 1 + rec.buy * 2 + rec.hold * 3 + rec.sell * 4 + rec.strongSell * 5) / total;
  const label = score <= 1.8 ? "Snažna kupovina" : score <= 2.6 ? "Kupovina" : score <= 3.4 ? "Držanje" : score <= 4.2 ? "Prodaja" : "Snažna prodaja";
  return { label, score, total, counts: rec };
}

export interface YearlyFinancials {
  label: string; // npr. "2021", ili "Pre 3 god." ako godina nije dostupna
  revenue: number | null;
  netIncome: number | null; // PAT
  operatingIncome: number | null;
  totalEquity: number | null;
  totalDebt: number | null;
  fcf: number | null;
}

function cagr(first: number, last: number, years: number): number | null {
  if (first <= 0 || last <= 0 || years <= 0) return null;
  return Math.pow(last / first, 1 / years) - 1;
}

function countDirectional(values: number[]): { up: number; down: number; total: number } {
  let up = 0;
  let down = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] > values[i - 1]) up++;
    else if (values[i] < values[i - 1]) down++;
  }
  return { up, down, total: values.length - 1 };
}

// ---------- Prompt: Deep Financial Breakdown ----------

export interface FinancialBreakdownResult {
  rows: YearlyFinancials[];
  revenueCagr: number | null;
  patCagr: number | null;
  verdict: "jača" | "slabija" | "mešovita" | "nedovoljno podataka";
  detail: string;
}

export function buildFinancialBreakdown(rows: YearlyFinancials[]): FinancialBreakdownResult {
  const revenues = rows.map((r) => r.revenue).filter((v): v is number => v != null);
  const netIncomes = rows.map((r) => r.netIncome).filter((v): v is number => v != null);
  const debts = rows.map((r) => r.totalDebt).filter((v): v is number => v != null);
  const fcfs = rows.map((r) => r.fcf).filter((v): v is number => v != null);

  if (revenues.length < 2 && netIncomes.length < 2) {
    return {
      rows,
      revenueCagr: null,
      patCagr: null,
      verdict: "nedovoljno podataka",
      detail: "Nema dovoljno istorijskih godišnjih izveštaja za ovaj tiker da bi se izračunao trend.",
    };
  }

  const revenueCagr = revenues.length >= 2 ? cagr(revenues[0], revenues[revenues.length - 1], revenues.length - 1) : null;
  const patCagr = netIncomes.length >= 2 ? cagr(netIncomes[0], netIncomes[netIncomes.length - 1], netIncomes.length - 1) : null;

  let points = 0;
  const parts: string[] = [];
  if (revenueCagr != null) {
    parts.push(`CAGR prihoda ${(revenueCagr * 100).toFixed(1)}%`);
    points += revenueCagr > 0 ? 1 : -1;
  }
  if (patCagr != null) {
    parts.push(`CAGR neto dobiti (PAT) ${(patCagr * 100).toFixed(1)}%`);
    points += patCagr > 0 ? 1 : -1;
  }
  if (debts.length >= 2) {
    const debtTrend = countDirectional(debts);
    if (debtTrend.total > 0) {
      const growingDebt = debtTrend.up > debtTrend.down;
      const debtCagr = cagr(debts[0], debts[debts.length - 1], debts.length - 1);
      parts.push(`Dug ${growingDebt ? "raste" : "opada ili je stabilan"}${debtCagr != null ? ` (CAGR ${(debtCagr * 100).toFixed(1)}%)` : ""}`);
      points += growingDebt ? -1 : 1;
    }
  }
  if (fcfs.length >= 2) {
    const fcfTrend = countDirectional(fcfs);
    if (fcfTrend.total > 0) {
      const growingFcf = fcfTrend.up >= fcfTrend.down;
      const fcfCagr = cagr(fcfs[0], fcfs[fcfs.length - 1], fcfs.length - 1);
      parts.push(`Slobodan novčani tok ${growingFcf ? "raste" : "opada"}${fcfCagr != null ? ` (CAGR ${(fcfCagr * 100).toFixed(1)}%)` : ""}`);
      points += growingFcf ? 1 : -1;
    }
  }

  const verdict: FinancialBreakdownResult["verdict"] = points > 0 ? "jača" : points < 0 ? "slabija" : "mešovita";
  return { rows, revenueCagr, patCagr, verdict, detail: parts.join(", ") || "Nedovoljno podataka za sve pokazatelje." };
}

// ---------- Prompt: Competitive Moat Analysis (objektivni proxy) ----------

export interface MoatInputs {
  grossMargin: number | null; // trenutna (TTM) vrednost — Yahoo ne pruža pouzdanu godišnju istoriju ovog pokazatelja
  operatingMargins: number | null;
  returnOnInvestedCapitalProxy: number | null; // ROE korišćen kao proxy za ROIC kad ROIC nije dostupan
  wacc: number | null;
  marketCap: number | null;
}

export interface MoatResult {
  score: number; // 1-10
  detail: string;
}

export function scoreMoat(inputs: MoatInputs): MoatResult {
  let score = 5;
  const parts: string[] = [];

  if (inputs.grossMargin != null && Number.isFinite(inputs.grossMargin)) {
    parts.push(`Bruto marža ${(inputs.grossMargin * 100).toFixed(1)}%`);
    if (inputs.grossMargin > 0.4) score += 1;
    if (inputs.grossMargin > 0.6) score += 1;
    if (inputs.grossMargin < 0.2) score -= 1;
  } else {
    parts.push("Bruto marža nije dostupna za ovaj tiker.");
  }

  if (inputs.operatingMargins != null) {
    parts.push(`Operativna marža ${(inputs.operatingMargins * 100).toFixed(1)}%`);
    if (inputs.operatingMargins > 0.2) score += 1;
    else if (inputs.operatingMargins < 0.05) score -= 1;
  }

  if (inputs.returnOnInvestedCapitalProxy != null && inputs.wacc != null) {
    const spread = inputs.returnOnInvestedCapitalProxy - inputs.wacc;
    parts.push(`ROE−WACC spread ${(spread * 100).toFixed(1)}p.p.`);
    if (spread > 0.1) score += 1;
    else if (spread < 0) score -= 2;
  }

  score = Math.max(1, Math.min(10, Math.round(score)));
  return {
    score,
    detail:
      parts.join(", ") +
      ". Ovo je objektivni proxy (marže i prinos na kapital u odnosu na cenu kapitala) — ne meri direktno brend, distribuciju ili troškove prelaska, jer ti podaci nisu merljivi iz finansijskih izveštaja.",
  };
}

// ---------- Stručno obrazloženje moat ocene (isti pragovi kao scoreMoat, samo prevedeni u poslovni jezik) ----------
//
// scoreMoat gore daje BROJ (1-10) iz zbira bodova — ova funkcija taj isti
// broj objašnjava rečenicama koje imenuju VRSTU ekonomske prednosti na koju
// svaki merljivi signal ukazuje (cenovna moć, ekonomija obima, prinos iznad
// cene kapitala, pravac kretanja) — umesto da samo ispiše "bruto marža X%,
// WACC Y%". I dalje su to fiksni, dokumentovani pragovi nad merljivim
// podacima, ne slobodna subjektivna procena — samo čitljivije formulisano.
export interface MoatNarrativeInputs {
  moatScore: number; // 1-10, iz scoreMoat
  grossMargin: number | null;
  operatingMargins: number | null;
  returnOnEquity: number | null; // proxy za ROIC
  wacc: number | null;
  direction: "širi se" | "stabilan" | "sužava se" | "nepoznato";
  marketCap: number | null;
  sector: string | null;
}

export interface MoatNarrative {
  headline: string;
  reasons: string[];
}

// Bodovni doprinos svakog faktora — ISTA aritmetika kao scoreMoat (marže +1/
// +1/-1, operativna marža +1/-1, ROE-WACC spread +1/-2) — koristi se da se
// imenuje koji je faktor NAJVIŠE doprineo/oduzeo od konačne ocene ove
// konkretne kompanije, umesto da se nabroje svi faktori bez hijerarhije.
function moatFactorContribution(inputs: MoatNarrativeInputs): { factor: string; points: number } | null {
  const contributions: { factor: string; points: number }[] = [];
  if (inputs.grossMargin != null) {
    let points = 0;
    if (inputs.grossMargin > 0.4) points += 1;
    if (inputs.grossMargin > 0.6) points += 1;
    if (inputs.grossMargin < 0.2) points -= 1;
    contributions.push({ factor: "bruto marža (cenovna moć)", points });
  }
  if (inputs.operatingMargins != null) {
    contributions.push({ factor: "operativna marža (ekonomija obima)", points: inputs.operatingMargins > 0.2 ? 1 : inputs.operatingMargins < 0.05 ? -1 : 0 });
  }
  if (inputs.returnOnEquity != null && inputs.wacc != null) {
    const spread = inputs.returnOnEquity - inputs.wacc;
    contributions.push({ factor: "prinos na kapital iznad cene kapitala", points: spread > 0.1 ? 1 : spread < 0 ? -2 : 0 });
  }
  const nonZero = contributions.filter((c) => c.points !== 0);
  if (!nonZero.length) return null;
  return nonZero.reduce((max, c) => (Math.abs(c.points) > Math.abs(max.points) ? c : max));
}

export function buildMoatNarrative(inputs: MoatNarrativeInputs): MoatNarrative {
  const reasons: string[] = [];
  const roicSpread = inputs.returnOnEquity != null && inputs.wacc != null ? inputs.returnOnEquity - inputs.wacc : null;
  const sectorGrossMedian = getSectorGrossMarginMedian(inputs.sector);
  const sectorOpMedian = getSectorOperatingMarginMedian(inputs.sector);

  if (inputs.grossMargin != null) {
    const gm = inputs.grossMargin * 100;
    if (sectorGrossMedian != null) {
      // Poređenje sa TIPIČNOM maržom baš za taj sektor — 45% je osrednje za
      // softver, a izuzetno za maloprodaju, pa fiksan prag za sve industrije
      // ne bi imao smisla.
      const diffPts = (inputs.grossMargin - sectorGrossMedian) * 100;
      const sectorLabel = `${inputs.sector} (tipično ~${(sectorGrossMedian * 100).toFixed(0)}%)`;
      if (diffPts > 15) {
        reasons.push(`Bruto marža od ${gm.toFixed(1)}% je ${diffPts.toFixed(0)} procentnih poena iznad tipične marže za sektor ${sectorLabel} — kompanija ostvaruje jasno natprosečnu cenovnu moć u odnosu na direktnu konkurenciju iz iste industrije, ne samo u odnosu na tržište uopšte.`);
      } else if (diffPts < -15) {
        reasons.push(`Bruto marža od ${gm.toFixed(1)}% je ${Math.abs(diffPts).toFixed(0)} procentnih poena ISPOD tipične marže za sektor ${sectorLabel} — čak i ako brojka deluje solidno u apsolutnom smislu, u odnosu na konkurenciju iz iste industrije je slabija.`);
      } else {
        reasons.push(`Bruto marža od ${gm.toFixed(1)}% je blizu tipične marže za sektor ${sectorLabel} — nema izražene razlike u cenovnoj moći u odnosu na direktnu konkurenciju.`);
      }
    } else if (inputs.grossMargin > 0.6) {
      reasons.push(`Bruto marža od ${gm.toFixed(1)}% je izuzetno visoka za bilo koju industriju — snažan znak da kupci plaćaju za nešto što konkurencija ne može lako da kopira (brend, patentna zaštita, visoki troškovi prelaska na drugog dobavljača).`);
    } else if (inputs.grossMargin < 0.2) {
      reasons.push(`Bruto marža od ${gm.toFixed(1)}% je niska — tipično za komoditizovanu industriju bez značajne cenovne moći nad kupcima.`);
    } else {
      reasons.push(`Bruto marža od ${gm.toFixed(1)}% je osrednja (sektor nije prepoznat za poređenje) — ne ukazuje sama po sebi na izraženu diferencijaciju od konkurencije.`);
    }
  }

  if (inputs.operatingMargins != null) {
    const om = inputs.operatingMargins * 100;
    if (inputs.operatingMargins < 0.05) {
      reasons.push(`Operativna marža od ${om.toFixed(1)}% je niska ili negativna — poslovni model još nije jasno dokazao da može profitabilno da skalira, bez obzira na kvalitet proizvoda.`);
    } else if (sectorOpMedian != null) {
      const diffPts = (inputs.operatingMargins - sectorOpMedian) * 100;
      const sectorLabel = `${inputs.sector} (tipično ~${(sectorOpMedian * 100).toFixed(0)}%)`;
      if (diffPts > 10) {
        reasons.push(`Operativna marža od ${om.toFixed(1)}% je ${diffPts.toFixed(0)} p.p. iznad tipične za sektor ${sectorLabel} — fiksni troškovi se razblažuju bolje nego kod direktne konkurencije, klasičan znak skalabilnijeg poslovnog modela.`);
      } else if (diffPts < -10) {
        reasons.push(`Operativna marža od ${om.toFixed(1)}% je ${Math.abs(diffPts).toFixed(0)} p.p. ispod tipične za sektor ${sectorLabel} — poslovanje je manje operativno efikasno od proseka iste industrije.`);
      }
    } else if (inputs.operatingMargins > 0.2) {
      reasons.push(`Operativna marža od ${om.toFixed(1)}% ukazuje na izraženu ekonomiju obima (sektor nije prepoznat za poređenje) — fiksni troškovi se razblažuju kako prihod raste.`);
    }
  }

  if (roicSpread != null && inputs.returnOnEquity != null && inputs.wacc != null) {
    const roePct = inputs.returnOnEquity * 100;
    const waccPct = inputs.wacc * 100;
    const spreadPts = roicSpread * 100;
    if (roicSpread > 0.1) {
      reasons.push(`Prinos na kapital (ROE ${roePct.toFixed(1)}%) nadmašuje procenjenu cenu kapitala (WACC ${waccPct.toFixed(1)}%) za ${spreadPts.toFixed(1)} procentnih poena — najjači pojedinačni pokazatelj stvarnog ekonomskog jaza: kompanija stvara vrednost daleko iznad onoga što bi tržište kapitala tražilo, a konkurencija očigledno ne uspeva da tu razliku eroduje.`);
    } else if (roicSpread >= 0) {
      reasons.push(`Prinos na kapital (ROE ${roePct.toFixed(1)}%) je tek blago iznad procenjene cene kapitala (WACC ${waccPct.toFixed(1)}%, razlika ${spreadPts.toFixed(1)} p.p.) — granični slučaj, brojevi sami po sebi ne dokazuju ubedljiv jaz.`);
    } else {
      reasons.push(`Prinos na kapital (ROE ${roePct.toFixed(1)}%) je ISPOD procenjene cene kapitala (WACC ${waccPct.toFixed(1)}%, razlika ${spreadPts.toFixed(1)} p.p.) — kompanija trenutno uništava ekonomsku vrednost umesto da je stvara.`);
    }
  }

  if (inputs.direction === "širi se") {
    reasons.push("Operativna marža se širi kroz dostupne godišnje izveštaje — jaz tokom vremena JAČA, ne slabi, što je povoljniji signal od same trenutne visine marže.");
  } else if (inputs.direction === "sužava se") {
    reasons.push("Upozorenje: operativna marža se sužava kroz dostupne godišnje izveštaje — konkurencija verovatno erodira prednost, čak i ako je trenutni nivo marži još uvek relativno visok.");
  }

  if (inputs.marketCap != null && inputs.marketCap > 200e9) {
    reasons.push("Tržišna kapitalizacija preko 200 milijardi ukazuje i na prednosti čistog obima (pregovaračka moć sa dobavljačima, kapacitet za istraživanje i razvoj, distribucija) koje manji konkurenti teško mogu da repliciraju.");
  }

  const dominant = moatFactorContribution(inputs);
  if (dominant) {
    reasons.push(
      `Najveći pojedinačni doprinos ovoj oceni (${dominant.points > 0 ? "u pozitivnom" : "u negativnom"} smeru) dolazi od faktora: ${dominant.factor}.`
    );
  }

  const headline =
    inputs.moatScore >= 9
      ? "Dominantan i redak ekonomski jaz"
      : inputs.moatScore >= 7
        ? "Širok ekonomski jaz"
        : inputs.moatScore >= 5
          ? "Umeren ekonomski jaz"
          : inputs.moatScore >= 3
            ? "Slab ili neizvestan jaz"
            : "Jaz nije vidljiv u podacima";

  return { headline, reasons: reasons.length ? reasons : ["Nedovoljno podataka (marže, ROE ili WACC) za detaljnije obrazloženje."] };
}

// ---------- Prompt: Growth Filter (kvantitativni skrining) ----------

export interface GrowthFilterInputs {
  revenueHistory: number[]; // hronološki
  netIncomeHistory: number[]; // hronološki
  ttmRevenueGrowth: number | null;
}

export interface FilterCheck {
  label: string;
  pass: boolean | null; // null = nema podataka
  detail: string;
}

export interface GrowthFilterResult {
  checks: FilterCheck[];
  passCount: number;
  totalApplicable: number;
}

export function runGrowthFilter(inputs: GrowthFilterInputs): GrowthFilterResult {
  const checks: FilterCheck[] = [];
  const rev = inputs.revenueHistory.filter((v) => v != null && Number.isFinite(v));
  const ni = inputs.netIncomeHistory.filter((v) => v != null && Number.isFinite(v));

  const revCagr = rev.length >= 2 ? cagr(rev[0], rev[rev.length - 1], rev.length - 1) : null;
  checks.push({
    label: "5-god. CAGR prihoda iznad razumnog praga (>8%)",
    pass: revCagr == null ? null : revCagr > 0.08,
    detail: revCagr != null ? `${(revCagr * 100).toFixed(1)}%` : "Nedovoljno godišnjih izveštaja.",
  });

  const niCagr = ni.length >= 2 ? cagr(ni[0], ni[ni.length - 1], ni.length - 1) : null;
  checks.push({
    label: "CAGR neto dobiti prati ili prevazilazi CAGR prihoda",
    pass: revCagr != null && niCagr != null ? niCagr >= revCagr : null,
    detail: revCagr != null && niCagr != null ? `Prihod ${(revCagr * 100).toFixed(1)}% vs dobit ${(niCagr * 100).toFixed(1)}%` : "Nedovoljno podataka.",
  });

  checks.push({
    label: "Pozitivan rast prihoda u poslednjih 12 meseci (g/g)",
    pass: inputs.ttmRevenueGrowth == null ? null : inputs.ttmRevenueGrowth > 0,
    detail: inputs.ttmRevenueGrowth != null ? `${(inputs.ttmRevenueGrowth * 100).toFixed(1)}%` : "Nije dostupno.",
  });

  if (rev.length >= 3) {
    const last = rev[rev.length - 1];
    const prevAvg = rev.slice(0, -1).reduce((a, b) => a + b, 0) / (rev.length - 1);
    const oneTimeSpike = last > prevAvg * 1.5;
    checks.push({
      label: "Rast nije rezultat jedne izuzetne godine (bez naglog skoka)",
      pass: !oneTimeSpike,
      detail: oneTimeSpike ? "Poslednja godina znatno odudara od proseka prethodnih godina — proveriti da li je taj skok jednokratan." : "Rast izgleda postepen.",
    });
  } else {
    checks.push({ label: "Rast nije rezultat jedne izuzetne godine", pass: null, detail: "Nedovoljno godina za proveru." });
  }

  if (revCagr != null && niCagr != null) {
    const profitGrewSalesFlat = niCagr > 0.05 && revCagr < 0.02;
    checks.push({
      label: "Upozorenje: dobit raste dok prihodi stagniraju",
      pass: !profitGrewSalesFlat,
      detail: profitGrewSalesFlat ? "Dobit raste uglavnom kroz uštede i marže, a ne kroz rast prihoda — proveriti održivost." : "Nije detektovano.",
    });
  }

  const applicable = checks.filter((c) => c.pass != null);
  return { checks, passCount: applicable.filter((c) => c.pass).length, totalApplicable: applicable.length };
}

// ---------- Prompt: The Valuation Filter ----------

export interface ValuationFilterInputs {
  peRatio: number | null;
  pegRatio: number | null;
  evToEbitda: number | null;
  priceToBook: number | null;
  returnOnEquity: number | null;
  dividendYield: number | null;
}

export function runValuationFilter(inputs: ValuationFilterInputs): GrowthFilterResult & { pricedForPerfection: boolean } {
  const checks: FilterCheck[] = [];

  checks.push({
    label: "Cena prati rast (PEG)",
    pass: inputs.pegRatio == null ? null : inputs.pegRatio > 0.5 && inputs.pegRatio < 2.0,
    detail:
      inputs.pegRatio != null
        ? `PEG ${inputs.pegRatio.toFixed(2)} — poredi cenu akcije (P/E) sa stopom rasta zarade; poželjno je između 0,5 i 2,0.`
        : "PEG nije dostupan.",
  });

  checks.push({
    label: "Cena nije prenapumpana u odnosu na zaradu (EV/EBITDA)",
    pass: inputs.evToEbitda == null ? null : inputs.evToEbitda < 15,
    detail:
      inputs.evToEbitda != null
        ? `EV/EBITDA ${inputs.evToEbitda.toFixed(1)}× — koliko se plaća za svaki dinar operativne zarade; poželjno ispod 15×, zavisno od sektora.`
        : "Nije dostupno.",
  });

  const pbOk =
    inputs.priceToBook != null && inputs.returnOnEquity != null
      ? inputs.priceToBook < 1.5 || inputs.returnOnEquity > 0.15
      : null;
  checks.push({
    label: "Cena u odnosu na imovinu ima smisla (P/B naspram ROE)",
    pass: pbOk,
    detail:
      inputs.priceToBook != null && inputs.returnOnEquity != null
        ? `P/B ${inputs.priceToBook.toFixed(2)} (cena u odnosu na knjigovodstvenu vrednost), ROE ${(inputs.returnOnEquity * 100).toFixed(1)}% — visok P/B je opravdan samo ako je i ROE visok.`
        : "Nedostaje P/B ili ROE.",
  });

  checks.push({
    label: "Dividenda kao dodatna provera (ako postoji)",
    pass: inputs.dividendYield == null ? null : inputs.dividendYield > 0.01,
    detail: inputs.dividendYield != null ? `Dividendni prinos ${(inputs.dividendYield * 100).toFixed(2)}%.` : "Akcija ne isplaćuje dividendu — nije nužno loše.",
  });

  const pricedForPerfection = (inputs.pegRatio != null && inputs.pegRatio > 2.5) || (inputs.evToEbitda != null && inputs.evToEbitda > 25);
  checks.push({
    label: "Cena ne pretpostavlja savršeno poslovanje",
    pass: !pricedForPerfection,
    detail: pricedForPerfection ? "Cena je toliko visoka da bi i mala greška u poslovanju mogla oštro da je sruši." : "Cena ne uključuje ekstremno visoka očekivanja.",
  });

  const applicable = checks.filter((c) => c.pass != null);
  return { checks, passCount: applicable.filter((c) => c.pass).length, totalApplicable: applicable.length, pricedForPerfection };
}

// ---------- Prompt: Growth Potential Analysis ----------

export interface GrowthPotentialInputs {
  historicalRevenueCagr: number | null;
  analystLongTermGrowth: number | null; // konsenzus rasta EPS-a naredne 5 god. (earningsTrend, +5y)
  revenueGrowthTtm: number | null;
}

// Diskretna ocena rasta, odvojena od teksta prikazanog korisniku — na nju se
// oslanja finalna presuda (buildFinalVerdict), umesto na fragilno poređenje
// prikazanog teksta.
export type GrowthTier = "visok" | "umeren" | "nizak" | "upitan" | "nepoznat";

// Pragovi (godišnja stopa rasta):
//   visok  → preko 15%
//   umeren → između 5% i 15%
//   nizak  → između 0% i 5%
//   upitan → 0% ili manje (procena je negativna ili stagnira)
const GROWTH_TIER_THRESHOLDS = { visok: 0.15, umeren: 0.05, nizak: 0 } as const;

export interface GrowthPotentialResult {
  tier: GrowthTier;
  label: string;
  estimateRange: string;
  detail: string;
}

export function scoreGrowthPotential(inputs: GrowthPotentialInputs): GrowthPotentialResult {
  const values = [inputs.historicalRevenueCagr, inputs.analystLongTermGrowth, inputs.revenueGrowthTtm].filter(
    (v): v is number => v != null
  );
  if (values.length === 0) {
    return {
      tier: "nepoznat",
      label: "Nedovoljno podataka o rastu",
      estimateRange: "—",
      detail: "Nema ni istorijskih podataka ni konsenzus procene analitičara o rastu za ovaj tiker.",
    };
  }
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  let tier: GrowthTier;
  let label: string;
  if (avg > GROWTH_TIER_THRESHOLDS.visok) {
    tier = "visok";
    label = "Visok potencijal rasta (procena preko 15% godišnje)";
  } else if (avg > GROWTH_TIER_THRESHOLDS.umeren) {
    tier = "umeren";
    label = "Umeren potencijal rasta (procena između 5% i 15% godišnje)";
  } else if (avg > GROWTH_TIER_THRESHOLDS.nizak) {
    tier = "nizak";
    label = "Nizak potencijal rasta (procena između 0% i 5% godišnje)";
  } else {
    tier = "upitan";
    label = "Rast pod znakom pitanja (procena je 0% ili negativna)";
  }
  const low = Math.max(-0.1, avg - 0.05);
  const high = avg + 0.05;
  const parts: string[] = [];
  if (inputs.historicalRevenueCagr != null) parts.push(`istorijski CAGR prihoda ${(inputs.historicalRevenueCagr * 100).toFixed(1)}%`);
  if (inputs.analystLongTermGrowth != null) parts.push(`konsenzus analitičara o dugoročnom rastu ${(inputs.analystLongTermGrowth * 100).toFixed(1)}%`);
  if (inputs.revenueGrowthTtm != null) parts.push(`rast prihoda u poslednjih 12 meseci ${(inputs.revenueGrowthTtm * 100).toFixed(1)}%`);
  return {
    tier,
    label,
    estimateRange: `${(low * 100).toFixed(0)}%–${(high * 100).toFixed(0)}% godišnje`,
    detail: `Procena je prosek dostupnih pokazatelja (${parts.join(", ")}). Ovo je samo analiza — nije poziv na kupovinu ili prodaju.`,
  };
}

// Orijentacione medijalne P/E vrednosti po sektoru (GICS klasifikacija koju
// Yahoo Finance već vraća u profilu kompanije) — Yahoo ne pruža "sector P/E"
// kao gotovo polje, pa se koristi ova fiksna tabela dugoročnih istorijskih
// medijana umesto jednog generičkog praga za sve sektore. Grubo je i ne
// prati tržišne cikluse u realnom vremenu, ali je precizniji orijentir od
// istog broja za banku i za softversku kompaniju.
const SECTOR_PE_MEDIANS: Record<string, number> = {
  Technology: 28,
  "Communication Services": 20,
  "Consumer Cyclical": 22,
  "Consumer Defensive": 20,
  Healthcare: 22,
  "Financial Services": 14,
  Energy: 12,
  Industrials: 20,
  "Basic Materials": 15,
  "Real Estate": 35,
  Utilities: 18,
};

export function getSectorPeMedian(sector: string | null): number | null {
  if (!sector) return null;
  return SECTOR_PE_MEDIANS[sector] ?? null;
}

// Orijentacione marže po sektoru — isti princip kao SECTOR_PE_MEDIANS iznad:
// grubo, dugoročno tipične vrednosti (ne prati cikluse u realnom vremenu),
// ali daju smisleniji orijentir od jednog fiksnog praga (npr. "60% je
// odlična marža") koji ignoriše da je 45% bruto marže osrednje za softver, a
// izuzetno za maloprodaju. Koristi se u buildMoatNarrative da obrazloženje
// bude specifično za industriju kompanije, ne generičko za sve.
const SECTOR_GROSS_MARGIN_MEDIANS: Record<string, number> = {
  Technology: 0.55,
  "Communication Services": 0.55,
  "Consumer Cyclical": 0.35,
  "Consumer Defensive": 0.3,
  Healthcare: 0.55,
  Energy: 0.3,
  Industrials: 0.3,
  "Basic Materials": 0.25,
  "Real Estate": 0.4,
  Utilities: 0.35,
};

const SECTOR_OPERATING_MARGIN_MEDIANS: Record<string, number> = {
  Technology: 0.2,
  "Communication Services": 0.15,
  "Consumer Cyclical": 0.08,
  "Consumer Defensive": 0.1,
  Healthcare: 0.15,
  "Financial Services": 0.25,
  Energy: 0.12,
  Industrials: 0.12,
  "Basic Materials": 0.1,
  "Real Estate": 0.3,
  Utilities: 0.15,
};

export function getSectorGrossMarginMedian(sector: string | null): number | null {
  if (!sector) return null;
  return SECTOR_GROSS_MARGIN_MEDIANS[sector] ?? null;
}

export function getSectorOperatingMarginMedian(sector: string | null): number | null {
  if (!sector) return null;
  return SECTOR_OPERATING_MARGIN_MEDIANS[sector] ?? null;
}

// ---------- Prompt: Risk Analysis ----------

export interface RiskInputs {
  debtToEquity: number | null;
  currentRatio: number | null;
  beta: number | null;
  peRatio: number | null;
  sectorPeMedian: number | null; // ako nije dostupno, koristi se generički prag
  analystDispersion: { high: number; low: number; mean: number } | null;
}

export interface RiskItem {
  label: string;
  severity: 1 | 2 | 3 | 4 | 5;
  detail: string;
}

export function rankRisks(inputs: RiskInputs): RiskItem[] {
  const risks: RiskItem[] = [];

  if (inputs.debtToEquity != null) {
    const de = inputs.debtToEquity / 100; // Yahoo vraća kao procenat
    // Negativan Dug/kapital znači negativan knjigovodstveni kapital (čest
    // slučaj kod kompanija koje agresivno otkupljuju sopstvene akcije, npr.
    // Starbucks, McDonald's) — to NIJE "nizak dug", nego poseban slučaj koji
    // sam odnos ne opisuje ispravno, pa se ne sme tiho svrstati u "nizak rizik".
    risks.push(
      de < 0
        ? { label: "Zaduženost (finansijski rizik)", severity: 3, detail: `Negativan knjigovodstveni kapital (Dug/kapital ${de.toFixed(2)}) — odnos nije direktno uporediv, proveriti zaduženost odvojeno.` }
        : { label: "Zaduženost (finansijski rizik)", severity: de > 2 ? 5 : de > 1.2 ? 4 : de > 0.6 ? 2 : 1, detail: `Debt/Equity ${de.toFixed(2)}` }
    );
  }

  if (inputs.currentRatio != null) {
    risks.push({
      label: "Likvidnost (kratkoročni rizik)",
      severity: inputs.currentRatio < 1 ? 4 : inputs.currentRatio < 1.3 ? 2 : 1,
      detail: `Current ratio ${inputs.currentRatio.toFixed(2)}`,
    });
  }

  if (inputs.beta != null) {
    risks.push({
      label: "Tržišna volatilnost",
      severity: inputs.beta > 1.8 ? 4 : inputs.beta > 1.3 ? 3 : inputs.beta > 0.8 ? 2 : 1,
      detail: `Beta ${inputs.beta.toFixed(2)}`,
    });
  }

  if (inputs.peRatio != null) {
    const threshold = inputs.sectorPeMedian ?? 25;
    const ratio = inputs.peRatio / threshold;
    const refLabel = inputs.sectorPeMedian != null ? `medijane sektora (${threshold.toFixed(0)})` : `generičke referentne vrednosti (${threshold.toFixed(0)}, medijana sektora nije dostupna)`;
    risks.push({
      label: "Rizik precenjenosti",
      severity: ratio > 1.8 ? 5 : ratio > 1.3 ? 3 : ratio > 1 ? 2 : 1,
      detail: `P/E ${inputs.peRatio.toFixed(1)} u odnosu na ${refLabel}`,
    });
  }

  if (inputs.analystDispersion) {
    const { high, low, mean } = inputs.analystDispersion;
    if (mean > 0) {
      const spread = (high - low) / mean;
      risks.push({
        label: "Neizvesnost procena analitičara",
        severity: spread > 0.8 ? 4 : spread > 0.4 ? 2 : 1,
        detail: `Raspon ciljnih cena ${(spread * 100).toFixed(0)}% oko proseka`,
      });
    }
  }

  return risks.sort((a, b) => b.severity - a.severity);
}

// ---------- Prompt: Management Quality Analysis (objektivni proxy) ----------

export interface ManagementInputs {
  heldPercentInsiders: number | null;
  heldPercentInstitutions: number | null;
  insiderNetPercentShares: number | null; // pozitivno = neto kupovina insajdera
  shortPercentOfFloat: number | null;
  dividendPaidConsistently: boolean | null;
}

export interface ManagementQualityResult {
  verdict: "izgleda pouzdano" | "izgleda rizično" | "mešovito" | "nedovoljno podataka";
  details: string[];
}

export function scoreManagementQuality(inputs: ManagementInputs): ManagementQualityResult {
  const details: string[] = [];
  let points = 0;
  let signals = 0;

  if (inputs.heldPercentInsiders != null) {
    signals++;
    details.push(`Udeo akcija u vlasništvu insajdera i osnivača: ${(inputs.heldPercentInsiders * 100).toFixed(1)}%`);
    if (inputs.heldPercentInsiders > 0.05) points += 1; // "skin in the game"
    if (inputs.heldPercentInsiders > 0.5) points -= 1; // koncentracija kontrole = rizik korporativnog upravljanja
  }

  if (inputs.insiderNetPercentShares != null) {
    signals++;
    const buying = inputs.insiderNetPercentShares > 0;
    details.push(`Neto insajderske transakcije u poslednjem periodu: ${buying ? "kupovina" : "prodaja"} (${(inputs.insiderNetPercentShares * 100).toFixed(2)}%)`);
    points += buying ? 1 : -1;
  }

  if (inputs.shortPercentOfFloat != null) {
    signals++;
    details.push(`Short interes: ${(inputs.shortPercentOfFloat * 100).toFixed(1)}% slobodnih akcija`);
    if (inputs.shortPercentOfFloat > 0.15) points -= 1;
  }

  if (inputs.heldPercentInstitutions != null) {
    signals++;
    details.push(`Udeo institucionalnih investitora: ${(inputs.heldPercentInstitutions * 100).toFixed(1)}%`);
    if (inputs.heldPercentInstitutions > 0.6) points += 1; // signal poverenja profesionalaca
  }

  if (inputs.dividendPaidConsistently != null) {
    signals++;
    details.push(inputs.dividendPaidConsistently ? "Dosledna isplata dividende — signal discipline u alokaciji kapitala." : "Nema dosledne isplate dividende (nije nužno negativno).");
    if (inputs.dividendPaidConsistently) points += 1;
  }

  if (signals === 0) {
    return { verdict: "nedovoljno podataka", details: ["Podaci o vlasničkoj strukturi i insajderskim transakcijama nisu dostupni za ovaj tiker."] };
  }

  const verdict: ManagementQualityResult["verdict"] = points > 0 ? "izgleda pouzdano" : points < 0 ? "izgleda rizično" : "mešovito";
  details.push("Napomena: 'kvalitet menadžmenta' se ovde meri isključivo kroz proverljive podatke (vlasnička struktura, insajderske transakcije, disciplina isplate dividende) — ne kroz reputaciju ili medijski utisak.");
  return { verdict, details };
}

// ---------- Prompt: Bull vs Bear Debate (kratki, konkretni zaključci — bez ponavljanja detaljnih rečenica iz gornjih sekcija) ----------

export interface BullBearInputs {
  financialTrendVerdict: FinancialBreakdownResult["verdict"];
  revenueCagr: number | null;
  growthTier: GrowthTier;
  growthEstimateRange: string;
  pricedForPerfection: boolean;
  pegRatio: number | null;
  moatScore: number | null;
  debtToEquity: number | null; // odnos, ne procenat
  managementVerdict: ManagementQualityResult["verdict"];
  dividendYield: number | null;
  dividendPaidConsistently: boolean | null;
  topRisk: RiskItem | null;
  redFlagCount: number;
}

export interface BullBearResult {
  bull: string[];
  bear: string[];
  conclusion: string;
}

const MAX_POINTS_PER_SIDE = 4;

// Svaka tačka je jedna kratka, konkretna rečenica sa brojem — namerno bez
// ponavljanja objašnjenja koja već stoje u sekcijama 1-7 iznad. Kandidati se
// dodaju po prioritetu (najvažnije prvo) i seku na najviše 4 po strani, da
// debata ostane čitljiva umesto da nabraja svaki pojedinačni filter.
export function buildBullBear(inputs: BullBearInputs): BullBearResult {
  const bullCandidates: string[] = [];
  const bearCandidates: string[] = [];

  if (inputs.growthTier === "visok" || inputs.growthTier === "umeren") {
    bullCandidates.push(`Rast poslovanja je solidan (${inputs.growthEstimateRange}).`);
  } else if (inputs.growthTier === "nizak" || inputs.growthTier === "upitan") {
    bearCandidates.push(`Rast poslovanja je slab ili upitan (${inputs.growthEstimateRange}).`);
  }

  if (inputs.financialTrendVerdict === "jača") {
    bullCandidates.push("Prihod i neto dobit rastu iz godine u godinu.");
  } else if (inputs.financialTrendVerdict === "slabija") {
    bearCandidates.push("Prihod i/ili neto dobit opadaju ili stagniraju.");
  }

  if (!inputs.pricedForPerfection) {
    bullCandidates.push(`Cena ne uračunava ekstremna očekivanja${inputs.pegRatio != null ? ` (PEG ${inputs.pegRatio.toFixed(2)})` : ""}.`);
  } else {
    bearCandidates.push(`Cena već uračunava skoro savršeno izvršenje${inputs.pegRatio != null ? ` (PEG ${inputs.pegRatio.toFixed(2)})` : ""} — mala greška u poslovanju bi je oštro srušila.`);
  }

  if (inputs.moatScore != null) {
    if (inputs.moatScore >= 6) bullCandidates.push(`Marže i prinos na kapital iznad proseka (moat proxy ${inputs.moatScore}/10).`);
    else if (inputs.moatScore <= 3) bearCandidates.push(`Slabe marže i prinos na kapital (moat proxy ${inputs.moatScore}/10).`);
  }

  if (inputs.debtToEquity != null) {
    // Negativan odnos znači negativan knjigovodstveni kapital (agresivan
    // otkup akcija), ne "nizak dug" — ne prikazuje se kao bikovski argument.
    if (inputs.debtToEquity >= 0 && inputs.debtToEquity < 0.6) bullCandidates.push(`Niska zaduženost (Dug/kapital ${inputs.debtToEquity.toFixed(2)}).`);
    else if (inputs.debtToEquity > 1.5) bearCandidates.push(`Visoka zaduženost (Dug/kapital ${inputs.debtToEquity.toFixed(2)}).`);
  }

  if (inputs.managementVerdict === "izgleda pouzdano") {
    bullCandidates.push("Vlasnička struktura i insajderske transakcije ulivaju poverenje.");
  } else if (inputs.managementVerdict === "izgleda rizično") {
    bearCandidates.push("Signali iz vlasničke strukture/insajderskih transakcija su nepovoljni.");
  }

  if (inputs.dividendPaidConsistently && inputs.dividendYield != null && inputs.dividendYield > 0.01) {
    bullCandidates.push(`Dosledna dividenda (${(inputs.dividendYield * 100).toFixed(2)}%).`);
  }

  if (inputs.redFlagCount > 0) {
    bearCandidates.push(`${inputs.redFlagCount} ozbiljna/umerena crvena zastavica u analizi rizika (vidi sekciju 6) — ne broji čisto informativne napomene.`);
  } else if (inputs.topRisk && inputs.topRisk.severity >= 4) {
    bearCandidates.push(`Najveći pojedinačni rizik: ${inputs.topRisk.label.toLowerCase()} (${inputs.topRisk.detail}).`);
  }

  const bull = bullCandidates.slice(0, MAX_POINTS_PER_SIDE);
  const bear = bearCandidates.slice(0, MAX_POINTS_PER_SIDE);

  let conclusion: string;
  if (bull.length > bear.length * 1.5) {
    conclusion = "Bikovski argumenti preovlađuju, ali svaki treba proveriti pojedinačno — brojčana prevaga nije automatski poziv na kupovinu.";
  } else if (bear.length > bull.length * 1.5) {
    conclusion = "Medveđi argumenti preovlađuju — proveriti da li su to strukturni problemi ili privremene poteškoće.";
  } else {
    conclusion = "Argumenti su podeljeni — odluka zavisi od ličnog horizonta i tolerancije na rizik, ne od jasnog konsenzusa podataka.";
  }
  return { bull, bear, conclusion };
}

// ---------- Objektivna ocena fundamenata (jaka/osrednja/slaba) ----------

export interface FundamentalsRatingInputs {
  revenueCagr: number | null;
  patCagr: number | null;
  grossMargin: number | null;
  operatingMargins: number | null;
  returnOnEquity: number | null;
  debtToEquity: number | null; // već kao odnos (ne procenat)
  currentRatio: number | null;
  moatScore: number | null; // 1-10, iz scoreMoat
}

export type FundamentalsRating = "Jaki" | "Osrednji" | "Slabi" | "Nedovoljno podataka";

export interface FundamentalsRatingResult {
  rating: FundamentalsRating;
  score: number;
  signals: number;
  details: string[];
}

// Objektivan zbir bodova iz već izračunatih, proverljivih pokazatelja
// (rast, marže, prinos na kapital, zaduženost, likvidnost, konkurentska
// prednost) — namerno ne uključuje valuaciju (cenu akcije), jer "jaka
// kompanija" i "jeftina akcija" nisu isto pitanje.
export function rateFundamentals(inputs: FundamentalsRatingInputs): FundamentalsRatingResult {
  let score = 0;
  let signals = 0;
  const details: string[] = [];

  if (inputs.revenueCagr != null) {
    signals++;
    score += inputs.revenueCagr > 0.08 ? 1 : inputs.revenueCagr < 0 ? -1 : 0;
    details.push(`Rast prihoda (CAGR): ${(inputs.revenueCagr * 100).toFixed(1)}%`);
  }
  if (inputs.patCagr != null) {
    signals++;
    score += inputs.patCagr > 0.08 ? 1 : inputs.patCagr < 0 ? -1 : 0;
    details.push(`Rast neto dobiti (CAGR): ${(inputs.patCagr * 100).toFixed(1)}%`);
  }
  if (inputs.grossMargin != null) {
    signals++;
    score += inputs.grossMargin > 0.4 ? 1 : inputs.grossMargin < 0.15 ? -1 : 0;
    details.push(`Bruto marža: ${(inputs.grossMargin * 100).toFixed(1)}%`);
  }
  if (inputs.operatingMargins != null) {
    signals++;
    score += inputs.operatingMargins > 0.15 ? 1 : inputs.operatingMargins < 0 ? -2 : 0;
    details.push(`Operativna marža: ${(inputs.operatingMargins * 100).toFixed(1)}%`);
  }
  if (inputs.returnOnEquity != null) {
    signals++;
    score += inputs.returnOnEquity > 0.15 ? 1 : inputs.returnOnEquity < 0 ? -1 : 0;
    details.push(`ROE: ${(inputs.returnOnEquity * 100).toFixed(1)}%`);
  }
  if (inputs.debtToEquity != null) {
    signals++;
    // Negativan Dug/kapital = negativan knjigovodstveni kapital (agresivan
    // otkup akcija), ne "nizak dug" — ne boduje se kao pozitivan signal.
    score += inputs.debtToEquity < 0 ? 0 : inputs.debtToEquity < 0.6 ? 1 : inputs.debtToEquity > 1.5 ? -1 : 0;
    details.push(`Dug/kapital: ${inputs.debtToEquity.toFixed(2)}${inputs.debtToEquity < 0 ? " (negativan knjigovodstveni kapital)" : ""}`);
  }
  if (inputs.currentRatio != null) {
    signals++;
    score += inputs.currentRatio > 1.3 ? 1 : inputs.currentRatio < 1 ? -1 : 0;
    details.push(`Current ratio: ${inputs.currentRatio.toFixed(2)}`);
  }
  if (inputs.moatScore != null) {
    signals++;
    score += inputs.moatScore >= 6 ? 1 : inputs.moatScore <= 3 ? -1 : 0;
    details.push(`Konkurentska prednost (proxy): ${inputs.moatScore}/10`);
  }

  if (signals === 0) {
    return { rating: "Nedovoljno podataka", score: 0, signals: 0, details: ["Nema dovoljno podataka za ocenu fundamenata."] };
  }

  const rating: FundamentalsRating = score >= 3 ? "Jaki" : score <= -2 ? "Slabi" : "Osrednji";
  return { rating, score, signals, details };
}

// Čitljiv prikaz KONKRETNIH brojeva iza "Jaki"/"Osrednji"/"Slabi" — etiketa
// sama po sebi ne govori koji signal je presudio (npr. "Osrednji" može
// značiti "sve je prosečno" ili "sve je jako OSIM jedne loše zaduženosti").
// Koristi se kao tooltip svuda gde se rating prikazuje, da ocena nikad ne
// bude "crna kutija" bez uvida u sabiranje koje stoji iza nje.
export function describeFundamentalsRating(result: FundamentalsRatingResult): string {
  if (result.signals === 0) return result.details[0];
  return `Zbir bodova ${result.score} (od ${result.signals} dostupnih signala, prag za "Jaki" je ≥3, za "Slabi" ≤-2): ${result.details.join("; ")}.`;
}

// ---------- Crvene zastavice (konkretni upozoravajući signali, odvojeno od opšte liste rizika) ----------
//
// Nisu sve zastavice podjednako ozbiljne — svaka nosi fiksnu, dokumentovanu
// težinu (severity) umesto da se samo broje kao da je svaka jednako
// relevantna za rizik kompanije:
//   3 = Ozbiljna — direktan signal finansijske nevolje ili pogoršanja
//       osnovnog poslovanja (negativan FCF, gubitak na operativnom nivou,
//       prekomerna zaduženost, dividenda iz gubitka, opadajući prihod).
//   2 = Umerena — konkretan, proverljiv rizik koji zaslužuje pažnju, ali sam
//       po sebi ne znači nužno nevolju (likvidnost, neodrživ payout, short
//       interes).
//   1 = Informativna — zanimljiv podatak, ali NIJE pouzdan signal lošijeg
//       kvaliteta ili većeg rizika same kompanije: širok raspon ciljnih cena
//       analitičara samo znači da se analitičari razlikuju u metodologiji
//       /pretpostavkama, ne da je kompanija lošija; blaga neto prodaja
//       insajdera se često dešava iz poreskih/diversifikacionih razloga;
//       negativan knjigovodstveni kapital je često posledica agresivnog (i
//       inače pozitivnog) otkupa akcija; visok PEG je pitanje cene, ne
//       kvaliteta biznisa.
// Agregatni brojevi na sajtu (🚩 kolone, ponderisana izloženost na
// /portfolio) broje samo zastavice sa severity >= 2 — vidi
// significantRedFlagCount — da jedna informativna napomena ne bi lažno
// prikazala akciju kao rizičniju.

export interface RedFlag {
  label: string;
  severity: 1 | 2 | 3;
}

export interface RedFlagInputs {
  latestFcf: number | null;
  operatingMargins: number | null;
  debtToEquity: number | null; // odnos, ne procenat
  currentRatio: number | null;
  payoutRatio: number | null;
  insiderNetPercentShares: number | null;
  shortPercentOfFloat: number | null;
  pegRatio: number | null;
  revenueGrowthTtm: number | null;
  analystDispersionPercent: number | null;
}

export function identifyRedFlags(inputs: RedFlagInputs): RedFlag[] {
  const flags: RedFlag[] = [];

  if (inputs.latestFcf != null && inputs.latestFcf < 0) {
    flags.push({ severity: 3, label: "Negativan slobodan novčani tok u poslednjoj godini — kompanija trenutno ne generiše gotovinu iz poslovanja." });
  }
  if (inputs.operatingMargins != null && inputs.operatingMargins < 0) {
    flags.push({ severity: 3, label: "Negativna operativna marža — poslovanje je gubitno na operativnom nivou, ne samo zbog jednokratnih stavki." });
  }
  if (inputs.debtToEquity != null && inputs.debtToEquity > 2) {
    flags.push({ severity: 3, label: `Veoma visoka zaduženost (Dug/kapital ${inputs.debtToEquity.toFixed(2)}) — finansijski rizik u slučaju pada prihoda ili rasta kamatnih stopa.` });
  }
  if (inputs.debtToEquity != null && inputs.debtToEquity < 0) {
    flags.push({
      severity: 1,
      label: `Negativan knjigovodstveni kapital (Dug/kapital ${inputs.debtToEquity.toFixed(2)}) — obično zbog agresivnog otkupa sopstvenih akcija (same po sebi dobar znak), ne nužno finansijska slabost; odnos Dug/kapital prosto nije direktno uporediv u ovom slučaju.`,
    });
  }
  if (inputs.currentRatio != null && inputs.currentRatio < 1) {
    flags.push({ severity: 2, label: `Current ratio ispod 1 (${inputs.currentRatio.toFixed(2)}) — kratkoročne obaveze premašuju kratkoročnu imovinu.` });
  }
  if (inputs.payoutRatio != null && inputs.payoutRatio > 1) {
    flags.push({ severity: 2, label: `Payout ratio preko 100% (${(inputs.payoutRatio * 100).toFixed(0)}%) — dividenda se isplaćuje iz više od trenutne dobiti, teško održivo dugoročno.` });
  }
  if (inputs.payoutRatio != null && inputs.payoutRatio < 0) {
    flags.push({ severity: 3, label: `Payout ratio je negativan (${(inputs.payoutRatio * 100).toFixed(0)}%) — dividenda se isplaćuje uprkos gubitku, u potpunosti nepokrivena tekućom dobiti.` });
  }
  if (inputs.insiderNetPercentShares != null && inputs.insiderNetPercentShares < -0.02) {
    flags.push({ severity: 1, label: `Insajderi su u neto prodaji akcija (${(inputs.insiderNetPercentShares * 100).toFixed(2)}%) u poslednjem periodu — često iz poreskih/diversifikacionih razloga, ne nužno signal o izgledima kompanije.` });
  }
  if (inputs.shortPercentOfFloat != null && inputs.shortPercentOfFloat > 0.15) {
    flags.push({ severity: 2, label: `Visok short interes (${(inputs.shortPercentOfFloat * 100).toFixed(1)}% slobodnih akcija) — deo tržišta aktivno kladi na pad cene.` });
  }
  if (inputs.pegRatio != null && inputs.pegRatio > 3) {
    flags.push({ severity: 1, label: `PEG preko 3 (${inputs.pegRatio.toFixed(2)}) — pitanje cene u odnosu na rast, ne kvaliteta ili rizika same kompanije.` });
  }
  if (inputs.revenueGrowthTtm != null && inputs.revenueGrowthTtm < -0.05) {
    flags.push({ severity: 3, label: `Prihod opada godišnje (${(inputs.revenueGrowthTtm * 100).toFixed(1)}%) u poslednjih 12 meseci.` });
  }
  if (inputs.analystDispersionPercent != null && inputs.analystDispersionPercent > 80) {
    flags.push({
      severity: 1,
      label: `Veoma širok raspon ciljnih cena analitičara (${inputs.analystDispersionPercent.toFixed(0)}% oko proseka) — znači da se analitičari razlikuju u metodologiji/pretpostavkama o budućnosti, NE da je kompanija lošija ili rizičnija po sebi.`,
    });
  }

  return flags;
}

// Broj zastavica koje se računaju u agregatne prikaze (🚩 kolone, ponderisana
// izloženost na /portfolio) — samo severity >= 2, da čisto informativne
// napomene (severity 1) ne bi lažno uvećale "rizik" kompanije u zbirnim
// brojevima. Pune liste (sa severity 1 uključenim) i dalje se vide u
// detaljnom prikazu po kompaniji (npr. "Crveni signali" na /pregled).
export function significantRedFlagCount(flags: RedFlag[]): number {
  return flags.filter((f) => f.severity >= 2).length;
}

// ---------- Prompt: Should I Buy This Stock? (finalna sinteza) ----------

export interface FinalVerdictInputs {
  shortTermUpside: number | null; // implicira prosečna ciljna cena analitičara (1 god.)
  growthTier: GrowthTier; // iz Growth Potential Analysis — stvarna procena rasta poslovanja, ne procena vrednosti
  growthLabel: string;
  growthEstimateRange: string; // npr. "8%–13% godišnje" — konkretan broj za ovu kompaniju
  pegRatio: number | null;
  evToEbitda: number | null;
  topRiskDetail: string | null; // label + detalj najvećeg pojedinačnog rizika, za konkretno obrazloženje
  pricedForPerfection: boolean;
}

// Pojašnjenje svake ocene (prikazuje se kao napomena uz ocenu).
export const VERDICT_EXPLANATION: Record<string, string> = {
  "Kupovina": "Procenjen rast je solidan (5%+ godišnje), a cena ne uračunava ekstremna očekivanja.",
  "Držanje": "Rast je spor (0–5% godišnje) — pre za držanje postojeće pozicije nego za novu kupovinu.",
  "Čekaj — preskupo": "Rast je solidan, ali cena već uračunava gotovo savršeno izvršenje — bolje sačekati povoljniji ulaz.",
  "Preskoči — rast izostaje": "Procenjen rast je 0% godišnje ili manje (stagnacija ili pad) — nedovoljno da opravda ulaganje, bez obzira na cenu.",
  "Nedovoljno podataka": "Nema dovoljno podataka o rastu za konačan sud.",
};

export type Verdict4 = "Kupovina" | "Držanje" | "Čekaj — preskupo" | "Preskoči — rast izostaje" | "Nedovoljno podataka";

// Koji red pravila (vidi VERDICT_RULES ispod) je doveo do ovog suda — UI
// koristi ovo da uvek prikaže CEO sistem pravila i istakne primenjeni red,
// umesto da korisnik mora da pogodi zašto je baš ovaj sud izašao.
export type VerdictRule = "nedovoljno-podataka" | "rast-upitan" | "rast-spor" | "cena-preskupa" | "razumna-cena";

export interface FinalVerdict {
  shortTermLabel: string;
  growthLabel: string;
  verdict: Verdict4;
  rule: VerdictRule;
  detail: string;
}

// Kompletna tabela odlučivanja — TAČNO ono što buildFinalVerdict primenjuje,
// izdvojeno kao podaci da bi se moglo prikazati kao vidljiva tabela na
// sajtu (umesto da logika ostane skrivena u kodu i vidljiva samo kroz
// tekst objašnjenja za JEDNU akciju).
export interface VerdictRuleRow {
  rule: VerdictRule;
  growthCondition: string;
  priceCondition: string;
  verdict: Verdict4;
}

export const VERDICT_RULES: VerdictRuleRow[] = [
  { rule: "rast-upitan", growthCondition: "Upitan (0% ili manje godišnje)", priceCondition: "Bilo koja — cena nije ni bitna", verdict: "Preskoči — rast izostaje" },
  { rule: "rast-spor", growthCondition: "Nizak (0–5% godišnje)", priceCondition: "Bilo koja — cena nije ni bitna", verdict: "Držanje" },
  { rule: "cena-preskupa", growthCondition: "Umeren ili visok (5%+ godišnje)", priceCondition: "Uračunava skoro savršeno izvršenje (PEG > 2,5 ili EV/EBITDA > 25)", verdict: "Čekaj — preskupo" },
  { rule: "razumna-cena", growthCondition: "Umeren ili visok (5%+ godišnje)", priceCondition: "Razumna — ne uračunava ekstremna očekivanja", verdict: "Kupovina" },
];

function outlookLabel(upside: number | null): string {
  if (upside == null) return "Nedovoljno podataka";
  if (upside > 0.15) return "Pozitivan";
  if (upside > -0.05) return "Neutralan";
  return "Negativan";
}

function growthScore(tier: GrowthTier): number | null {
  if (tier === "visok") return 2;
  if (tier === "umeren") return 1;
  if (tier === "nizak") return 0;
  if (tier === "upitan") return -1;
  return null; // "nepoznat"
}

export function buildFinalVerdict(inputs: FinalVerdictInputs): FinalVerdict {
  const shortTermLabel = outlookLabel(inputs.shortTermUpside);
  const gScore = growthScore(inputs.growthTier);

  if (gScore == null) {
    return {
      shortTermLabel,
      growthLabel: inputs.growthLabel,
      verdict: "Nedovoljno podataka",
      rule: "nedovoljno-podataka",
      detail: "Nema dovoljno podataka o rastu za konačan sud.",
    };
  }

  const pricingFacts: string[] = [];
  if (inputs.pegRatio != null) pricingFacts.push(`PEG ${inputs.pegRatio.toFixed(2)}`);
  if (inputs.evToEbitda != null) pricingFacts.push(`EV/EBITDA ${inputs.evToEbitda.toFixed(1)}×`);
  const pricingText = pricingFacts.length ? pricingFacts.join(", ") : "multiplikatori nisu dostupni";

  let verdict: Verdict4;
  let rule: VerdictRule;
  let reasoning: string;
  if (gScore === -1) {
    verdict = "Preskoči — rast izostaje";
    rule = "rast-upitan";
    reasoning = `Rast je ${inputs.growthEstimateRange} (${inputs.growthLabel.toLowerCase()}) — nedovoljno da opravda ulaganje, bez obzira na cenu.${
      inputs.topRiskDetail ? ` Najveći rizik: ${inputs.topRiskDetail}.` : ""
    }`;
  } else if (gScore === 0) {
    verdict = "Držanje";
    rule = "rast-spor";
    reasoning = `Rast je spor (${inputs.growthEstimateRange}) — pre za držanje postojeće pozicije nego za novu kupovinu.`;
  } else if (inputs.pricedForPerfection) {
    verdict = "Čekaj — preskupo";
    rule = "cena-preskupa";
    reasoning = `Rast od ${inputs.growthEstimateRange} je solidan, ali cena već uračunava gotovo savršeno izvršenje (${pricingText}) — bolje sačekati povoljniji ulaz.`;
  } else {
    verdict = "Kupovina";
    rule = "razumna-cena";
    reasoning = `Rast od ${inputs.growthEstimateRange} je solidan, a cena ne uračunava ekstremna očekivanja (${pricingText}).`;
  }

  return { shortTermLabel, growthLabel: inputs.growthLabel, verdict, rule, detail: reasoning };
}
