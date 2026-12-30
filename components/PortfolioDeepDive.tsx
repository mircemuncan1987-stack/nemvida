"use client";

import { useEffect, useState } from "react";
import type { ComputedModel } from "@/lib/buildModel";
import type { BuyCandidateResult } from "@/lib/buyAttractiveness";
import type { PortfolioHolding } from "@/lib/portfolio";
import type { ClassifiedPosition } from "@/lib/portfolioBalance";
import type { ArgumentBalance, DeepCompanyInput, DeepCompanyOut, DeepOutcome, DeepPortfolioOut, ScenarioOut } from "@/lib/portfolioDeepDive";

// Detaljna analiza SVIH pozicija portfolija (AI, na klik): šta se trenutno
// dešava, zašto su cene ovakve i verovatan razvoj u 2027 — po akciji, plus
// zajednički pregled portfolija i fondova. Rezultat se pamti u pregledaču.

const STORAGE_KEY = "nemvida_deepdive_v1";
const CHUNK = 3;
const PARALLEL = 2;

interface Stored {
  generatedAt: string;
  companies: Record<string, DeepCompanyOut>;
  portfolio: DeepPortfolioOut | null;
}

function loadStored(): Stored | null {
  try {
    const r = localStorage.getItem(STORAGE_KEY);
    return r ? (JSON.parse(r) as Stored) : null;
  } catch {
    return null;
  }
}
function saveStored(v: Stored) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
  } catch {}
}

const STANCE_STYLE: Record<string, string> = {
  pozitivan: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  neutralan: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  oprezan: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
};
const ACTION_STYLE: Record<string, string> = {
  "Dokupi postepeno": "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  Zadrži: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  "Zadrži, ne dokupljuj": "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  Smanji: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
};
const ACTION_ORDER = ["Dokupi postepeno", "Zadrži", "Zadrži, ne dokupljuj", "Smanji"];
const EFFECT_ICON: Record<string, string> = { "podiže cenu": "▲", "spušta cenu": "▼", neutralno: "●" };
const EFFECT_CLS: Record<string, string> = { "podiže cenu": "text-emerald-700 dark:text-emerald-400", "spušta cenu": "text-red-700 dark:text-red-400", neutralno: "text-zinc-500" };

const EVIDENCE_CLS: Record<string, string> = {
  jak: "text-emerald-700 dark:text-emerald-400",
  umeren: "text-amber-700 dark:text-amber-400",
  slab: "text-zinc-400",
};

function ArgSide({ title, items, tone }: { title: string; items: ArgumentBalance["bullCase"]; tone: string }) {
  return (
    <div className={`rounded border p-2 text-xs ${tone}`}>
      <div className="font-semibold mb-1">{title}</div>
      <ul className="space-y-1">
        {items.map((a, i) => (
          <li key={i}>
            <span className="text-zinc-700 dark:text-zinc-300">{a.argument}</span> <span className={`text-[10px] uppercase ${EVIDENCE_CLS[a.evidence]}`}>dokaz: {a.evidence}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Bull naspram bear: argumenti sa jačinom dokaza i ocena čiji su argumenti jači.
function BullBear({ b }: { b: ArgumentBalance }) {
  const winBull = b.stronger.includes("bull");
  const winBear = b.stronger.includes("bear");
  const badge = winBull ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300" : winBear ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300" : "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300";
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-1.5">
        <span className="text-xs font-semibold uppercase text-zinc-500">Bull naspram bear — čiji su argumenti jači</span>
        <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${badge}`}>{b.stronger}</span>
        <span className="text-[11px] text-zinc-500">({b.margin})</span>
      </div>
      <div className="grid md:grid-cols-2 gap-2">
        <ArgSide title="▲ Argumenti za rast (bull)" items={b.bullCase} tone="border-emerald-200 dark:border-emerald-900" />
        <ArgSide title="▼ Argumenti za pad ili oprez (bear)" items={b.bearCase} tone="border-red-200 dark:border-red-900" />
      </div>
      <p className="mt-1.5 text-sm text-zinc-700 dark:text-zinc-300">{b.reasoning}</p>
    </div>
  );
}

function Scenario({ label, s, tone }: { label: string; s: ScenarioOut; tone: "bull" | "base" | "bear" }) {
  const border = tone === "bull" ? "border-emerald-200 dark:border-emerald-900" : tone === "bear" ? "border-red-200 dark:border-red-900" : "border-zinc-200 dark:border-zinc-700";
  const head = tone === "bull" ? "text-emerald-700 dark:text-emerald-400" : tone === "bear" ? "text-red-700 dark:text-red-400" : "text-zinc-700 dark:text-zinc-200";
  return (
    <div className={`rounded border p-2 text-xs ${border}`}>
      <div className={`font-semibold ${head}`}>{label} — verovatnoća: {s.probability}</div>
      <p className="mt-0.5 text-zinc-700 dark:text-zinc-300">{s.what}</p>
      <p className="mt-1 text-zinc-500 dark:text-zinc-400"><b>Pokretači:</b> {s.drivers}</p>
      <p className="mt-1 text-zinc-500 dark:text-zinc-400"><b>Ilustrativan prinos 2027:</b> {s.returnRange}</p>
    </div>
  );
}

export default function PortfolioDeepDive({
  holdings,
  results,
  positions,
  buyRanked,
  portfolioBeta,
  total,
}: {
  holdings: PortfolioHolding[];
  results: Map<string, { computed: ComputedModel | null }>;
  positions: ClassifiedPosition[];
  buyRanked: BuyCandidateResult[];
  portfolioBeta: number | null;
  total: number;
}) {
  const [data, setData] = useState<Stored | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [failed, setFailed] = useState<string[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- jednokratno učitavanje iz localStorage pri montiranju
    setData(loadStored());
  }, []);

  const byTicker = new Map(positions.filter((p) => p.ticker).map((p) => [p.ticker as string, p]));
  const buyByTicker = new Map(buyRanked.map((b) => [b.ticker, b]));

  const inputs: DeepCompanyInput[] = [];
  for (const h of holdings) {
    if (h.category !== "akcija" || !h.ticker) continue;
    const c = results.get(h.ticker)?.computed;
    if (!c) continue;
    const d = c.data;
    const buy = buyByTicker.get(h.ticker);
    const navNote = buy?.isHoldingCompany ? buy.valuationComponents.filter((x) => /NAV/i.test(x.label)).map((x) => `${x.label}: ${x.value}. ${x.detail}`).join(" ") || null : null;
    inputs.push({
      ticker: h.ticker,
      name: h.name,
      sector: d.sector,
      currency: d.currency,
      weightPct: (h.marketValueNok / (total || 1)) * 100,
      beta: byTicker.get(h.ticker)?.resolvedBeta ?? null,
      compositeScore: null,
      modelVerdict: c.finalVerdict.verdict,
      moatScore: c.moat?.score ?? null,
      growthLabel: c.growthPotential?.label ?? null,
      peRatio: d.peRatio,
      pegRatio: d.pegRatio,
      evToEbitda: d.evToEbitda,
      fcfYield: null,
      revenueGrowth: d.revenueGrowthTtm,
      analystLongTermGrowth: d.analystLongTermGrowth,
      operatingMargin: d.operatingMargins,
      returnOnEquity: d.returnOnEquity,
      debtToEquity: d.debtToEquity,
      targetUpside: d.targetMeanPrice && d.currentPrice ? d.targetMeanPrice / d.currentPrice - 1 : null,
      earningsBeats: d.earningsBeats && d.earningsBeats.length ? `${d.earningsBeats.filter((b) => b.beat).length} od ${d.earningsBeats.length} poslednjih kvartala iznad očekivanja` : null,
      nextEarnings: d.nextEarningsDate ? new Date(d.nextEarningsDate * 1000).toISOString().slice(0, 10) : null,
      navNote,
    });
  }
  inputs.sort((a, b) => b.weightPct - a.weightPct);

  async function post<T>(body: unknown): Promise<DeepOutcome<T>> {
    const res = await fetch("/api/portfolio-deepdive", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return (await res.json()) as DeepOutcome<T>;
  }

  async function run() {
    setBusy(true);
    setError("");
    setFailed([]);
    setDone(0);
    const acc: Stored = { generatedAt: new Date().toISOString(), companies: {}, portfolio: null };
    const chunks: DeepCompanyInput[][] = [];
    for (let i = 0; i < inputs.length; i += CHUNK) chunks.push(inputs.slice(i, i + CHUNK));
    const bad: string[] = [];
    let fatal = "";
    let next = 0;
    const worker = async () => {
      while (next < chunks.length && !fatal) {
        const ch = chunks[next++];
        try {
          const r = await post<{ companies: DeepCompanyOut[] }>({ mode: "companies", companies: ch });
          if (r.status === "ok") {
            r.data.companies.forEach((c) => (acc.companies[c.ticker] = c));
            const missing = ch.filter((x) => !r.data.companies.some((c) => c.ticker === x.ticker));
            bad.push(...missing.map((m) => m.name));
          } else {
            // greška ključa/kredita zaustavlja sve; ostale greške samo preskaču ovu grupu
            if (/ključ|kredit|API/i.test(r.reason)) fatal = r.reason;
            else bad.push(...ch.map((m) => m.name));
            if (!fatal) setError(r.reason);
          }
        } catch {
          bad.push(...ch.map((m) => m.name));
        }
        setDone((d) => d + ch.length);
        setData({ ...acc, companies: { ...acc.companies } });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    setFailed(bad);
    if (fatal) {
      setError(fatal);
      setBusy(false);
      if (Object.keys(acc.companies).length) saveStored(acc);
      return;
    }

    // zajednički pregled portfolija (uključujući fondove i gotovinu)
    try {
      const totalV = total || 1;
      const portfolio = {
        totalBeta: portfolioBeta,
        positions: holdings.map((h) => {
          const a = h.ticker ? acc.companies[h.ticker] : undefined;
          return { name: h.name, category: h.category, weightPct: (h.marketValueNok / totalV) * 100, region: h.region ?? null, stance2027: a?.stance2027 ?? null, headline: a?.headline ?? null, action: a?.conclusion?.action ?? null };
        }),
      };
      const r = await post<DeepPortfolioOut>({ mode: "portfolio", portfolio });
      if (r.status === "ok") acc.portfolio = r.data;
      else setError(r.reason);
    } catch {
      setError("Veza sa serverom nije uspela pri izradi pregleda portfolija.");
    }
    acc.generatedAt = new Date().toISOString();
    setData(acc);
    saveStored(acc);
    setBusy(false);
  }

  const ordered = data ? inputs.filter((i) => data.companies[i.ticker]).map((i) => ({ input: i, out: data.companies[i.ticker] })) : [];

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <p className="text-sm text-zinc-600 dark:text-zinc-300 max-w-2xl">
          Za svaku akciju u portfoliju (i zajednički za fondove i ceo portfolio) AI objašnjava šta se trenutno dešava, zašto su cene ovakve i kakav je verovatan razvoj u 2027, sa tezom i tri scenarija, a na osnovu toga daje zaključak o poziciji (dokupi postepeno, zadrži, zadrži bez dokupa ili smanji) uz poštovanje udela i koncentracije. Koristi promene cena, model sajta, procene analitičara i vesti. Tekst je napisan razumljivo (uz objašnjenje pojmova) i objektivno: uz svaku poziciju vagaju se argumenti za rast (bull) i za pad (bear) i ocenjuje čiji su jači, a navodi se i šta je u proceni nesigurno. Radi samo na klik i troši API kredit (procena oko 1–3 USD za sve pozicije), a traje nekoliko minuta.
        </p>
        <button onClick={run} disabled={busy || inputs.length === 0} className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60">
          {busy ? `Analiziram… ${done}/${inputs.length}` : data ? "Osveži analizu (AI)" : `Analiziraj sve pozicije (${inputs.length})`}
        </button>
      </div>
      {busy && <div className="mb-3 h-2 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden"><div className="h-full bg-blue-600 transition-all" style={{ width: `${Math.round((done / Math.max(1, inputs.length)) * 100)}%` }} /></div>}
      {error && <p className="text-sm text-red-600 dark:text-red-400 mb-2">{error}</p>}
      {failed.length > 0 && !busy && <p className="text-sm text-amber-700 dark:text-amber-400 mb-2">Za {failed.join(", ")} analiza nije uspela — klikni „Osveži analizu“ da pokušaš ponovo.</p>}

      {data?.portfolio && (
        <div className="mb-4 p-3 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 text-sm space-y-3">
          <div className="text-[11px] text-zinc-500">stanje od {new Date(data.generatedAt).toLocaleString("sr-Latn-RS")} · pouzdanost procene portfolija: {data.portfolio.confidence}</div>
          {data.portfolio.overallConclusion && (
            <div className="rounded-md bg-white/70 dark:bg-zinc-900/60 border border-blue-200 dark:border-blue-900 p-2.5"><b>Zaključak o portfoliju:</b> {data.portfolio.overallConclusion}</div>
          )}
          {data.portfolio.plainSummary && (
            <div className="rounded-md bg-white/70 dark:bg-zinc-900/60 border border-blue-200 dark:border-blue-900 p-2.5"><b>Jednostavno rečeno:</b> {data.portfolio.plainSummary}</div>
          )}
          {data.portfolio.marketNow && <div><b>Tržišna slika sada:</b> {data.portfolio.marketNow}</div>}
          <div><b>Portfolio u 2027:</b> {data.portfolio.summary}</div>
          {data.portfolio.argumentBalance && <BullBear b={data.portfolio.argumentBalance} />}
          <div className="grid md:grid-cols-3 gap-2">
            {data.portfolio.macroScenarios.map((m, i) => (
              <div key={i} className={`rounded border p-2 text-xs ${m.label === "Povoljan" ? "border-emerald-200 dark:border-emerald-900" : m.label === "Nepovoljan" ? "border-red-200 dark:border-red-900" : "border-zinc-200 dark:border-zinc-700"}`}>
                <div className="font-semibold">{m.label} scenario — verovatnoća: {m.probability}</div>
                <p className="mt-0.5">{m.what}</p>
                <p className="mt-1 text-zinc-500 dark:text-zinc-400"><b>Za portfolio:</b> {m.portfolioImpact}</p>
              </div>
            ))}
          </div>
          {data.portfolio.returnDrivers.length > 0 && (
            <div>
              <b>Šta će najviše odrediti prinos:</b>
              <ul className="list-disc pl-5 text-xs mt-1 space-y-0.5">{data.portfolio.returnDrivers.map((d, i) => <li key={i}>{d}</li>)}</ul>
            </div>
          )}
          <p className="text-xs"><b>Koncentracija i rizik:</b> {data.portfolio.concentrationAndRisk}</p>
          <p className="text-xs"><b>Fondovi:</b> {data.portfolio.fundsOutlook}</p>
          {data.portfolio.keyDates.length > 0 && <p className="text-xs"><b>Datumi koje vredi pratiti:</b> {data.portfolio.keyDates.join(" · ")}</p>}
        </div>
      )}

      {ordered.length > 0 && (
        <div className="mb-3 overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800 p-3">
          <div className="text-xs font-semibold uppercase text-zinc-500 mb-1.5">Zaključci o pozicijama</div>
          <table className="w-full text-xs border-collapse">
            <thead><tr className="text-left text-zinc-500 uppercase"><th className="py-1 pr-2">Pozicija</th><th className="pr-2 text-right">Udeo</th><th className="pr-2">Zaključak</th><th className="pr-2">Pogled za 2027</th><th className="pr-2">Jači argumenti</th></tr></thead>
            <tbody>
              {[...ordered].sort((a, b) => ACTION_ORDER.indexOf(a.out.conclusion?.action ?? "Zadrži") - ACTION_ORDER.indexOf(b.out.conclusion?.action ?? "Zadrži")).map(({ input, out }) => (
                <tr key={input.ticker} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="py-1.5 pr-2 font-medium">{input.name}</td>
                  <td className="pr-2 text-right tabular-nums">{input.weightPct.toFixed(1)}%</td>
                  <td className="pr-2"><span className={`px-2 py-0.5 rounded-full font-semibold ${ACTION_STYLE[out.conclusion?.action ?? "Zadrži"]}`}>{out.conclusion?.action ?? "—"}</span></td>
                  <td className="pr-2">{out.stance2027}</td>
                  <td className="pr-2">{out.argumentBalance ? (out.argumentBalance.stronger.includes("bull") ? "▲ bull" : out.argumentBalance.stronger.includes("bear") ? "▼ bear" : "● ravnoteža") : "—"}{out.argumentBalance ? ` (${out.argumentBalance.margin})` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {ordered.length > 0 && (
        <div className="space-y-3">
          {ordered.map(({ input, out }) => (
            <details key={input.ticker} className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3" open={ordered.length <= 3}>
              <summary className="cursor-pointer">
                <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-1 align-middle">
                  <b className="text-sm">{input.name}</b>
                  <span className="text-xs text-zinc-400">{input.ticker} · {input.weightPct.toFixed(1)}% portfolija</span>
                  <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${STANCE_STYLE[out.stance2027]}`}>pogled za 2027: {out.stance2027}</span>
                  <span className="text-[11px] text-zinc-500">pouzdanost: {out.confidence}</span>
                </span>
                <span className="block text-sm text-zinc-700 dark:text-zinc-300 mt-1">{out.headline}</span>
              </summary>
              <div className="mt-3 space-y-3 text-sm">
                {out.conclusion && (
                  <div className="rounded-md border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 p-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold uppercase text-zinc-500">Zaključak o poziciji</span>
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${ACTION_STYLE[out.conclusion.action]}`}>{out.conclusion.action}</span>
                    </div>
                    {out.conclusion.ruleNote && (
                      <p className="mt-1.5 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 rounded px-2 py-1">Ograničeno pravilom izloženosti: {out.conclusion.ruleNote}.{out.conclusion.llmAction !== out.conclusion.action ? ` (AI je predložio: ${out.conclusion.llmAction}.)` : ""}</p>
                    )}
                    <p className="mt-1.5 text-zinc-700 dark:text-zinc-300">{out.conclusion.reasoning}</p>
                    {out.conclusion.sizingNote && <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{out.conclusion.sizingNote}</p>}
                  </div>
                )}
                {out.plainSummary && (
                  <div className="rounded-md bg-zinc-50 dark:bg-zinc-800/40 p-2.5"><div className="text-xs font-semibold uppercase text-zinc-500 mb-1">Jednostavno rečeno</div><p className="text-zinc-700 dark:text-zinc-300">{out.plainSummary}</p></div>
                )}
                <p className="text-[11px] text-zinc-500"><b>Kretanje cene (izračunato iz Yahoo-a):</b> {out.priceFacts}</p>
                <div><div className="text-xs font-semibold uppercase text-zinc-500 mb-1">Šta se trenutno dešava</div><p className="text-zinc-700 dark:text-zinc-300">{out.currentSituation}</p></div>
                <div>
                  <div className="text-xs font-semibold uppercase text-zinc-500 mb-1">Zašto je cena ovakva</div>
                  <ul className="space-y-1.5">
                    {out.priceDrivers.map((d, i) => (
                      <li key={i} className="flex gap-2">
                        <span className={`shrink-0 ${EFFECT_CLS[d.effect]}`}>{EFFECT_ICON[d.effect]}</span>
                        <span className="text-zinc-700 dark:text-zinc-300"><b>{d.driver}.</b> {d.explanation} <span className="text-[11px] text-zinc-400 italic">({d.basis === "vesti" ? "iz vesti" : d.basis === "podaci" ? "iz podataka" : "tumačenje"})</span></span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div><div className="text-xs font-semibold uppercase text-zinc-500 mb-1">Valuacija</div><p className="text-zinc-700 dark:text-zinc-300">{out.valuationView}</p></div>
                <div><div className="text-xs font-semibold uppercase text-zinc-500 mb-1">Teza za 2027</div><p className="text-zinc-700 dark:text-zinc-300">{out.thesis2027}</p></div>
                <div className="grid md:grid-cols-3 gap-2">
                  <Scenario label="▲ Povoljan scenario" s={out.bull} tone="bull" />
                  <Scenario label="● Osnovni scenario" s={out.base} tone="base" />
                  <Scenario label="▼ Nepovoljan scenario" s={out.bear} tone="bear" />
                </div>
                <div className="grid md:grid-cols-2 gap-3 text-xs">
                  <div><b>Šta može da pomeri cenu:</b><ul className="list-disc pl-5 mt-1 space-y-0.5">{out.catalysts.map((c, i) => <li key={i}>{c}</li>)}</ul></div>
                  <div><b>Rizici:</b><ul className="list-disc pl-5 mt-1 space-y-0.5">{out.risks.map((c, i) => <li key={i}>{c}</li>)}</ul></div>
                </div>
                {out.argumentBalance && <BullBear b={out.argumentBalance} />}
                {out.dataGaps && <p className="text-xs text-zinc-500"><b>Šta nedostaje ili je nesigurno:</b> {out.dataGaps}</p>}
                <p className="text-xs text-zinc-500"><b>Šta najviše menja procenu:</b> {out.monitor}</p>
                {out.glossary && out.glossary.length > 0 && (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-blue-600 dark:text-blue-400">Objašnjenje pojmova ({out.glossary.length})</summary>
                    <dl className="mt-1.5 space-y-1">{out.glossary.map((g, i) => <div key={i}><dt className="inline font-semibold">{g.term}: </dt><dd className="inline text-zinc-600 dark:text-zinc-300">{g.meaning}</dd></div>)}</dl>
                  </details>
                )}
              </div>
            </details>
          ))}
        </div>
      )}
      {data && (
        <p className="mt-3 text-[11px] text-zinc-400 italic">
          Procene su verovatnoće koje je AI izveo iz promena cena, modela sajta, procena analitičara i naslova vesti (Google News); raspon prinosa je ilustracija iz dostavljenih brojeva, a ne predviđanje cene ni lični finansijski savet. Uzroci su označeni kao „iz vesti“, „iz podataka“ ili „tumačenje“ — ono što je tumačenje proveri pre nego što se na njega osloniš.
        </p>
      )}
    </div>
  );
}
