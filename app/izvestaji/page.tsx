import FilingsAnalysis from "@/components/FilingsAnalysis";

export const metadata = {
  title: "Izveštaji (SEC) | Nemvida Finance",
  description: "Analiza 10-Q i 10-K izveštaja i Form 4 prijava insajdera za praćene američke kompanije, na srpskom.",
};

export default function IzvestajiPage() {
  return (
    <main className="flex-1 w-full">
      <div className="max-w-4xl mx-auto px-4 pt-8 pb-4">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-50">Izveštaji kompanija (SEC)</h1>
        <p className="text-zinc-600 dark:text-zinc-400 mt-1">
          Sedam analiza iz zvaničnih izveštaja: segmenti prihoda, promene izgleda i rizika, slobodni novčani tok, insajderske prodaje, koncentracija kupaca i poređenje kvartala. Svaki broj nosi odeljak izveštaja iz kog dolazi.
        </p>
      </div>
      <FilingsAnalysis />
    </main>
  );
}
