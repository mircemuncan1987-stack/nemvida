import AiIdeas from "@/components/AiIdeas";

export const metadata = {
  title: "Predlozi (AI) | Nemvida Finance",
  description: "AI predlaže velike svetske brendove koje još nemaš, a koji bi pojačali portfolio: fundamenti, multiplikatori, moat, buduća zarada i tržišna slika.",
};

export default function PredloziPage() {
  return (
    <main className="flex-1 w-full">
      <div className="max-w-5xl mx-auto px-4 pt-8 pb-4">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-50">Predlozi (AI)</h1>
        <p className="text-zinc-600 dark:text-zinc-400 mt-1">
          Veliki svetski brendovi koje još nemaš, a koji bi mogli da podstaknu rast portfolija. Prvo besplatno skeniranje modelom sajta, zatim AI analiza koja spaja fundamente, multiplikatore, ekonomski rov, izglede zarade i tržišnu sliku.
        </p>
      </div>
      <AiIdeas />
    </main>
  );
}
