import { NextRequest, NextResponse } from "next/server";
import { runFree, type FreeKind } from "@/lib/secFree";
import { SEC_COMPANIES } from "@/lib/secCompanies";

// Besplatne analize SEC izveštaja (bez AI): segmenti, novčani tok, kupci, kvartal.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const KINDS: FreeKind[] = ["segments", "cashflow", "customers", "quarter"];

export async function GET(request: NextRequest) {
  const ticker = (request.nextUrl.searchParams.get("ticker") ?? "").toUpperCase();
  const kind = request.nextUrl.searchParams.get("kind") as FreeKind;
  if (!SEC_COMPANIES.some((c) => c.ticker === ticker) || !KINDS.includes(kind)) return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  try {
    return NextResponse.json(await runFree(ticker, kind));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Greška pri čitanju SEC EDGAR-a" }, { status: 502 });
  }
}
