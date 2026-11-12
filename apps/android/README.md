# job-finder phone app (Android)

A small app that keeps one WebSocket to the worker's phone server (`packages/phone`) and shows
what needs you as notifications you act on in place: buttons, reply boxes, and links. It knows
the protocol, not job-finder (see [PLAN-phone.md](../../PLAN-phone.md)). Kotlin, plain Views,
minSdk 30, target/compile SDK 37 (Android 17). Not part of the pnpm workspace.

Notes with a bubble page (questions, "did it go through?", the test note) open it in
`BubbleActivity`: a floating bubble when bubbles are allowed, else full screen from the tap. The
page is server-rendered HTML with htmx, talking to the server over its own socket; the app only
hosts it. The UI is in English and Spanish (`res/values-es`).

## Build

Everything comes from the flake's android shell (SDK platform 37.0 + build-tools 37.0.0, JDK 17,
Gradle 9 from nixpkgs; no Gradle wrapper). From the repo root:

```sh
nix develop .#android -c gradle -p apps/android assembleDebug   # → apps/android/app/build/outputs/apk/debug/app-debug.apk
nix develop .#android -c gradle -p apps/android testDebugUnitTest
pnpm phone:apk    # build + copy to STORAGE_DIR/phone/app.apk, served at <PHONE_URL>/app.apk
```

The first build downloads the Android Gradle plugin and libraries into `~/.gradle` (a few hundred
MB). On NixOS, Gradle's own aapt2 doesn't run; the shell's `gradle` passes
`-Pandroid.aapt2FromMavenOverride=<sdk>/build-tools/37.0.0/aapt2` (the warning that this option is
experimental is expected). The SDK in the nix store is read-only, so `compileSdk` and
`buildToolsVersion` in `app/build.gradle.kts` must match `flake.nix`.

The APK is debug-signed with `~/.android/debug.keystore` (made on the first build). Updating the
app keeps working as long as it's built on the same machine; a build from another machine needs
the old one uninstalled first.

## Install

- From the phone: open `<PHONE_URL>/app.apk` (the link is in Settings → Phone) and allow the
  browser to install apps when asked.
- Or over USB: `nix develop .#android -c adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk`.

## First run

1. In job-finder, Settings → Phone → **Pair a phone**, and scan the QR code with the phone's camera
   (it opens `jobfinder://pair?...` in the app). If the camera doesn't offer the app, open the app
   and use **Enter server and code** with the server and code shown under the QR code.
2. The app pairs and walks through the one-time setup; each row has a tonal **Open** button
   until it's done, then a check (they're also on the main screen; tapping a row opens its setting):
   - **Allow notifications** (Android 13+).
   - **No battery restrictions**, so Android doesn't put the connection to sleep.
   - **Samsung only: Never sleeping apps** (es: Aplicaciones sin autosuspensión): One UI kills
     background apps beyond stock Android. Once battery restrictions are off, One UI already never
     puts the app to sleep and even leaves it out of that list, so the row shows ✓ (its
     check) by then. Otherwise it keeps its **Open** button and shows the path, Settings → Battery
     → Background usage limits → Never sleeping apps (es: Ajustes → Batería → Límites de uso en segundo plano → Aplicaciones sin
     autosuspensión), and **Open** goes to One UI's Battery page.
   - **Allow bubbles**: the app's bubble setting → **All** (✓ when it is). Samsung also needs the
     system-wide floating notification style set to Bubbles: Settings → Notifications → Advanced
     settings → Floating notifications → Bubbles (es: Ajustes → Notificaciones → Configuración
     avanzada → Notificaciones flotantes → Burbujas); it starts on Smart pop-up view. The app can't
     read that one. With bubbles off, a tap opens the same page full screen.
   - **Turn off "Connected"**: the foreground service's notification channel. The connection keeps
     running with it off.
3. Set Tailscale as Android's always-on VPN (Settings → Network → VPN → Tailscale → Always-on), so
   the worker is always reachable.

The main screen shows a status card (a green, amber or red dot: Connected, Connecting…, or Offline
with the reason and "retrying in N s"; the server, the last message, **Reconnect now**), the notes it
holds now as cards (tap one to open its page), and the setup, folded once every step is done.
**Unpair** is in the toolbar's menu: it forgets the server here; remove the phone in Settings →
Phone too. A phone removed in Settings forgets its pairing by itself at the next ping (close code 4001, or HTTP 401 when it
connects).

## Network

`res/xml/network_security_config.xml` allows cleartext (http/ws) everywhere: the server is your
own, reached over Tailscale (whose 100.64.0.0/10 addresses a domain-config can't express) or, in
dev, `localhost` through `adb reverse`. Prefer an https `PHONE_URL` (Tailscale certs or nginx).
User-installed CAs are trusted too, for a home server with a certificate of its own.

## Dev loop with a phone on USB

```sh
adb reverse tcp:3100 tcp:3100                      # the phone's localhost:3100 → the worker's PHONE_PORT
adb shell am start -a android.intent.action.VIEW -d 'jobfinder://pair?url=http://localhost:3100/phone&code=<code>'
adb logcat -s JobFinder                             # connection states
```

## How it's built

| Piece | Does |
|---|---|
| `proto/` | Plain Kotlin (no Android), unit-tested: `Protocol.kt` (frames, `Note`), `NoteBook.kt` (what's shown: sync diffing, no re-buzz, "Sending…", notification ids, notes closed by their bubble), `Bubbles.kt` (which notes get a bubble, where taps and actions lead, shortcut ids, the server origin and token cookie), `ActionQueue.kt` (actions waiting for a connection, the backoff), `PhoneClient.kt` (OkHttp WebSocket: hello, pong, reconnects, idle check, close 4001; pairing) |
| `Hub` | The process's shared state: the note book and queue (saved in private SharedPreferences, as is the token), the running client |
| `ConnectionService` | Foreground service (`specialUse`), runs `PhoneClient`, reconnects on network changes |
| `NoteRenderer` | Note → notification: channels `needs-you` / `news`, status, ≤3 actions, `RemoteInput` with smart replies. A note with a bubble is a conversation (`MessagingStyle` from job-finder as a `Person`) with a long-lived dynamic shortcut of its own (removed with the note) and `BubbleMetadata` (not auto-expanded, notification kept) |
| `BubbleActivity` | A note's bubble page: resizable, embeddable, a document per note. A WebView on `<server><bubble.href>` with the token as an HttpOnly cookie for the server's origin and path only (never in a URL). Bridge `JobFinder.done()` (close it and its notification) and `JobFinder.openExternal(url)`; pages off the server open in the browser. Closes when its note is removed |
| `Bars.kt` | Toolbar + system-bar insets: Android 15+ draws apps edge to edge, so screens lay out their own bar |
| `ActionReceiver` | A pressed button/reply → `act` (`send` verbatim + `value`), "Sending…" or "Waiting for connection…" at once |
| `BootReceiver` | Starts the service after a reboot or an app update |
| `PairActivity`, `MainActivity`, `Setup` | Pairing, status, one-time setup |
| `res/` | Material 3 (`Theme.Material3.DayNight`), Material You colours where Android has them (`DynamicColors`), else the indigo palette in `values/colors.xml` (which `bubble.ts`'s CSS shares). Layouts in `res/layout`, an adaptive launcher icon with a monochrome layer, `ic_note` for notifications |

Tests: `app/src/test`. `frames.json` is real output of `packages/phone` (its `renderNotes` and
`handleAct`); regenerate it if the server's notes change. `PhoneServerIT` runs the client against
a real phone server when given one:

```sh
PHONE_IT_URL=http://127.0.0.1:3199/phone PHONE_IT_CODE=<fresh code> PHONE_IT_UNPAIR='<command that removes the phone>' \
  nix develop .#android -c gradle -p apps/android testDebugUnitTest
```

It needs a test note on the server (Settings → Phone → Send test): it replies to it, dismisses it,
reconnects, and with `PHONE_IT_UNPAIR` checks that a removed phone stops.

## Checking it on the phone

The rest is checked by hand (paired, setup rows done):

1. **Send test** in Settings → Phone: a "Test from Settings" notification with **Got it**,
   **Reply…** and **Bubble**, shown as a conversation from job-finder.
2. With bubbles allowed (setup row ✓, and on Samsung floating notifications → Bubbles): the
   notification has a bubble button / floats as a bubble icon. Open it: the page loads (light or
   dark like the phone), with no sign-in prompt.
3. In the page, type a reply and press **Reply**: the page updates in place to "You said: …" and the
   notification shows the same status. Press **Got it**: "✅ Done", the bubble closes after a moment
   and the notification goes.
4. A question (a dry run that stops on one, or a pending question): tapping it opens its page with
   the whole question, the jobs asking it, a dropdown (or a text box), and **Save answer** →
   "✅ Saved…", it closes, the notification goes, and the answer is in the profile.
5. A "did it go through?" note: its page shows what was sent; **It went through** settles it.
6. With a page open, answer the same thing in the web app: within a few seconds the page says
   it's done and closes, and the notification goes.
7. Bubbles off (the app's bubble setting → None): tapping a note, or its **Bubble** button, opens the
   same page full screen; Back closes it.
8. A link in a page (**Open in job-finder**, the job's site) opens in the browser, not in the page.
9. **Unpair**: then a page opened from the recents can't load (the cookie is gone).

The setup rows on Samsung: **Never sleeping apps** is ✓ once battery restrictions are off, and its
**Open** lands on One UI's Battery page (Background usage limits is on it); **Allow bubbles** opens
the app's bubble setting (All / Selected / None).
