// Pravila koja AI ne sme da zaobiđe kod preporuke za dokup sa tržišnim
// kontekstom (lib/contextualBuy.ts). Čista logika, bez zavisnosti.

export type MultiplesVerdict = "Atraktivno za dokup" | "Fer vrednovano" | "Skupo" | "Nedovoljno podataka";
export type FinalVerdict = "Dokup odmah" | "Dokup postepeno" | "Sačekaj" | "Ne dokupljuj";

export const LADDER: FinalVerdict[] = ["Ne dokupljuj", "Sačekaj", "Dokup postepeno", "Dokup odmah"];
const BASE_LEVEL: Record<MultiplesVerdict, number> = {
  "Atraktivno za dokup": 3,
  "Fer vrednovano": 2,
  Skupo: 1,
  "Nedovoljno podataka": 1,
};
const SEVERE = 20; // % — isti prag kao lib/portfolioBalance.ts
const ELEVATED = 12;

// Pravila koja AI ne može da zaobiđe.
export function clampVerdict(llm: FinalVerdict, multiples: MultiplesVerdict, weightPct: number): { verdict: FinalVerdict; note: string | null } {
  let level = LADDER.indexOf(llm);
  if (level < 0) level = 1;
  const base = BASE_LEVEL[multiples];
  const notes: string[] = [];
  const lo = Math.max(0, base - 1);
  const hi = Math.min(3, base + 1);
  if (level < lo) {
    level = lo;
    notes.push("ocena je ograničena na najviše jedan nivo ispod ocene iz multiplikatora");
  } else if (level > hi) {
    level = hi;
    notes.push("ocena je ograničena na najviše jedan nivo iznad ocene iz multiplikatora");
  }
  if (weightPct > SEVERE) {
    level = 0;
    notes.push(`pozicija je već ${weightPct.toFixed(1)}% portfelja (preko ${SEVERE}%) — dokup se ne predlaže zbog koncentracije`);
  } else if (weightPct > ELEVATED && level > 1) {
    level = 1;
    notes.push(`pozicija je već ${weightPct.toFixed(1)}% portfelja (preko ${ELEVATED}%) — najviše „Sačekaj“ zbog izloženosti`);
  }
  return { verdict: LADDER[level], note: notes.length ? notes.join("; ") : null };
}

