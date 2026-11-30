import { NextRequest, NextResponse } from "next/server";
import { SEC_COMPANIES, getInsiderTrades } from "@/lib/secFilings";

// Form 4 prijave insajdera za poslednjih 90 dana — pravila, bez AI (besplatno).
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const ticker = (request.nextUrl.searchParams.get("ticker") ?? "").toUpperCase();
  if (!SEC_COMPANIES.some((c) => c.ticker === ticker)) return NextResponse.json({ error: "Nepoznata kompanija" }, { status: 400 });
  try {
    return NextResponse.json(await getInsiderTrades(ticker, 90));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Greška pri čitanju SEC EDGAR-a" }, { status: 502 });
  }
}
