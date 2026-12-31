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
const TRY_NEW_YEAR = "https://tracknutri.app/try?utm_source=email&utm_campaign=new_year_2027";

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


/** The New Year note: no headline, no GIF. One button, then a line about forwarding. */
function newYearBody(): EmailSection[] {
  return [
    {
      type: "paragraphs",
      html: `<p style="margin: 0 0 16px 0">Hi {{{contact.first_name|there}}},</p>

                <p style="margin: 0 0 16px 0">
                  Happy New Year! Thanks for trying NutriTrack in 2026. Every meal you snapped
                  helped make it better.
                </p>

                <p style="margin: 0">
                  If January is your fresh start, NutriTrack is ready: snap a photo, get calories,
                  protein and fibre in seconds. Still free.
                </p>`,
    },
    { type: "button", label: "Open NutriTrack", href: TRY_NEW_YEAR },
    {
      type: "paragraphs",
      html: `<p style="margin: 0">
                    Know someone starting fresh in January? Forward this to them.
                  </p>`,
    },
    {
      type: "signoff",
      paddingTop: 26,
      lines: ["Wishing you and your family a healthy, happy 2027,", "Aman"],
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
    file: "emails/new-year-2027.html",
    title: "Happy New Year from NutriTrack",
    preview: "A fresh start, still free.",
    sections: newYearBody(),
    comment: [
      "Generated by tools/email/render.ts. Do not edit by hand: edit the copy in that script and",
      'run "npm run email:render" from the repo root.',
      "",
      "Subject: Happy New Year from NutriTrack",
      "Preview: A fresh start, still free.",
      "From:    Aman at NutriTrack <hello@tracknutri.app>, reply-to the same (it forwards to Gmail).",
    ].join("\n      "),
  },
];

/** The header comment every broadcast carries: its subject, preview and sender. */
function headerComment(broadcast: { title: string; preview: string }): string {
  return [
    "Generated by tools/email/render.ts. Do not edit by hand: edit the copy in that script and",
    'run "npm run email:render" from the repo root.',
    "",
    "Subject: " + broadcast.title,
    "Preview: " + broadcast.preview,
    "From:    Aman at NutriTrack <hello@tracknutri.app>, reply-to the same (it forwards to Gmail).",
  ].join("\n      ");
}

/** Each broadcast as HTML, without writing anything: what the test compares against. */
export function renderBroadcasts(): Array<{ file: string; html: string }> {
  return BROADCASTS.map((broadcast) => ({
    file: broadcast.file,
    html: renderEmail({
      title: broadcast.title,
      preview: broadcast.preview,
      sections: broadcast.sections,
      ...(broadcast.headlineHtml === undefined ? {} : { headlineHtml: broadcast.headlineHtml }),
      comment: headerComment(broadcast),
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
