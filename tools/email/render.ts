/**
 * Renders the broadcast emails in `emails/` from the one layout.
 *
 * Nobody hand-writes email HTML any more: this file owns the copy, calls `renderEmail`, and
 * writes the .html beside the hand-written .txt. Run it with `npm run email:render` after any
 * copy change; `shared/email-layout.test.ts` fails if a checked-in .html does not match what this
 * script produces, so a stray hand edit cannot survive.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderEmail, type EmailSection } from "../../shared/email-layout";

// Run from the repo root (`npm run email:render`), which is also where the paths below point.
const REPO = process.cwd();

const TRY_BLACK_FRIDAY = "https://tracknutri.app/try?utm_source=email&utm_campaign=black_friday";
const TRY_HOLIDAYS = "https://tracknutri.app/try?utm_source=email&utm_campaign=holidays_2026";

/** The Diwali note: a headline, three paragraphs, the sign-up panel, and a sign-off. */
function diwaliBody(): EmailSection[] {
  return [
    {
      type: "paragraphs",
      html: `<p style="margin: 0 0 16px 0">Hi {{{contact.first_name|there}}},</p>

                <p style="margin: 0 0 16px 0">
                  Wishing you and your family a very happy Diwali, full of light, laughter and
                  people you love. 🪔
                </p>

                <p style="margin: 0 0 16px 0">
                  A quick note from our nutrition department: this week, kaju katli is officially a
                  vegetable. Our AI disagrees, but it wasn&apos;t invited to the party.
                </p>

                <p style="margin: 0">
                  If you do photograph the mithai box, NutriTrack will happily estimate it. Our
                  advice: look at the number on Tuesday. 😄
                </p>`,
    },
    {
      type: "panel",
      html: `Haven&apos;t tried NutriTrack yet? Your invite is still open at
                      <a
                        href="https://tracknutri.app/auth?tab=signup"
                        style="color: #195c2e; text-decoration: underline"
                        >tracknutri.app</a
                      >, just in time for the post-Diwali reset.`,
    },
    {
      type: "signoff",
      paddingTop: 26,
      lines: [
        "Warmly,",
        "Aman Kesarwani",
        `<p style="margin: 0 0 16px 0">P.S. We&apos;ve updated our privacy policy to cover emails like this one. Short version: still no ads, still nothing sold. <a href="https://tracknutri.app/privacy" style="color: #195c2e; text-decoration: underline">Read it here</a>.</p>`,
      ],
    },
  ];
}

/** The Black Friday parody: no headline, because it is a note from Aman, not a campaign page. */
function blackFridayBody(): EmailSection[] {
  return [
    {
      type: "paragraphs",
      html: `<p style="margin: 0 0 16px 0">Hi {{{contact.first_name|there}}},</p>

                <p style="margin: 0 0 16px 0">
                  Everyone&rsquo;s running Black Friday deals, so here&rsquo;s mine:
                  <strong>NutriTrack is now open to everyone.</strong> No invite needed, and
                  it&rsquo;s 100% off. Free, free, free.
                </p>

                <p style="margin: 0">
                  Try it right now, no sign-up: snap a photo of your plate and get the calories,
                  protein and fibre in a few seconds. Like it? Create a free account in one tap to
                  keep your meals.
                </p>`,
    },
    {
      type: "gif",
      src: "https://tracknutri.app/demo/email-demo-result.gif",
      href: TRY_BLACK_FRIDAY,
      alt: "NutriTrack analysing a meal photo",
    },
    { type: "button", label: "Try it free", href: TRY_BLACK_FRIDAY },
    {
      type: "paragraphs",
      html: `<p style="margin: 0">
                    Know someone counting calories this holiday? Forward this to them. (Or to
                    someone who should be.)
                  </p>`,
    },
    {
      type: "paragraphs",
      html: `<p style="margin: 0">Deal ends: never. Pie photos: optional.</p>`,
    },
    { type: "signoff", paddingTop: 26, lines: ["Enjoy the holiday,", "Aman"] },
  ];
}


/** The holidays note: no headline, no GIF. One button, then a line about forwarding. */
function holidaysBody(): EmailSection[] {
  return [
    {
      type: "paragraphs",
      html: `<p style="margin: 0 0 16px 0">Hi {{{contact.first_name|there}}},</p>

                <p style="margin: 0 0 16px 0">
                  Happy holidays! Thanks for trying NutriTrack this year. Every meal you snapped
                  helped make it better.
                </p>

                <p style="margin: 0 0 16px 0">
                  Today, eat the pie. Have seconds if you want. One day doesn&rsquo;t undo weeks of
                  good habits, and it doesn&rsquo;t need logging (unless you&rsquo;re curious).
                </p>

                <p style="margin: 0">
                  When you&rsquo;re ready to get back into the rhythm, NutriTrack is here: snap a
                  photo, get calories, protein and fibre in seconds. It&rsquo;s still free.
                </p>`,
    },
    { type: "button", label: "Open NutriTrack", href: TRY_HOLIDAYS },
    {
      type: "paragraphs",
      html: `<p style="margin: 0">
                    Know someone starting fresh in January? Forward this to them.
                  </p>`,
    },
    {
      type: "signoff",
      paddingTop: 26,
      lines: ["Wishing you and your family a warm, restful holiday,", "Aman"],
    },
  ];
}

/**
 * The broadcasts, in one list, so the test can prove each checked-in .html is this output.
 */
export const BROADCASTS = [
  {
    file: "emails/diwali-2026.html",
    title: "Happy Diwali from NutriTrack",
    preview: "A happy Diwali to you and yours. Light, good food, and the people you love.",
    headlineHtml: `Happy <em style="color: #195c2e">Diwali</em>.`,
    sections: diwaliBody(),
  },
  {
    file: "emails/thanksgiving-2026.html",
    title: "Black Friday deal: 100% off. (It was always free.)",
    preview: "Open to everyone now. No invite, no sign-up to try.",
    headlineHtml: `Black Friday deal: <em style="color: #195c2e">100% off</em>.`,
    sections: blackFridayBody(),
    comment: [
      "Generated by tools/email/render.ts. Do not edit by hand: edit the copy in that script and",
      'run "npm run email:render" from the repo root.',
      "",
      "Subject: Black Friday deal: 100% off. (It was always free.)",
      "Preview: Open to everyone now. No invite, no sign-up to try.",
      "From:    Aman at NutriTrack <hello@tracknutri.app>, reply-to the same (it forwards to Gmail).",
    ].join("\n      "),
  },
  {
    file: "emails/holidays-2026.html",
    title: "Happy holidays from NutriTrack",
    preview: "No logging guilt today. Promise.",
    sections: holidaysBody(),
    comment: [
      "Generated by tools/email/render.ts. Do not edit by hand: edit the copy in that script and",
      'run "npm run email:render" from the repo root.',
      "",
      "Subject: Happy holidays from NutriTrack",
      "Preview: No logging guilt today. Promise.",
      "From:    Aman at NutriTrack <hello@tracknutri.app>, reply-to the same (it forwards to Gmail).",
    ].join("\n      "),
  },
];

/** Each broadcast as HTML, without writing anything: what the test compares against. */
export function renderBroadcasts(): Array<{ file: string; html: string }> {
  return BROADCASTS.map((broadcast) => ({
    file: broadcast.file,
    html: renderEmail({
      title: broadcast.title,
      preview: broadcast.preview,
      sections: broadcast.sections,
      ...(broadcast.headlineHtml === undefined ? {} : { headlineHtml: broadcast.headlineHtml }),
      ...(broadcast.comment === undefined ? {} : { comment: broadcast.comment }),
    }),
  }));
}

/**
 * Writes the files, but only when run as a script. Importing this module (as the test does) must
 * not rewrite the very files that test is about to compare against.
 */
if (process.env["VITEST"] === undefined && process.argv[1]?.endsWith("render-emails.mjs")) {
  for (const broadcast of renderBroadcasts()) {
    writeFileSync(join(REPO, broadcast.file), broadcast.html);
    console.log("wrote", broadcast.file, broadcast.html.length, "bytes");
  }
}
