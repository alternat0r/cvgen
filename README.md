# CV Gen

A responsive resume and CV builder. Fill in a form, watch a live preview, then download a PDF or share a private link. Resume is the default; switching to CV adds research, teaching, publications, awards and references without losing anything you entered.

## Run it

Requires Node 20 or later.

```sh
npm install
npm start        # http://localhost:3000
npm run dev      # same, restarting on server changes
npm test
```

On Windows you can double-click `start.bat` and `stop.bat` instead. `start.bat` installs dependencies if needed and runs the server in the background, logging to `data\server.log` and `data\server.err.log`. `stop.bat` only stops a server started by `start.bat`. To use another port, run `set PORT=3001` in a terminal and then `start.bat` from that same terminal.

`npm install` also downloads a copy of Chrome, which is used to make PDFs. `puppeteer` is held at v24 and `better-sqlite3` at v12 because their newest major versions require Node 22; both can be upgraded once you move to Node 22.

## Static version (GitHub Pages)

`npm run build:static` writes a copy of the editor that needs no server into `dist/`. It works offline after the first visit and can be installed as an app. Pushing to `main` publishes it through `.github/workflows/pages.yml`; turn that on once under **Settings → Pages → Source → GitHub Actions**. Only the files named in `scripts/build-static.mjs` are published.

GitHub Pages can't run the server, so this version has no share links, sign-in, collaboration, payments or contact form. Every template and up to 20 profiles are available, and PDFs are saved through the browser's print dialog (choose "Save as PDF" and turn off "Headers and footers"). Its About page is `static/about.html`.

To try it locally, serve `dist/` with any static web server, for example `python -m http.server -d dist 8080`.

`start.bat`, `stop.bat`, `deploy.bat` and `deploy/`, mentioned below, are kept out of the repository.

## Logo and favicon

The artwork is `logo.jpg` in the project folder (a wide wordmark with the icon on its left). It is only the source: it is kept out of what `deploy.bat` uploads, and the site uses small files made from it, in `public/brand/` and `public/` (the header logo, the favicons in 16, 32 and 48 px, and the icons for phones). The logo is the link home in the editor and on the About page, and each page declares the icons and a matching browser theme colour (`#0d274c`).

To change the logo, replace `logo.jpg` and run `python scripts/make-branding.py` (it needs Pillow: `pip install pillow`). It trims the artwork's empty margins for the header, finds the icon by itself (the first shape from the left, before the gap that precedes the lettering) and rebuilds every size. If the new artwork keeps the icon on the left, nothing else changes. If the header logo's shape changes, update the `width` and `height` of the logo `<img>` in `public/index.html` and `server/about.html`. A test checks that they match the image.

## Preview and paper size

New documents use A4; US Letter is one click away under Design. The preview shows the document as separate sheets of paper with the same margins as the PDF, and the page counter shows the paper size and page count. Headings, entries and skill groups that don't fit at the bottom of a page move whole to the next one, as they do in the PDF. Very long paragraphs or lists can still split differently from Chrome's PDF, so the count is a close estimate.

## Exporting

**Export** saves the open profile as a file, entirely in the browser (nothing is sent to the server):

| Format | Contents |
| --- | --- |
| Markdown (`.md`) | Headings, bullets and links, for GitHub, Notion or a README. User text is escaped, so it can't turn into formatting. |
| HTML (`.html`) | One self-contained page in the chosen template's design, with no scripts. |
| Plain text (`.txt`) | No formatting, for application forms and email. |

Markdown and plain text also have a **Copy** button. They follow the document type, so a Resume leaves out the CV-only sections. The conversion lives in `shared/export.js`, and the HTML is the same page the public link shows.

## Importing from Markdown

**Import Markdown** (under the editor's intro line) takes a resume or CV written in Markdown and pastes it into the editor. It needs no file upload: the text is typed or pasted into a box and read in the browser (`shared/import.js`), so nothing is sent to the server. A live list shows what was understood before anything changes. The person then chooses to **add it as a new profile** (signed-in accounts, within their plan's limit) or **replace** the open profile. Either way the design (template, colour, paper) and the photo stay.

It reads back exactly what **Export → Markdown** writes, and copes with the usual hand-written styles:

- A `# Name` heading, then a title and contact details on the next lines, separated by `|` or `·` (email, phone, links and a location are told apart; `Email:`-style labels work too).
- `##` headings for sections. Common names are matched: Work Experience, Employment History, About me, Technical Skills, Certificates, Honors & Awards and so on. A heading that isn't a built-in section becomes one of the person's own custom sections (up to 5), and the order written is the order kept.
- Entries as `###` sub-headings, as bold lines, or as bullets. Headings like `Role — Company (Jan 2020 – Present)`, `Role | Company | 2016-2019` and `Role, Company` are split into their parts, and `*Company · City* · 2020 – 2022` is read as the line under a heading.
- Skills as `- **Group:** a, b, c` and languages as `- English (Native)`.
- A CV-only section such as Publications opens the profile as a CV.

Images, tables and code blocks aren't imported (and the dialog says so), and very long text is cut at 200,000 characters. Only `http(s)` links are kept. Anything the parser can't place is reported instead of dropped silently. The parser never throws, whatever is pasted: a test feeds it hundreds of random documents.

## Themes and templates

The editor has a light and a dark theme. Light is the default, whatever the device prefers, and the choice is remembered per browser. The theme only affects the app's interface: the document preview, PDFs and public pages always look like white paper.

There are 18 document templates:

| Group | Templates |
| --- | --- |
| Professional | Classic, Executive, Corporate, Compact, Academic |
| Modern | Modern (2 columns), Sidebar (2 columns), Minimal, Timeline, Technical, Elegant |
| Creative | Bold, Gradient, Duo (2 columns), Studio, Editorial, Ribbon, Atlas (2 columns, colour banner), Halo (2 columns, full-height colour column, ringed photo) |

Most templates print with the usual page margins. **Atlas** and **Halo** are full-bleed (Halo's name sits at the top of the main column and its summary in the side column, set by `header: 'aside'`): it prints with no margin, so its colour band and side column reach the paper's edges, and it keeps 12 mm of padding from the top and bottom of every page (the side column and main column repeat that padding on each page). A template opts in with `bleed: true` in `TEMPLATES`; `pageLayoutOf` in `shared/schema.js` then supplies the print margin and padding to the renderer, the CSS (`--pad-y`) and the preview. On a one-page document the side column runs to the bottom edge. On the last page of a longer one it ends with the content.

**Favorites.** Each template in the picker has a star. Starred templates also appear in a **Favorites** group at the top, in the order they were starred. Favorites belong to the person, not to one profile: they're stored with the profiles (`favoriteTemplates`), so they follow a signed-in account to other devices, and stay in the browser otherwise. A Premium template can be starred on the free plan, but using it still needs Premium.

To add one, add an entry to `TEMPLATES` in `shared/schema.js` and a `.tpl-<id>` block to `shared/resume.css`. The picker's thumbnail is rendered automatically. Restart the server afterwards, because it loads both at startup.

## Google sign-in (optional)

Without this setup the app works fully and the sign-in button stays hidden. With it, people can sign in to save their draft and links to an account and continue on any device.

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and open **Google Auth Platform** (formerly the OAuth consent screen).
2. Fill in the app's branding, and choose **External** as the audience. While the app is in **Testing**, only the test users you add can sign in; publish it when you're ready for everyone.
3. Under **Clients**, create a **Web application** client and add this authorized redirect URI, exactly as written:
   `http://localhost:3000/auth/google/callback`
4. Copy `.env.example` to `.env`, then fill in the client ID and secret.
5. Restart the server. It logs `Google sign-in: on` along with the callback address it's using.

For a deployed site, set `PUBLIC_URL` to the site's address (for example `https://cv.example.com`) and add that address plus `/auth/google/callback` as a redirect URI in the same place.

### Profiles

Someone who applies for different kinds of roles can keep several profiles (up to 20), each with its own details, design and share link. The **Profile** menu above the form switches between them, and **Manage** creates, duplicates, renames and deletes them. Signed-in people get all their profiles saved to the account together; without an account they stay in the browser. A draft saved before profiles existed becomes the first profile.

### How saving works

- Signed-in profiles save to the account about 1.5 seconds after each edit, and also stay in the browser so that a lost connection costs nothing.
- At the first sign-in, the browser's draft and link move into the account.
- If the browser and the account hold different versions that can't be reconciled automatically, the user chooses which to keep. Saves carry a revision number, so one device can't overwrite another's work unseen.
- Signing out removes the draft and link details from that browser. Both come back at the next sign-in.

## Plans (Free and Premium)

The app is prepared for a paid plan, but nothing can be bought yet. What each plan includes is written once, in `shared/plans.js`. Change a number there and the server, the editor's locks and the tests all follow.

| | Free | Premium |
| --- | --- | --- |
| Profiles | 2 | 20 |
| Templates | Professional and Modern | Also the Creative group, including Atlas |
| Link address | Random only | Custom, such as `/r/your-name` |
| "Made with CV Gen" line on PDFs and public pages | Yes | No |

Signing in isn't needed for the free plan, but Premium belongs to an account.

- **Enforced on the server.** PDFs, links, custom addresses and saved profiles are checked where they're saved, so the editor's locks and "Premium" tags are only a convenience. A refused request answers `403` with `code: "premium_required"` (or `"profile_limit"`), and the editor turns it into an upgrade dialog.
- **Nothing is deleted when Premium ends.** Extra profiles stay and can be edited or deleted but not added to. Links keep working, and an address can be changed back to a random one. Changing a link to a Premium template, or downloading a PDF in one, needs Premium again. Public pages and PDFs follow the plan the link's owner has now.
- **Ending a plan.** A premium plan may have an end date. A date that can't be read counts as expired, so a mistake never grants access.
- **Giving Premium by hand** (until payments exist). The person must have signed in once. Run this where the database is:

  ```sh
  npm run plan -- someone@gmail.com premium       # no end date
  npm run plan -- someone@gmail.com premium 30    # 30 days
  npm run plan -- someone@gmail.com free          # back to free
  npm run plan -- someone@gmail.com               # show the current plan
  ```

  On the live server, run it as the `cvgen` user with the live database, for example `sudo -u cvgen DB_PATH=/var/lib/cvgen/resumes.db /opt/cvgen/node/bin/node /opt/cvgen/app/server/plan-cli.js someone@gmail.com premium`. It takes effect straight away and needs no restart.
- **The Upgrade button.** With Stripe set up (see "Payments" below) it starts a US$2 checkout. Otherwise, `UPGRADE_URL` (an `https://` address) can point it somewhere else, and without either the editor says Premium can't be bought yet.
- **Adding a Premium feature.** Add its flag to both plans in `PLANS`, check it with `entitlementsOf(planIdOf(user))` in the route that does the work, and add a lock in the editor.

## How it works

| Path | Purpose |
| --- | --- |
| `shared/schema.js` | The data model. Drives the form, the section lists and server-side input cleaning. |
| `shared/render.js` | Resume to HTML. Runs in the browser and on the server, so preview, public page and PDF match. |
| `shared/resume.css` | Resume styling, including the templates, phone layout and print rules. |
| `public/` | The editor (plain JavaScript, no build step). |
| `server/app.js` | Routes, security headers and rate limits. |
| `server/auth.js` | Google sign-in. |
| `server/store.js` | SQLite storage for links, accounts, sessions and saved drafts. |
| `public/sync.js` | The rules for reconciling a browser's draft with an account's. |
| `server/pdf.js` | PDF generation with headless Chrome. |

Without an account, drafts stay in the browser's local storage, and nothing reaches the server until someone downloads a PDF or creates a link. Signed-in drafts are also stored on the server. PDFs are generated and returned without being stored.

**Reordering sections.** Every section card has a ⋮⋮ handle. Drag it (with a mouse or a finger) to put the section anywhere, including custom sections between built-in ones. While a card is held, all cards fold up to their title bars so every place is within reach, and the editor scrolls near its top and bottom edges. For the keyboard, focus the handle and press the up or down arrow. The Summary always stays first. The order is saved per document type (`sectionOrder` with a list for `resume` and one for `cv`), so a Resume and a CV can differ. A section the person hasn't placed, such as a new one, goes after the placed ones in its standard position, and a document nobody has reordered keeps the standard order. In two-column templates the side column (skills, languages, certifications, awards) and the main column each follow the order. The order applies to the preview, PDFs, links and exports (`effectiveSectionOrder` in `shared/schema.js`).

**Custom sections.** Besides the built-in sections, people can add their own (up to 5), such as Achievements or Volunteering. Each has a name and entries with a heading, subheading, date and details. They're stored with the profile as `customSections`, start after the built-in sections (and can be dragged anywhere) in the main column of every template and for both Resume and CV, and are included in the Markdown and plain-text exports. A section with no entries is left out of the document. The limits and fields are in `shared/schema.js` (`CUSTOM_SECTION`, `MAX_CUSTOM_SECTIONS`).

To add a built-in section, define it in `SECTIONS` and `SECTION_ORDER` in `schema.js` and add a view to `VIEWS` in `render.js`. The form is generated automatically.

## API

| Method and path | Purpose |
| --- | --- |
| `POST /api/pdf` | Resume JSON to PDF |
| `POST /api/resumes?profile=<id>[&slug=<name>]` | Create a link for a profile, at a random address or the custom `slug`; returns `slug`, `editToken` and `protected`. An optional `X-Link-Password` header (the password as base64url of its UTF-8 text) protects it from the start. 409 if the name is taken, 422 if it isn't allowed |
| `GET /api/slug-check?slug=<name>` | Whether a custom address is free: `{ available }`, plus a `problem` if the name isn't allowed. The editor calls it while someone types; the create call still checks again. Limited to 60 a minute per IP address |
| `POST /api/resumes/:slug/address` | Move a link to `{ "slug": "<name>" }`, or to a new random address with `{ "slug": null }` (same access as updating). The old address stops working |
| `PUT /api/resumes/:slug` | Update a link (`Authorization: Bearer <editToken>`, or signed in as its owner) |
| `PUT /api/resumes/:slug/archive-protection` | Turn the "press Open first" step on or off for a link with `{ "enabled": true }` or `{ "enabled": false }` (same access as updating) |
| `PUT /api/resumes/:slug/password` | Set or change a link's password with `{ "password": "..." }` (6–64 characters), or remove it with `{ "password": null }` (same access as updating) |
| `DELETE /api/resumes/:slug` | Delete a link (same access) |
| `GET /auth/google` | Start Google sign-in |
| `POST /api/auth/logout` | Sign out |
| `GET /api/me` | Current user, saved draft and links |
| `PUT /api/me/draft` | Save all profiles (`{ profiles: [{ id, name, resume }] }`); returns 409 if `baseRevision` is out of date |
| `POST /api/me/links/claim` | Move an anonymous link into the account |
| `DELETE /api/me` | Delete the account, its draft and its links |
| `GET /api/version` | The running version |
| `GET /r/:slug` | Public page |
| `GET /r/:slug/pdf` | Public PDF download |

## Configuration

Set these in the environment or in a `.env` file. Values already in the environment take priority.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset | Turn on Google sign-in |
| `PUBLIC_URL` | `http://localhost:<PORT>` | Address people use to open the app. An `https://` address also turns on secure cookies. |
| `PORT` | `3000` | Port to listen on |
| `DB_PATH` | `data/resumes.db` | SQLite file location |
| `HOST` | all interfaces | Address to listen on. Use `127.0.0.1` behind a reverse proxy. |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the app. Set this behind a proxy, or all visitors share one rate limit. |
| `PDF_MAX_CONCURRENT` | `2` | PDFs rendered at once |
| `PDF_IDLE_SECONDS` | `0` (stay open) | Closes Chrome after this long without a PDF request |
| `STATIC_MAX_AGE` | `0` | Seconds that browsers and CDNs may reuse JS and CSS |
| `CONTACT_EMAIL` | unset | Contact address shown on the About page, for privacy questions and requests |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | unset | Turn on the contact form. Messages are delivered to that chat through the bot |
| `STRIPE_SECRET_KEY` | unset | Stripe secret key (`sk_test_…` or `sk_live_…`). Keep secret. Needs `STRIPE_WEBHOOK_SECRET` too |
| `STRIPE_WEBHOOK_SECRET` | unset | Signing secret (`whsec_…`) of the webhook endpoint `/api/stripe/webhook` |
| `UPGRADE_URL` | unset | An `https://` address for the Upgrade button. Without it, the editor says Premium can't be bought yet |
| `CHROME_NO_SANDBOX` | unset | Set to `1` only in containers that can't run Chrome's sandbox |

## Deploying

The app needs a long-running Node host with a persistent disk for SQLite, and enough memory for Chrome. Serverless platforms won't work without changes. Templates use system fonts, so PDFs depend on what's installed on the server.

### cvgen.ly.my

The live site runs on the `ly-server` machine (see your SSH config), behind Cloudflare and Apache, alongside other sites. To publish the current folder, double-click `deploy.bat` (add `--setup` when run from a terminal for first-time setup). It needs Git for Windows and runs the script below through Git Bash, which you can also run yourself:

```sh
bash deploy/deploy.sh
```

Each deploy raises the minor version in `package.json` (0.2.0 becomes 0.3.0), and the app shows it under the form and at `GET /api/version`. If a deploy fails, the number goes back. The script uploads the code (never `.env` or `data/`), installs dependencies, restarts the service and puts the previous version back if the new one doesn't start. `--setup` also prepares the server, and is safe to repeat.

| Item | Location |
| --- | --- |
| App and its own Node | `/opt/cvgen/app`, `/opt/cvgen/node` |
| Database (back this up) | `/var/lib/cvgen/resumes.db` |
| Settings and secrets | `/etc/cvgen/cvgen.env`, then `systemctl restart cvgen` |
| Service and logs | `systemctl status cvgen`, `journalctl -u cvgen` |
| Apache vhost | `/etc/apache2/sites-available/cvgen.ly.my.conf` |

- **Memory:** the service is capped at 700 MB so it can't starve the other sites. It renders one PDF at a time and closes Chrome after 60 idle seconds.
- **After deploying:** Cloudflare's Browser Cache TTL keeps JS and CSS in browsers for hours. Purge the Cloudflare cache if a change has to reach everyone straight away.

## About page and privacy policy

The **About** button in the top bar opens `/about`: a short description of the app and a plain-English privacy policy. `/privacy` redirects to the policy (`/about#privacy`), which is the address to give Google's OAuth consent screen. The text lives in `server/about.html`. It isn't served as a file, because the server fills in the running version and the contact address when it starts.

- **Set `CONTACT_EMAIL`** (in `.env` or `/etc/cvgen/cvgen.env`) so the page shows a contact address for privacy requests. Until it's set the page says contact details haven't been published yet. Anything that doesn't look like an email address is ignored.
- **The policy describes what the app does today, so keep it in step with the code.** Tests guard a few of its claims: the sign-in lifetime, and that the pages load nothing from other companies. When behaviour changes, edit the text and its "Last updated" date. In particular, before taking payments, add what the payment provider receives and keeps.
- **Check the hosting statements** against your real setup: that traffic passes through Cloudflare, that standard access logs may be kept, and how long backups live.
- The policy is plain-language and hasn't been reviewed by a lawyer.

### Collaborating on a profile

An owner can share one profile with up to 5 other people, who edit it together with them.

- **Strictly by invitation.** The owner enters an email address. Only someone signed in with Google whose email address **Google has verified** and is exactly that address (any capitals; no `+tags`, no dots tricks) sees the invitation, and they must accept it. Everything else gets "not found", so nobody can tell whether a profile they can't open exists. Invitations last 30 days and can be withdrawn.
- **Who may do what.** Editors change the profile's content and name. Only the owner invites, removes people, stops sharing, deletes it or creates its share link. An editor can leave. Removing someone or stopping sharing takes effect at once, and their browser drops the profile the next time it checks (every 12 seconds while open).
- **Where it lives.** The content is in the `shared_profiles` table. A person's account draft holds only a pointer (`sharedId`) to it, and the server never stores or trusts content sent through a draft. Members and invitations are in `profile_members` and `profile_invites`.
- **Editing at the same time.** Edits save automatically a moment after typing stops. If two people saved from the same version, the second is refused with the latest copy, and their browser merges the two field by field (`shared/merge.js`): changes to different fields all survive, new entries added by both are both kept, and where both changed the very same thing the person who is saving keeps theirs. Someone else's changes appear after a pause in typing, never in the middle of it.
- **Limits.** Up to 10 shared profiles per owner, 5 people per profile (counting invitations), and profiles other people own don't count against a free account's two profiles. Choosing a template the editor's plan doesn't include is refused, but keeping one the owner chose is fine.
- **Verified email.** Sign-in now records Google's `email_verified` claim. Accounts that signed in before this existed count as unverified, so those people sign in again once before they can accept an invitation.
- **Not included.** There are no email notifications: tell the person to sign in with that Google account and they'll be shown the invitation. There is no live cursor or typing indicator, and no history to roll back to.

### Payments (Stripe)

Premium is **one payment of US$2** (`PREMIUM_PRICE` in `shared/plans.js`) that unlocks everything for the account for good. No subscription. It is bought on Stripe's own Checkout page, so card details never reach this server. Payments are on only when both settings below are present.

Setting up (do this yourself; keep the keys out of chat, git and screenshots):

1. In the Stripe Dashboard, start in **test mode**. Under Developers → API keys, copy the **secret key** (`sk_test_…`).
2. Under Developers → Webhooks, add an endpoint `https://cvgen.ly.my/api/stripe/webhook` listening for `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `charge.refunded`. Copy its **signing secret** (`whsec_…`).
3. Put them in `/etc/cvgen/cvgen.env` as `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, then `sudo systemctl restart cvgen`. The log says `Payments: on (test mode …)`.
4. Try it with Stripe's test card `4242 4242 4242 4242` (any future date, any CVC), signed in. Premium should appear within seconds.
5. When happy, repeat with the **live** key and a live-mode webhook, and restart again. The log then says `LIVE`.

How it works and what to know:

- **Premium is granted only by Stripe's signed message** to `/api/stripe/webhook`, never because someone visited the "thank you" address. Messages with a bad signature or older than 5 minutes are refused, and a repeated message does nothing (`payments` table, one row per paid session).
- Only sessions this app created (marked `metadata.app = cvgen`) count, so the same Stripe account can sell other things.
- **A full refund** in Stripe (`charge.refunded`) takes Premium back automatically. A partial refund doesn't.
- Premium belongs to an account, so buyers must sign in first. Someone who already has Premium for good is told so instead of being charged again.
- Deleting an account deletes its data, but the payment record stays for your accounts.
- Taxes (VAT/GST), receipts and payouts are set up in your Stripe account, not here. Check what applies to you.
- Tested here only against a fake Stripe, not the real one. Do a test-mode purchase before going live.

### Contact form (Telegram)

The Contact section of the About page can offer a form whose messages are delivered to you on Telegram. It is one-way: you receive the message, and the sender gets no reply through the site (they can leave an email address if they want one). The form appears only when both settings below are present and valid. Without them there is no form and no `/api/contact` endpoint.

**Set it up**

1. In Telegram, message **@BotFather**, send `/newbot` and follow the steps. It gives you a bot token. Keep it secret: anyone with it can use the bot.
2. Open a chat with your new bot and send it any message (a bot can't write to you first).
3. Find your chat id: open `https://api.telegram.org/bot<TOKEN>/getUpdates` in your browser with your own token in place of `<TOKEN>`, and look for `"chat":{"id":` followed by a number. For a group or channel, add the bot to it and send a message there. The id then starts with `-`.
4. Put both in `.env` (or `/etc/cvgen/cvgen.env` on the server), then restart the app. It logs `Contact form: on`.

```
TELEGRAM_BOT_TOKEN=123456789:AAH...
TELEGRAM_CHAT_ID=123456789
```

**How it behaves**

- The browser only talks to this site. The server passes the message to Telegram, so the token never reaches a visitor, a log or an error message.
- Messages are sent as plain text, so nothing in one can act as formatting or a link trick. Control characters and hidden direction marks are removed, and the text is limited (message 2,000 characters; name 80; email 120).
- Nothing is stored. A message exists in the request, then in Telegram.
- **Abuse protection:** at most 5 messages per 10 minutes per IP address, and at most 40 an hour across everyone, so a flood can't reach your phone. A hidden field that only bots fill in is answered as a success but sent nowhere. Cross-site requests are refused.
- If Telegram refuses or can't be reached, the sender is asked to try later, and the log gets the reason without the token or the message.
- The privacy policy mentions Telegram only while the form is on. Those parts of `server/about.html` sit between `<!--if:contact-->` and `<!--/if:contact-->`.

## Privacy and security model

- **Keeping web archives out.** Web archives save any address they're given, so asking them nicely isn't enough: the Wayback Machine ignores `noarchive`, treats `robots.txt` as a request, and archive.today has no opt-out at all. What works is making sure there is nothing to save. Every link therefore starts with a page holding only an **Open resume** button (no name, no content, no links, no scripts). A person presses it once and a cookie for that link keeps it open for 12 hours; an archive that visits the address just saves the button. The PDF address needs the same step. Around that:
  - Known archiving services and copying tools (`ia_archiver`, `archive.org_bot`, Heritrix, ArchiveBot, Webrecorder, Wget, HTTrack and others) get a `403` on share links.
  - Pages carry `X-Robots-Tag` and a meta tag with `noindex, nofollow, noarchive, nosnippet, noimageindex`, and `/robots.txt` asks the main archivers to stay out of `/r/`.
  - Owners can turn the button off for a link in the share dialog. It is on by default, including for links made before this existed. A password replaces the button, since archives can't get past it either.
  - The cookie is signed with a secret the server makes once and keeps in its database (`settings` table). Clearing that table only makes visitors press the button again.
  - **This is strong, not absolute.** A person who has opened a link can still save what they see, and an archiver that opens the page in a real browser and presses the button would get in. It doesn't help for copies archived before this change. For those, ask the archive for removal (the Internet Archive takes requests by email) and delete the link here. For a firmer block you can also add a Cloudflare rule that refuses known archiver user agents before they reach the server.
- **Link passwords:** an owner can protect a link with a password. It is stored only as a salted `scrypt` hash and is never returned or logged; it travels in a header (never in an address), and the editor can't show it again. Visitors get a prompt page that reveals nothing about the document. After a correct password they receive an `HttpOnly`, `SameSite=Lax` cookie for that one link (path `/r/<slug>`, 12 hours), signed with the stored hash, so changing or removing the password ends every unlock. The PDF needs the same unlock. Wrong guesses are limited to 10 per 10 minutes per IP address, and protected pages are never cached. A signed-in owner isn't asked for their own link's password. The rules are in `shared/linkPassword.js` and the hashing in `server/linkPassword.js`.
- **Links:** anyone with a link can read it (unless it has a password). By default the address is random (80 bits), so it can't be guessed, and pages are marked `noindex`. People can instead choose a custom address such as `/r/ann-lee` (3–30 lowercase letters, numbers and hyphens; first come, first served; a few words such as `admin` are reserved). That's easy to remember but also easy to find by trying names, and the editor says so. Rules live in `shared/slug.js`. Deleting a link frees its address for someone else.
- **Editing links:** without an account, a secret token in the browser controls each link and is stored only as a hash on the server. If browser data is cleared, that link can't be edited or deleted from the app. Links in an account can be managed wherever its owner is signed in.
- **Accounts:** the server stores the Google account ID, email and name, plus the saved draft. Google profile photos and Google passwords are never received or stored. People can delete their account and data from the Account dialog.
- **Sessions:** sign-ins last 30 days, in an `HttpOnly`, `SameSite=Lax` cookie that holds a random token, which is stored only as a hash. Cross-site API requests are refused.
- **Saved drafts aren't encrypted at rest:** protect the `data` folder and its backups, since it holds people's personal details.
- **Untrusted content:** all text is escaped, links are limited to http and https, and public pages run no scripts under their Content Security Policy.
- **PDF rendering:** Chrome runs with JavaScript off and all network requests blocked.
- **Rate limits:** PDFs are limited to 10 a minute and link changes to 30 per 10 minutes, per IP address. Counters are kept in memory, so they reset on restart and aren't shared between instances.
- **Origin and spoofing:** the app trusts `X-Forwarded-For` as many hops deep as `TRUST_PROXY` says. Keep the origin server reachable only through Cloudflare (firewall it to Cloudflare's address ranges), or someone who reaches it directly can fake their address and sidestep every limit.
- **Daily allowances (spam without sign-in):** on top of those, people who aren't signed in may create 5 share links a day and download 60 PDFs an hour; signed-in people get 60 links a day and 300 PDFs an hour, counted per account. These are stored in the database (table `allowance_uses`), so they survive restarts. They're keyed by an HMAC of the IP address with a server secret, never the address, and old rows are deleted after a day. The limits are in `ALLOWANCES` in `server/app.js`. This needs `TRUST_PROXY` set correctly, or every visitor shares one allowance.
