import { APP_NAME, TAGLINE } from "@/lib/site";

export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
      <h1 className="text-4xl font-bold tracking-tight">{APP_NAME}</h1>
      <p className="mt-3 max-w-xs text-lg text-muted">{TAGLINE}</p>
    </main>
  );
}
