import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";

import { pageTitle } from "@/lib/site";

import { agreeToAnnotate, agreeToStudy } from "./actions";
import { afterQuestionsPath, NEXT_PARAM, STUDY_PATHS } from "./paths";
import { StudyActionForm } from "./study-action-form";

export const metadata: Metadata = { title: pageTitle("Rating study") };

/** One consent section: a headline and a paragraph. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-headline text-label">{title}</h2>
      <p className="text-body text-label-secondary">{children}</p>
    </section>
  );
}

/**
 * The study link's consent screen (AC-11-29): what is collected, that results use a random study id only, and how
 * to withdraw. A static page that reads and writes nothing; the first study row is written by "I agree". From the
 * annotation link (`?next=annotate`, issue #95) "I agree" leads on to annotation.
 */
export default function StudyConsentPage({ searchParams }: PageProps<"/study">) {
  return (
    <div className="flex flex-1 flex-col gap-6 pt-8 pb-4">
      <header className="flex flex-col gap-2">
        <h1 className="text-large-title text-label">Help us test our dish picks</h1>
        <p className="text-body text-label-secondary">
          A short study: about 10 minutes. You do not need an account.
        </p>
      </header>

      <Section title="What we collect">
        Your answers only: where home is, three favourite dishes, the food rules you follow and how much heat you
        like, then what you think of about 30 dishes. No name, no email, no account.
      </Section>

      <Section title="Who sees it">
        Your answers are saved under a random study id, kept in a cookie on this device. Results are analysed with
        that random study id only, never with anything that says who you are.
      </Section>

      <Section title="How to withdraw">
        Tap &ldquo;Withdraw from the study&rdquo; at the bottom of any study screen, at any time. All your answers
        are deleted at once and left out of the results.
      </Section>

      <div className="mt-auto flex flex-col gap-2">
        <p className="text-center text-footnote text-label-secondary">Nothing is saved until you tap I agree.</p>
        <Suspense fallback={<AgreeForm annotate={false} />}>
          <Agree searchParams={searchParams} />
        </Suspense>
      </div>
    </div>
  );
}

function AgreeForm({ annotate }: { annotate: boolean }) {
  return (
    <StudyActionForm
      action={annotate ? agreeToAnnotate : agreeToStudy}
      label="I agree"
      error="We couldn't start the study. Try again."
    />
  );
}

/** Per request: the annotation link's `next` decides where "I agree" leads. */
async function Agree({ searchParams }: Pick<PageProps<"/study">, "searchParams">) {
  const next = (await searchParams)[NEXT_PARAM];
  return <AgreeForm annotate={afterQuestionsPath(next) === STUDY_PATHS.annotate} />;
}
