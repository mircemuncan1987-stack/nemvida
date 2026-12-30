import { NextRequest, NextResponse } from "next/server";
import { analyzeCompanies, analyzePortfolio, type DeepCompanyInput, type DeepPortfolioInput } from "@/lib/portfolioDeepDive";

// Detaljna AI analiza portfolija — samo na klik korisnika (troši API kredit).
// Klijent šalje do 3 kompanije po pozivu (mode "companies") i na kraju ceo portfolio (mode "portfolio").
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const hits: number[] = [];
function rateLimited(): boolean {
  const now = Date.now();
  while (hits.length && now - hits[0] > 60_000) hits.shift();
  if (hits.length >= 12) return true;
  hits.push(now);
  return false;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const n = (x: unknown): number | null => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const s = (x: unknown, max: number): string => (typeof x === "string" ? x.trim().slice(0, max) : "");
const bad = () => NextResponse.json({ status: "unavailable", reason: "Neispravan zahtev." }, { status: 400 });

export async function POST(request: NextRequest) {
  let body: { mode?: unknown; companies?: unknown; portfolio?: unknown };
  try {
    body = await request.json();
  } catch {
    return bad();
  }
  if (rateLimited()) return NextResponse.json({ status: "unavailable", reason: "Previše zahteva — pokušaj za minut." }, { status: 429 });

  if (body.mode === "portfolio") {
    const p = body.portfolio as Record<string, unknown> | undefined;
    if (!p || !Array.isArray(p.positions) || p.positions.length === 0 || p.positions.length > 40) return bad();
    const input: DeepPortfolioInput = {
      totalBeta: n(p.totalBeta),
      positions: (p.positions as Record<string, unknown>[]).map((x) => ({
        name: s(x.name, 80),
        category: s(x.category, 20),
        weightPct: isNum(x.weightPct) ? Math.round(x.weightPct * 10) / 10 : 0,
        region: s(x.region, 60) || null,
        stance2027: s(x.stance2027, 20) || null,
        headline: s(x.headline, 200) || null,
        action: s(x.action, 30) || null,
      })),
    };
    return NextResponse.json(await analyzePortfolio(input));
  }

  if (body.mode === "companies") {
    if (!Array.isArray(body.companies) || body.companies.length === 0 || body.companies.length > 3) return bad();
    const companies: DeepCompanyInput[] = [];
    for (const r of body.companies as Record<string, unknown>[]) {
      const ticker = s(r?.ticker, 20);
      const name = s(r?.name, 80);
      if (!ticker || !name || !isNum(r.weightPct)) return bad();
      companies.push({
        ticker,
        name,
        sector: s(r.sector, 60) || null,
        currency: s(r.currency, 6),
        weightPct: Math.round(r.weightPct * 10) / 10,
        beta: n(r.beta),
        compositeScore: n(r.compositeScore),
        modelVerdict: s(r.modelVerdict, 40),
        moatScore: n(r.moatScore),
        growthLabel: s(r.growthLabel, 80) || null,
        peRatio: n(r.peRatio),
        pegRatio: n(r.pegRatio),
        evToEbitda: n(r.evToEbitda),
        fcfYield: n(r.fcfYield),
        revenueGrowth: n(r.revenueGrowth),
        analystLongTermGrowth: n(r.analystLongTermGrowth),
        operatingMargin: n(r.operatingMargin),
        returnOnEquity: n(r.returnOnEquity),
        debtToEquity: n(r.debtToEquity),
        targetUpside: n(r.targetUpside),
        earningsBeats: s(r.earningsBeats, 80) || null,
        nextEarnings: s(r.nextEarnings, 12) || null,
        navNote: s(r.navNote, 200) || null,
      });
    }
    return NextResponse.json(await analyzeCompanies(companies));
  }
  return bad();
}
