---
name: Orchard
description: A dark, glassy Apple Music client for Windows, lit by the colors of what's playing.
colors:
  pomegranate: "#fa2d55"
  blackout: "#0c0c0f"
  smoked-glass: "rgba(16, 16, 20, 0.72)"
  smoked-glass-solid: "#121216"
  raised-glass: "rgba(30, 30, 37, 0.86)"
  popover-glass: "rgba(32, 32, 40, 0.86)"
  frost-1: "rgba(255, 255, 255, 0.055)"
  frost-2: "rgba(255, 255, 255, 0.09)"
  hover-wash: "rgba(255, 255, 255, 0.06)"
  press-wash: "rgba(255, 255, 255, 0.1)"
  hairline: "rgba(255, 255, 255, 0.07)"
  hairline-strong: "rgba(255, 255, 255, 0.12)"
  ink: "#f5f5f7"
  ink-muted: "#a9a9b4"
  ink-faint: "#6f6f7b"
typography:
  display:
    fontFamily: "Inter Orchard, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "clamp(30px, 4.2vw, 52px)"
    fontWeight: 800
    lineHeight: 1.04
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Inter Orchard, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 800
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Inter Orchard, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 700
    letterSpacing: "-0.02em"
  lyric:
    fontFamily: "Inter Orchard, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 700
  body:
    fontFamily: "Inter Orchard, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    letterSpacing: "-0.006em"
    fontFeature: "\"cv11\", \"ss01\", \"ss03\""
  body-strong:
    fontFamily: "Inter Orchard, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 600
    letterSpacing: "-0.01em"
  label:
    fontFamily: "Inter Orchard, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    letterSpacing: "0.08em"
  chip:
    fontFamily: "Inter Orchard, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 600
    letterSpacing: "0.02em"
rounded:
  xs: "4px"
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "14px"
  panel: "16px"
  bar: "18px"
  pill: "999px"
spacing:
  hair: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "16px"
  gutter: "22px"
  hero: "36px"
components:
  button-primary:
    backgroundColor: "{colors.pomegranate}"
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "36px"
  button-secondary:
    backgroundColor: "rgba(255, 255, 255, 0.085)"
    textColor: "{colors.ink}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "36px"
  button-secondary-hover:
    backgroundColor: "rgba(255, 255, 255, 0.14)"
  icon-button:
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.md}"
    size: "30px"
  icon-button-hover:
    backgroundColor: "rgba(255, 255, 255, 0.08)"
    textColor: "{colors.ink}"
  search-field:
    backgroundColor: "rgba(255, 255, 255, 0.07)"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.lg}"
    height: "36px"
  nav-item:
    textColor: "rgba(245, 245, 247, 0.78)"
    rounded: "{rounded.md}"
    padding: "6px 10px"
    height: "34px"
  nav-item-active:
    backgroundColor: "{colors.press-wash}"
    textColor: "{colors.ink}"
  track-row:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    height: "54px"
  track-row-hover:
    backgroundColor: "{colors.frost-1}"
  track-row-current:
    backgroundColor: "rgba(250, 45, 85, 0.1)"
    textColor: "{colors.pomegranate}"
  meta-chip:
    backgroundColor: "rgba(255, 255, 255, 0.08)"
    textColor: "rgba(255, 255, 255, 0.82)"
    typography: "{typography.chip}"
    rounded: "{rounded.pill}"
    padding: "0 10px"
    height: "24px"
  menu:
    backgroundColor: "{colors.popover-glass}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
    padding: "6px"
  player-bar:
    backgroundColor: "{colors.raised-glass}"
    textColor: "{colors.ink}"
    rounded: "{rounded.bar}"
  toast:
    backgroundColor: "rgba(36, 36, 44, 0.9)"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "10px 18px"
---

# Design System: Orchard

## Overview

**Creative North Star: "The Listening Room"**

Orchard is a dim room lit by the music itself. The background is near-black,
and two large, slowly drifting glows take their colors from the artwork that is
playing, so the whole window shifts mood with each song. Everything else stays
quiet around that light: frosted, translucent panels float over the glow, the
text is soft white in three strengths, and a single accent color marks what is
active.

The interface is an everyday tool for a very large library, so it is dense but
calm. A 13.5px Inter base, 54px track rows and tight 8–10px gaps fit thousands
of songs into view without feeling cramped. The drama is saved for the moments
that are about the music: the album and playlist hero with its huge, tight
heading, the full-screen player, and the synced lyrics.

The window itself is part of the design. It follows the Cider-style shell: the
sidebar sits directly on the ambient background, the content area is one
rounded glass panel with a notch cut around the Windows caption buttons, and the
player bar floats inside that panel near the bottom. Controls are soft and
tactile: they press in, lift and tint, but never jump or flash.

**Key Characteristics:**
- Dark only, with the playing artwork's colors as the light source.
- Layered translucent glass with large, soft shadows on everything that floats.
- One accent at a time, chosen by the listener; default Pomegranate.
- Pill-shaped buttons, gently rounded rows and cards.
- Inter with tight negative tracking on headings and stylistic alternates on.
- Dense lists built for 10,000+ songs.

## Colors

A near-black base, translucent white "frost" layers for every surface and
state, and exactly one saturated accent.

### Primary
- **Pomegranate** (`colors.pomegranate`): the default accent. It marks the
  playing song's row and title, the Play button, the active sidebar icon,
  toggled controls (shuffle, repeat), the seek and volume fill on hover, focus
  rings and badges. The listener can replace it in Settings with orange, yellow,
  green, teal, blue or purple, so every use goes through the `--accent` custom
  property.

### Neutral
- **Blackout** (`colors.blackout`): the window background under the ambient
  glow.
- **Smoked Glass** (`colors.smoked-glass`): the main content panel, translucent
  so the glow shows through. **Smoked Glass Solid** (`colors.smoked-glass-solid`)
  is the opaque fallback.
- **Raised Glass** (`colors.raised-glass`) and **Popover Glass**
  (`colors.popover-glass`): the player bar, menus, pickers, dialogs and other
  floating layers, always with a backdrop blur.
- **Frost 1 / Frost 2** (`colors.frost-1`, `colors.frost-2`): elevated surfaces
  inside a page (cards, the now-playing card, grouped controls).
- **Hover Wash / Press Wash** (`colors.hover-wash`, `colors.press-wash`): hover
  and active/selected states. Press Wash is also the active sidebar item.
- **Hairline / Hairline Strong** (`colors.hairline`, `colors.hairline-strong`):
  1px borders and dividers, e.g. the track list header rule and panel edges.
- **Ink** (`colors.ink`): primary text. **Ink Muted** (`colors.ink-muted`):
  secondary text such as artist, album and duration. **Ink Faint**
  (`colors.ink-faint`): labels, column headers and section names.

### Ambient
The two ambient glows are not fixed colors: `--amb-a` and `--amb-b` (RGB
triplets) are sampled from the current artwork, cross-fade over 1.6 s, and
their strength (`--amb-o`) is a user setting. The full-screen player uses the
same two colors as radial gradients.

### Named Rules
**The One Accent Rule.** A screen has exactly one accent hue, and it is the
listener's chosen one. Never hard-code Pomegranate's hex in a component; use
`var(--accent)` or a `color-mix()` of it.

**The Music Is the Light Rule.** Color beyond the accent comes from the
artwork (ambient glow, hero blur, letter tiles), never from decorative
gradients invented for the UI.

## Typography

**Display Font:** Inter Orchard (Inter Variable, bundled), falling back to
Segoe UI Variable Display and system-ui.
**Body Font:** Inter Orchard, falling back to Segoe UI Variable Text and
system-ui.

**Character:** One family doing all the work. Headings are heavy (700–800) and
tightly tracked, almost poster-like; body text is small, slightly tightened and
uses Inter's single-storey "a" and open digits (`cv11`, `ss01`, `ss03`).

### Hierarchy
- **Display** (`typography.display`): album and playlist titles in the hero,
  balanced with `text-wrap: balance`.
- **Headline** (`typography.headline`): page titles (Home, Library, Settings).
- **Title** (`typography.title`): section headings on shelves and pages.
- **Lyric** (`typography.lyric`): synced lyric lines in the side panel; the
  full-screen view scales this to `clamp(26px, 3.1vw, 40px)`.
- **Body** (`typography.body`): the base size for everything else.
  **Body Strong** (`typography.body-strong`) is for song names, card titles and
  button labels; the now-playing title uses weight 650.
- **Label** (`typography.label`): uppercase column headers and eyebrows
  ("PLAYLIST"), tracked out to 0.08–0.1em in Ink Faint.
- **Chip** (`typography.chip`): metadata chips such as song count and length.

### Named Rules
**The Tabular Time Rule.** Every duration and time readout uses
`font-variant-numeric: tabular-nums`, so columns and counters don't wobble.

## Layout

- **Window grid:** a 248px sidebar, then the content panel, then an optional
  side panel (queue or lyrics) of 330px by default, resizable from 260 to 640px
  and remembered. The sidebar can be hidden. The window's minimum size is
  940×620.
- **Floating panel:** the content panel sits 8px in from the window edges (6px
  at the top) and touches the side panel when that is open.
- **Top bar:** 46px tall, floating over the page; everything in it is centered
  on the caption buttons' line, 24px from the top of the window. It gains a
  backdrop once content scrolls under it.
- **Player bar:** floats inside the content panel at the bottom; page content
  scrolls under it.
- **Hero:** 240px artwork beside the title block, 36px padding, 32px gap.
- **Track list:** 22px side gutters, 54px rows, grid columns of 44px (index or
  art), title, optional album, a 70px action column and a 64px duration column.
  A compact density setting hides the secondary line.
- **Rhythm:** small, tight steps (2, 4, 6, 8, 10, 16px) inside components;
  22–36px only at page and hero edges.

## Elevation & Depth

Depth is layered glass. Layers are translucent, blurred (18–30px, saturated
1.4–1.6×) and lifted by large, soft, dark shadows with a faint 1px inner
highlight on the top edge. Content inside a page stays mostly flat and uses
frost washes; things that float above the page get blur and shadow.

### Shadow Vocabulary
- **Panel float** (`0 20px 60px rgba(0,0,0,0.35)` plus a 1px top highlight):
  the main content panel.
- **Bar float** (`0 18px 50px rgba(0,0,0,0.5)` plus highlight): the player bar.
- **Popover float** (`0 24px 60px rgba(0,0,0,0.55)` plus highlight): menus,
  pickers, suggestions, dialogs.
- **Artwork lift** (`0 10px 30px rgba(0,0,0,0.35)` on cards;
  `0 24px 60px rgba(0,0,0,0.5)` on hero art; `0 2px 8px rgba(0,0,0,0.25)` on
  row thumbnails): artwork always sits slightly above its surface.
- **Accent glow** (`0 6px 18px` of the accent at 35%): only on the Play button
  and the card play button.

### Named Rules
**The Lit Edge Rule.** Every floating glass layer has a 1px border at Hairline
strength or a 1px inset top highlight at 3–6% white. A glass layer with no edge
looks like a smudge.

## Shapes

Soft, consistent rounding that grows with the size of the thing: 4px on tiny
badges (the explicit "E"), 6–8px on thumbnails and menu items, 10px on rows,
nav items and icon buttons, 12px on search fields and card art, 14px on cards,
menus and hero art, 16px on the content panel, 18px on the player bar and
dialogs. Buttons, chips, tabs, selects and toasts are full pills (999px).
Artist images are circles. The one irregular shape is the notch: an SVG mask
(154×58, 12px curves) cut from the content panel's top-right corner around the
Windows caption buttons, removed when a side panel is open.

## Components

### Buttons
- **Feel:** soft and tactile. They press in on click (`scale(0.97)`) and tint
  on hover; nothing bounces.
- **Primary:** a pill in the accent color with a subtle top-to-bottom sheen
  (accent mixed 8% with white at the top), white text, the accent glow
  shadow, and a 1px inner highlight.
- **Secondary:** a pill in translucent white (8.5%) with a 1px border at 6%
  white; hover raises the fill to 14%.
- **Icon buttons:** 10px-rounded squares; hover adds an 8% wash, press scales
  to 0.94, and a toggled state colors the icon with the accent.
- **Destructive:** a secondary round button (trash) that turns red on hover,
  used in the playlist hero.

### Chips
- **Meta chips:** 24px pills in 8% white with a hairline border, used for
  counts and durations in the hero. The "unavailable" chip uses the accent at
  16% with accent-tinted text.

### Cards / Containers
- **Media cards:** no fill at rest; on hover a 4.5% wash appears around the
  card (14px radius, 8px padding) and the artwork lifts 2px. Artwork is 12px
  rounded with the artwork lift shadow; artist images are round.
- **Now-playing card:** a 12px-rounded frost panel in the player bar holding
  the artwork, title and artist.

### Inputs / Fields
- **Search and filter fields:** 34–36px tall, 12px (search) or 10px (in-page
  filter) radius, 7% white fill and a hairline border.
- **Focus:** the fill rises to 10%, the border to 16% white, and a 3px accent
  ring at 22% appears.
- **Selects:** pills with the same fill.

### Navigation
- **Sidebar items:** 34px tall, 10px radius, Ink at 78% in weight 500.
  Hover adds a 6% wash and full Ink; active gets the Press Wash, a faint inset
  ring, white text and an accent-colored icon. Playlists show a 26px
  thumbnail.
- **Section labels:** 12px, weight 600, Ink Faint, sentence case; collapsible
  sections rotate their chevron 90°.
- **Top bar:** grouped back/forward and right-hand controls sit in translucent
  pills; tabs are pills.

### Track Row (signature)
- 54px rows, 10px radius, Hover Wash on hover. The playing song gets a 10%
  accent tint (15% on hover) and its title turns accent; the index becomes a
  pause or equalizer glyph. Action buttons (add, more) appear only on hover or
  selection. Virtualized, so it must stay cheap to render at 11,000 rows.

### Player Bar (signature)
- A floating 18px-rounded glass bar with a heavier blur (30px), holding the
  seek row, transport, the now-playing card and output controls.
- **Seek slider:** 4px track at 13% white with an 85% white fill; on hover it
  grows (to 6px, and to 10px with a cursor line in the newer seek bar) and the
  fill turns accent. There is no knob.
- **Play button:** no circle behind it; it scales to 1.05 on hover.

### Synced Lyrics (signature)
- Lines in the Lyric style. Inactive lines sit at `scale(0.965)` and dimmed;
  the active line scales to 1 over 0.55s on a soft overshoot-free curve. Each
  line moves on its own spring (ω 9.5, ζ 0.86) with a ripple delay down the
  list. Lines move with the CSS `translate` property, never `transform`.
- Lines are clickable to seek, with a 7% wash on hover.

### Menus, Dialogs and Toasts
- **Menus:** 14px-rounded Popover Glass with 6px padding; items are
  8px-rounded, weight 500.
- **Pickers and dialogs:** 18px radius, same glass. Settings opens as a
  window-like overlay above the app.
- **Toasts:** pill-shaped glass, centered over the content panel, click to
  dismiss.

### Motion
- The standard easing is `cubic-bezier(0.2, 0.8, 0.2, 1)`; state changes run
  0.12–0.25s, color washes 0.15s.
- The ambient glows drift over 38s and 46s, and stop under
  `prefers-reduced-motion`.

## Do's and Don'ts

### Do:
- **Do** use `var(--accent)` (or `color-mix()` of it) for every accent use, so
  the listener's chosen accent applies everywhere.
- **Do** build new surfaces as translucent glass with a backdrop blur, a soft
  dark shadow and a lit 1px edge when they float above the page.
- **Do** keep text in the three ink strengths (Ink, Ink Muted, Ink Faint)
  instead of new grays.
- **Do** use pills for buttons, chips, tabs and toasts, and the radius ladder
  (4 → 18px) for everything else.
- **Do** keep lists dense (54px rows, 13.5px body) and reveal row actions on
  hover.
- **Do** use tabular numbers for every time and count.
- **Do** respect `prefers-reduced-motion` for any ambient or looping motion.

### Don't:
- **Don't** hard-code Pomegranate (`#fa2d55`) or introduce a second accent
  hue on a screen.
- **Don't** add decorative gradients; color comes from the artwork.
- **Don't** use `transform` on lyric lines; use `translate` (their `scale`
  would multiply the offset).
- **Don't** show the browser's broken-image icon; artwork falls back to a
  local cover, then a letter tile.
- **Don't** add knobs to sliders or circles behind the play button; the
  player bar is deliberately knobless.
- **Don't** edit values in `styles.css` to change the look; `theme.css`
  overrides it and is the source of truth.
