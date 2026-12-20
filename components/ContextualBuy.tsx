"use client";

import { useState } from "react";
import type { BuyCandidateResult } from "@/lib/buyAttractiveness";
import type { ClassifiedPosition } from "@/lib/portfolioBalance";
import type { ContextBuyOutcome, ContextCandidate, ContextPortfolio, FinalVerdict } from "@/lib/contextualBuy";

// Preporuka za dokup sa tržišnim kontekstom: spaja ocenu po multiplikatorima
// (kartice iznad), stanje na tržištu, vesti i sastav portfolija. Pokreće se
// samo klikom (troši API kredit); rezultat se pamti u pregledaču.

const STORAGE_KEY = "nemvida_buyctx_v1";

const VERDICT_STYLE: Record<FinalVerdict, string> = {
  "Dokup odmah": "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  "Dokup postepeno": "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300",
  Sačekaj: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  "Ne dokupljuj": "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
};
const ORDER: FinalVerdict[] = ["Dokup odmah", "Dokup postepeno", "Sačekaj", "Ne dokupljuj"];
const STANCE: Record<string, { text: string; cls: string }> = {
  "rizik-on": { text: "Tržište: sklonost riziku", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300" },
  neutralno: { text: "Tržište: neutralno", cls: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300" },
  oprez: { text: "Tržište: oprez", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" },
};
const EFFECT: Record<string, string> = { pojačava: "▲ tržišni kontekst pojačava ocenu", neutralno: "● tržišni kontekst ne menja ocenu", slabi: "▼ tržišni kontekst slabi ocenu" };

type Stored = Extract<ContextBuyOutcome, { status: "ok" }>;

function load(): Stored | null {
  try {
    const r = localStorage.getItem(STORAGE_KEY);
    return r ? (JSON.parse(r) as Stored) : null;
  } catch {
    return null;
  }
}

export default function ContextualBuy({
  candidates,
  positions,
  portfolioBeta,
  concentrated,
  holdings,
}: {
  candidates: BuyCandidateResult[];
  positions: ClassifiedPosition[];
  portfolioBeta: number | null;
  concentrated: { name: string; weight: number }[];
  holdings: { name: string; category: "akcija" | "fond" | "gotovina"; marketValueNok: number }[];
}) {
  const [data, setData] = useState<Stored | null>(() => load());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    setBusy(true);
    setError("");
    try {
      const byTicker = new Map(positions.filter((p) => p.ticker).map((p) => [p.ticker as string, p]));
      const cands: ContextCandidate[] = candidates.map((c) => {
        const pos = byTicker.get(c.ticker);
        const comps = [...c.valuationComponents, c.growthComponent].map((x) => `${x.label}: ${x.value} (${x.tone})`).join(" | ");
        return {
          ticker: c.ticker,
          name: c.name,
          sector: c.sector,
          weightPct: c.weightInPortfolio * 100,
          beta: pos?.resolvedBeta ?? null,
          tier: pos?.tier ?? null,
          multiplesVerdict: c.verdict,
          multiplesSummary: `${comps} | Zaključak iz multiplikatora: ${c.narrative.conclusion}`,
        };
      });
      const total = holdings.reduce((s, h) => s + h.marketValueNok, 0) || 1;
      const sumBy = (cat: string) => (holdings.filter((h) => h.category === cat).reduce((s, h) => s + h.marketValueNok, 0) / total) * 100;
      const portfolio: ContextPortfolio = {
        totalBeta: portfolioBeta,
        stocksPct: sumBy("akcija"),
        fundsPct: sumBy("fond"),
        cashPct: sumBy("gotovina"),
        concentrated: concentrated.map((c) => ({ name: c.name, weightPct: c.weight * 100 })),
        topPositions: [...holdings].sort((a, b) => b.marketValueNok - a.marketValueNok).slice(0, 8).map((h) => ({ name: h.name, weightPct: (h.marketValueNok / total) * 100 })),
      };
      const res = await fetch("/api/buy-context", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ candidates: cands, portfolio }) });
      const json = (await res.json()) as ContextBuyOutcome;
      if (json.status !== "ok") throw new Error(json.reason);
      setData(json);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(json));
      } catch {}
    } catch (e) {
      setError(e instanceof Error ? e.message : "Greška");
    } finally {
      setBusy(false);
    }
  }

  const sorted = data ? [...data.data.candidates].sort((a, b) => ORDER.indexOf(a.finalVerdict) - ORDER.indexOf(b.finalVerdict)) : [];

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <p className="text-sm text-zinc-600 dark:text-zinc-300 max-w-2xl">
          Spaja ocenu po multiplikatorima iz kartica iznad sa trenutnim stanjem tržišta, vestima o svakoj kompaniji i sastavom tvog portfolija, i daje konačnu preporuku za narednih 1–3 meseca sa verovatnim scenarijima. Radi samo na klik i troši API kredit (procena oko 0,3–1 USD).
        </p>
        <button onClick={run} disabled={busy} className="px-3 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60">
          {busy ? "Claude analizira tržište i vesti… (do par minuta)" : data ? "Osveži preporuku (AI)" : "Preporuka sa tržišnim kontekstom (AI)"}
        </button>
      </div>
      {error && <p className="text-sm text-red-600 dark:text-red-400 mb-2">{error}</p>}

      {data && (
        <div className="space-y-4">
          <div className="p-3 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30">
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${STANCE[data.data.marketStance]?.cls ?? STANCE.neutralno.cls}`}>{STANCE[data.data.marketStance]?.text ?? "Tržište"}</span>
              <span className="text-[11px] text-zinc-500">stanje od {new Date(data.generatedAt).toLocaleString("sr-Latn-RS")} · pročitano oko {data.newsCount} naslova vesti</span>
            </div>
            <p className="text-sm text-zinc-800 dark:text-zinc-200">{data.data.marketContext}</p>
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 mt-2">{data.data.summary}</p>
            {data.data.topPick && (
              <p className="text-sm mt-2">
                <b>Najbolji dokup sada:</b> {sorted.find((c) => c.ticker.toUpperCase() === data.data.topPick)?.name ?? data.data.topPick}
              </p>
            )}
          </div>

          <div className="space-y-3">
            {sorted.map((c) => (
              <div key={c.ticker} className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="text-sm font-bold">{c.name}</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-zinc-500">multiplikatori: {c.multiplesVerdict}</span>
                    <span className="text-zinc-400">→</span>
                    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${VERDICT_STYLE[c.finalVerdict]}`}>{c.finalVerdict}</span>
                  </div>
                </div>
                <div className="text-[11px] text-zinc-500 mt-0.5">
                  {EFFECT[c.contextEffect]} · pouzdanost: {c.confidence}
                </div>
                {c.ruleNote && (
                  <p className="mt-1.5 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 rounded px-2 py-1">
                    Ograničeno pravilom: {c.ruleNote}.{c.llmVerdict !== c.finalVerdict ? ` (AI je predložio: ${c.llmVerdict}.)` : ""}
                  </p>
                )}
                <p className="text-sm text-zinc-700 dark:text-zinc-300 mt-2">{c.reasoning}</p>
                {c.newsDrivers.length > 0 && (
                  <ul className="mt-1.5 list-disc pl-5 text-xs text-zinc-600 dark:text-zinc-400 space-y-0.5">
                    {c.newsDrivers.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                )}
                {c.sectorContext && (
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1.5">
                    <b>Sektor i tržište:</b> {c.sectorContext}
                  </p>
                )}
                {c.scenarios.length > 0 && (
                  <div className="grid sm:grid-cols-2 gap-2 mt-2">
                    {c.scenarios.map((s, i) => (
                      <div key={i} className={`rounded border p-2 text-xs ${s.label === "Povoljan" ? "border-emerald-200 dark:border-emerald-900" : "border-red-200 dark:border-red-900"}`}>
                        <div className={`font-semibold ${s.label === "Povoljan" ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}>
                          {s.label === "Povoljan" ? "▲" : "▼"} {s.label} scenario — verovatnoća: {s.probability}
                        </div>
                        <p className="text-zinc-700 dark:text-zinc-300 mt-0.5">{s.what}</p>
                      </div>
                    ))}
                  </div>
                )}
                {c.howToBuy && (
                  <p className="text-xs mt-2">
                    <b>Kako dokupiti:</b> {c.howToBuy}
                  </p>
                )}
                {c.changeTrigger && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                    <b>Ocena bi se promenila ako:</b> {c.changeTrigger}
                  </p>
                )}
              </div>
            ))}
          </div>
          <p className="text-[11px] text-zinc-400 italic">
            Procene su verovatnoće koje je AI izveo iz cena, naslova vesti (Google News) i multiplikatora, ne garancija ni lični finansijski savet. Ocena iz multiplikatora ostaje osnova: tržišni kontekst je može pomeriti najviše za jedan nivo, a pozicije sa udelom preko 12% ne mogu biti bolje od „Sačekaj“, odnosno preko 20% „Ne dokupljuj“. Naslovi su samo naslovi — za odluku proveri i originalne izvore.
          </p>
        </div>
      )}
    </div>
  );
}
