// Veliki svetski brendovi koje investitor još nema u portfoliju — osnova za
// stranicu "Predlozi (AI)". Ručno sastavljena lista (opšte znanje, ne povučeno
// uživo): kompanije sa globalno prepoznatljivim brendom ili vodećom tržišnom
// pozicijom. Tikeri su Yahoo Finance simboli. Pozicije koje korisnik već ima
// se isključuju pri izvršavanju (vidi isključenje u AiIdeas komponenti).

export interface Brand {
  ticker: string;
  name: string;
  group: string;
}

export const GLOBAL_BRANDS: Brand[] = [
  // Tehnologija i platforme
  { ticker: "AAPL", name: "Apple", group: "Tehnologija" },
  { ticker: "ADBE", name: "Adobe", group: "Tehnologija" },
  { ticker: "CRM", name: "Salesforce", group: "Tehnologija" },
  { ticker: "ORCL", name: "Oracle", group: "Tehnologija" },
  { ticker: "AVGO", name: "Broadcom", group: "Tehnologija" },
  { ticker: "ASML", name: "ASML", group: "Tehnologija" },
  { ticker: "SAP", name: "SAP", group: "Tehnologija" },
  { ticker: "SONY", name: "Sony", group: "Tehnologija" },
  { ticker: "NFLX", name: "Netflix", group: "Mediji i zabava" },
  { ticker: "DIS", name: "Walt Disney", group: "Mediji i zabava" },
  { ticker: "SPOT", name: "Spotify", group: "Mediji i zabava" },
  // Potrošački brendovi
  { ticker: "NKE", name: "Nike", group: "Potrošački brendovi" },
  { ticker: "MCD", name: "McDonald's", group: "Potrošački brendovi" },
  { ticker: "SBUX", name: "Starbucks", group: "Potrošački brendovi" },
  { ticker: "PEP", name: "PepsiCo", group: "Potrošački brendovi" },
  { ticker: "PG", name: "Procter & Gamble", group: "Potrošački brendovi" },
  { ticker: "COST", name: "Costco", group: "Maloprodaja" },
  { ticker: "WMT", name: "Walmart", group: "Maloprodaja" },
  { ticker: "HD", name: "Home Depot", group: "Maloprodaja" },
  { ticker: "LULU", name: "Lululemon", group: "Potrošački brendovi" },
  { ticker: "CMG", name: "Chipotle", group: "Potrošački brendovi" },
  { ticker: "BKNG", name: "Booking Holdings", group: "Putovanja" },
  { ticker: "ABNB", name: "Airbnb", group: "Putovanja" },
  { ticker: "UBER", name: "Uber", group: "Putovanja" },
  { ticker: "DEO", name: "Diageo", group: "Potrošački brendovi" },
  { ticker: "UL", name: "Unilever", group: "Potrošački brendovi" },
  { ticker: "BUD", name: "AB InBev", group: "Potrošački brendovi" },
  { ticker: "NESN.SW", name: "Nestlé", group: "Potrošački brendovi" },
  { ticker: "OR.PA", name: "L'Oréal", group: "Potrošački brendovi" },
  { ticker: "ITX.MC", name: "Inditex (Zara)", group: "Maloprodaja" },
  { ticker: "ADS.DE", name: "Adidas", group: "Potrošački brendovi" },
  { ticker: "HEIA.AS", name: "Heineken", group: "Potrošački brendovi" },
  // Luksuz
  { ticker: "MC.PA", name: "LVMH", group: "Luksuz" },
  { ticker: "RMS.PA", name: "Hermès", group: "Luksuz" },
  { ticker: "KER.PA", name: "Kering", group: "Luksuz" },
  { ticker: "CFR.SW", name: "Richemont", group: "Luksuz" },
  { ticker: "RACE", name: "Ferrari", group: "Luksuz" },
  // Automobili
  { ticker: "TSLA", name: "Tesla", group: "Automobili" },
  { ticker: "TM", name: "Toyota", group: "Automobili" },
  { ticker: "MBG.DE", name: "Mercedes-Benz", group: "Automobili" },
  { ticker: "BMW.DE", name: "BMW", group: "Automobili" },
  // Zdravstvo
  { ticker: "LLY", name: "Eli Lilly", group: "Zdravstvo" },
  { ticker: "NVO", name: "Novo Nordisk", group: "Zdravstvo" },
  { ticker: "JNJ", name: "Johnson & Johnson", group: "Zdravstvo" },
  { ticker: "ABBV", name: "AbbVie", group: "Zdravstvo" },
  { ticker: "ISRG", name: "Intuitive Surgical", group: "Zdravstvo" },
  { ticker: "UNH", name: "UnitedHealth", group: "Zdravstvo" },
  { ticker: "AZN", name: "AstraZeneca", group: "Zdravstvo" },
  { ticker: "NVS", name: "Novartis", group: "Zdravstvo" },
  // Industrija i infrastruktura
  { ticker: "CAT", name: "Caterpillar", group: "Industrija" },
  { ticker: "DE", name: "Deere", group: "Industrija" },
  { ticker: "HON", name: "Honeywell", group: "Industrija" },
  { ticker: "GE", name: "GE Aerospace", group: "Industrija" },
  { ticker: "SIE.DE", name: "Siemens", group: "Industrija" },
  { ticker: "AIR.PA", name: "Airbus", group: "Industrija" },
  { ticker: "UNP", name: "Union Pacific", group: "Industrija" },
  // Finansije (osim onih koje već posedujete)
  { ticker: "JPM", name: "JPMorgan Chase", group: "Finansije" },
  { ticker: "GS", name: "Goldman Sachs", group: "Finansije" },
  { ticker: "BRK-B", name: "Berkshire Hathaway", group: "Finansije" },
  { ticker: "BLK", name: "BlackRock", group: "Finansije" },
  // Energija
  { ticker: "XOM", name: "Exxon Mobil", group: "Energija" },
  { ticker: "CVX", name: "Chevron", group: "Energija" },
];
