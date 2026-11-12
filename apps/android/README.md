# job-finder phone app (Android)

A small app that keeps one WebSocket to the worker's phone server (`packages/phone`) and shows
what needs you as notifications you act on in place: buttons, reply boxes, and links. It knows
the protocol, not job-finder (see [PLAN-phone.md](../../PLAN-phone.md)). Kotlin, plain Views,
minSdk 30, target/compile SDK 37 (Android 17). Not part of the pnpm workspace.

v1 has no bubbles: an action with `open: "bubble"` (or a tap on a note whose `tap` is the bubble)
opens the note's web link (`tap.url`) in the browser, or isn't shown when there's none. Step 3
adds `BubbleActivity` (see `linkFor` in `proto/Protocol.kt` and `NoteRenderer.action`).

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
2. The app pairs and walks through the one-time setup; each row has an **Open** button and shows
   ✓ once done (they're also on the main screen):
   - **Allow notifications** (Android 13+).
   - **No battery restrictions**, so Android doesn't put the connection to sleep.
   - **Samsung only: Never sleeping apps**: Settings → Battery → Background usage limits → Never
     sleeping apps → add job-finder. One UI kills background apps beyond stock Android without it.
     The app can't check this one (it shows `?`).
   - **Turn off "Connected"**: the foreground service's notification channel. The connection keeps
     running with it off.
3. Set Tailscale as Android's always-on VPN (Settings → Network → VPN → Tailscale → Always-on), so
   the worker is always reachable.

The main screen shows the server, the connection ("Connected to …", or "Offline (…); retrying in
N s"), the last message, the notes it holds now, the setup rows, **Reconnect now** and **Unpair**.
Unpair forgets the server here; remove the phone in Settings → Phone too. A phone removed in
Settings forgets its pairing by itself at the next ping (close code 4001, or HTTP 401 when it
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
| `proto/` | Plain Kotlin (no Android), unit-tested: `Protocol.kt` (frames, `Note`), `NoteBook.kt` (what's shown: sync diffing, no re-buzz, "Sending…", notification ids), `ActionQueue.kt` (actions waiting for a connection, the backoff), `PhoneClient.kt` (OkHttp WebSocket: hello, pong, reconnects, idle check, close 4001; pairing) |
| `Hub` | The process's shared state: the note book and queue (saved in private SharedPreferences, as is the token), the running client |
| `ConnectionService` | Foreground service (`specialUse`), runs `PhoneClient`, reconnects on network changes |
| `NoteRenderer` | Note → notification: channels `needs-you` / `news`, status, ≤3 actions, `RemoteInput` with smart replies |
| `ActionReceiver` | A pressed button/reply → `act` (`send` verbatim + `value`), "Sending…" or "Waiting for connection…" at once |
| `BootReceiver` | Starts the service after a reboot or an app update |
| `PairActivity`, `MainActivity`, `Setup` | Pairing, status, one-time setup |

Tests: `app/src/test`. `frames.json` is real output of `packages/phone` (its `renderNotes` and
`handleAct`); regenerate it if the server's notes change. `PhoneServerIT` runs the client against
a real phone server when given one:

```sh
PHONE_IT_URL=http://127.0.0.1:3199/phone PHONE_IT_CODE=<fresh code> PHONE_IT_UNPAIR='<command that removes the phone>' \
  nix develop .#android -c gradle -p apps/android testDebugUnitTest
```

It needs a test note on the server (Settings → Phone → Send test): it replies to it, dismisses it,
reconnects, and with `PHONE_IT_UNPAIR` checks that a removed phone stops.
