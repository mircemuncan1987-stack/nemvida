"use client";

import { useState } from "react";
import { SEC_COMPANIES } from "@/lib/secCompanies";
import type { InsiderTx } from "@/lib/secFilings";
import type { AnalysisKind, AnalysisOutcome, AnalysisResult } from "@/lib/secAnalysis";

// Stranica Izveštaji: sedam analiza SEC izveštaja po kompaniji. Šest radi
// Claude (na klik, troši kredit), a Form 4 insajdera sajt čita sam i pravilima
// (besplatno). Rezultati se pamte u pregledaču po kompaniji.

const SECTIONS: { id: AnalysisKind | "insiders"; no: number; title: string; desc: string; ai: boolean }[] = [
  { id: "segments", no: 1, title: "Prihodi po poslovnim segmentima", desc: "Udeo svakog segmenta u ukupnim prihodima i da li je rastao ili opao u odnosu na prošlu godinu, uz odeljak izveštaja iz kog je svaki broj.", ai: true },
  { id: "outlook", no: 2, title: "Izgledi, prognoze i planovi potrošnje — šta se promenilo", desc: "Doslovni citati iz oba izveštaja i opis promene.", ai: true },
  { id: "risks", no: 3, title: "Faktori rizika — samo novo", desc: "Šta je novo u faktorima rizika; ako 10-K ništa ne dodaje, poređenje odeljka 1A iz poslednja dva 10-K uz brojanje ključnih reči.", ai: true },
  { id: "cashflow", no: 4, title: "Slobodni novčani tok i gde je još otišao novac", desc: "Novac iz poslovanja minus ulaganja u nekretnine i opremu, od početka godine naspram istih meseci prošle godine.", ai: true },
  { id: "insiders", no: 5, title: "Insajderske prodaje (Form 4, poslednjih 90 dana)", desc: "Sve prijave, šifra transakcije i fusnote: da li je prodaja bila planirana, radi poreza ili svojevoljna. Čita sajt pravilima — besplatno.", ai: false },
  { id: "customers", no: 6, title: "Koncentracija kupaca (preko 10%)", desc: "Da li je neki kupac preko 10% prihoda ili potraživanja, da li se promenilo i doslovna rečenica.", ai: true },
  { id: "quarter", no: 7, title: "Ovaj kvartal naspram prethodnog", desc: "Tabela samo sa stavkama koje su se pomerile: oba broja i promena.", ai: true },
];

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

export default function FilingsAnalysis() {
  const [ticker, setTicker] = useState("MSFT");
  const [results, setResults] = useState<Record<string, AnalysisResult | InsidersData>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const keyOf = (id: string) => `${ticker}:${id}`;
  const stored = (id: string) => results[keyOf(id)] ?? load<AnalysisResult | InsidersData>(`nemvida_sec_v1:${ticker}:${id}`);

  // Jedan upit za svih 7 pitanja: Claude (6 pitanja) + Form 4 pravilima (pitanje 5), paralelno.
  async function runAll() {
    await Promise.all([runSection("all"), runSection("insiders", true)]);
  }

  async function runSection(id: AnalysisKind | "insiders", quiet = false) {
    const k = keyOf(id);
    if (!quiet) setBusy(k);
    setErrors((e) => ({ ...e, [k]: "" }));
    try {
      if (id === "insiders") {
        const res = await fetch(`/api/sec/insiders?ticker=${ticker}`, { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
        setResults((r) => ({ ...r, [k]: json }));
        save(`nemvida_sec_v1:${ticker}:${id}`, json);
      } else {
        const res = await fetch("/api/sec/analysis", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticker, kind: id }) });
        const json = (await res.json()) as AnalysisOutcome;
        if (json.status !== "ok") throw new Error(json.reason);
        setResults((r) => ({ ...r, [k]: json }));
        save(`nemvida_sec_v1:${ticker}:${id}`, json);
      }
    } catch (e) {
      setErrors((x) => ({ ...x, [k]: e instanceof Error ? e.message : "Greška" }));
    } finally {
      if (!quiet) setBusy(null);
    }
  }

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
        Izveštaje čita Claude direktno sa SEC EDGAR-a, i to samo kad klikneš dugme. Jedan klik čita jedan ili dva duga dokumenta, pa košta znatno više od rezimea tržišta (procena: oko 0,5–2 USD; stvarnu potrošnju vidiš na console.anthropic.com). Rezultati se pamte u pregledaču. TSMC i Investor AB nisu u listi jer ne podnose 10-Q/10-K.
      </p>

      <section className="rounded-xl border-2 border-blue-500/40 p-4 mb-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-bold text-zinc-900 dark:text-zinc-50">Sve odjednom — odgovor na svih 7 pitanja</h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 max-w-xl">Jedan klik: Claude jednom pročita izveštaje i odgovori na sva pitanja redom, a insajderske prodaje (pitanje 5) sajt ubacuje iz Form 4 obrazaca. Jeftinije je od sedam odvojenih analiza jer se dokumenta čitaju samo jednom.</p>
          </div>
          <button onClick={runAll} disabled={busy !== null}
            className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60">
            {busy === keyOf("all") ? "Claude čita izveštaje… (do par minuta)" : stored("all") ? "Osveži sve" : "Analiziraj sve (AI, troši kredit)"}
          </button>
        </div>
        {errors[keyOf("all")] && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{errors[keyOf("all")]}</p>}
        {(() => {
          const all = stored("all") as AnalysisResult | null;
          if (!all) return null;
          const ins = stored("insiders") as InsidersData | null;
          const [before, after] = all.text.split("[[INSIDERS]]");
          return (
            <div className="mt-3">
              <Markdown text={before} />
              {after !== undefined && (
                <div className="my-3">
                  {ins ? <Insiders data={ins} /> : <p className="text-sm text-zinc-500">Insajderske prodaje se ovog puta nisu učitale — klikni „Učitaj (besplatno)” u odeljku 5 ispod.</p>}
                </div>
              )}
              {after !== undefined && <Markdown text={after} />}
              <div className="mt-3 text-[11px] text-zinc-400">
                Izvori:{" "}
                {all.docs.map((d, i) => (
                  <span key={i}>{i > 0 ? " · " : ""}<a className="underline" href={d.url} target="_blank" rel="noreferrer">{d.label} ({d.form}, period {d.reportDate || "?"}, podnet {d.filingDate})</a></span>
                ))}
                . AI tekst proveri sa originalnim dokumentom pre oslanjanja na brojeve.
              </div>
            </div>
          );
        })()}
      </section>

      <h3 className="text-sm font-semibold uppercase text-zinc-500 dark:text-zinc-400 mb-2">Ili samo jedno pitanje</h3>
      <div className="space-y-4">
        {SECTIONS.map((s) => {
          const k = keyOf(s.id);
          const data = stored(s.id);
          return (
            <section key={s.id} className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-bold text-zinc-900 dark:text-zinc-50">{s.no}. {s.title}</h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 max-w-xl">{s.desc}</p>
                </div>
                <button onClick={() => runSection(s.id)} disabled={busy !== null}
                  className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60">
                  {busy === k ? (s.ai ? "Claude čita izveštaje… (do par minuta)" : "Učitavam…") : data ? "Osveži" : s.ai ? "Analiziraj (AI, troši kredit)" : "Učitaj (besplatno)"}
                </button>
              </div>
              {errors[k] && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{errors[k]}</p>}
              {data && (
                <div className="mt-3">
                  {s.id === "insiders" ? (
                    <Insiders data={data as InsidersData} />
                  ) : (
                    <>
                      <Markdown text={(data as AnalysisResult).text} />
                      <div className="mt-3 text-[11px] text-zinc-400">
                        Izvori:{" "}
                        {(data as AnalysisResult).docs.map((d, i) => (
                          <span key={i}>{i > 0 ? " · " : ""}<a className="underline" href={d.url} target="_blank" rel="noreferrer">{d.label} ({d.form}, period {d.reportDate || "?"}, podnet {d.filingDate})</a></span>
                        ))}
                        . AI tekst proveri sa originalnim dokumentom pre oslanjanja na brojeve.
                      </div>
                    </>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
