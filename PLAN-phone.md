# Phone companion app (Android)

A small Android utility where the work job-finder needs from you is done **in the notification**:
- Answer a question from the notification shade.
- Say whether an unconfirmed submit went through with one tap.
- Open a floating bubble over whatever you're doing, showing HTML from the server: a form, or later a live view of the
  worker's browser to solve a captcha.

When the thing is done, from the phone or anywhere else, the notification disappears by itself.

Two ideas shape it:

1. **One WebSocket, both directions.** The app keeps a single WebSocket open to the worker over Tailscale. The server
   sends what to show down it, and the phone sends your answers back up it. No Google, no ntfy, no third party, no polling.
2. **Hypermedia: the server sends ready-to-act messages and the app is a generic renderer.** Every message describes a
   complete notification: its text, and what each button or reply box sends back. The server answers each action with the
   next state, like an htmx swap: replace the notification, remove it, or show another. Anything richer than Android's
   fixed notification layout opens as a bubble, which renders HTML driven by htmx over a WebSocket. The app contains no
   job-finder logic, so new kinds of tasks, wording or buttons never need a new APK.

## Why a background service

Phones can't be reached from outside, and Android freezes and kills apps that aren't on screen. Something on the phone
must keep running to hold the socket. The app runs one foreground service:
- Its type is `specialUse`, which has no Android 15 6-hour limit (that applies to `dataSync` / `mediaProcessing` only).
- Its "Connected" notification sits in its own channel, which you turn off once. The service keeps running.
- It has no battery restrictions, which you allow once during pairing.
- Tailscale is set as Android's always-on VPN.

## The protocol

JSON text frames over `wss://<server>/phone/ws`, with `Authorization: Bearer <device token>`. Every frame has `t` (its
type). The protocol is versioned by `v` in `hello`.

**Server → phone**

| `t` | Fields | The app does |
|---|---|---|
| `hello` | `v`, `server` (name) | Nothing; it shows "connected" in its status screen |
| `sync` | `notes: Note[]` | The full set of what should be on the phone now. It shows the ones it doesn't have and removes the ones missing from the list. Notes it already showed are updated silently (`setOnlyAlertOnce`), so a reconnect never re-buzzes |
| `show` | `note: Note` | Shows it, or replaces the note with the same `id` |
| `remove` | `id` | Cancels that notification (and closes its bubble if one is open) |
| `result` | `ref`, `ok`, `error?` | Settles a pending action. On error, the note shows the error and keeps its controls |
| `ping` | | Answers `pong` |

**Phone → server**

| `t` | Fields | Meaning |
|---|---|---|
| `hello` | `v`, `device` (model), `app` (version) | First frame after connecting; the server replies `hello` + `sync` |
| `act` | `ref` (random), `send` (the action's opaque payload), `value?` (typed text) | You pressed a button or sent a reply |
| `pong` | | |

**`Note`**: everything Android needs. The app never interprets `send`.

```ts
interface Note {
  id: string;                    // stable: "question:7f3a", "confirm:<application id>", "news:<uuid>"
  channel: "needs-you" | "news"; // high vs default importance
  title: string;
  body: string;
  /** Up to 3 (Android's limit), in order. */
  actions: Array<{
    label: string;
    /** Opaque to the app: sent back verbatim in `act.send`. */
    send?: Record<string, unknown>;
    /** A reply box (RemoteInput) instead of a plain button; what you type goes in `act.value`. */
    input?: { placeholder: string; choices?: string[] };
    /** Instead of sending: open this note's bubble, or a URL in the phone's browser. */
    open?: "bubble" | { url: string };
  }>;
  /** The note's bubble: a page on the server, fetched fresh when opened. */
  bubble?: { href: string };     // "/phone/bubble/question:7f3a"
  /** Tapping the notification body: "bubble" (default when there is one) or a URL. */
  tap?: "bubble" | { url: string };
  /** Shown under the body: "Sending…", "✅ Saved: Yes", an error. */
  status?: string;
}
```

Example: a question.

```json
{ "t": "show", "note": {
  "id": "question:7f3a", "channel": "needs-you",
  "title": "Acme: are you willing to relocate?", "body": "Senior Backend Engineer · asked by 3 applications",
  "actions": [
    { "label": "Yes", "send": { "do": "answer", "question": "7f3a", "value": "Yes" } },
    { "label": "No",  "send": { "do": "answer", "question": "7f3a", "value": "No" } },
    { "label": "Other…", "input": { "placeholder": "Your answer" }, "send": { "do": "answer", "question": "7f3a" } }
  ],
  "bubble": { "href": "/phone/bubble/question:7f3a" } } }
```

You press "Yes". The phone sends `{ "t": "act", "ref": "r81", "send": { "do": "answer", "question": "7f3a", "value": "Yes" } }`
and immediately updates the note to `status: "Sending…"` with no actions. The server saves the answer and replies `result`
(ok) + `show` (the note with `status: "✅ Saved: Yes"`, no actions). After a moment it sends `remove`. If the socket is
down, the action is queued in the app and sent on reconnect, and the note shows "Waiting for connection…".

## What the server sends (tasks → notes)

Notes are derived from existing data on every check; there's no new source of truth for tasks.

| Note | From | Actions | Bubble |
|---|---|---|---|
| `question:<id>` | `pending_question` | Choice with ≤2 options → one button each + "Other…" (reply box). Otherwise a reply box (choices offered as smart replies when there are any) | Form with the full question, the job(s) asking it, a dropdown or textarea |
| `confirm:<application id>` | handoff kind `confirm` | "It went through" (`confirmSubmitted(db, id, "you")`) · "It didn't" (the same path as the web app's retry) | The application: what was sent, the screenshot |
| `captcha:` / `finish:` / `account:<application id>` | those handoff kinds | "Solve now" → `open: "bubble"` · "Later" | Phase 4: the live browser view. Until then, the context + "Open on the computer" (sets handoff `requested`) |
| `manual:<application id>` | handoff kind `manual` | "Open" → `open: { url }` · "Done" (marks it submitted) | none |
| `news:<uuid>` | replies, the daily summary, problems (whatever the worker's notifier sends today) | "Open" → the application in the web app, "Dismiss" | none |
| `test:<n>` | "Send test" in Settings | "Got it" (removes it) · "Reply…" (reply box, echoed back in `status`) | A page with a form, to try bubbles + htmx |

A note is **removed** when its source resolves, wherever that happens: answered in the phone, the web app or by
editing the profile; an email settled a confirm; a handoff done; an application cancelled.

## Server side (TypeScript, this repo)

### `packages/phone` (new)

- `protocol.ts`: the frame and `Note` types above + zod schemas for phone → server frames.
- `notes.ts`: `openNotes(db): Note[]`, the derivation in the table above. Pure rendering from rows, kept separate from the
  queries so it can be tested without a db.
- `diff.ts`: `diffNotes(before, after): { show: Note[]; remove: string[] }` compares by id + content.
- `actions.ts`: handlers keyed by `send.do` (`answer`, `confirm`, `retry`, `handoff`, `submitted`, `dismiss`, `test`).
  Each returns the frames to send back. They reuse what the web app calls: `answerPendingQuestion`, `confirmSubmitted`,
  the retry path, setting handoff `requested`.
- `bubble.ts`: bubble pages and their fragments as server-rendered HTML strings, using a small `html` tagged template that
  escapes by default. No React here. Pages load vendored `htmx.org` + `htmx-ext-ws` from `/phone/static/` (no CDN, works
  offline on the tailnet). Light/dark via `prefers-color-scheme`.
- `server.ts`: `startPhoneServer({ db, port, log })` uses `ws` + `node:http`:
  - `GET /phone/ws`: the phone's socket. Bearer check against `phone_device.tokenHash`; updates `lastSeenAt`.
  - `GET /phone/bubble/:noteId`: a bubble page (token as a cookie set by the app's WebView, or the bearer header).
  - `GET /phone/bubble/:noteId/ws`: the bubble's own htmx socket while it's open. Form submits arrive as htmx's
    JSON (`ws-send`); replies are HTML fragments swapped by id (`hx-swap-oob`). A finished form returns a fragment
    carrying `data-done`, which the page's small script turns into `JobFinder.done()`; the app then closes the bubble.
  - `GET /phone/static/*`: htmx and the CSS.
  - `GET /phone/app.apk`: the latest built APK, if present, for installing from the phone.
  - One loop, every 3 s: `openNotes` → `diffNotes` against the last result → `show` / `remove` broadcast to every connected
    phone. New connections get `hello` + `sync`. `ping` every 60 s.
  - Changes come from the worker, the web app and the mail watcher alike. The loop reads the database, so none of them
    need to know about phones.

### `packages/db`

- `phone_device`: id, name, `tokenHash` (sha256), createdAt, lastSeenAt.
- `phone_news`: id, note (jsonb), createdAt. Kept 7 days or until dismissed. This makes news survive reconnects.
- The pairing code lives in `setting` (`phonePairing: { code, expiresAt }`), one at a time, valid 10 min.
- A migration (the next number after the pending Freelancer migration).

### Worker (`apps/worker`)

- `main.ts` starts `startPhoneServer` on `PHONE_PORT` (default 3100).
- The notifier gets a phone channel: every `Notification` it sends today is also written to `phone_news` as a `news:` note.
  `ntfy://` and the other channels in `NOTIFY` keep working; you can drop ntfy from `NOTIFY` once the app is set up.

### Web app (`apps/web`): Settings → Phone

- "Pair a phone" shows a QR code (`qrcode` package) holding
  `jobfinder://pair?url=<PHONE_URL>&code=<code>`. `PHONE_URL` is the address of `/phone`, defaulting to `APP_URL`.
  The phone's camera app opens our app from it, so there's no in-app scanner.
- `POST /phone/pair` lives in the phone server, not Next.js: code → a new `phone_device` + a token returned once.
- Lists the paired phones (name, last seen, connected now?), with "Send test" and "Remove".
- Shows the APK download link and setup steps: install, scan, allow battery, turn off "Connected", always-on Tailscale.

### Deploy

The home server's nginx proxies `/phone/` to the worker's `PHONE_PORT`, with WebSocket upgrade headers and buffering off.
`.env.example` gains `PHONE_PORT` and `PHONE_URL`.

## Android app (`apps/android`, Kotlin)

The app knows the protocol, not job-finder.
- minSdk 30 (Android 11, needed for bubbles), targetSdk current.
- Plain Views, no Compose: nearly all rich UI is the bubble's WebView.
- Dependencies: androidx core/appcompat, `androidx.webkit`, OkHttp (WebSocket client), `org.json` (built in).
- The token is kept in the app's private SharedPreferences.

| Piece | Does |
|---|---|
| `PairActivity` | Handles `jobfinder://pair`: exchanges the code for a token at `POST <url>/pair`, then walks through the one-time setup: notification permission, "no battery restrictions", allow bubbles, turn off the "Connected" channel. Then it starts the service |
| `ConnectionService` | Foreground service, `specialUse`. One OkHttp WebSocket. Reconnects with backoff (1 s → 60 s), immediately on network change (`ConnectivityManager.NetworkCallback`), and reconnects if nothing arrives for 3 min. Started on boot (`BOOT_COMPLETED`) and when the app opens. Holds the queue of actions waiting to be sent |
| `NoteRenderer` | `Note` → `Notification`: channel, title/body/status, up to 3 actions as `PendingIntent`s to `ActionReceiver`, `RemoteInput` for `input` (choices as smart replies), `BubbleMetadata` + a long-lived dynamic shortcut per note when it has a bubble, tap target. The notification id comes from a hash of `note.id`. Remembers which ids it showed (for `sync` and silent updates) |
| `ActionReceiver` | Turns a pressed action into an `act` frame: `send` verbatim + typed `value`. Updates the note to "Sending…" immediately |
| `BubbleActivity` | Resizable, embeddable (so it runs inside a bubble); falls back to a full-screen activity when bubbles are off. A WebView on `<url><bubble.href>` with the token cookie. JS bridge `JobFinder.done()` closes it and `JobFinder.openExternal(url)` opens the browser. Navigation outside the server opens in the browser |
| `MainActivity` | Status: server, connected / last seen, the current notes as a list (tap → bubble), shortcuts to the setup settings, "Unpair" |

Build:
- `devShells.android` in `flake.nix`: `androidenv.composeAndroidPackages` (platform + build-tools), JDK 17, gradle, with
  `allowUnfree` + `android_sdk.accept_license` scoped to that shell. No Gradle wrapper; nix provides gradle.
- NixOS quirk: set `android.aapt2FromMavenOverride` in `gradle.properties` to the SDK's aapt2, or resource linking fails.
- Debug-signed APK: `nix develop .#android -c gradle assembleDebug`. Copied to the storage dir so the worker serves it at
  `/phone/app.apk`. Install by opening that on the phone, or with `adb install`.

## Phase 4: live browser view (captcha, finish, account)

The captcha must be solved in the real session, so the bubble shows the worker's browser live, not a copy of the widget.

- `runHandoff` gets a `screen: "phone"` mode: the same flow (prefill, wait for the site's thank-you, keep sign-ins), started
  by the note's "Solve now".
- It runs headful on the server's virtual screen (Xvfb, already there for `HANDOFF_SCREEN_URL`), because captcha providers
  treat headless Chromium harder. Headless stays as a fallback.
- `/phone/live/:applicationId`: a bubble page with a canvas plus its own socket.
  - `Page.startScreencast` over CDP sends JPEG frames as binary messages.
  - Input from the phone, sent as JSON:
    - tap → `Input.dispatchMouseEvent`
    - drag/scroll → mouse wheel
    - text → `Input.insertText`
    - Enter / Backspace / Tab → `Input.dispatchKeyEvent`
  - Pinch-zoom on the canvas; a keyboard button focuses a hidden input; Back / Reload / "I'm done".
  - This page is plain JS, not htmx (a video-like stream isn't hypermedia).
- When `waitForYou` returns "sent", the note's source resolves, the loop sends `remove`, and the bubble closes itself.

## Order of work

Each step is usable on its own.

1. **Server.**
   - `packages/phone`: protocol, notes, diff, action handlers (unit tests), and the phone server in the worker.
   - Pairing, devices and news in the db, plus Settings → Phone.
   - A dev client, `pnpm phone:client <url> <code>`: pairs, prints frames, sends `act`s from the terminal. It proves the
     whole loop without a phone (a question answered from the terminal disappears; answered in the web app, its `remove`
     arrives).
2. **App v1:** pairing, the service, notes with buttons and reply boxes, actions, `remove` / `sync`. Tested on the phone with
   "Send test" and real questions from a dry run.
3. **Bubbles:** `BubbleActivity`, the htmx bubble pages for questions, confirm and test. **Done**; see
   "Step 3 as built" below.
4. **Live browser view** as above.

### Step 3 as built (differences from the above)

- **Which notes have a bubble:** `question:`, `confirm:` and `test:` (with `tap: "bubble"`; test also
  gets a third action, "Bubble" → `open: "bubble"`). `captcha:` / `account:` / `finish:` keep their
  step-1 actions and web link until phase 4, and `manual:` / `news:` have none, as the table says.
  The page route still serves any open note: a details page with its text, its own buttons and reply
  boxes as forms, and its link.
- **Forms carry the action's `send` verbatim** (a hidden field) plus `value`, exactly like a
  notification button; the server refuses one whose `send.note` isn't the page's note, then runs it
  through `handleAct` in line with the loop's checks, like the phone socket.
- **The server checks at once after a bubble action**, so the page knows whether its note is done:
  the phones get the settled note then its `remove` right away (instead of on the next loop tick),
  and the page gets the `data-done` fragment; a note that stays (a test reply) gets the page again.
  An open page whose note is done elsewhere gets the `data-done` fragment from the loop, which now
  also runs while only bubbles are open.
- **The app keeps a note its bubble closed gone** (`NoteBook.close`) until the server's `remove`
  (or a minute): the settled `show` comes over the other socket and may arrive after the page's
  answer, which would otherwise bring it back with a buzz.
- **Auth:** cookie `jf_phone`, host-only, `Path=<PHONE_URL path>`, HttpOnly, SameSite=Strict
  (Secure on https), set by the app's `CookieManager` and cleared on unpair. The bubble socket also
  refuses an `Origin` that isn't the server's. Pages send a CSP allowing only the server's own
  scripts, styles and socket.
- **An `open: "bubble"` button opens the page full screen**: Android can't expand a bubble from a
  notification action. Tapping a bubbled notification expands its bubble (Android does that).
- **The confirm page has no screenshot** yet (what was sent: the fields and answers, and the site).
- **Setup on Samsung (One UI 7):** "Never sleeping apps" is ✓ whenever battery optimisation is off
  (One UI hides exempt apps from that list) and opens One UI's Battery page; a new "Allow bubbles"
  row (✓ when the app's bubble preference is All) explains Samsung's system-wide floating
  notification style. Strings are resources, in English and Spanish.
- **Edge to edge:** from Android 15 the theme's action bar covered the top of each screen, so the
  app draws its own toolbar and pads for the system bars.

## Testing

- **Server:** vitest for note derivation (each task kind → its note), the diff, each action handler (fake db like existing
  tests), the zod checks on incoming frames, `html` escaping, and token checks.
- **A test for the server loop:** a real `ws` server on a random port plus a fake db, asserting `hello` → `sync` → `show` /
  `remove` as rows change.
- **App:** JVM unit tests for `Note` parsing and the id → notification id mapping. The rest is checked by hand on the phone.
- `pnpm test && pnpm typecheck` stay green. The APK builds in the android shell.

## Assumptions

- The phone runs Android 11+ and has Tailscale. The server is reachable at `PHONE_URL` over the tailnet with HTTPS
  (Tailscale certs or the existing nginx).
- The app lives in this repo as `apps/android` (not part of the pnpm workspace).
- This work starts after the pending Freelancer changes are committed, so migration numbers don't collide.
