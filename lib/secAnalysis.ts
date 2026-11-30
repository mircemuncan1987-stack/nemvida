// Analize SEC izveštaja (10-Q / 10-K) — Claude sam čita dokumente sa EDGAR-a
// preko serverskog alata web_fetch. Pokreće se isključivo klikom, jer jedan
// poziv čita jedan ili više dugih dokumenata i košta znatno više od rezimea
// tržišta. Sajt samo pronalazi tačne adrese izveštaja (lib/secFilings.ts) i
// daje ih modelu; model ne sme da izmišlja — sve brojeve i citate mora da
// uzme iz pročitanih dokumenata.

import Anthropic from "@anthropic-ai/sdk";
import { unstable_cache } from "next/cache";
import { describeClaudeError, diagnoseMissingKey, resolveApiKey } from "@/lib/newsDigest";
import { SEC_COMPANIES, getFilings, type Filing } from "@/lib/secFilings";

export type AnalysisKind = "all" | "segments" | "outlook" | "risks" | "cashflow" | "customers" | "quarter";

interface KindDef {
  title: string;
  prompt: string; // originalni zadatak (engleski)
  docs: (f: { q: Filing[]; k: Filing[] }) => { label: string; filing: Filing | undefined }[];
}

const SEPARATE: AnalysisKind[] = ["segments", "outlook", "risks", "cashflow", "customers", "quarter"];

export const KINDS: Record<AnalysisKind, KindDef> = {
  all: {
    title: "Kompletna analiza (svih 7 pitanja)",
    prompt: "", // sastavlja se niže iz pojedinačnih zadataka
    docs: ({ q, k }) => [
      { label: "Najnoviji 10-Q", filing: q[0] },
      { label: "Prethodni 10-Q", filing: q[1] },
      { label: "Najnoviji 10-K", filing: k[0] },
      { label: "Prethodni 10-K", filing: k[1] },
    ],
  },
  segments: {
    title: "Prihodi po poslovnim segmentima",
    prompt:
      "Read the newest 10-Q. Break revenue down by business. What share of the total is each, and which grew or shrank vs a year ago? Name the section each number came from.",
    docs: ({ q }) => [{ label: "Najnoviji 10-Q", filing: q[0] }],
  },
  outlook: {
    title: "Izgledi i prognoze — šta se promenilo",
    prompt:
      "Compare the outlook, guidance and spending plans in this filing with the previous one. Quote both versions word for word and tell me what changed.",
    docs: ({ q }) => [
      { label: "Najnoviji 10-Q (ovaj izveštaj)", filing: q[0] },
      { label: "Prethodni 10-Q", filing: q[1] },
    ],
  },
  risks: {
    title: "Faktori rizika — samo ono što je novo",
    prompt:
      "Diff the risk factors against the previous filings. Show only what is new. If the 10-K adds none, compare item 1A in the last two 10-Ks and count key words.",
    docs: ({ q, k }) => [
      { label: "Najnoviji 10-Q", filing: q[0] },
      { label: "Najnoviji 10-K", filing: k[0] },
      { label: "Prethodni 10-K", filing: k[1] },
    ],
  },
  cashflow: {
    title: "Slobodni novčani tok i gde je još otišao novac",
    prompt:
      "Take cash from operations minus spending on property and equipment, this year so far vs the same months last year. Where else did the cash go?",
    docs: ({ q }) => [{ label: "Najnoviji 10-Q", filing: q[0] }],
  },
  customers: {
    title: "Koncentracija kupaca (preko 10%)",
    prompt:
      "Is any single customer over 10% of revenue or of money owed to the company? Has that changed since the last filing? Quote the sentence.",
    docs: ({ q }) => [
      { label: "Najnoviji 10-Q", filing: q[0] },
      { label: "Prethodni 10-Q", filing: q[1] },
    ],
  },
  quarter: {
    title: "Ovaj kvartal naspram prethodnog — samo stavke koje su se pomerile",
    prompt:
      "Put this quarter next to the last one in a table. Only show the lines that moved, with both numbers and the change.",
    docs: ({ q }) => [
      { label: "Najnoviji 10-Q (ovaj kvartal)", filing: q[0] },
      { label: "Prethodni 10-Q (prošli kvartal)", filing: q[1] },
    ],
  },
};

const ALL_HEADINGS: Record<string, string> = {
  segments: "1. Prihodi po poslovnim segmentima",
  outlook: "2. Izgledi, prognoze i planovi potrošnje — šta se promenilo",
  risks: "3. Faktori rizika — samo novo",
  cashflow: "4. Slobodni novčani tok i gde je još otišao novac",
  customers: "6. Koncentracija kupaca (preko 10%)",
  quarter: "7. Ovaj kvartal naspram prethodnog",
};

function combinedPrompt(): string {
  const parts = SEPARATE.map((k) => `${ALL_HEADINGS[k]}\nZadatak: ${KINDS[k].prompt}`);
  // pitanje 5 (insajderske prodaje) sajt rešava sam iz Form 4 obrazaca; ovde samo rezervisano mesto
  parts.splice(4, 0, "5. Insajderske prodaje (Form 4)\nOvaj odeljak NE pišeš: umesto njega napiši tačno jedan red `[[INSIDERS]]` (sajt na to mesto ubacuje tabelu).");
  return `Odgovori na SVIH sedam pitanja u jednom odgovoru, redom. Za svako pitanje napiši naslov u obliku "## <broj>. <naziv>" (tačno kako je dole navedeno), pa odgovor. Pitanja se odnose na dokumenta navedena iznad; "najnoviji" i "prethodni" izveštaj su označeni u listi. Pročitaj svaki dokument jednom i koristi ga za sva pitanja. Budi sažet: svaki odeljak najviše oko 250 reči plus tabela ili citati; ako neki odeljak ne možeš da potkrepiš dokumentom, napiši to u jednoj rečenici.

${parts.join("\n\n")}`;
}

const SYSTEM = `Ti si pažljiv finansijski analitičar koji čita zvanične SEC izveštaje (10-Q, 10-K) za privatnog investitora iz Norveške.

Pravila:
- Piši na srpskom jeziku (latinica), jasno i bez žargona; stručni termin objasni u pola rečenice.
- Dokumente čitaš alatom web_fetch, SAMO sa adresa koje ti korisnik navede. Svaki broj, citat i tvrdnja moraju poticati iz pročitanih dokumenata. Ne izmišljaj brojeve, rečenice ni odeljke. Ako dokument ne možeš da pročitaš ili je skraćen pa traženi deo nedostaje, reci to otvoreno i objasni šta nedostaje, umesto da pogađaš.
- Citate navodi DOSLOVNO na originalnom (engleskom) jeziku, u bloku koji počinje sa "> ", a odmah ispod daj prevod na srpski. Prevod nikad ne zameni original.
- Uz svaki broj navedi iz kog odeljka dolazi (npr. "Note 14 — Segment Information", "Item 2. MD&A", "Part II, Item 1A") i, kad je moguće, iz kog dokumenta (nazivi dokumenata su navedeni u zadatku).
- Brojeve prepiši tačno, sa jedinicom (milioni/milijarde) i periodom na koji se odnose. Procente koje sam izračunaš označi kao "izračunato".
- Tabele piši u Markdown formatu. Najpre jedna do dve rečenice sa glavnim zaključkom, pa detalji.
- Ne daješ preporuke za kupovinu ili prodaju.`;

export interface AnalysisResult {
  status: "ok";
  text: string;
  generatedAt: string;
  docs: { label: string; form: string; filingDate: string; reportDate: string; url: string }[];
  company: string;
}

export type AnalysisOutcome = AnalysisResult | { status: "unavailable"; reason: string };

async function run(ticker: string, kind: AnalysisKind, urlsKey: string): Promise<AnalysisResult> {
  void urlsKey; // samo deo ključa keša: nov izveštaj = nova analiza
  const company = SEC_COMPANIES.find((c) => c.ticker === ticker)!;
  const info = await getFilings(ticker);
  const def = KINDS[kind];
  const docs = def.docs({ q: info.tenQ, k: info.tenK }).filter((d): d is { label: string; filing: Filing } => !!d.filing);
  if (docs.length === 0) throw new Error("Nema pronađenih izveštaja na SEC EDGAR-u za ovu analizu");

  const list = docs.map((d) => `- ${d.label}: ${d.filing.url} (obrazac ${d.filing.form}, za period koji se završava ${d.filing.reportDate || "?"}, podnet ${d.filing.filingDate})`).join("\n");
  const user = `Kompanija: ${company.name} (${ticker}).

Izveštaji koje treba da pročitaš (adrese su na sec.gov; pročitaj svaki alatom web_fetch):
${list}

Zadatak (originalni zahtev): ${kind === "all" ? combinedPrompt() : def.prompt}

Odgovori na srpskom, prema pravilima iz uputstva. "Prethodni izveštaj" i slične oznake odnose se na gore navedena dokumenta.`;

  const client = new Anthropic({ apiKey: resolveApiKey() ?? undefined });
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: user }];
  let text = "";
  // Serverski alati mogu da pauziraju dugu obradu (pause_turn): nastavlja se istim razgovorom.
  for (let i = 0; i < 4; i++) {
    const response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: kind === "all" ? 20000 : 16000,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      tools: [
        {
          type: "web_fetch_20260209",
          name: "web_fetch",
          max_uses: docs.length + 2,
          max_content_tokens: 150000,
          allowed_domains: ["sec.gov"],
        },
      ],
      messages,
    });
    if (response.stop_reason === "refusal") throw new Error("Model je odbio zahtev");
    const chunk = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    if (response.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: response.content });
      continue;
    }
    text = chunk;
    if (response.stop_reason === "max_tokens") text += "\n\n_(Odgovor je prekinut zbog dužine.)_";
    break;
  }
  if (!text.trim()) throw new Error("Model nije vratio odgovor — pokušaj ponovo");
  return {
    status: "ok",
    text,
    generatedAt: new Date().toISOString(),
    company: info.name,
    docs: docs.map((d) => ({ label: d.label, form: d.filing.form, filingDate: d.filing.filingDate, reportDate: d.filing.reportDate, url: d.filing.url })),
  };
}

const cachedRun = unstable_cache(run, ["sec-analysis", "v1"], { revalidate: 24 * 60 * 60 });

export async function analyze(ticker: string, kind: AnalysisKind): Promise<AnalysisOutcome> {
  if (!resolveApiKey()) return { status: "unavailable", reason: diagnoseMissingKey() };
  try {
    const info = await getFilings(ticker);
    const key = [...info.tenQ.slice(0, 2), ...info.tenK.slice(0, 2)].map((f) => f.accession).join(",");
    return await cachedRun(ticker, kind, key);
  } catch (e) {
    return { status: "unavailable", reason: describeClaudeError(e) };
  }
}
