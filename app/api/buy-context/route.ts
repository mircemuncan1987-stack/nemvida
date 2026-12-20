import { NextRequest, NextResponse } from "next/server";
import { contextualBuy, type ContextCandidate, type ContextPortfolio, type MultiplesVerdict } from "@/lib/contextualBuy";

// Preporuka za dokup sa tržišnim kontekstom (Claude) — samo na klik korisnika.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const hits: number[] = [];
function rateLimited(): boolean {
  const now = Date.now();
  while (hits.length && now - hits[0] > 60_000) hits.shift();
  if (hits.length >= 4) return true;
  hits.push(now);
  return false;
}

const VERDICTS: MultiplesVerdict[] = ["Atraktivno za dokup", "Fer vrednovano", "Skupo", "Nedovoljno podataka"];
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const str = (x: unknown, max: number): string => (typeof x === "string" ? x.trim().slice(0, max) : "");
const bad = (reason = "Neispravan zahtev.") => NextResponse.json({ status: "unavailable", reason }, { status: 400 });

export async function POST(request: NextRequest) {
  let body: { candidates?: unknown; portfolio?: unknown };
  try {
    body = await request.json();
  } catch {
    return bad();
  }
  if (!Array.isArray(body.candidates) || body.candidates.length === 0 || body.candidates.length > 25) return bad();
  const candidates: ContextCandidate[] = [];
  for (const raw of body.candidates as Record<string, unknown>[]) {
    const ticker = str(raw?.ticker, 20);
    const name = str(raw?.name, 80);
    if (!ticker || !name || !num(raw.weightPct) || raw.weightPct < 0 || raw.weightPct > 100 || !VERDICTS.includes(raw.multiplesVerdict as MultiplesVerdict)) return bad();
    candidates.push({
      ticker,
      name,
      sector: str(raw.sector, 60) || null,
      weightPct: Math.round(raw.weightPct * 10) / 10,
      beta: num(raw.beta) ? Math.round(raw.beta * 100) / 100 : null,
      tier: str(raw.tier, 20) || null,
      multiplesVerdict: raw.multiplesVerdict as MultiplesVerdict,
      multiplesSummary: str(raw.multiplesSummary, 900),
    });
  }
  const p = body.portfolio as Record<string, unknown> | undefined;
  if (!p || !num(p.stocksPct) || !num(p.fundsPct) || !num(p.cashPct)) return bad();
  const list = (x: unknown): { name: string; weightPct: number }[] =>
    Array.isArray(x) ? (x as Record<string, unknown>[]).slice(0, 12).filter((e) => num(e?.weightPct)).map((e) => ({ name: str(e.name, 60), weightPct: Math.round((e.weightPct as number) * 10) / 10 })) : [];
  const portfolio: ContextPortfolio = {
    totalBeta: num(p.totalBeta) ? Math.round(p.totalBeta * 100) / 100 : null,
    stocksPct: Math.round(p.stocksPct * 10) / 10,
    fundsPct: Math.round(p.fundsPct * 10) / 10,
    cashPct: Math.round(p.cashPct * 10) / 10,
    concentrated: list(p.concentrated),
    topPositions: list(p.topPositions),
  };
  if (rateLimited()) return NextResponse.json({ status: "unavailable", reason: "Previše zahteva — pokušaj za minut." }, { status: 429 });
  return NextResponse.json(await contextualBuy({ candidates, portfolio }));
}
