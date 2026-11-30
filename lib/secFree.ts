/* eslint-disable @typescript-eslint/no-explicit-any -- oblik JSON odgovora SEC-a se ne kontroliše, polja se čitaju defanzivno */
// Besplatne (bez AI) analize SEC izveštaja, iz SEC-ovih strukturiranih podataka
// (XBRL "companyfacts" i inline XBRL u samom 10-Q) i teksta izveštaja:
//   1. prihodi po segmentima   4. slobodni novčani tok   6. kupci preko 10%   7. kvartal naspram kvartala
// Sve brojke se čitaju iz izveštaja, ništa se ne procenjuje. Ograničenje:
// oznake (tagovi) se razlikuju među kompanijama, pa nekad stavke nedostaju —
// tada se to otvoreno kaže.

import { getFilings, secErrorMessage, type Filing } from "@/lib/secFilings";

const UA = process.env.SEC_USER_AGENT || "NemvidaFinance research tool";
const DAY = 86400_000;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;
const addYears = (d: string, y: number) => {
  const x = new Date(d + "T00:00:00Z");
  x.setUTCFullYear(x.getUTCFullYear() + y);
  return x.toISOString().slice(0, 10);
};

// ------------------------------------------------------------ companyfacts

interface Fact { start?: string; end: string; val: number; accn: string }

async function companyFacts(cik: string): Promise<any> {
  const res = await fetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik.padStart(10, "0")}.json`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    cache: "no-store", // odgovor je veći od 2 MB, što Next keš ne prima
  });
  if (!res.ok) throw new Error(secErrorMessage(res.status, "data.sec.gov"));
  return res.json();
}

function facts(cf: any, tag: string, unit = "USD"): Fact[] {
  return cf?.facts?.["us-gaap"]?.[tag]?.units?.[unit] ?? [];
}

// Tok (npr. prihod, novac iz poslovanja) iz izveštaja `accn`, koji se završava na `end`
// i traje otprilike `dur` dana (null = najduže trajanje, tj. od početka godine).
function flow(cf: any, tags: string[], accn: string, end: string, dur: number | null, unit = "USD"): { val: number; dur: number; tag: string } | null {
  for (const tag of tags) {
    const cands = facts(cf, tag, unit).filter((f) => f.accn === accn && f.start && Math.abs(days(f.end, end)) <= 3);
    if (!cands.length) continue;
    const withDur = cands.map((f) => ({ f, d: days(f.start as string, f.end) }));
    const pick = dur == null ? withDur.sort((a, b) => b.d - a.d)[0] : withDur.filter((x) => Math.abs(x.d - dur) <= 12).sort((a, b) => Math.abs(a.d - dur) - Math.abs(b.d - dur))[0];
    if (pick) return { val: pick.f.val, dur: pick.d, tag };
  }
  return null;
}

function instant(cf: any, tags: string[], accn: string, end: string, unit = "USD"): { val: number; tag: string } | null {
  for (const tag of tags) {
    const f = facts(cf, tag, unit).find((x) => x.accn === accn && !x.start && Math.abs(days(x.end, end)) <= 3);
    if (f) return { val: f.val, tag };
  }
  return null;
}

// ------------------------------------------------------------ 4. novčani tok

export interface CashRow { label: string; cur: number | null; prior: number | null }
export interface CashflowResult {
  kind: "cashflow";
  periodLabel: string; // npr. "9 meseci do 2026-09-30"
  priorLabel: string;
  ocf: CashRow;
  capex: CashRow & { tagNote: string };
  fcf: CashRow;
  others: CashRow[];
  source: string;
  notes: string[];
}

const OTHER_CASH: { label: string; tags: string[] }[] = [
  { label: "Otkup sopstvenih akcija", tags: ["PaymentsForRepurchaseOfCommonStock"] },
  { label: "Isplaćene dividende", tags: ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends"] },
  { label: "Akvizicije (kupovina preduzeća)", tags: ["PaymentsToAcquireBusinessesNetOfCashAcquired"] },
  { label: "Kupovina hartija od vrednosti / investicija", tags: ["PaymentsToAcquireInvestments", "PaymentsToAcquireAvailableForSaleSecuritiesDebt", "PaymentsToAcquireMarketableSecurities"] },
  { label: "Otplata dugova", tags: ["RepaymentsOfLongTermDebt", "RepaymentsOfDebt", "RepaymentsOfSeniorDebt", "RepaymentsOfNotesPayable"] },
  { label: "Porezi plaćeni za akcije zaposlenih", tags: ["PaymentsRelatedToTaxWithholdingForShareBasedCompensation"] },
  { label: "Ostala ulaganja (ukupno iz investicionih aktivnosti)", tags: ["NetCashProvidedByUsedInInvestingActivities"] },
  { label: "Ukupno iz finansijskih aktivnosti", tags: ["NetCashProvidedByUsedInFinancingActivities"] },
];

export async function freeCashflow(ticker: string): Promise<CashflowResult> {
  const info = await getFilings(ticker);
  const q = info.tenQ[0];
  if (!q) throw new Error("Nema pronađenog 10-Q");
  const cf = await companyFacts(info.cik);
  const OCF = ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"];
  const CAPEX = ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsForCapitalImprovements"];
  const end = q.reportDate;
  const cur = flow(cf, OCF, q.accession, end, null);
  if (!cur) throw new Error("U XBRL podacima ovog 10-Q nije pronađen 'novac iz poslovanja'");
  const priorEnd = addYears(end, -1);
  const prior = flow(cf, OCF, q.accession, priorEnd, cur.dur);
  const capCur = flow(cf, CAPEX, q.accession, end, cur.dur);
  const capPrior = flow(cf, CAPEX, q.accession, priorEnd, cur.dur);
  const months = Math.round(cur.dur / 30.4);
  const notes: string[] = [];
  if (!capCur) notes.push("Ulaganja u nekretnine i opremu nisu pronađena pod očekivanim XBRL oznakama — slobodni novčani tok se zato ne može izračunati.");
  else if (capCur.tag !== "PaymentsToAcquirePropertyPlantAndEquipment") notes.push(`Ulaganja u opremu su uzeta iz oznake ${capCur.tag} (kompanija koristi drugačiji naziv).`);
  notes.push("Slobodni novčani tok = novac iz poslovanja minus ulaganja u nekretnine i opremu (izračunato). Ne uključuje finansijski lizing i druge definicije koje kompanija sama koristi.");

  const others: CashRow[] = [];
  for (const o of OTHER_CASH) {
    const c = flow(cf, o.tags, q.accession, end, cur.dur);
    const p = flow(cf, o.tags, q.accession, priorEnd, cur.dur);
    if (c || p) others.push({ label: o.label, cur: c?.val ?? null, prior: p?.val ?? null });
  }
  return {
    kind: "cashflow",
    periodLabel: `${months} meseci do ${end}`,
    priorLabel: `${months} meseci do ${priorEnd}`,
    ocf: { label: "Novac iz poslovanja", cur: cur.val, prior: prior?.val ?? null },
    capex: { label: "Ulaganja u nekretnine i opremu", cur: capCur?.val ?? null, prior: capPrior?.val ?? null, tagNote: capCur?.tag ?? "" },
    fcf: {
      label: "Slobodni novčani tok (izračunato)",
      cur: capCur ? cur.val - capCur.val : null,
      prior: prior && capPrior ? prior.val - capPrior.val : null,
    },
    others,
    source: q.url,
    notes,
  };
}

// ------------------------------------------------- 7. kvartal naspram kvartala

export interface QuarterRow { label: string; cur: number; ref: number; change: number; pct: number | null; unit: "usd" | "eps" }
export interface QuarterResult {
  kind: "quarter";
  curLabel: string;
  refLabel: string;
  refKind: "prethodni kvartal" | "isti kvartal prošle godine";
  rows: QuarterRow[];
  unchanged: number;
  source: string;
  notes: string[];
}

const FLOW_ITEMS: { label: string; tags: string[]; unit?: string }[] = [
  { label: "Prihodi", tags: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet"] },
  { label: "Trošak prodatih proizvoda/usluga", tags: ["CostOfRevenue", "CostOfGoodsAndServicesSold"] },
  { label: "Bruto dobit", tags: ["GrossProfit"] },
  { label: "Istraživanje i razvoj", tags: ["ResearchAndDevelopmentExpense"] },
  { label: "Prodaja i marketing", tags: ["SellingAndMarketingExpense", "MarketingAndAdvertisingExpense"] },
  { label: "Opšti i administrativni troškovi", tags: ["GeneralAndAdministrativeExpense"] },
  { label: "Prodaja, opšti i administrativni troškovi (ukupno)", tags: ["SellingGeneralAndAdministrativeExpense"] },
  { label: "Operativna dobit", tags: ["OperatingIncomeLoss"] },
  { label: "Porez na dobit", tags: ["IncomeTaxExpenseBenefit"] },
  { label: "Neto dobit", tags: ["NetIncomeLoss"] },
  { label: "Zarada po akciji (razvodnjena)", tags: ["EarningsPerShareDiluted"], unit: "USD/shares" },
];
const INSTANT_ITEMS: { label: string; tags: string[] }[] = [
  { label: "Gotovina i ekvivalenti", tags: ["CashAndCashEquivalentsAtCarryingValue"] },
  { label: "Potraživanja od kupaca", tags: ["AccountsReceivableNetCurrent"] },
  { label: "Zalihe", tags: ["InventoryNet"] },
  { label: "Ukupna obrtna imovina", tags: ["AssetsCurrent"] },
  { label: "Ukupna imovina", tags: ["Assets"] },
  { label: "Ukupne kratkoročne obaveze", tags: ["LiabilitiesCurrent"] },
  { label: "Ukupne obaveze", tags: ["Liabilities"] },
  { label: "Dugoročni dug", tags: ["LongTermDebtNoncurrent", "LongTermDebt"] },
  { label: "Kapital akcionara", tags: ["StockholdersEquity"] },
];

const MOVED_PCT = 0.02; // promena od 2% i više se računa kao "pomerila se"

export async function freeQuarter(ticker: string): Promise<QuarterResult> {
  const info = await getFilings(ticker);
  const [a, b] = info.tenQ;
  if (!a) throw new Error("Nema pronađenog 10-Q");
  const cf = await companyFacts(info.cik);
  const consecutive = !!b && days(b.reportDate, a.reportDate) > 60 && days(b.reportDate, a.reportDate) < 130;
  const notes: string[] = [];
  let refAccn = a.accession;
  let refEnd = addYears(a.reportDate, -1);
  let refKind: QuarterResult["refKind"] = "isti kvartal prošle godine";
  if (consecutive && b) {
    refAccn = b.accession;
    refEnd = b.reportDate;
    refKind = "prethodni kvartal";
  } else {
    notes.push("Prethodni kvartal nije u 10-Q (poslednji kvartal godine je u 10-K), pa je poređenje sa istim kvartalom prošle godine.");
  }
  const rows: QuarterRow[] = [];
  let unchanged = 0;
  for (const it of FLOW_ITEMS) {
    const c = flow(cf, it.tags, a.accession, a.reportDate, 91, it.unit);
    const r = flow(cf, it.tags, refAccn, refEnd, 91, it.unit);
    if (!c || !r) continue;
    push(rows, it.label, c.val, r.val, it.unit ? "eps" : "usd", () => unchanged++);
  }
  for (const it of INSTANT_ITEMS) {
    const c = instant(cf, it.tags, a.accession, a.reportDate);
    const r = instant(cf, it.tags, refAccn, refEnd);
    if (!c || !r) continue;
    push(rows, it.label + " (stanje na kraju)", c.val, r.val, "usd", () => unchanged++);
  }
  if (!rows.length && !unchanged) throw new Error("U XBRL podacima nisu pronađene stavke za poređenje");
  return {
    kind: "quarter",
    curLabel: `kvartal do ${a.reportDate}`,
    refLabel: `kvartal do ${refEnd}`,
    refKind,
    rows,
    unchanged,
    source: a.url,
    notes,
  };
}

function push(rows: QuarterRow[], label: string, cur: number, ref: number, unit: "usd" | "eps", onSame: () => void) {
  const change = cur - ref;
  const pct = ref !== 0 ? change / Math.abs(ref) : null;
  if (pct != null && Math.abs(pct) < MOVED_PCT) return onSame();
  if (pct == null && change === 0) return onSame();
  rows.push({ label, cur, ref, change, pct, unit });
}

// -------------------------------------------------- tekst izveštaja (6.)

async function filingText(f: Filing): Promise<string> {
  const res = await fetch(f.url, { headers: { "User-Agent": UA }, next: { revalidate: 86400 } }).catch(() => null);
  if (!res || !res.ok) throw new Error(`Izveštaj nije dostupan (${f.form}, ${f.filingDate})`);
  let html = await res.text();
  html = html.replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, " ").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ");
  const text = html
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8217;|&rsquo;/g, "’")
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, " ");
  return text;
}

export interface CustomersResult {
  kind: "customers";
  latest: { form: string; filingDate: string; url: string; sentences: string[] };
  previous: { form: string; filingDate: string; url: string; sentences: string[] } | null;
  changed: boolean | null; // null = ne može da se utvrdi
  notes: string[];
}

const CUSTOMER_WORD = /\b(customers?|clients?|distributors?|wholesalers?|resellers?|partners?|payers?)\b/i;
// procenat od 10 naviše (npr. "12%") ili izričito "više od 10%"
const PCT_GE10 = /\b(?:[1-9]\d|100)(?:\.\d+)?\s?(?:%|percent)|\b(?:more than|over|exceed(?:ed|s)?|at least) (?:10|ten)\b/i;
// kontekst koncentracije (da se ne hvataju rečenice o rastu prihoda od 25% i slično)
const CONCENTRATION = /(accounted for|represent(?:ed|s|ing)|comprised|concentration|largest (?:customer|distributor)|significant customers?|individually|each of which|no (?:single )?customer|any (?:single )?customer|one customer|(?:two|three|four) customers)/i;

function customerSentences(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/(?<=[.!?])\s+(?=[A-Z“"])|\n+/)) {
    const s = raw.replace(/\s+/g, " ").trim();
    if (s.length < 40 || s.length > 600) continue;
    if (!CUSTOMER_WORD.test(s) || !PCT_GE10.test(s) || !CONCENTRATION.test(s)) continue;
    if (!/(revenue|sales|receivable|accounts receivable|concentration|net sales)/i.test(s)) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= 6) break;
  }
  return out;
}

export async function freeCustomers(ticker: string): Promise<CustomersResult> {
  const info = await getFilings(ticker);
  const [a, b] = info.tenQ;
  if (!a) throw new Error("Nema pronađenog 10-Q");
  const [ta, tb] = await Promise.all([filingText(a), b ? filingText(b).catch(() => null) : Promise.resolve(null)]);
  const sa = customerSentences(ta);
  const sb = tb ? customerSentences(tb) : null;
  const norm = (arr: string[]) => arr.map((s) => s.replace(/[\d.,%$]+/g, "#").toLowerCase()).sort().join("|");
  const notes = ["Rečenice su pronađene pravilima (reč o kupcu + 10% + prihod/potraživanja) i prepisane doslovno; ako izveštaj formuliše koncentraciju drugačije, rečenica može izostati."];
  if (!sa.length) notes.push("U najnovijem 10-Q nije pronađena rečenica o kupcu preko 10% — to obično znači da nijedan pojedinačni kupac ne prelazi taj prag, ali proveri originalni dokument.");
  return {
    kind: "customers",
    latest: { form: a.form, filingDate: a.filingDate, url: a.url, sentences: sa },
    previous: b && sb ? { form: b.form, filingDate: b.filingDate, url: b.url, sentences: sb } : null,
    changed: sb ? (sa.length === 0 && sb.length === 0 ? false : norm(sa) !== norm(sb)) : null,
    notes,
  };
}

// ------------------------------------------------ 1. segmenti (inline XBRL)

export interface SegmentRow { name: string; cur: number; prior: number | null; share: number | null; yoy: number | null }
export interface SegmentsResult {
  kind: "segments";
  periodLabel: string;
  priorLabel: string;
  axisLabel: string;
  total: { cur: number | null; prior: number | null };
  rows: SegmentRow[];
  source: string;
  notes: string[];
}

const REV_CONCEPTS = ["us-gaap:Revenues", "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax", "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax", "us-gaap:SalesRevenueNet"];

function humanize(member: string): string {
  const m = member.includes(":") ? member.split(":")[1] : member;
  return m.replace(/Member$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").trim();
}

interface Ctx { start?: string; end: string; dims: { dim: string; member: string }[] }

function parseContexts(html: string): Map<string, Ctx> {
  const map = new Map<string, Ctx>();
  const re = /<(?:xbrli:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:xbrli:)?context>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const body = m[2];
    const start = /<(?:xbrli:)?startDate>([^<]+)</.exec(body)?.[1]?.trim();
    const end = (/<(?:xbrli:)?endDate>([^<]+)</.exec(body) ?? /<(?:xbrli:)?instant>([^<]+)</.exec(body))?.[1]?.trim();
    if (!end) continue;
    const dims: Ctx["dims"] = [];
    const dr = /<xbrldi:explicitMember[^>]*dimension="([^"]+)"[^>]*>([^<]+)<\/xbrldi:explicitMember>/g;
    let d: RegExpExecArray | null;
    while ((d = dr.exec(body))) dims.push({ dim: d[1], member: d[2].trim() });
    map.set(m[1], { start, end, dims });
  }
  return map;
}

function parseNumbers(html: string): { name: string; ctx: string; val: number }[] {
  const out: { name: string; ctx: string; val: number }[] = [];
  const re = /<ix:nonFraction\b([^>]*)>([\s\S]*?)<\/ix:nonFraction>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const name = /\bname="([^"]+)"/.exec(attrs)?.[1];
    const ctx = /\bcontextRef="([^"]+)"/.exec(attrs)?.[1];
    if (!name || !ctx) continue;
    const scale = Number(/\bscale="(-?\d+)"/.exec(attrs)?.[1] ?? 0);
    const neg = /\bsign="-"/.test(attrs);
    const txt = m[2].replace(/<[^>]+>/g, "").replace(/[,\s]/g, "");
    const fmtZero = /ixt[^"]*:(zerodash|fixed-zero)/.test(attrs);
    const num = fmtZero ? 0 : Number(txt.replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(num) || (!fmtZero && txt === "")) continue;
    out.push({ name, ctx, val: (neg ? -1 : 1) * num * 10 ** scale });
  }
  return out;
}

export async function freeSegments(ticker: string): Promise<SegmentsResult> {
  const info = await getFilings(ticker);
  const q = info.tenQ[0];
  if (!q) throw new Error("Nema pronađenog 10-Q");
  const res = await fetch(q.url, { headers: { "User-Agent": UA }, next: { revalidate: 86400 } });
  if (!res.ok) throw new Error(secErrorMessage(res.status, "www.sec.gov"));
  const html = await res.text();
  const ctxs = parseContexts(html);
  const nums = parseNumbers(html).filter((n) => REV_CONCEPTS.includes(n.name));
  if (!ctxs.size || !nums.length) throw new Error("U ovom 10-Q nisu pronađeni strukturirani (XBRL) podaci o prihodima");

  const end = q.reportDate;
  const priorEnd = addYears(end, -1);
  const near = (a: string, b: string) => Math.abs(days(a, b)) <= 5;
  // trajanje: tromesečje ako postoji, inače najduže (od početka godine)
  const durOf = (c: Ctx) => (c.start ? days(c.start, c.end) : 0);
  const candidates = nums.map((n) => ({ ...n, c: ctxs.get(n.ctx) })).filter((n): n is typeof n & { c: Ctx } => !!n.c && !!n.c.start && near(n.c.end, end));
  const hasQuarter = candidates.some((n) => durOf(n.c) >= 80 && durOf(n.c) <= 100);
  const wantDur = hasQuarter ? 91 : Math.max(...candidates.map((n) => durOf(n.c)));
  const sameDur = (c: Ctx) => Math.abs(durOf(c) - wantDur) <= 12;

  const AXES = ["StatementBusinessSegmentsAxis", "ProductOrServiceAxis"];
  let axisUsed = "";
  const byMember = new Map<string, { cur?: number; prior?: number }>();
  for (const axis of AXES) {
    byMember.clear();
    for (const n of nums) {
      const c = ctxs.get(n.ctx);
      if (!c || !c.start || !sameDur(c)) continue;
      if (c.dims.length !== 1 || !c.dims[0].dim.endsWith(axis)) continue;
      const slot = near(c.end, end) ? "cur" : near(c.end, priorEnd) ? "prior" : null;
      if (!slot) continue;
      const row = byMember.get(c.dims[0].member) ?? {};
      row[slot] = Math.max(row[slot] ?? 0, n.val);
      byMember.set(c.dims[0].member, row);
    }
    if ([...byMember.values()].some((r) => r.cur != null)) {
      axisUsed = axis;
      break;
    }
  }
  const totalOf = (target: string) => {
    let best: number | null = null;
    for (const n of nums) {
      const c = ctxs.get(n.ctx);
      if (!c || !c.start || c.dims.length || !sameDur(c) || !near(c.end, target)) continue;
      best = best == null ? n.val : Math.max(best, n.val);
    }
    return best;
  };
  const totalCur = totalOf(end);
  const totalPrior = totalOf(priorEnd);
  const rows: SegmentRow[] = [...byMember.entries()]
    .filter(([, r]) => r.cur != null)
    .map(([member, r]) => ({
      name: humanize(member),
      cur: r.cur as number,
      prior: r.prior ?? null,
      share: totalCur ? (r.cur as number) / totalCur : null,
      yoy: r.prior ? (r.cur as number) / r.prior - 1 : null,
    }))
    .sort((a, b) => b.cur - a.cur);
  const notes: string[] = [];
  if (!rows.length) notes.push("Kompanija u XBRL podacima ovog 10-Q ne iskazuje prihode po segmentima ili proizvodima (ili koristi nestandardne oznake). Pogledaj belešku o segmentima u originalnom dokumentu.");
  else {
    notes.push(`Izvor brojeva: inline XBRL oznake u 10-Q (osa ${axisUsed === "StatementBusinessSegmentsAxis" ? "poslovnih segmenata" : "proizvoda i usluga"}); u dokumentu to je beleška o segmentima/prihodima. Nazivi su preuzeti iz oznaka i ostaju na engleskom.`);
    const sum = rows.reduce((s, r) => s + r.cur, 0);
    if (totalCur && Math.abs(sum - totalCur) / totalCur > 0.02) notes.push("Zbir prikazanih stavki se razlikuje od ukupnih prihoda za više od 2% (npr. postoji stavka „ostalo“ ili usklađenja) — proveri u dokumentu.");
  }
  return {
    kind: "segments",
    periodLabel: `${Math.round(wantDur / 30.4)} meseca do ${end}`,
    priorLabel: `isti period do ${priorEnd}`,
    axisLabel: axisUsed === "StatementBusinessSegmentsAxis" ? "Poslovni segmenti" : "Proizvodi i usluge",
    total: { cur: totalCur, prior: totalPrior },
    rows,
    source: q.url,
    notes,
  };
}

export type FreeKind = "segments" | "cashflow" | "customers" | "quarter";
export type FreeResult = SegmentsResult | CashflowResult | CustomersResult | QuarterResult;

export async function runFree(ticker: string, kind: FreeKind): Promise<FreeResult> {
  switch (kind) {
    case "segments": return freeSegments(ticker);
    case "cashflow": return freeCashflow(ticker);
    case "customers": return freeCustomers(ticker);
    case "quarter": return freeQuarter(ticker);
  }
}
