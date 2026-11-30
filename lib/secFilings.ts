/* eslint-disable @typescript-eslint/no-explicit-any -- oblik JSON/XML odgovora SEC-a se ne kontroliše, polja se čitaju defanzivno */
// SEC EDGAR: pronalaženje izveštaja (10-Q, 10-K) i Form 4 prijava insajdera.
// Samo američki emitenti koji podnose 10-Q/10-K (TSMC i Investor AB ne
// podnose te obrasce). EDGAR traži da se klijent predstavi User-Agent-om;
// opciono se može postaviti SEC_USER_AGENT na Vercel-u (npr. "Ime kontakt@email").

import { XMLParser } from "fast-xml-parser";

export { SEC_COMPANIES } from "@/lib/secCompanies";

// CIK brojevi su stalni; fiksna lista štedi jedan poziv ka SEC-u i izbegava www.sec.gov/files.
const KNOWN_CIK: Record<string, string> = {
  V: "1403161", MA: "1141391", AXP: "4962", NVDA: "1045810", AMZN: "1018724",
  META: "1326801", GOOGL: "1652044", MSFT: "789019", MRK: "310158", KO: "21344",
};

const UA = process.env.SEC_USER_AGENT || "NemvidaFinance research tool";

// Opis stanja promenljive SEC_USER_AGENT bez otkrivanja njene vrednosti.
function uaStatus(): string {
  const v = process.env.SEC_USER_AGENT;
  const env = process.env.VERCEL_ENV ?? "nepoznato";
  if (!v) return `SEC_USER_AGENT NIJE vidljiva serveru (okruženje: ${env}) — promenljiva nije sačuvana za ovo okruženje ili ime nije tačno.`;
  return `SEC_USER_AGENT je postavljena (okruženje: ${env}, ${v.length} znakova, ${v.includes("@") ? "sadrži @" : "NE sadrži @ — treba da sadrži e-mail adresu"}).`;
}

export function secErrorMessage(status: number, host: string, body = ""): string {
  const base = `SEC EDGAR odgovorio sa ${status} (${host}).`;
  if (status === 403 || status === 429) {
    const snippet = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
    return `${base} ${uaStatus()}${snippet ? ` Odgovor SEC-a: "${snippet}".` : ""} SEC traži da se klijent predstavi imenom i e-mail adresom (promenljiva SEC_USER_AGENT na Vercel-u, npr. "Nemvida Finance tvoja.adresa@gmail.com").`;
  }
  return base;
}

async function secJson(url: string, revalidate = 3600): Promise<any> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, next: { revalidate } });
  if (!res.ok) throw new Error(secErrorMessage(res.status, new URL(url).hostname, await res.text().catch(() => "")));
  return res.json();
}

export interface Filing {
  form: string;
  accession: string;
  filingDate: string;
  reportDate: string;
  url: string;
  primaryDocument: string;
}

export interface CompanyFilings {
  cik: string; // bez vodećih nula
  name: string;
  tenQ: Filing[]; // najnoviji prvi
  tenK: Filing[];
  form4: Filing[];
}

function docUrl(cik: string, accession: string, doc: string): string {
  return `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replace(/-/g, "")}/${doc}`;
}

export async function getFilings(ticker: string): Promise<CompanyFilings> {
  const cik = KNOWN_CIK[ticker.toUpperCase()];
  if (!cik) throw new Error(`Tiker ${ticker} nije podržan`);
  const entry = { title: ticker };
  const sub = await secJson(`https://data.sec.gov/submissions/CIK${cik.padStart(10, "0")}.json`);
  const r = sub?.filings?.recent;
  if (!r?.form) throw new Error("EDGAR nije vratio listu prijava");
  const all: Filing[] = r.form.map((form: string, i: number) => ({
    form,
    accession: r.accessionNumber[i],
    filingDate: r.filingDate[i],
    reportDate: r.reportDate?.[i] ?? "",
    primaryDocument: r.primaryDocument[i],
    url: docUrl(cik, r.accessionNumber[i], r.primaryDocument[i]),
  }));
  return {
    cik,
    name: sub.name ?? entry.title,
    tenQ: all.filter((f) => f.form === "10-Q").slice(0, 3),
    tenK: all.filter((f) => f.form === "10-K").slice(0, 3),
    form4: all.filter((f) => f.form === "4"),
  };
}

// ----------------------------------------------------------- Form 4

export type TxKind = "prodaja-plan" | "prodaja-svojevoljna" | "porez" | "izvrsenje" | "dodela" | "poklon" | "kupovina" | "drugo";

export interface InsiderTx {
  owner: string;
  role: string;
  date: string;
  filedOn: string;
  code: string;
  shares: number | null;
  price: number | null;
  disposed: boolean; // true = otuđeno
  kind: TxKind;
  kindLabel: string;
  footnotes: string[];
  link: string;
  isSale: boolean;
}

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  isArray: (name) => ["nonDerivativeTransaction", "derivativeTransaction", "footnote", "reportingOwner", "footnoteId"].includes(name),
});

const val = (x: any): any => (x && typeof x === "object" && "value" in x ? x.value : x);
const num = (x: any): number | null => {
  const n = Number(val(x));
  return Number.isFinite(n) ? n : null;
};

const CODE_LABEL: Record<string, string> = {
  S: "Prodaja na tržištu",
  F: "Zadržano za porez / cenu opcije",
  M: "Izvršenje opcija",
  A: "Dodela akcija (nagrada)",
  G: "Poklon",
  P: "Kupovina na tržištu",
  D: "Povraćaj kompaniji",
  C: "Konverzija",
  X: "Izvršenje derivata",
};

function classify(code: string, planned: boolean, notes: string): { kind: TxKind; label: string } {
  const taxy = /withh|to cover.*tax|tax (obligation|liabilit|withholding)|taxes/i.test(notes);
  if (code === "S") {
    if (planned) return { kind: "prodaja-plan", label: "Prodaja — unapred planirana (plan 10b5-1)" };
    if (taxy) return { kind: "porez", label: "Prodaja radi plaćanja poreza" };
    return { kind: "prodaja-svojevoljna", label: "Prodaja — svojevoljna (nema oznake plana ni poreza)" };
  }
  if (code === "F") return { kind: "porez", label: "Zadržano radi plaćanja poreza (automatski, ne prodaja na tržištu)" };
  if (code === "M" || code === "X" || code === "C") return { kind: "izvrsenje", label: CODE_LABEL[code] ?? "Izvršenje" };
  if (code === "A") return { kind: "dodela", label: CODE_LABEL.A };
  if (code === "G") return { kind: "poklon", label: CODE_LABEL.G };
  if (code === "P") return { kind: "kupovina", label: CODE_LABEL.P };
  return { kind: "drugo", label: CODE_LABEL[code] ?? `Šifra ${code}` };
}

async function parseForm4(cik: string, f: Filing): Promise<InsiderTx[]> {
  // primaryDocument je često "xslF345X05/obrazac.xml" (prikazna verzija) — sirovi XML je bez tog foldera
  const raw = f.primaryDocument.replace(/^xsl[^/]*\//, "");
  const res = await fetch(docUrl(cik, f.accession, raw), { headers: { "User-Agent": UA }, next: { revalidate: 86400 } });
  if (!res.ok) return [];
  const doc = xml.parse(await res.text())?.ownershipDocument;
  if (!doc) return [];
  const owner = doc.reportingOwner?.[0];
  const name = String(owner?.reportingOwnerId?.rptOwnerName ?? "?");
  const rel = owner?.reportingOwnerRelationship ?? {};
  const roles = [rel.officerTitle, String(rel.isDirector) === "1" || rel.isDirector === true ? "direktor (član odbora)" : null, String(rel.isTenPercentOwner) === "1" ? "vlasnik >10%" : null].filter(Boolean);
  const foot = new Map<string, string>();
  for (const fn of doc.footnotes?.footnote ?? []) foot.set(String(fn["@_id"]), String(fn["#text"] ?? "").replace(/\s+/g, " ").trim());
  const planFlag = String(doc.aff10b5One) === "1" || doc.aff10b5One === true;

  const out: InsiderTx[] = [];
  for (const t of doc.nonDerivativeTable?.nonDerivativeTransaction ?? []) {
    const code = String(t.transactionCoding?.transactionCode ?? "");
    const ids = new Set<string>();
    const walk = (o: any) => {
      if (!o || typeof o !== "object") return;
      for (const [k, v] of Object.entries(o)) {
        if (k === "footnoteId") for (const x of v as any[]) ids.add(String((x as any)["@_id"]));
        else walk(v);
      }
    };
    walk(t);
    const notes = [...ids].map((id) => foot.get(id)).filter((s): s is string => !!s);
    const joined = notes.join(" ");
    const planned = planFlag || /10b5-1/i.test(joined);
    const { kind, label } = classify(code, planned, joined);
    out.push({
      owner: name,
      role: roles.join(", ") || "insajder",
      date: String(val(t.transactionDate) ?? ""),
      filedOn: f.filingDate,
      code,
      shares: num(t.transactionAmounts?.transactionShares),
      price: num(t.transactionAmounts?.transactionPricePerShare),
      disposed: String(val(t.transactionAmounts?.transactionAcquiredDisposedCode)) === "D",
      kind,
      kindLabel: label,
      footnotes: notes,
      link: f.url.replace(/\/xsl[^/]*\//, "/"),
      isSale: code === "S" || code === "F",
    });
  }
  return out;
}

export async function getInsiderTrades(ticker: string, days = 90): Promise<{ company: string; trades: InsiderTx[]; filingsChecked: number; truncated: boolean }> {
  const info = await getFilings(ticker);
  const cutoff = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const recent = info.form4.filter((f) => f.filingDate >= cutoff);
  const MAX = 60;
  const picked = recent.slice(0, MAX);
  const trades: InsiderTx[] = [];
  for (let i = 0; i < picked.length; i += 5) {
    const batch = await Promise.all(picked.slice(i, i + 5).map((f) => parseForm4(info.cik, f).catch(() => [] as InsiderTx[])));
    batch.forEach((b) => trades.push(...b));
  }
  trades.sort((a, b) => (b.date || b.filedOn).localeCompare(a.date || a.filedOn));
  return { company: info.name, trades, filingsChecked: picked.length, truncated: recent.length > MAX };
}
