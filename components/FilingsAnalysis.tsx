"use client";

import { useEffect, useState } from "react";
import { SEC_COMPANIES } from "@/lib/secCompanies";
import type { InsiderTx } from "@/lib/secFilings";
import type { AnalysisOutcome, AnalysisResult } from "@/lib/secAnalysis";
import type { CashflowResult, CustomersResult, FreeResult, QuarterResult, SegmentsResult } from "@/lib/secFree";
import { translateToSerbian } from "@/lib/clientData";

// Stranica Izveštaji: sedam analiza SEC izveštaja po kompaniji. Šest radi
// Claude (na klik, troši kredit), a Form 4 insajdera sajt čita sam i pravilima
// (besplatno). Rezultati se pamte u pregledaču po kompaniji.

type SectionId = "segments" | "outlook" | "risks" | "cashflow" | "insiders" | "customers" | "quarter";

const SECTIONS: { id: SectionId; no: number; title: string; desc: string; ai: boolean }[] = [
  { id: "segments", no: 1, title: "Prihodi po poslovnim segmentima", desc: "Udeo svakog segmenta u ukupnim prihodima i rast ili pad u odnosu na prošlu godinu. Iz XBRL podataka izveštaja — besplatno.", ai: false },
  { id: "outlook", no: 2, title: "Izgledi, prognoze i planovi potrošnje — šta se promenilo", desc: "Doslovni citati iz oba izveštaja i objašnjenje promene. Čita Claude (troši kredit).", ai: true },
  { id: "risks", no: 3, title: "Faktori rizika — samo novo", desc: "Šta je novo u faktorima rizika; ako 10-K ništa ne dodaje, poređenje odeljka 1A iz poslednja dva 10-K. Čita Claude (troši kredit).", ai: true },
  { id: "cashflow", no: 4, title: "Slobodni novčani tok i gde je još otišao novac", desc: "Novac iz poslovanja minus ulaganja u opremu, od početka godine naspram prošle, uz otkup akcija, dividende, akvizicije i dug. Iz XBRL-a — besplatno.", ai: false },
  { id: "insiders", no: 5, title: "Insajderske prodaje (Form 4, poslednjih 90 dana)", desc: "Šifra transakcije i fusnote: planirana, poreska ili svojevoljna prodaja. Besplatno.", ai: false },
  { id: "customers", no: 6, title: "Koncentracija kupaca (preko 10%)", desc: "Doslovne rečenice o kupcima preko 10% iz najnovijeg i prethodnog izveštaja i da li se promenilo. Besplatno.", ai: false },
  { id: "quarter", no: 7, title: "Ovaj kvartal naspram prethodnog", desc: "Samo stavke koje su se pomerile za 2% ili više, sa oba broja i promenom. Besplatno.", ai: false },
];

const FREE_IDS = ["segments", "cashflow", "customers", "quarter"] as const;

function money(v: number | null): string {
  if (v == null) return "—";
  const a = Math.abs(v);
  const sign = v < 0 ? "−" : "";
  if (a >= 1e9) return `${sign}${(a / 1e9).toFixed(2).replace(".", ",")} mlrd $`;
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(0)} mil $`;
  return `${sign}${a.toFixed(0)} $`;
}
const pct = (x: number | null) => (x == null ? "—" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1).replace(".", ",")}%`);
const pctCls = (x: number | null) => (x == null ? "" : x >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400");

// ---- mali Markdown prikaz (naslovi, liste, citati, tabele, podebljano) ----
function inline(s: string): React.ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((p, i) =>
    p.startsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : p.startsWith("`") ? <code key={i} className="px-1 rounded bg-zinc-100 dark:bg-zinc-800 text-[0.9em]">{p.slice(1, -1)}</code> : p
  );
}

function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: React.ReactNode[] = [];
  let i = 0;
  const isRow = (l: string) => l.trim().startsWith("|");
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    if (isRow(l)) {
      const rows: string[] = [];
      while (i < lines.length && isRow(lines[i])) rows.push(lines[i++]);
      const cells = (r: string) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const header = cells(rows[0]);
      const body = rows.slice(1).filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r)).map(cells);
      out.push(
        <div key={out.length} className="overflow-x-auto my-2">
          <table className="w-full text-sm border-collapse">
            <thead><tr>{header.map((h, k) => <th key={k} className="text-left font-semibold border-b border-zinc-300 dark:border-zinc-700 py-1 pr-3">{inline(h)}</th>)}</tr></thead>
            <tbody>{body.map((r, a) => <tr key={a} className="border-b border-zinc-100 dark:border-zinc-800">{r.map((c, k) => <td key={k} className="py-1 pr-3 align-top">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
      continue;
    }
    if (/^#{1,4}\s/.test(l)) {
      out.push(<h4 key={out.length} className="font-semibold mt-3 text-zinc-900 dark:text-zinc-100">{inline(l.replace(/^#+\s*/, ""))}</h4>);
      i++; continue;
    }
    if (/^>\s?/.test(l)) {
      const q: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ""));
      out.push(<blockquote key={out.length} className="my-2 border-l-4 border-zinc-300 dark:border-zinc-600 pl-3 italic text-zinc-600 dark:text-zinc-400">{inline(q.join(" "))}</blockquote>);
      continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
      out.push(<ul key={out.length} className="list-disc pl-5 my-1 space-y-0.5">{items.map((t, k) => <li key={k}>{inline(t)}</li>)}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !isRow(lines[i]) && !/^(#{1,4}\s|>|\s*([-*•]|\d+[.)])\s+)/.test(lines[i])) para.push(lines[i++]);
    out.push(<p key={out.length} className="my-1">{inline(para.join(" "))}</p>);
  }
  return <div className="text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">{out}</div>;
}

function save(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} }
function load<T>(key: string): T | null { try { const r = localStorage.getItem(key); return r ? (JSON.parse(r) as T) : null; } catch { return null; } }

interface InsidersData { company: string; trades: InsiderTx[]; filingsChecked: number; truncated: boolean }

function Insiders({ data }: { data: InsidersData }) {
  const [onlySales, setOnlySales] = useState(true);
  const rows = onlySales ? data.trades.filter((t) => t.isSale) : data.trades;
  const tone: Record<string, string> = {
    "prodaja-plan": "text-emerald-700 dark:text-emerald-400",
    "prodaja-svojevoljna": "text-red-700 dark:text-red-400",
    porez: "text-zinc-600 dark:text-zinc-300",
  };
  const planned = data.trades.filter((t) => t.kind === "prodaja-plan").length;
  const choice = data.trades.filter((t) => t.kind === "prodaja-svojevoljna").length;
  const tax = data.trades.filter((t) => t.kind === "porez").length;
  return (
    <div>
      <p className="text-sm text-zinc-700 dark:text-zinc-300 mb-2">
        Pregledano prijava Form 4: <b>{data.filingsChecked}</b>{data.truncated ? " (prikazano najnovijih 60)" : ""}. Prodaje/zadržavanja: <b className="text-emerald-700 dark:text-emerald-400">{planned} planiranih</b>, <b>{tax} poreskih</b>, <b className="text-red-700 dark:text-red-400">{choice} svojevoljnih</b>.
      </p>
      <label className="text-xs text-zinc-500 flex items-center gap-1.5 mb-2 cursor-pointer">
        <input type="checkbox" checked={onlySales} onChange={(e) => setOnlySales(e.target.checked)} /> Prikaži samo prodaje i poreska zadržavanja (isključi dodele, izvršenja opcija, poklone)
      </label>
      {rows.length === 0 ? (
        <p className="text-sm text-zinc-500">Nema prijava u poslednjih 90 dana.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="text-left text-zinc-500 uppercase">
                <th className="py-1 pr-2">Datum</th><th className="pr-2">Insajder</th><th className="pr-2">Šifra</th><th className="pr-2 text-right">Akcija</th><th className="pr-2 text-right">Cena</th><th className="pr-2">Vrsta</th><th>Fusnote</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t, i) => (
                <tr key={i} className="border-t border-zinc-100 dark:border-zinc-800 align-top">
                  <td className="py-1.5 pr-2 whitespace-nowrap">{t.date}</td>
                  <td className="pr-2"><a className="underline" href={t.link} target="_blank" rel="noreferrer">{t.owner}</a><div className="text-zinc-400">{t.role}</div></td>
                  <td className="pr-2 font-mono">{t.code}</td>
                  <td className="pr-2 text-right tabular-nums">{t.shares != null ? t.shares.toLocaleString("en-US") : "—"}</td>
                  <td className="pr-2 text-right tabular-nums">{t.price != null ? `$${t.price.toFixed(2)}` : "—"}</td>
                  <td className={`pr-2 font-medium ${tone[t.kind] ?? ""}`}>{t.kindLabel}</td>
                  <td className="text-zinc-500">{t.footnotes.length ? t.footnotes.join(" · ") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-zinc-400 mt-2">Pravila: šifra S + oznaka plana 10b5-1 (u obrascu ili fusnoti) = planirana; fusnota o porezu ili šifra F = poreska; ostale prodaje bez ovih oznaka = svojevoljne. Fusnote su citirane iz obrasca; za pun kontekst otvori obrazac klikom na ime.</p>
    </div>
  );
}


function Notes({ notes, source }: { notes: string[]; source: string }) {
  return (
    <div className="mt-2 text-[11px] text-zinc-400 space-y-0.5">
      {notes.map((n, i) => <p key={i}>{n}</p>)}
      <p>Izvor: <a className="underline" href={source} target="_blank" rel="noreferrer">originalni izveštaj na sec.gov</a>.</p>
    </div>
  );
}

function SegmentsView({ d }: { d: SegmentsResult }) {
  return (
    <div>
      <p className="text-xs text-zinc-500 mb-2">{d.axisLabel} · {d.periodLabel} naspram {d.priorLabel}</p>
      {d.rows.length > 0 && (
        <table className="w-full text-sm border-collapse">
          <thead><tr className="text-left text-xs uppercase text-zinc-500"><th className="py-1">Segment</th><th className="text-right">Prihod</th><th className="text-right">Udeo</th><th className="text-right">Pre godinu</th><th className="text-right">Promena</th></tr></thead>
          <tbody>
            {d.rows.map((r) => (
              <tr key={r.name} className="border-t border-zinc-100 dark:border-zinc-800">
                <td className="py-1.5">{r.name}</td><td className="text-right tabular-nums">{money(r.cur)}</td>
                <td className="text-right tabular-nums">{r.share != null ? `${(r.share * 100).toFixed(1).replace(".", ",")}%` : "—"}</td>
                <td className="text-right tabular-nums">{money(r.prior)}</td>
                <td className={`text-right tabular-nums font-medium ${pctCls(r.yoy)}`}>{pct(r.yoy)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-zinc-300 dark:border-zinc-700 font-semibold"><td className="py-1.5">Ukupno</td><td className="text-right tabular-nums">{money(d.total.cur)}</td><td /><td className="text-right tabular-nums">{money(d.total.prior)}</td><td className={`text-right tabular-nums ${pctCls(d.total.cur && d.total.prior ? d.total.cur / d.total.prior - 1 : null)}`}>{pct(d.total.cur && d.total.prior ? d.total.cur / d.total.prior - 1 : null)}</td></tr>
          </tbody>
        </table>
      )}
      <Notes notes={d.notes} source={d.source} />
    </div>
  );
}

function CashflowView({ d }: { d: CashflowResult }) {
  const chg = (c: number | null, p: number | null) => (c != null && p ? (c - p) / Math.abs(p) : null);
  const row = (label: string, c: number | null, p: number | null, bold = false) => (
    <tr key={label} className={`border-t border-zinc-100 dark:border-zinc-800 ${bold ? "font-semibold" : ""}`}>
      <td className="py-1.5">{label}</td><td className="text-right tabular-nums">{money(c)}</td><td className="text-right tabular-nums">{money(p)}</td><td className={`text-right tabular-nums ${pctCls(chg(c, p))}`}>{pct(chg(c, p))}</td>
    </tr>
  );
  return (
    <div>
      <table className="w-full text-sm border-collapse">
        <thead><tr className="text-left text-xs uppercase text-zinc-500"><th className="py-1"></th><th className="text-right">{d.periodLabel}</th><th className="text-right">{d.priorLabel}</th><th className="text-right">Promena</th></tr></thead>
        <tbody>
          {row(d.ocf.label, d.ocf.cur, d.ocf.prior)}
          {row(d.capex.label, d.capex.cur, d.capex.prior)}
          {row(d.fcf.label, d.fcf.cur, d.fcf.prior, true)}
          {d.others.length > 0 && <tr><td colSpan={4} className="pt-3 pb-1 text-xs font-semibold uppercase text-zinc-500">Gde je još otišao novac</td></tr>}
          {d.others.map((o) => row(o.label, o.cur, o.prior))}
        </tbody>
      </table>
      <Notes notes={d.notes} source={d.source} />
    </div>
  );
}

function Quote({ text }: { text: string }) {
  const [sr, setSr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    translateToSerbian(text).then((t) => live && setSr(t));
    return () => { live = false; };
  }, [text]);
  return (
    <blockquote className="my-2 border-l-4 border-zinc-300 dark:border-zinc-600 pl-3 text-sm">
      <p className="italic text-zinc-600 dark:text-zinc-400">{text}</p>
      {sr && <p className="mt-1 text-zinc-700 dark:text-zinc-300">{sr} <span className="text-[10px] text-zinc-400">(mašinski prevod)</span></p>}
    </blockquote>
  );
}

function CustomersView({ d }: { d: CustomersResult }) {
  const block = (title: string, f: { form: string; filingDate: string; url: string; sentences: string[] }) => (
    <div className="mb-2">
      <div className="text-xs font-semibold text-zinc-500">{title} (<a className="underline" href={f.url} target="_blank" rel="noreferrer">{f.form}, podnet {f.filingDate}</a>)</div>
      {f.sentences.length ? f.sentences.map((s, i) => <Quote key={i} text={s} />) : <p className="text-sm text-zinc-500">Nije pronađena rečenica o kupcu preko 10%.</p>}
    </div>
  );
  return (
    <div>
      <p className={`text-sm font-medium mb-2 ${d.changed ? "text-amber-700 dark:text-amber-400" : "text-zinc-700 dark:text-zinc-300"}`}>
        {d.changed == null ? "Poređenje sa prethodnim izveštajem nije bilo moguće." : d.changed ? "Formulacija o kupcima se razlikuje u odnosu na prethodni izveštaj — uporedi rečenice ispod." : "Nema promene u odnosu na prethodni izveštaj."}
      </p>
      {block("Najnoviji izveštaj", d.latest)}
      {d.previous && block("Prethodni izveštaj", d.previous)}
      <div className="mt-1 text-[11px] text-zinc-400">{d.notes.map((n, i) => <p key={i}>{n}</p>)}</div>
    </div>
  );
}

function QuarterView({ d }: { d: QuarterResult }) {
  const fmt = (r: { unit: "usd" | "eps" }, v: number) => (r.unit === "eps" ? `${v.toFixed(2)} $` : money(v));
  return (
    <div>
      <p className="text-xs text-zinc-500 mb-2">{d.curLabel} naspram: {d.refLabel} ({d.refKind}). Prikazane su samo stavke koje su se promenile za 2% ili više{d.unchanged ? `; ${d.unchanged} stavki se skoro nije pomerilo` : ""}.</p>
      <table className="w-full text-sm border-collapse">
        <thead><tr className="text-left text-xs uppercase text-zinc-500"><th className="py-1">Stavka</th><th className="text-right">Ovaj kvartal</th><th className="text-right">Poređenje</th><th className="text-right">Razlika</th><th className="text-right">%</th></tr></thead>
        <tbody>
          {d.rows.map((r) => (
            <tr key={r.label} className="border-t border-zinc-100 dark:border-zinc-800">
              <td className="py-1.5">{r.label}</td><td className="text-right tabular-nums">{fmt(r, r.cur)}</td><td className="text-right tabular-nums">{fmt(r, r.ref)}</td>
              <td className="text-right tabular-nums">{r.change >= 0 ? "+" : "−"}{fmt(r, Math.abs(r.change))}</td>
              <td className={`text-right tabular-nums font-medium ${pctCls(r.pct)}`}>{pct(r.pct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Notes notes={d.notes} source={d.source} />
    </div>
  );
}

type Stored = AnalysisResult | InsidersData | FreeResult;

function AiText({ r }: { r: AnalysisResult }) {
  return (
    <>
      <Markdown text={r.text} />
      <div className="mt-3 text-[11px] text-zinc-400">
        Izvori:{" "}
        {r.docs.map((d, i) => (
          <span key={i}>{i > 0 ? " · " : ""}<a className="underline" href={d.url} target="_blank" rel="noreferrer">{d.label} ({d.form}, period {d.reportDate || "?"}, podnet {d.filingDate})</a></span>
        ))}
        . AI tekst proveri sa originalnim dokumentom pre oslanjanja na brojeve.
      </div>
    </>
  );
}

export default function FilingsAnalysis() {
  const [ticker, setTicker] = useState("MSFT");
  const [results, setResults] = useState<Record<string, Stored>>({});
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});

  const keyOf = (id: string) => `${ticker}:${id}`;
  const stored = <T extends Stored>(id: string): T | null => (results[keyOf(id)] as T) ?? load<T>(`nemvida_sec_v2:${ticker}:${id}`);
  const isBusy = (id: string) => busy.has(keyOf(id));

  async function run(id: SectionId | "ai"): Promise<void> {
    const k = keyOf(id);
    setBusy((b) => new Set(b).add(k));
    setErrors((e) => ({ ...e, [k]: "" }));
    const put = (json: Stored) => {
      setResults((r) => ({ ...r, [k]: json }));
      save(`nemvida_sec_v2:${ticker}:${id}`, json);
    };
    try {
      if (id === "insiders") {
        const res = await fetch(`/api/sec/insiders?ticker=${ticker}`, { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
        put(json);
      } else if ((FREE_IDS as readonly string[]).includes(id)) {
        const res = await fetch(`/api/sec/free?ticker=${ticker}&kind=${id}`, { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
        put(json);
      } else {
        const kind = id === "ai" ? "all" : id;
        const res = await fetch("/api/sec/analysis", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticker, kind }) });
        const json = (await res.json()) as AnalysisOutcome;
        if (json.status !== "ok") throw new Error(json.reason);
        put(json);
      }
    } catch (e) {
      setErrors((x) => ({ ...x, [k]: e instanceof Error ? e.message : "Greška" }));
    } finally {
      setBusy((b) => { const n = new Set(b); n.delete(k); return n; });
    }
  }

  // Sve odjednom: pet besplatnih odeljaka + jedan AI upit za izglede i rizike.
  async function runAll() {
    await Promise.all([...FREE_IDS.map((id) => run(id)), run("insiders"), run("ai")]);
  }

  const anyBusy = busy.size > 0;
  const view = (id: SectionId) => {
    const d = stored<Stored>(id);
    if (!d) return null;
    switch (id) {
      case "segments": return <SegmentsView d={d as SegmentsResult} />;
      case "cashflow": return <CashflowView d={d as CashflowResult} />;
      case "customers": return <CustomersView d={d as CustomersResult} />;
      case "quarter": return <QuarterView d={d as QuarterResult} />;
      case "insiders": return <Insiders data={d as InsidersData} />;
      default: return <AiText r={d as AnalysisResult} />;
    }
  };
  const ai = stored<AnalysisResult>("ai");
  const allErr = ["segments", "cashflow", "customers", "quarter", "insiders", "ai"].map((i) => errors[keyOf(i)]).filter(Boolean);
  const hasAnyAll = ["segments", "cashflow", "customers", "quarter", "insiders", "ai"].some((i) => stored<Stored>(i));

  return (
    <div className="max-w-4xl mx-auto px-4 pb-16">
      <div className="flex flex-wrap gap-2 mb-5">
        {SEC_COMPANIES.map((c) => (
          <button key={c.ticker} onClick={() => setTicker(c.ticker)} title={c.name}
            className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors ${ticker === c.ticker ? "bg-blue-600 text-white border-blue-600" : "border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-blue-400"}`}>
            {c.ticker}
          </button>
        ))}
      </div>
      <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-5">
        Pet odeljaka (segmenti, novčani tok, insajderi, kupci, kvartal) sajt čita sam iz SEC podataka — besplatno. Samo izgledi i faktori rizika (odeljci 2 i 3) idu preko Claude-a i troše kredit, jer traže razumevanje teksta; jedan upit za oba koristi dokumenta samo jednom (procena: oko 0,5–2 USD, stvarnu potrošnju vidiš na console.anthropic.com). Rezultati se pamte u pregledaču. TSMC i Investor AB nisu u listi jer ne podnose 10-Q/10-K.
      </p>

      <section className="rounded-xl border-2 border-blue-500/40 p-4 mb-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-bold text-zinc-900 dark:text-zinc-50">Sve odjednom — odgovor na svih 7 pitanja</h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 max-w-xl">Jedan klik učitava svih sedam odeljaka redom. Odeljci 1, 4, 5, 6 i 7 su besplatni, a 2 i 3 se rade jednim Claude upitom.</p>
          </div>
          <button onClick={runAll} disabled={anyBusy}
            className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60">
            {anyBusy ? "Učitavam… (izgledi i rizici traju do par minuta)" : hasAnyAll ? "Osveži sve" : "Učitaj sve (2 i 3 troše kredit)"}
          </button>
        </div>
        {allErr.map((e, i) => <p key={i} className="mt-2 text-sm text-red-600 dark:text-red-400">{e}</p>)}
        {hasAnyAll && (
          <div className="mt-4 space-y-5">
            {([
              ["1. Prihodi po poslovnim segmentima", "segments"],
              ["__ai__", "ai"],
              ["4. Slobodni novčani tok i gde je još otišao novac", "cashflow"],
              ["5. Insajderske prodaje (Form 4, poslednjih 90 dana)", "insiders"],
              ["6. Koncentracija kupaca (preko 10%)", "customers"],
              ["7. Ovaj kvartal naspram prethodnog", "quarter"],
            ] as const).map(([title, id]) => {
              if (id === "ai") return ai ? <div key={id}><AiText r={ai} /></div> : null;
              const v = view(id);
              return v ? (
                <div key={id}>
                  <h3 className="font-semibold text-zinc-900 dark:text-zinc-100 mb-1.5">{title}</h3>
                  {v}
                </div>
              ) : null;
            })}
          </div>
        )}
      </section>

      <h3 className="text-sm font-semibold uppercase text-zinc-500 dark:text-zinc-400 mb-2">Ili samo jedno pitanje</h3>
      <div className="space-y-4">
        {SECTIONS.map((s) => {
          const k = keyOf(s.id);
          const data = stored<Stored>(s.id);
          return (
            <section key={s.id} className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-bold text-zinc-900 dark:text-zinc-50">{s.no}. {s.title}</h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 max-w-xl">{s.desc}</p>
                </div>
                <button onClick={() => run(s.id)} disabled={anyBusy}
                  className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60">
                  {isBusy(s.id) ? (s.ai ? "Claude čita izveštaje…" : "Učitavam…") : data ? "Osveži" : s.ai ? "Analiziraj (AI, troši kredit)" : "Učitaj (besplatno)"}
                </button>
              </div>
              {errors[k] && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{errors[k]}</p>}
              {data && <div className="mt-3">{view(s.id)}</div>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
