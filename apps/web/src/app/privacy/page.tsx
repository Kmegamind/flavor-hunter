import type { Metadata } from "next";
import { Suspense } from "react";

import { PushedNavBar } from "@/features/settings/nav";
import { pageTitle } from "@/lib/site";

import { privacyBack } from "./paths";
import { PrivacyContent } from "./privacy-content";

export const metadata: Metadata = { title: pageTitle("Privacy") };

const TITLE = "Privacy";

/**
 * Privacy (issue 104; AC-09-16; DESIGN 6.1), pushed from the welcome screen and from Settings; open to everyone, and
 * it reads and writes nothing. The text is static; only the Back link depends on the URL (`?from=settings`), so it
 * renders per request inside Suspense, with a bar of the same height holding just the title meanwhile.
 */
export default function PrivacyPage({ searchParams }: PageProps<"/privacy">) {
  return (
    <>
      <Suspense fallback={<TitleOnlyBar />}>
        <NavBar searchParams={searchParams} />
      </Suspense>
      <div className="mt-4 pb-6">
        <PrivacyContent />
      </div>
    </>
  );
}

async function NavBar({ searchParams }: Pick<PageProps<"/privacy">, "searchParams">) {
  return <PushedNavBar back={privacyBack((await searchParams).from)} title={TITLE} />;
}

function TitleOnlyBar() {
  return (
    <header className="grid h-navbar grid-cols-3 items-center">
      <h1 className="col-start-2 justify-self-center whitespace-nowrap text-headline text-label">{TITLE}</h1>
    </header>
  );
}
