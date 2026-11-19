# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One user: Jackson, a software engineer on Windows who uses Orchard every day as
his Apple Music client. He has a large library (a Liked playlist of about
11,350 songs) and often plays queues of 10,000+ songs. He judges Orchard
against Cider and sends Cider screenshots or videos to show how something
should look or feel. Orchard is personal for now; there is no plan to release it
to other people.

## Product Purpose

A free Apple Music desktop client for Windows, meant to be "like Cider but
better". It loads music.apple.com inside castLabs Electron (Widevine DRM),
hides Apple's interface, and draws its own React UI, which drives the page's
own MusicKit JS v3 player. Apple handles sign-in, tokens and DRM, so no
developer token or account is needed. Success is an app he prefers to Cider
for daily listening.

## Positioning

What Orchard has that Cider does not, all confirmed as goals:

- **Free and fully his:** no paywall or account; he owns and can change every
  line.
- **Handles huge libraries:** stays fast and reliable with 10k+ song playlists
  and queues.
- **Audio engine:** EQ, loudness normalization, AutoEQ headphone correction,
  crossfeed and fades.
- **Its own features:** Listen List with the "Feeling lucky" slot machine, the
  New releases tab, Discover, and local files alongside Apple Music.

## Operating Context

- A Windows desktop window, often left running all day; it can also minimize
  to the tray, become a mini player, or go full screen.
- Main workflows: playing playlists, albums, the library and search results;
  managing a long queue; editing playlists; reading synced lyrics; working
  through the Listen List; checking new releases.
- He reports problems as numbered lists and expects a per-item answer.

## Capabilities and Constraints

- Playback, queue, playlist editing, lyrics, the audio engine, local files,
  Last.fm, Discord, tray and mini player all exist and are in daily use (see
  CLAUDE.md for status).
- Audio quality is 256 kbps AAC (or 64 kbps data saver). Web players get
  neither lossless nor Dolby Atmos; never promise them.
- Apple's hidden web app runs underneath and costs memory (~1.1 GB across 9
  processes).
- Anything O(n²) on playlists or the queue is immediately noticeable at his
  library size.
- The UI lives in a shadow root inside music.apple.com, and storage is shared
  with Apple's origin.
- Development is checked in a browser mock (`npm run dev:ui`); real MusicKit
  behavior, DRM and Windows window controls can only be confirmed on his
  machine.

## Brand Commitments

- Name: Orchard. The app icon and tray icons are in `assets/`.

## Evidence on Hand

- Nothing for public use: no users besides him, no testimonials, press or
  metrics. None should be invented.

## Product Principles

1. Reliability first: a playlist plays through, the queue survives restarts,
   and connection drops resume where they stopped.
2. Scale is normal: every list and queue feature is designed for 10,000+ songs.
3. Measured against Cider: matching Cider's polish is the floor; exceeding it
   is the goal.
4. Honest about limits: say plainly what Apple's web player can't do.
5. Built for one person: his library and habits decide the trade-offs.
