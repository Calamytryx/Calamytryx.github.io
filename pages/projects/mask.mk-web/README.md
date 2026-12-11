# mask.mk 1.3.0

Webcam (or phone) face tracking for a 3D Minecraft-skin avatar, built for OBS. By calamytryx.
Runs fully offline: the server, UI, tracking engine and models are inside one ~16 MB binary. Pages are locked to the app
(Content-Security-Policy), which also blocks MediaPipe's built-in usage-logging beacon.

OBS Browser Source URL: http://localhost:8417/overlay   (transparent, no UI effects)

## What's new in 1.3.0
Merged from the upstream MC Skin VTuber Studio 1.0.3 update (your skin, faces, look, phone pairing and Android app are kept):
- Face designer: draw your own eyes, brows, pupils, closed eyes and mouth shapes; they follow your gaze, brows, lids and smile
  (Avatar > Expressions > Open face designer). It is opt-in: mask.mk keeps starting with its own painted faces. Its defaults are
  tuned to the default skin (brown brows, red pupils, mouth on row 6) if you switch it on.
- Nametags above the avatar (Avatar > Nametag): static, head-turning or fully attached; Minecraft or Monocraft font, colours, shadow.
- Hair motion: the head's outer layer trails your head movement (on for new installs).
- Inputs section (Track): camera, mic, resolution and fps in one place.
- Expression data (gaze, brows, smile) is sent to OBS with every pose, also from a paired phone.
- Version label bottom-right; "Blinking looking strange?" tip after you change skin.
- Fixed (mine): since 1.1.0, an OBS browser source that was already open when the app started got no avatar until you refreshed
  it. The app now learns about waiting overlays on connect.

## What is in the download
| File | What it is |
|---|---|
| mask.mk-1.3.0-x86_64.AppImage | Linux (any distro with glibc 2.39+; Arch: install fuse2 or use --appimage-extract-and-run) |
| mask.mk_Setup_1.3.0.exe | Windows installer, per-user, no admin |
| mask.mk-1.3.0-windows-portable.zip | Windows, unzip and run |
| mask.mk-1.3.0.apk | Android 7+ (standalone, or phone-as-tracker for the PC app) |
| mask.mk-1.3.0-web.zip | The web version: static files for any HTTPS host (installable, works offline) |
| mask-mk-1.3.0-source.tar.gz | Source |

## Run
- Desktop: opens in its own window using a Chromium-based browser you already have (Edge on Windows). Closing it quits.
  Options: --port N, --no-window, --data-dir DIR, --lan-port N, --lan-ip IP, --help.
  Env: MASKMK_BROWSER, MASKMK_DATA, MASKMK_LAN_IP, MASKMK_LAN_PORT, MASKMK_ADB (the old CALAMYTRYX_* names still work).
- Data folder: Windows %APPDATA%\mask-mk   Linux ~/.local/share/mask-mk  (settings from older versions are moved over once).

## Default skin and faces
New default skin, and new default expressions for it: Normal (lash-lined eyes with red irises, small mouth), Eyes closed,
Talking (small open mouth) and Wide (wide-open eyes and mouth; the old "Loud"). A blink always wins, so Wide + blink
shows closed eyes with the wide mouth, and winks work. Edit any of them in Avatar > Expressions > Open face editor.
Other skins get faces guessed from the skin. The same defaults ship in the AppImage, Windows, APK and web builds.

## Use your phone
From the PC app's PHONE button: QR code + PIN (Wi-Fi) or one-click USB (Android, needs adb).
- Phone as the tracker: the phone runs the tracking and streams only the results (1-3 KB per frame) to the PC. A live phone
  takes over from the PC webcam and hands back if it stops. Wi-Fi uses HTTPS with the app's own certificate (browsers warn
  once: Advanced > Proceed; the Android app does not). Pairing needs the 8-character PIN. Nothing is exposed on the network
  until you first press PHONE; Windows Firewall will ask once.
- Android app: start screen offers Open standalone (whole app on the phone, offline), Pair over Wi-Fi (type the PC address
  and PIN, or scan the PC's QR code with the camera and choose mask.mk) and Pair over USB. Only the bundled app and the PC
  you chose can be reached; everything else is blocked. Known limits: exporting files from inside the app is not
  supported yet; the PC certificate is trusted by address, not pinned.
- Web version: unzip the web zip to the root or a sub-folder of any HTTPS static host (e.g. GitHub Pages, or a mask.mk
  domain). Open it on a phone and Add to Home screen. Camera needs HTTPS; no OBS overlay in this mode.

## Works while minimised
Tracking and the OBS stream keep running when the window is minimised or covered.

## Look
Your calamytryx design system: theme.css tokens, pixel fonts (Departure Mono, Monocraft), hard-shadow panels, scanlines + grain
(control page only; the OBS overlay stays clean). Re-skin without rebuilding: put theme.css and/or assets/fonts/ in the data folder.

## Rename it again
    python3 scripts/rebrand.py --name "live.mk" --slug live-mk --pkg mk.live.app
Changes the name everywhere (window, binary, installer, Android package) using brand.json. Then rebuild.

## Build from source
    npm install && python3 scripts/pack.py && cargo build --release            # desktop
    python3 scripts/export_static.py                                            # web version -> static/
    ANDROID_JAR=<android-34 android.jar> python3 scripts/build_apk.py          # APK (aapt, dalvik-exchange, apksigner, zipalign, JDK)
    RUSTC_BOOTSTRAP=1 cargo build --release --target x86_64-pc-windows-gnu -Zbuild-std=std,panic_abort   # Windows from Linux
APK signing key: android/signing/calamytryx.jks (password "calamytryx"). Make your own before publishing the APK publicly.

## Credits
The tracking, 3D and UI logic is based on MC Skin VTuber Studio by Niam (no licence was included with it). The Rust server,
pairing, phone and Android apps, packaging, restyle and tabbed UI are new. Built on three.js (MIT), MediaPipe Tasks Vision
(Apache-2.0), lil-gui (MIT). Fonts: Departure Mono, Monocraft (OFL).
