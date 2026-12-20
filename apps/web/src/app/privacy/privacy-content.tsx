import type { ReactNode } from "react";

/** The day this wording last changed; update it with any change to the text below. */
export const PRIVACY_LAST_UPDATED = "19 December 2026";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-title-3 text-label">{title}</h2>
      {children}
    </section>
  );
}

function Paragraph({ children }: { children: ReactNode }) {
  return <p className="text-body text-label">{children}</p>;
}

/**
 * The Privacy page's text (issue 104; AC-09-16; DESIGN 6.1: title-3 headings, body paragraphs, footnote "Last
 * updated"). It states only what the app does: the AI prompt builder (`src/server/ai/prompt.ts`) refuses email, name
 * and user id; `ai_calls` keeps no prompt or reply text; every user table is deleted with the account (cascade).
 */
export function PrivacyContent() {
  return (
    <div className="flex flex-col gap-6">
      <Section title="What we store">
        <Paragraph>
          Your sign-in email; your first name, if you add one; the answers you give us, such as where home is, your
          favourite dishes and how much heat you like; your food rules; and what you do in the app: the dishes you
          swipe, swap, save, eat and tell us about.
        </Paragraph>
        <Paragraph>In the app, only you can read or change it. Other people who use the app cannot see any of it.</Paragraph>
      </Section>

      <Section title="Why we store it">
        <Paragraph>
          To pick dishes for you, and to make our picks better for you and everyone else who uses the app.
        </Paragraph>
      </Section>

      <Section title="What goes to the AI">
        <Paragraph>
          To write reasons and recipes, and to find a dish you typed that we don&rsquo;t know yet, we send our AI
          provider, DeepSeek, dish facts and your taste answers, such as where home is and your favourite dishes:
          never your email or your name. To fill in a dish&rsquo;s name in its own language or a short description,
          we send only facts about the dish.
        </Paragraph>
        <Paragraph>
          We keep a note of each AI request (what kind, whether it worked, how long it took), never the words we send.
          We keep the AI&rsquo;s answers for a while, so the same request does not have to be sent again.
        </Paragraph>
      </Section>

      <Section title="The model study">
        <Paragraph>
          We may use what you do in the app to test how good our picks are. Before we look at it, your email and name
          are taken out, your account is replaced by a random study id, and nothing you typed yourself is included.
        </Paragraph>
      </Section>

      <Section title="Deleting everything">
        <Paragraph>
          Go to Settings, then Delete account. It deletes your account and everything stored about you, all at once,
          and can&rsquo;t be undone.
        </Paragraph>
        <Paragraph>Signing out also clears what this browser saved for the app.</Paragraph>
      </Section>

      <p className="text-footnote text-label-secondary">Last updated {PRIVACY_LAST_UPDATED}</p>
    </div>
  );
}
