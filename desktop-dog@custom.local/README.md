# Desktop Dog 🐶

A cute, **stationary** pixel-art puppy that sits quietly on your GNOME desktop.
It blinks, wags its tail and breathes on its own, and becomes interactive when
you click, drag, pet or feed it. It **never** walks, jumps, falls, climbs
windows, or wanders around by itself.

- **Target:** GNOME Shell **46** (Ubuntu 24.04 LTS, X11 or Wayland)
- **Type:** native GNOME Shell extension (GJS / Clutter / St) — no Electron,
  Python, Qt, web view, or background service.

---

## Architecture (brief)

```
extension.js
 └─ DesktopDogExtension (extends Extension)  enable()/disable()
     └─ DogManager
         ├─ St.Widget  "container"   ← reactive, added to Shell chrome
         │    ├─ St.Icon  (current pose, an SVG swapped on state change)
         │    └─ St.Label (floating ♥ / ✨ / z effects)
         ├─ PopupMenu  (right-click context menu) + PopupMenuManager
         ├─ GSettings  (size, position, toggles… persisted)
         └─ timers / Clutter transitions (idle, breathing, reactions)
```

Key design points:

- **Overlay without blocking the desktop.** The container is added with
  `Main.layoutManager.addChrome(container, { affectsInputRegion: true,
  trackFullscreen: true })`. Only the dog's own box is part of the input
  region, so clicks anywhere else still reach your windows normally. It floats
  above normal windows and hides automatically over fullscreen windows.
- **Poses are sprites, motion is Clutter.** Each expression (idle, blink, happy,
  wag, sleep, eating, playing, petted) is a crisp SVG. Movement (breathing,
  bounce, wiggle, nod) uses `actor.ease(...)` property transitions. Breathing is
  a single infinite auto-reversing transition, so idle cost is negligible.
- **Dragging** uses the same mechanism GNOME's own drag-and-drop uses:
  `global.stage.grab(actor)` + an `event` handler switching on
  `MOTION` / `BUTTON_RELEASE`, then `grab.dismiss()`.
- **Everything is torn down in `disable()`** — timers (`GLib.Source.remove`),
  transitions (`remove_all_transitions`), signal handlers, the grab, the menu,
  and the chrome actor.

---

## Features

**Idle (does nothing on its own except gentle life):**
occasional blink, occasional tail wag, subtle breathing. Stays exactly where it
is.

**Interactions:**

| Action | Result |
|---|---|
| Single click | Happy reaction (little bounce + ♥) |
| Double click | Playful animation (double hop + ✨, tongue out) |
| Click & drag | Move the dog anywhere; it stays where you drop it (dragging is **not** an interaction — the pet keeps whatever it was doing) |
| Right click | Context menu |

**Feeding** puts a bowl of food down: the pet drops its head into the bowl and
eats with a head-down bob, the food visibly goes down, and it finishes with its
head up licking its chops.

**Playing** is a real dog's game of fetch — the pet drops into a **play bow**,
noses the ball rolling across the desktop, tears after it **on all fours** (two
alternating stride frames, mirrored to face the way it's going, toward whichever
side of the screen has room), trots back with it, and bows again for another go.

**Sleeping** curls up and lies down on its side, the way a dog actually sleeps.

**Context menu:** name header · Pet · Feed · Play · Sleep/Wake · Sound toggle ·
React to my activity · **Test sound** · Reset position ·
Hide (turns the extension off) · Preferences.

**Preferences:** pet name, dog size, initial corner, show over fullscreen,
animations, idle breathing, idle frequency, sound, bedtime hours, activity
reactions, study/fun site lists, idle patience, reset position, reset all.

Position (and sleep state) are remembered across GNOME Shell restarts.

### Name your pet

Set a name in **Preferences → Your pet → Name**. It appears as the header of
the right-click menu, in the *Pet …* / *Feed …* items, and on a small name tag
when you hover over your pet.

### Bedtime

By default your pet falls asleep at **22:00** and wakes at **06:00**. Both
hours (and the whole feature) are configurable under **Preferences → Bedtime**.
Waking it by hand during the night snoozes the schedule for ten minutes rather
than fighting you on the next check.

### Fullscreen

By default the pet steps aside for fullscreen windows. Turn on
**Preferences → Appearance → Show over fullscreen windows** to keep it visible
on top of videos and games.

### Reacting to what you're doing (opt-in)

Turn on **React to my activity** (context menu, or Preferences → Reactions).
Two independent, event-driven signals — no polling, no keylogging, nothing
leaves your machine:

| Signal | How it's detected | What the pet does |
|---|---|---|
| Focused app | `Shell.WindowTracker` + window class | sets the pose (see below) |
| Music | any MPRIS player reporting `PlaybackStatus = Playing` | headphones on, bobs and sways, with the odd ♪ |

**What's on screen wins.** Music alone doesn't hijack the pet: if Spotify is
playing in the background while you're coding or reading, the pet reacts to the
app you're actually looking at. It only vibes when the player itself is focused,
or when you're not in a recognised app.

| Active app | Activity | Pet |
|---|---|---|
| Editors, IDEs, terminals, **Claude** | `coding` | puts on **glasses** and works at a **laptop**, with mood beats on top (excited → happy → grumpy → tired) |
| Browser on a **study site**, PDF/ebook readers | `reading` | sits and **reads an open book** |
| Browser on a **fun site** | `fun` | messes about — playing, excited, tail going |
| Media players | `media` | headphones on, vibes |
| Anything else | `other` | idle, or vibes if music is playing |

### Study sites vs fun sites

Browser windows are split by what you're actually looking at.
**Preferences → Websites** holds two comma-separated keyword lists:

- **Study sites** (default includes `c4mpus.com`, `cognitivedge.tech`, `blog`,
  `google search`, `wikipedia`, `stackoverflow`, `docs`, `github`, …) → the pet
  reads a book.
- **Fun sites** (default includes `youtube`, `instagram`, `facebook`,
  `whatsapp`, `reddit`, `netflix`, `tiktok`, …) → playful behaviour.

Anything unrecognised counts as studying.

> GNOME only exposes the **window title**, not the URL — there is no API for a
> browser's address bar. Matching is therefore against words that appear in the
> page title (the browser's own `" - Brave"` style suffix is stripped first, so
> a keyword like `google` doesn't match every Chrome window). If a site's title
> never mentions its name, add a word that does appear in it.

### Getting ignored

If you leave the computer alone, the pet eventually sulks: it pulls an annoyed
face and huffs at you, then perks up when you come back. Powered by Mutter's
own idle monitor, so it's real "no input at all" idleness. Patience is
configurable (default 15 minutes) under **Preferences → Attention**.

While you're **coding**, the mood depends on how long the session has run:
excited when you sit down, happy/wagging early on, the occasional grumpy spell,
and tired/sad once you pass ~25 and ~50 minutes. Moods are brief — the pet
shows an emotion for a second or two, then settles back to idle.

---

## Installation (Ubuntu 24.04, GNOME 46)

### Option A — one command (recommended)

```bash
cd "desktop-dog@custom.local"
./install.sh
```

This copies the extension to `~/.local/share/gnome-shell/extensions/` and
compiles the schema. Then restart the shell and enable it (see below).

### Option B — manual

```bash
# 1. Copy into your user extensions folder
UUID="desktop-dog@custom.local"
mkdir -p ~/.local/share/gnome-shell/extensions/$UUID
cp -r "desktop-dog@custom.local/." ~/.local/share/gnome-shell/extensions/$UUID/

# 2. Compile the GSettings schema (REQUIRED — the extension won't load without it)
glib-compile-schemas ~/.local/share/gnome-shell/extensions/$UUID/schemas/
```

### Restart GNOME Shell

- **X11:** press `Alt`+`F2`, type `r`, press `Enter`.
- **Wayland:** log out and log back in.

### Enable it

Using the **Extension Manager** app: open it, find **Desktop Dog** under
*Installed*, and flip its switch on. Its gear icon opens Preferences.

Or from a terminal:

```bash
gnome-extensions enable desktop-dog@custom.local
```

The puppy appears in the bottom-right corner.

---

## Debugging

GNOME Shell logs extension errors to the journal:

```bash
# Follow shell + extension messages live
journalctl --user -f -o cat /usr/bin/gnome-shell

# Just this extension's recent messages
journalctl --user -b 0 | grep -i desktop-dog
```

Check state / list:

```bash
gnome-extensions info desktop-dog@custom.local
gnome-extensions list --enabled
```

If it fails with *“Schema … could not be found”*, the schema wasn't compiled —
re-run the `glib-compile-schemas …/schemas/` step and restart the shell.

---

## Fresh start (reset settings)

If the dog doesn't appear, or you want to restore the default settings and position, reset the extension's saved settings:

```bash
gnome-extensions disable desktop-dog@custom.local
dconf reset -f /org/gnome/shell/extensions/desktop-dog/
gnome-extensions enable desktop-dog@custom.local
```

This resets every option, including the dog's saved position, to defaults. If you replaced the extension files, log out and back in first so GNOME Shell loads the new code.## Fresh start (reset settings)

If the dog doesn't appear, or you want to restore the default settings and position, reset the extension's saved settings:

```bash
gnome-extensions disable desktop-dog@custom.local
dconf reset -f /org/gnome/shell/extensions/desktop-dog/
gnome-extensions enable desktop-dog@custom.local
```

This resets every option, including the dog's saved position, to defaults. If you replaced the extension files, log out and back in first so GNOME Shell loads the new code.


---

## Hiding and bringing the pet back

**Hide** in the right-click menu now simply **turns the extension off** — no
hidden invisible state, and no terminal command needed to recover.

To bring your pet back, switch **Desktop Dog** on again the normal way:

- **Extension Manager** / **Extensions** app → toggle *Desktop Dog* on, or
- `gnome-extensions enable desktop-dog@custom.local`

Enabling the extension always shows the pet (if an older version left
`show-dog` off, it is repaired automatically on enable).

---

## Uninstall

```bash
./uninstall.sh
```

or manually:

```bash
gnome-extensions disable desktop-dog@custom.local
rm -rf ~/.local/share/gnome-shell/extensions/desktop-dog@custom.local
dconf reset -f /org/gnome/shell/extensions/desktop-dog/   # forget saved settings
```

Then restart GNOME Shell.

---

## Notes & limitations (honest)

- **Sound** is **off by default**. When enabled it plays the small bundled cues
  in `sounds/` (`bark.wav`, `munch.wav`, `yawn.wav`) through Mutter's own sound
  player — the same one GNOME uses for notification sounds, so no extra library
  is needed. (Earlier versions used GSound, whose typelib isn't installed on a
  stock Ubuntu 24.04, which is why sound was silent.) The cues are synthesised
  by `tools/gen_sounds.py`; replace the `.wav` files with your own recordings
  if you'd rather have a real bark.
- **Hiding the dog** turns the extension off. Switch it back on in Extension
  Manager / Extensions (there's deliberately no always-on tray icon).
- **"Vibing" is not beat-detection.** The pet bobs at a fixed, pleasant tempo
  while a player reports *Playing*. Reading the actual tempo would require
  capturing and analysing the audio stream, which this extension deliberately
  does not do.
- **Activity reactions read only** which application has focus (via
  `Shell.WindowTracker`) and whether a media player says it is playing (MPRIS).
  Keystrokes, window titles and file contents are never inspected.
- **App detection is name-based.** Editors/IDEs/terminals/browsers are matched
  against a list of well-known window classes, so an unusual tool may be
  classified as "other" (the pet simply stays calm). Extend `_classifyApp()` in
  `extension.js` to add your own.
- **Reading is per-application, not per-tab.** GNOME only exposes the focused
  *window*, so any browser window counts as reading — the extension cannot (and
  does not try to) see which site or tab you have open.
- **Transparent corners are still clickable.** The input region is the dog's
  bounding box (a rectangle), so fully-transparent pixels inside that box still
  catch a click. This is a GNOME Shell input-region limitation (regions are
  rectangles); the effect is tiny at this sprite size.
- **Fullscreen windows** hide the dog (by design, via `trackFullscreen`) so it
  never covers videos or games. It reappears when you leave fullscreen.
- The sprites are generated by `tools/gen_dog.py` (pure Python + Pillow) for
  reproducibility; the committed SVGs in `assets/` are the output.

---

## Project layout

```
desktop-dog@custom.local/
├── metadata.json          # GNOME 46 extension manifest
├── extension.js           # the extension (DogManager + lifecycle)
├── prefs.js               # libadwaita/GTK4 preferences
├── stylesheet.css         # transparent host widget + effect label styling
├── schemas/
│   └── org.gnome.shell.extensions.desktop-dog.gschema.xml
├── assets/                # 18 dog poses + ball.svg + treat.svg
├── sounds/                # bark.wav / munch.wav / yawn.wav
├── tools/gen_dog.py       # sprite generator (dev only; not required at runtime)
├── tools/gen_sounds.py    # sound generator (dev only)
├── install.sh / uninstall.sh
└── README.md
```
