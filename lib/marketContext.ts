// Zajednički pomoćnici za AI analize koje koriste tržišni kontekst: stvarne
// tržišne cene (server), naslovi vesti o tržištu i o pojedinačnim kompanijama.

import { fetchAllQuotes } from "@/lib/marketData";
import { MARKET_GROUPS } from "@/lib/marketInstruments";
import { dedupeAndSort, fetchGoogleNewsFeed, type FeedItem } from "@/lib/rss";

const fmtPct = (x: number | null) => (x == null ? "n/a" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(2)}%`);

export async function marketLines(): Promise<string> {
  const quotes = await fetchAllQuotes();
  const byId = new Map(quotes.map((q) => [q.id, q]));
  const out: string[] = [];
  for (const g of MARKET_GROUPS) {
    const rows = g.instruments
      .map((inst) => {
        const q = byId.get(inst.id);
        if (!q || q.price == null) return null;
        const monthRef = q.spark.length > 1 ? q.spark[0] : null;
        if (inst.kind === "yield") {
          const m = monthRef != null ? q.price - monthRef : null;
          return `${inst.name}: ${q.price.toFixed(2)}% (nedelja ${q.weekChange == null ? "n/a" : `${(q.weekChange * 100).toFixed(0)} b.p.`}, mesec ${m == null ? "n/a" : `${(m * 100).toFixed(0)} b.p.`})`;
        }
        const mp = monthRef ? (q.price - monthRef) / monthRef : null;
        return `${inst.name}: ${q.price.toFixed(inst.kind === "fx" ? 4 : 2)} (dan ${fmtPct(q.dayChangePercent)}, nedelja ${fmtPct(q.weekChangePercent)}, mesec ${fmtPct(mp)})`;
      })
      .filter(Boolean);
    if (rows.length) out.push(`${g.title}:\n${rows.join("\n")}`);
  }
  return out.join("\n\n");
}

export const MARKET_QUERIES = [
  "stock market today",
  "Federal Reserve interest rates outlook",
  "inflation CPI report",
  "Treasury yields bond market",
  "oil price OPEC outlook",
  "stock market outlook forecast strategists",
  "Goldman Sachs Morgan Stanley JPMorgan S&P 500 target",
  "earnings season results guidance",
  "Oslo Børs",
  "Stockholmsbörsen",
];

export function recent(items: FeedItem[], days: number): FeedItem[] {
  const cutoff = Date.now() - days * 86400_000;
  return items.filter((i) => new Date(i.isoDate).getTime() >= cutoff);
}

export const fmtItem = (i: FeedItem) => `- ${i.isoDate.slice(0, 10)} (${i.source}) ${i.title}`;

export async function companyNews(c: { ticker: string; name: string }): Promise<FeedItem[]> {
  const q = `${c.name.replace(/\s+(ASA|AB|Inc\.?|Corp\.?)$/i, "")} stock`;
  const items = await fetchGoogleNewsFeed(q, c.ticker, c.name).catch(() => [] as FeedItem[]);
  return dedupeAndSort(recent(items, 21)).slice(0, 8);
}

