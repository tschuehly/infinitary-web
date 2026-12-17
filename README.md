# infinitary-web

**Unofficial. Not made, supported or endorsed by Infinitary Labs.**
It lets a browser act on your cards with your full authority; read [Who gets in](#who-gets-in) before you run it.

[Infinitary](https://github.com/infinitary-labs/infinitary-apps) from your phone or another computer, in the look of its iPhone app.
A small server on the Mac runs `infinitary-axi` and serves a page.
Every press and message counts as yours. Infinitary marks them From `infinitary-axi`, except for a [Save secret](#saving-secrets) sent through its local connection.

## What the page does

- Home shows one open card at a time in the Mac's order: oldest first, so a new card goes last and a revised card keeps its place; a card the Mac raises again leads. Pick, press, reply with words, photos or files. On a phone, drag more than 110 px or flick left for the next card and right for the previous one. Swiping only browses; it never presses a choice or puts a card aside. Vertical scrolling, interactive fields and sideways-scrolling tables keep their own gestures.
- Home, the aside list and Conversation wait for the Mac to release a new card. A card you replied to stays available while its author answers. A link to a closed or unreleased card takes you to Home. If a card disappears while you're answering, the page moves on and keeps your picks, words and files in a separate draft above the message box until you discard it or leave the page. A new message never carries a closed card's ID. A reply never follows a reopened card or turns into a separate message.
- On phones, each row of a simple table becomes a card with the column names above its values. Embedded previews use more of the screen and scroll sideways if they still cannot fit.
- A wide drawing shrinks to the screen's width, so all of it shows at once (on a desktop window it is rarely smaller than 95%). Pinch to zoom or turn the phone to read small labels.
- Labels and display numbers a drawing places past its own edges still show: each drawing keeps a little room above and to its right for them.
- On Home, the arrows and the count (`1/5`) sit left of the tabs. The aside count (`2 aside`) sits to the right. Below 720 px that row is one fixed 44 px bar instead; see the next item.
- A card shows the model its author used, including on first mate cards. The card keeps that name if the task later switches models. Older cards without a recorded model show no name.
- Tap the count to see every card as a list, as on the Mac: kind, task key, time, title and model. An orange dot means the author is working; it takes precedence over blue for unread updates, including on cards put aside. The minus puts a card aside and a note's check presses Got it. A row opens its card, and the count then reads Back to list. The page remembers the list or single-card choice on that device.
- `2 aside` opens the list with the put-aside cards unfolded at its foot; tapping one brings it back and opens it.
- With one open card and nothing aside, the card shows alone and the count is hidden.
- A card that arrives waits last, unread, behind a dot on the arrow that leads to it; the shown card stays, as on the Mac. A card its author marks as holding its place comes up at once, unless you are answering the shown one.
- When the shown card leaves, the first unread card comes up, else the next one, else the previous one.
- A card's thread, the messages between you and the card's author, sits beside the card in the same frame on a window 720 px or wider, as on the Mac: one hairline between them, a column 40% of the room held between 288 and 360 px, its messages with who wrote each and when, and the reply field and the card's buttons at its foot. Collapse thread (Command or Control with backslash) folds it into its latest line at the card's foot, which opens it again; any new line opens it too.
- Below 720 px, tap the speech bubble at the top or the latest line to turn the card over. The reply field follows the messages, then the choices, all scrolling together. Card or Escape returns to your place on the front. A dot on the bubble marks new author messages without turning the card over.
- When your reply is waiting, the thread says Saved, then Waking up as the crewmate starts. While it works, you can see its current step and the words it writes, refreshed at most once a second for the visible card. The working text clears between steps. The answer arrives as one message. If you are elsewhere, tap the five-second Reply notice to open its thread. An ended card shows the reason and Close.
- Read marks are shared with the Mac. Even a quick look at a card in a visible tab marks that update seen. Listing or loading the next card in advance does not.
- The page asks for confirmation before a choice that declines the card, such as Abandon. Cancel keeps the card open.
- Below 720 px the page above the card is one fixed 44 px bar (48 px with its top gap, where it was 170 px), so the card gets the room. Left: previous and next arrows around the count (`1/5`, with `2 aside` under it when cards are put aside); a tap on the count opens the card list with the put-aside cards unfolded, and a tap on one restores it. Middle: the card's task key and kind. Right: the thread with its message count (an accent dot marks unread, the working colour marks a running crewmate), put aside, and **More**. A 2 px segment per card along the bar's lower edge shows where you are. Every target is at least 44 px and none overlap. On Tasks, Activity, Usage and Admin the bar shows a Home button instead of the arrows.
- **More** opens a panel under the bar with the first mate's latest line and Talk (tap it to open the conversation and write after its last line; a saved draft shows there), Home, Tasks, Activity, Usage and Admin (a dot on More shows waiting admin requests), the theme button, fullscreen where supported, and the card's full model and task. Back, Escape or a tap outside closes it and returns focus to More. A card behind it is not marked seen. The first mate's character still reacts to work, replies and merges while Talk is showing. No input stays pinned below the deck.
- On a phone the model and task sit in one 22 px line above the card's title. It scrolls away with the card; the bar does not. Footer choices are drawn 34 px high with 8 px of side padding, are touched across 44 px and wrap a long label.
- A window 1,024 px or wider shows each card at the width the Mac gives it: 560 px for a regular card, 800 px for a wide one (also when the Mac sends no width), 1,040 px for a full one, never wider than the window less 32 px. With a thread beside it, the card gives the thread its column as the Mac does, and keeps at least 400 px. A mouse desktop reads card text at the Mac's 14 px; a touch tablet keeps 16 px.
- From 1,280 px the page takes the Mac window's frame: one 52 px top bar, a left rail a fifth of the window wide (at least 300 px) with the card list over Activity, and the card filling the room up to 1,040 px whatever width the Mac gives it, with its thread's column beside that. The card's body scrolls inside it, so its buttons stay in view, and the message box sits under it. From 1,600 px the Conversation opens by itself as a right rail of the same width; Done closes it. On those windows the message box is four lines tall and grows with the text, and thin handles between the panels (left rail, card list and Activity, message box, Conversation rail) drag to resize them; arrow keys nudge a focused handle and Home resets it. The sizes are kept in the browser across reloads. Phones and narrower windows are unchanged.
- The message box sends words, photos and files to your first mate and shows the message immediately while it is sent. The attach button sits above the send button, and the field grows to 6 lines, then scrolls. The progress log is in the top bar on every tab and shows the latest line (on a phone it sits in **More**). Tap it to read the conversation, newest at the bottom.
- Successful presses and replies show a small confirmation for three seconds. A failed refresh never replaces it. Submission failures stay visible, including in an open phone thread. If the card closed before a reply went through, its draft says so. If the connection drops before confirmation, check the Mac before sending again. The page never retries an uncertain submission.
- Nothing needs a reload. A revised card redraws in place: its title, head, body and buttons change while your picks (by question name, with Something else words), the reply box's words, attachments and caret, and the scroll stay; a question that is gone or has no such choice any more starts at the new proposal, and a new opening of the card starts with no picks. A body field with the cursor in it redraws once the cursor leaves. A refused press asks you to press again only when the page shows a new version of that same card with the same button. Otherwise the page gives the reason, such as a choice not being ready or a sign-in being required. Thread lines, task keys in card heads, Tasks, an open task record, cards and Activity follow the Mac as they change, including a change that reaches only the task board.
- After the server restarts (as when a change merges), a reply or a press goes through once: the event stream's first message brings the page the new key, and a refusal for the old key fetches it and sends once more. New page code makes the page reload itself, back on the same tab, card, list mode and scroll, once it is idle; it waits while the page holds unsent words, picks, attachments or an open sheet.
- A card that runs its own code (a script, a canvas or a style sheet of its own, such as a video review with a player, guides and timed notes) runs on the phone in a sealed frame: an opaque origin with its own content policy, no network, no access to the page, and no way to press a choice. Its pictures and typefaces come inlined, and it talks to the page only by messages. Its fields and the settings its script stages (`inf.stage`) go with the footer button you tap, read afresh at the tap, and keep across a revision of the card as picks do. `inf.action` from the card's script only outlines a plain choice; one that opens something in Infinitary is not even outlined. A document that is not the card's own, should the card send its frame elsewhere, is replaced by the card again.
- Demo recordings and sounds a card names play in a native player, from the Mac a piece of at most 1 MiB at a time, never kept on this computer. A recording a framed card names but keeps hidden, as when its script cannot start, plays on the page below the card.
- Cards and the progress log catch up automatically when the connection returns or the page comes back into view. HTTPS links in card bodies open separately in your browser or the associated app.
- Admin lists the programs the Mac's admin approval service holds for approval (command, folder, reason, task, age), with a count on its tab that refreshes every 10 seconds. Where a request carries an `approveUrl`, the tab only links to that page and offers no Approve or Refuse. Without one, and only on the Cloudflare address, Approve and Refuse send the page's own Access token and the digest of the command shown to the service, which checks the token itself and refuses one older than 2 minutes; the tab disables them after 90 seconds and offers a fresh sign-in. The token is passed on once, never kept or logged. Over the tailnet or the local network the tab is read-only.
- Usage lists each account the Mac reports (Claude, Codex, Grok and others) with the share of each allowance window left and when it resets, plus Codex credits left and Claude's monthly spend-limit share where the Mac reads them. Accounts are named "Account 1" or the name you gave them, never a sign-in email. Read-only.
- Tasks and Activity are read-only. Tasks shows the assigned model beside the project when the Mac’s catalog names it. Open a task to see the model the Mac reports under **Model**, below **Status**. Unassigned tasks have no model line. Activity lists the newest line at the bottom, opens scrolled there and stays there as lines arrive.
- With Infinitary closed or the Mac out of reach, changes are off.
- It follows the device's dark or light setting until you press the half-moon button (in **More** on a phone); that choice is kept in the browser on that device.

Browser handoffs and a merge's checks show only in Infinitary. Ordinary presses on cards that run their own code use `infinitary-axi api inf:cards:act`; other ordinary presses use `infinitary-axi card act`.
Starting or steering tasks, the Mac's Settings and Panels are not here.

On Android and desktop browsers that support the Fullscreen API, tap the fullscreen button (in **More** on a phone); tap it again to exit. Fullscreen ends when the page reloads. No tailnet or certificate change is required for that button. iPhone Safari does not provide page fullscreen through this button.

### Phone notifications

On a phone, open **More → Talk → Alerts**. On desktop, open the conversation from the progress line, then **Alerts**. Turn on **Buzz this phone** and allow notifications. This is the only time the page asks for permission. If blocked, allow this site under Chrome's **Site settings → Notifications**. Use **Send a test** to check delivery, even with the page visible. Turn the same switch off to remove this browser's subscription from the Mac.

The three switches control new cards (including decisions, merges and notes), answers under cards and first mate answers to messages sent from this web app. Each starts on. New alerts go out immediately, without a one-minute wait. They show the project, work and first line or reply **on the lock screen** unless the phone hides previews. A visible app page suppresses ordinary alerts in that browser. Reading, ending or closing a card withdraws its alert in a ten-second batch. The page also clears stale alerts when it opens. A tap opens the card, its back for a reply, or Talk for a first mate answer. It never presses a choice.

- Use Chrome on Android, in a tab or installed, over trusted HTTPS. Each browser and address (tailnet, LAN or Cloudflare) is separate. Enable just one to avoid duplicates, including with native alerts. The LAN certificate must be trusted. Brave on Android can miss pushes. iPhone Home Screen push is not supported here.
- The Mac must be awake with Infinitary and this server running. The browser's push service can deliver away from the LAN; opening the card still requires access to the site. Delivery can be delayed or dropped. Chrome may show a generic background-update notification when a push shows nothing, including withdrawals.
- The server sends encrypted Web Push (RFC 8291) through the browser's service (Google for Chrome, Mozilla for Firefox). The service sees delivery metadata, including timing, size and replacement topic, not the card words. The root service worker caches nothing and never queues a card action.
- First use creates `vapid.pem` beside the config. `push.json` holds subscriptions, preferences, outstanding card tags and pending conversation round IDs. Both files are owner-only. Keep them private. A 404 or 410 from the push service removes the expired subscription. Changing the configured sign-in invalidates subscriptions for that route; rotating `lan-key` invalidates all of them. A closed browser can still receive alerts after a sign-in expires. Before giving up a device, turn its alerts off. To revoke all subscriptions, stop the server, move `push.json` to the Trash and restart it.

### Approving a Secrets use

Open the card in Infinitary on your Mac and confirm with Touch ID or your Mac login password. The web app leaves the request open and shows this instruction instead of approval buttons. **Not now** still refuses the request.

### Saving secrets

On Infinitary’s own request to add or replace secrets, enter each value in the masked field below the reason. Check the name, place and any version being replaced. Enter moves to the next field; Enter in the last field presses **Save secret**. Never put a value in a reply. **Don’t save** sends only an ordinary choice, not the masked fields. Unlocking Secrets still happens on the Mac.

Saving works on all three signed-in routes: Tailscale, home Wi-Fi and Cloudflare Access. **Cloudflare terminates HTTPS and can read the value in transit on that route.** Use a trusted direct HTTPS address instead if you want to avoid that. The same access, origin and page checks apply to every save.

The page keeps these fields outside the card body and its frame. The server checks the current host offer, version, one-time pass and field IDs before sending the values only to `inf:secrets:keep` over Infinitary’s pinned TLS 1.3 loopback WebSocket. The service must run as the same Mac user as Infinitary. This uses the internal protocol-16 local door, not `infinitary-axi`. The app never writes the values to a file, log, card answer or draft. The whole save request must fit in 64 KiB.

Success clears the fields. If the Mac refuses a save, check the message beside the buttons and the latest request before trying again. A new offer starts with empty fields. If confirmation is lost, check Secrets on the Mac first; the page never retries a save automatically.

### Install on Android over home Wi-Fi

Use the stable LAN address configured for the certificate, for example `https://192.168.1.20:8443/`. This route needs `"lan": true` in the [config](#config). In Chrome, open the menu → **Add to Home screen** → **Install app**, then launch the icon. The installed page needs the Mac and home network to be reachable; it does not cache cards or queue changes offline. The browser hides its address bar in the installed app, though Android system bars depend on the browser. The fullscreen button remains available in ordinary tabs. Do not proceed past a certificate warning.

The home network needs a stable address, such as a DHCP reservation, before relying on this URL. A changed address needs a replacement server certificate with that address in its subject alternative names, and a newly installed app may have a different identity. The phone must trust the dedicated LAN CA. Install only the public CA certificate after verifying its fingerprint through a trusted channel. On Android, search Settings for **CA certificate** and install it from device storage; menu names vary by phone. To remove its trust, search Settings for **user credentials** or **trusted credentials**, select the CA under **User** and remove it. Trusting a CA permits it to issue other certificates the phone may trust; keep its private key protected on the Mac.

Set both `lanCertificate` and `lanCertificateKey` to the server certificate and its private key, then restart the service. They must be PEM files. Keep the CA key separate and owner-only; never copy it to the phone. Before the server certificate expires, issue a replacement with the same CA, the stable address in its IP subject alternative name, and server authentication usage. Update the configured files and restart the service. Renew or replace the CA before its own expiry and install the new public CA on the phone through a trusted channel. Omitting both configuration fields keeps the original self-signed LAN fallback; configuring only one fails startup rather than silently changing the certificate.

### Downloads

On a phone, long-press a picture on a card to save it. For other files, tap **Download** beside the filename. The browser may offer to open the file. This does not press a card choice or save anything on the Mac. Open a task under **Tasks** for its current and past card files, and for evidence and files its reports name.

Downloads require the same sign-in as the page. Each tap rechecks the card or task. The web address identifies the item, never a disk path. Infinitary supplies card attachments in pieces. For local reports the Mac service uses only the task's named `evidence/<filename>` files (also plain filenames in an `Evidence:` list), verified report handoffs and recorded validation evidence. It does not browse folders or follow links. Once the app removes a copy, it is no longer available.

### Attachments

One attach button takes photos and any other file. Each is sorted by its bytes, not its name, as Infinitary on the Mac does:

| What it is | One message takes |
| --- | --- |
| Photo (PNG, JPEG, GIF or WebP) | 4, each up to about 5.6 MB |
| Text (UTF-8, up to 5 MB) | 4 |
| Any other file, such as a PDF, a zip or a HEIC photo | 25 MB together |

A card's buttons carry words only, so send attachments as a reply first.

## Run it

Needs Node 26, pnpm, Infinitary open on the Mac, and Tailscale for the tailnet route.
It is written for Infinitary protocol 16 (checked with 0.8.15); with another major it says so and sends nothing.

```sh
pnpm install
pnpm start
```

Nobody gets in until the [config](#config) has a `login` (Tailscale), `"lan": true` (local network) or a `cloudflare` block (Cloudflare tunnel).

Start it from your own shell or a login service. `infinitary-axi` refuses to run for programs Infinitary started.

Run from a git checkout as a login service (its output going to a log, not a terminal), the server restarts itself when the checkout moves to another commit, as when a change merges there: it logs `checkout moved from <old> to <new>` and exits, and the service must start it again on any exit (launchd `KeepAlive`, systemd `Restart=always`). Install dependencies in the service's start command, so a merged dependency change needs no hand step. Started from a terminal, it keeps running.

## Development preview (loopback only)

For an isolated, read-only preview using the test stand-in, choose a disposable
state file and run:

```sh
PREVIEW_STATE=/tmp/infinitary-web-preview.json pnpm preview:loopback
```

Open `http://127.0.0.1:18764/` on the same computer. CSS and JavaScript saves
reload the page; TypeScript and HTML saves restart the preview process and then
reload it. Preview requests cannot change cards, and the server never runs the
real Infinitary command. It overwrites the specified state file and may write
stand-in logs beside it; use only a disposable location. Stop it with Ctrl-C.
The default HTTP preview is not reachable from a phone. For HTTPS on the same
computer, supply `PREVIEW_CERT` and `PREVIEW_CERT_KEY` as paths to a separate
PEM certificate and key. For a private phone preview, also set
`PREVIEW_LAN_ADDRESS` to this computer's wired or Wi-Fi IPv4 address and
`PREVIEW_LAN_KEY_FILE` to a separate disposable key file. The server creates a
random key in that file if it does not exist. The phone must trust the preview
certificate without bypassing browser warnings, and enter the preview key. The
LAN uses the existing local-network access rules; card actions remain disabled.
To generate a separate, one-day CA and server certificate for the phone preview:

```sh
PREVIEW_LAN_ADDRESS=<private-ipv4-address> pnpm preview:certificate
```

The command prints the disposable directory, public CA path, server certificate
and key paths, and the CA's SHA-256 fingerprint. Set `PREVIEW_CERT` and
`PREVIEW_CERT_KEY` to the generated server files. Transfer only the public CA
to the phone, verify its fingerprint over a trusted channel, and install it as
a user CA before opening the HTTPS preview. Do not bypass certificate warnings.
Trusting a CA permits it to issue other certificates, so keep the disposable CA
key private, use it only for this preview, and remove its trust from the phone
afterward. Move the generated directory to the Trash when the preview ends.
Never use production keys. The preview does not change the installed service
or its certificates.

## Config

`~/.config/infinitary-web/config.json` (`INFINITARY_WEB_CONFIG` names another folder):

| Field | Default | Meaning |
| --- | --- | --- |
| `login` | none | The one Tailscale login accepted, such as `you@github`. Without it the tailnet is refused. |
| `port` | `8443` | HTTPS port. |
| `lan` | `false` | Also serve the local network. |
| `lanCertificate` | unset | Absolute path to a PEM server certificate for the stable LAN address. |
| `lanCertificateKey` | unset | Absolute path to the matching PEM private key; configure with `lanCertificate`. |
| `command` | the one inside `/Applications/Infinitary.app` | Path of `infinitary-axi`. |
| `tailscale` | `/usr/local/bin/tailscale` | Path of the Tailscale command. |
| `adminApproval` | `http://127.0.0.1:8481` | Where the Mac's admin approval service listens. |
| `cloudflare` | unset | Also serve a Cloudflare tunnel; an object with the fields below. A missing field fails startup. |
| `cloudflare.hostname` | required | The public host name, such as `cards.example.com`. |
| `cloudflare.team` | required | The Zero Trust team name: `example` for `example.cloudflareaccess.com`. |
| `cloudflare.aud` | required | The Access application's audience (AUD) tag. |
| `cloudflare.email` | required | The one email accepted. |
| `cloudflare.port` | `8480` | Plain HTTP port on `127.0.0.1` that the tunnel points at. |

## Who gets in

- A program on the Mac never does just by being on the Mac.
- Over Tailscale: a device signed in with `login`, not tagged. Open `https://<the Mac's tailnet name>:8443`.
  The server fetches the certificate with `tailscale cert` (HTTPS Certificates must be on in the Tailscale admin console) and renews it daily. Until Tailscale has one, as just after the Mac starts, it asks again every 30 seconds.
- On the local network, only with `"lan": true`: a device in the same IPv4 subnet that has typed the key once. Open `https://<the Mac's LAN address>:8443`.
  The server writes the key to `lan-key` in the config folder on first start.
  By default the certificate is self-signed and the browser warns. For a trusted installed app, configure a CA-signed certificate as described above; do not bypass certificate warnings.
  To sign every device out, delete `lan-key` and restart.
- Through Cloudflare, only with a `cloudflare` block: a browser signed in to your Access application as `email`. Open `https://<hostname>`.
  The server listens on `127.0.0.1` only and checks the token Access adds to every request: signature, team, application, expiry, email and host name.
  You set up the tunnel and the Access application yourself. Any browser that passes that sign-in counts as you, one on the Mac included.

Every device signed in with your Tailscale login counts as you, including a server you can reach from the Mac over SSH.

For each failed request, the server logs fixed action and reason categories, for example `failed action=press reason=changed`. A missing thread after a successful reply logs `failed action=thread-read reason=unavailable`, not a failed reply. These lines count requests, not people or taps: a rejected old page key counts even if the refreshed page succeeds. They contain no words, card contents, identifiers, sign-in details or raw errors.

## Check

```sh
pnpm check
```

Tests run against `test/standin/infinitary-axi.mjs`, since the real command refuses automated agents. The Secrets tests use OpenSSL and a disposable loopback WebSocket server, never the installed local door.

### Phone latency lab (development only)

```sh
pnpm exec playwright install chromium
lab/run.sh
```

Taps a card button in a phone-sized headless Chromium against this server and the stand-in, and fails unless the next card is painted within 200 ms of the tap (median of 12). Each `infinitary-axi` call first pays a scratch copy of the launcher's shell, curl TLS and caller check (`lsof`, `ps`), as the installed app does. It never touches the installed app or real cards. `TRIALS`, `CPU` (throttle factor) and `RTT` (ms) tune it.

The card list and task board are served from memory while a page listens or a browser is subscribed to notifications, and refreshed when the watch loop reports a change or a press changes them. With neither, every read goes to `infinitary-axi`. The first notification snapshot seeds the watch without announcing existing cards. The page reads the card a press would bring up ahead of time and shows it as soon as the app confirms the press.

### Trusted HTTPS browser checks (development only)

Use the standalone Firefox test runner for local preview checks, not the installed server or a signed-in browser. It needs OpenSSL 3 or newer and NSS `certutil` on `PATH` (Homebrew packages `openssl` and `nss` on macOS).

```sh
pnpm exec playwright install firefox chromium webkit
pnpm check:preview-browser
```

The push journey uses full Chromium in a disposable profile. It substitutes enrollment and transport with the RFC example recipient, uses DevTools to deliver pushes to the real worker and dispatches a click on a browser notification. This does not test a public push service, OS-level taps or a physical phone.

The browser journeys, which include the message box's phone layout in Chromium and a card that runs its own code in Chromium and WebKit, are separate from `pnpm check` because they require the downloaded browsers. Set `PLAYWRIGHT_BROWSERS_PATH` to an absolute scratch directory for both commands if the browser download itself should be disposable.

The WebKit journeys use the keyboard inside a card's frame: Playwright's WebKit delivers no taps or clicks into any frame on macOS, while keys reach it as a person's own.

One journey stands a stand-in for Cloudflare Access, which redirects any request without its cookie, in front of the app and checks that Chromium fetches the manifest with that cookie and finds the page installable. Set `CHROMIUM_EXECUTABLE` to run it in another Chromium browser, such as Brave.

`test/support/preview-browser.ts` exports `withTrustedPreview(async ({ certFile, keyFile, browser }) => { ... })`. Inside that callback, serve the **stand-in** app on `127.0.0.1` using the supplied PEM files, navigate a page from `browser` to its HTTPS URL, and stop the server before returning. Keep the callback and port alive across preview reloads or server restarts. Do not use this helper with the production service, real card data, other hosts or a user's browser profile.

Each run issues a one-day certificate valid only for `127.0.0.1` and imports its CA only into a new Firefox NSS profile. It discards the CA signing key after issuance, verifies certificates normally, and closes the browser and removes the scratch directory when the callback ends, including on errors. `pnpm check:preview-browser` also checks over plain loopback HTTP that a card's drawing shows its colors and fits a phone's width, and that text it places past its edges shows clear of the paragraph above. The HTTPS check loads the web page fixture over HTTPS and verifies that a fresh profile refuses the same certificate and that a wrong hostname remains refused. Nothing needs to be installed into the macOS Keychain, the system trust store or a phone.

## Copied from Infinitary

`public/vendor/` holds Infinitary's design tokens and card body styles, and `public/fonts/` its two faces.
Their licenses are in `public/vendor/NOTICE.md`. The app icons are resized from Infinitary's iPhone icon under the same MIT notice. The locally served htmx 4 library uses the 0BSD license; the package includes its license.

## License

MIT, see [LICENSE](LICENSE). The copied files keep their own licenses.
