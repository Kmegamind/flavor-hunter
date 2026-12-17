import { APP_NAME, TAGLINE } from "@/lib/site";

export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-margin py-16 text-center">
      <h1 className="text-large-title">{APP_NAME}</h1>
      <p className="mt-3 max-w-xs text-body text-label-secondary">{TAGLINE}</p>
    </main>
  );
}
