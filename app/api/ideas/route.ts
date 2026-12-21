import { NextRequest, NextResponse } from "next/server";
import { ideasAI, type IdeaCandidate, type IdeaHolding } from "@/lib/ideasAI";

// Predlozi (AI) — samo na klik korisnika (troši API kredit).
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const hits: number[] = [];
function rateLimited(): boolean {
  const now = Date.now();
  while (hits.length && now - hits[0] > 60_000) hits.shift();
  if (hits.length >= 3) return true;
  hits.push(now);
  return false;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const n = (x: unknown): number | null => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const s = (x: unknown, max: number): string => (typeof x === "string" ? x.trim().slice(0, max) : "");
const bad = () => NextResponse.json({ status: "unavailable", reason: "Neispravan zahtev." }, { status: 400 });

export async function POST(request: NextRequest) {
  let body: { candidates?: unknown; holdings?: unknown };
  try {
    body = await request.json();
  } catch {
    return bad();
  }
  if (!Array.isArray(body.candidates) || body.candidates.length === 0 || body.candidates.length > 20 || !Array.isArray(body.holdings) || body.holdings.length > 40) return bad();
  const candidates: IdeaCandidate[] = [];
  for (const r of body.candidates as Record<string, unknown>[]) {
    const ticker = s(r?.ticker, 20);
    const name = s(r?.name, 80);
    if (!ticker || !name) return bad();
    candidates.push({
      ticker,
      name,
      group: s(r.group, 40),
      sector: s(r.sector, 60) || null,
      currency: s(r.currency, 6),
      marketCapB: n(r.marketCapB),
      compositeScore: n(r.compositeScore),
      modelVerdict: s(r.modelVerdict, 40),
      fundamentalsRating: s(r.fundamentalsRating, 40),
      redFlagCount: isNum(r.redFlagCount) ? Math.round(r.redFlagCount) : 0,
      moatScore: n(r.moatScore),
      growthLabel: s(r.growthLabel, 80) || null,
      revenueGrowth: n(r.revenueGrowth),
      analystLongTermGrowth: n(r.analystLongTermGrowth),
      peRatio: n(r.peRatio),
      pegRatio: n(r.pegRatio),
      evToEbitda: n(r.evToEbitda),
      fcfYield: n(r.fcfYield),
      operatingMargin: n(r.operatingMargin),
      returnOnEquity: n(r.returnOnEquity),
      debtToEquity: n(r.debtToEquity),
      targetUpside: n(r.targetUpside),
      fromHigh52w: n(r.fromHigh52w),
      earningsBeats: s(r.earningsBeats, 80) || null,
      nextEarnings: s(r.nextEarnings, 12) || null,
    });
  }
  const holdings: IdeaHolding[] = [];
  for (const h of body.holdings as Record<string, unknown>[]) {
    if (!isNum(h?.weightPct)) return bad();
    holdings.push({ name: s(h.name, 60), category: s(h.category, 20), weightPct: Math.round((h.weightPct as number) * 10) / 10 });
  }
  if (rateLimited()) return NextResponse.json({ status: "unavailable", reason: "Previše zahteva — pokušaj za minut." }, { status: 429 });
  return NextResponse.json(await ideasAI({ candidates, holdings }));
}
