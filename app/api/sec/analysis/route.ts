import { NextRequest, NextResponse } from "next/server";
import { KINDS, analyze, type AnalysisKind } from "@/lib/secAnalysis";
import { SEC_COMPANIES } from "@/lib/secFilings";

// Claude čita SEC izveštaje — samo na klik korisnika (troši API kredit).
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

export async function POST(request: NextRequest) {
  let body: { ticker?: unknown; kind?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ status: "unavailable", reason: "Neispravan zahtev." }, { status: 400 });
  }
  const ticker = typeof body.ticker === "string" ? body.ticker.toUpperCase() : "";
  const kind = typeof body.kind === "string" ? body.kind : "";
  if (!SEC_COMPANIES.some((c) => c.ticker === ticker) || !(kind in KINDS)) {
    return NextResponse.json({ status: "unavailable", reason: "Neispravan zahtev." }, { status: 400 });
  }
  if (rateLimited()) return NextResponse.json({ status: "unavailable", reason: "Previše zahteva — pokušaj za minut." }, { status: 429 });
  return NextResponse.json(await analyze(ticker, kind as AnalysisKind));
}
