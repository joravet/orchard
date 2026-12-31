/**
 * Settings: a category list on the left, cards on the right (Cider-style).
 */
import { useContext, useEffect, useState, type ReactNode } from "react";
import { ScrollContext } from "../lib/hooks";
import { loadSetting, saveSetting, useStore, useStoreSelector } from "../state/store";
import { playerStore, signOut } from "../state/player";
import { setAppleUiVisible, isAppleUiVisible, applyAccent, ACCENTS } from "../shell";
import { native } from "../native";
import { audioStore, fadeStatusStore, retryEngine, setAudio, streamName, type AudioSettings } from "../state/audio";
import { appearanceStore, setAppearance } from "../state/ambient";
import { outputStore, refreshDevices, setOutputDevice } from "../state/output";
import { EQ_BANDS, EQ_PRESETS, FADE_CONTEXTS, LOUDNESS_TARGETS, autoEqProfileUrl, parseAutoEqIndex, parseParametricEq, AUTOEQ_RAW, ESTIMATED_PROFILES, type AutoEqEntry } from "../lib/loudness";
import { AudioIcon, EqIcon, FolderIcon, Gear, HeadphonesIcon, InfoIcon, PaletteIcon, UserIcon } from "../components/icons";
import { Select } from "../components/Select";
import { playbackPrefsStore, setPlaybackPrefs } from "../state/player";
import { discordStore, setDiscord } from "../state/desktop";
import { lastfmStore, refreshLastfm, setLastfmSettings } from "../state/lastfm";
import { addFolder, ensureImportFolder, loadLocal, localStore, removeFolder, rescan, setImportFolder } from "../state/local";
import type { DesktopPrefs } from "../native";
import { confirmDialog } from "../components/Modal";
import { libraryStore, loadPlaylists } from "../state/membership";
import { reloadLibraryData, resetEverything } from "../state/reset";
import { checkForUpdate, downloadUpdate, installUpdate, updateStore, updateWaiting } from "../state/update";

type Category = "audio" | "eq" | "appearance" | "general" | "local" | "lastfm" | "discord" | "about";

const CATEGORIES: { id: Category; label: string; sub: string; icon: ReactNode }[] = [
  { id: "audio", label: "Audio", sub: "Quality, normalization, fades", icon: <AudioIcon size={17} /> },
  { id: "eq", label: "Equalizer", sub: "EQ, stereo width, speed", icon: <EqIcon size={17} /> },
  { id: "appearance", label: "Appearance", sub: "Colors, ambient glow, layout", icon: <PaletteIcon size={17} /> },
  { id: "general", label: "General", sub: "Playback, startup, tray", icon: <Gear size={17} /> },
  { id: "local", label: "Local Files", sub: "Folders, import to Apple Music", icon: <FolderIcon size={17} /> },
  { id: "lastfm", label: "Last.fm", sub: "Scrobbling", icon: <AudioIcon size={17} /> },
  { id: "discord", label: "Discord", sub: "Rich Presence", icon: <UserIcon size={17} /> },
  { id: "about", label: "About", sub: "Version, DRM status", icon: <InfoIcon size={17} /> },
];

export function SettingsView() {
  const update = useStoreSelector(updateStore, (u) => updateWaiting(u));
  const [cat, setCat] = useState<Category>(() => loadSetting("settings.category", "audio"));
  const scrollRef = useContext(ScrollContext);
  const choose = (c: Category) => {
    setCat(c);
    saveSetting("settings.category", c);
    scrollRef.current?.scrollTo({ top: 0 });
  };
  return (
    <div className="settings2">
      <nav className="set-nav">
        <h1 className="set-heading">Settings</h1>
        {CATEGORIES.map((c) => (
          <button key={c.id} className={`set-cat ${cat === c.id ? "active" : ""}`} onClick={() => choose(c.id)}>
            <span className="set-cat-icon">{c.icon}</span>
            <span className="set-cat-text">
              <span className="set-cat-label">
                {c.label}
                {c.id === "about" && update && <span className="nav-dot update-dot" role="img" aria-label="Update available" />}
              </span>
              <span className="set-cat-sub">{c.sub}</span>
            </span>
          </button>
        ))}
      </nav>
      <div className="set-body">
        {cat === "audio" && <AudioSection />}
        {cat === "eq" && <EqSection />}
        {cat === "appearance" && <AppearanceSection />}
        {cat === "general" && <GeneralSection />}
        {cat === "local" && <LocalSection />}
        {cat === "discord" && <DiscordSection />}
        {cat === "lastfm" && <LastfmSection />}
        {cat === "about" && <AboutSection />}
      </div>
    </div>
  );
}

// --- building blocks ---------------------------------------------------------------

function Group({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="set-group">
      <h2 className="set-group-title">{title}</h2>
      <div className="set-cards">{children}</div>
      {note && <p className="set-note">{note}</p>}
    </section>
  );
}

function Row({ title, desc, children, disabled, stack }: { title: ReactNode; desc?: ReactNode; children?: ReactNode; disabled?: boolean; stack?: boolean }) {
  return (
    <div className={`set-row ${disabled ? "disabled" : ""} ${stack ? "stack" : ""}`}>
      <div className="set-row-text">
        <div className="set-row-title">{title}</div>
        {desc && <div className="set-row-desc">{desc}</div>}
      </div>
      {children !== undefined && <div className="set-row-control">{children}</div>}
    </div>
  );
}

export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      className={`switch ${on ? "on" : ""}`}
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <span className="switch-knob" />
    </button>
  );
}

function Segmented<T extends string | number>({ value, options, onChange, disabled }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className={`segmented ${disabled ? "disabled" : ""}`} role="radiogroup">
      {options.map((o) => (
        <button key={String(o.value)} role="radio" aria-checked={o.value === value} className={o.value === value ? "on" : ""} disabled={disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Range({ value, min, max, step, onChange, disabled, format, ticks }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; disabled?: boolean; format?: (v: number) => string; ticks?: number }) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className={`range ${disabled ? "disabled" : ""}`}>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ "--pct": `${pct}%` } as React.CSSProperties}
      />
      {ticks ? (
        <div className="range-ticks" aria-hidden>
          {Array.from({ length: ticks + 1 }, (_, i) => (
            <i key={i} />
          ))}
        </div>
      ) : null}
      {format && <span className="range-value">{format(value)}</span>}
    </div>
  );
}

function Tile({ icon, label, value, sub }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="set-tile">
      <div className="set-tile-icon">{icon}</div>
      <div className="set-tile-label">{label}</div>
      <div className="set-tile-value">{value}</div>
      {sub && <div className="set-tile-sub">{sub}</div>}
    </div>
  );
}

// --- Audio -------------------------------------------------------------------------------

function useAudio() {
  const a = useStore(audioStore);
  const set = (p: Partial<AudioSettings>) => setAudio(p);
  return { ...a, s: a.settings, set };
}

function EngineNotice() {
  const { s, status, reason } = useAudio();
  const reloadNeeded = !s.engine && status === "active";
  if (reason)
    return (
      <div className="set-banner warn">
        <div>
          <b>Orchard Audio turned itself off.</b> {reason} Normalization, EQ, fades and stereo width need it.
        </div>
        <button className="btn small-btn" onClick={retryEngine}>
          Try again
        </button>
      </div>
    );
  if (reloadNeeded)
    return (
      <div className="set-banner">
        <div>Orchard Audio will turn off after a reload.</div>
        <button className="btn small-btn" onClick={() => location.reload()}>
          Reload now
        </button>
      </div>
    );
  return null;
}

function AudioSection() {
  const { s, set, status, sampleRate, channels, gainDb, loudness, outputLatencyMs, streamType } = useAudio();
  const { devices, deviceId } = useStore(outputStore);
  useEffect(() => void refreshDevices(), []);
  const engineOn = s.engine && status !== "unavailable";
  const needsEngine = !engineOn;
  const target = LOUDNESS_TARGETS.find((t) => t.lufs === s.target);

  return (
    <div className="set-page">
      <h2 className="set-page-title">Audio</h2>
      <div className="set-tiles">
        <Tile icon={<HeadphonesIcon size={15} />} label="Output" value={channels > 2 ? `${channels} channels` : "Stereo"} sub={sampleRate ? `${channels || 2} channels` : "Starts with playback"} />
        <Tile
          icon={<AudioIcon size={15} />}
          label="Sample rate"
          value={sampleRate ? `${(sampleRate / 1000).toFixed(sampleRate % 1000 ? 1 : 0)} kHz` : "—"}
          sub={sampleRate ? `Native match${outputLatencyMs ? ` · ${outputLatencyMs} ms` : ""}` : "Starts with playback"}
        />
        <Tile icon={<EqIcon size={15} />} label="Stream" value={s.quality === "high" ? "256 kbps" : "64 kbps"} sub={streamType ? `${streamName(streamType)} · as received` : "AAC · Apple Music"} />
        <Tile
          icon={<span className={`dot ${status === "active" ? "ok" : status === "unavailable" ? "bad" : ""}`} />}
          label="Orchard Audio"
          value={status === "active" ? "Active" : status === "unavailable" ? "Unavailable" : s.engine ? "Ready" : "Off"}
          sub={status === "active" && s.normalize ? `${gainDb > 0 ? "+" : ""}${gainDb.toFixed(1)} dB${loudness !== null ? ` · song ${loudness.toFixed(1)} LUFS` : ""}` : "Normalization, EQ, fades"}
        />
      </div>
      <EngineNotice />

      <Group title="Output">
        <Row title="Audio output device" desc="Where Orchard plays.">
          <Select ariaLabel="Audio output device" value={deviceId} options={devices.map((d) => ({ value: d.id, label: d.label }))} onChange={setOutputDevice} />
        </Row>
      </Group>

      <Group
        title="Playback"
        note="Apple's web player sends Orchard 256 kbps AAC. The Stream tile above shows the format actually received, and Settings → About → Playback engine shows what this engine can decode. There's no Atmos or Lossless switch because Orchard can't make Apple send those formats yet."
      >
        <Row title="Audio quality" desc="High is Apple Music's best web quality. Data saver uses far less bandwidth.">
          <Segmented
            value={s.quality}
            options={[
              { value: "high", label: "High · 256 kbps" },
              { value: "standard", label: "Data saver · 64" },
            ]}
            onChange={(quality) => set({ quality })}
          />
        </Row>
        <Row title="Orchard Audio" desc="Routes playback through Orchard's audio engine (Web Audio). Needed for normalization, EQ, fades and stereo width. Turning it off takes effect after a reload.">
          <Switch on={s.engine} onChange={(engine) => set({ engine })} label="Orchard Audio" />
        </Row>
      </Group>

      <Group
        title="Mixing"
        note={
          s.overlap
            ? "Orchard plays songs with two players that take turns: while one plays, the other gets the next song ready, so the two can overlap. Both go through Orchard Audio (EQ, normalization, output device). Radio stations still use Apple's single player."
            : "The song fades out, the next one starts the instant it ends (no gap, and silent endings are skipped), and fades in."
        }
      >
        <Row title="Crossfade" desc={s.fade ? (s.overlap ? `The last ${s.fade}s of each song overlap with the start of the next.` : `Fade out the last ${s.fade}s of each song, then fade into the next.`) : "Off"} disabled={needsEngine}>
          <Range value={s.fade} min={0} max={12} step={1} ticks={12} disabled={needsEngine} onChange={(fade) => set({ fade })} format={(v) => (v ? `${v}s` : "Off")} />
        </Row>
        <Row title="Use fades for" desc="Pick where fades happen. E.g. only albums, and keep playlists as they are." disabled={needsEngine || !s.fade} stack>
          <div className="chips">
            {[...FADE_CONTEXTS, { id: "local", label: "Local files" }].map((c) => {
              const on = s.fadeContexts.includes(c.id);
              return (
                <button
                  key={c.id}
                  className={`chip ${on ? "on" : ""}`}
                  disabled={needsEngine || !s.fade}
                  aria-pressed={on}
                  onClick={() => set({ fadeContexts: on ? s.fadeContexts.filter((x) => x !== c.id) : [...s.fadeContexts, c.id] })}
                >
                  {on ? "✓ " : ""}
                  {c.label}
                </button>
              );
            })}
          </div>
        </Row>
        <Row title="Overlap songs" desc="The next song starts while the last one fades out, like Apple Music and Cider. Off: fade out, then fade in." disabled={needsEngine || !s.fade}>
          <Switch on={s.overlap} disabled={needsEngine || !s.fade} onChange={(overlap) => set({ overlap })} label="Overlap songs" />
        </Row>
        <Row title="DJ-style transitions" desc="While two songs overlap, only one has the bass, and the old song thins out as it leaves. Cleaner than two full songs at once. For crossfades of 2s or longer." disabled={needsEngine || !s.fade || !s.overlap}>
          <Switch on={s.djMix} disabled={needsEngine || !s.fade || !s.overlap} onChange={(djMix) => set({ djMix })} label="DJ-style transitions" />
        </Row>
        {s.fade > 0 && <FadeStatusRow settings={s} engineOff={needsEngine} />}
        <Row title="Fade curve" desc={s.fadeCurve === "smooth" ? "Gentle start and finish (S-curve)." : s.fadeCurve === "equal-power" ? "Keeps the level feeling steady for longer, then drops." : "Straight line."} disabled={needsEngine || !s.fade}>
          <Segmented
            value={s.fadeCurve}
            disabled={needsEngine || !s.fade}
            options={[
              { value: "smooth", label: "Smooth" },
              { value: "equal-power", label: "Equal power" },
              { value: "linear", label: "Linear" },
            ]}
            onChange={(fadeCurve) => set({ fadeCurve })}
          />
        </Row>
        <Row title="Skip silent endings" desc="When a song ends with silence (or a long fade to nothing), move on to the next one sooner." disabled={needsEngine}>
          <Switch on={s.trimSilence} disabled={needsEngine} onChange={(trimSilence) => set({ trimSilence })} label="Skip silent endings" />
        </Row>
        <Row title="Smooth pause & skip" desc="A quick fade instead of a hard cut when you pause, resume or skip." disabled={needsEngine}>
          <Switch on={s.smoothSkip} disabled={needsEngine} onChange={(smoothSkip) => set({ smoothSkip })} label="Smooth pause and skip" />
        </Row>
      </Group>

      <Group title="Volume" note="Loudness is measured live (ITU-R BS.1770 / EBU R128) and remembered per song, so songs you've played before start at the right level immediately.">
        <Row title="Audio normalization" desc="Brings every song to the same loudness: quiet tracks are boosted (up to +12 dB) and loud ones turned down." disabled={needsEngine}>
          <Switch on={s.normalize} disabled={needsEngine} onChange={(normalize) => set({ normalize })} label="Audio normalization" />
        </Row>
        <Row title="Loudness target" desc={`${s.target} LUFS${target ? ` · ${target.note}` : ""}`} disabled={needsEngine || !s.normalize}>
          <div className="target-picker">
            <Range value={s.target} min={-20} max={-6} step={1} ticks={14} disabled={needsEngine || !s.normalize} onChange={(t) => set({ target: t })} />
            <div className="chips">
              {LOUDNESS_TARGETS.map((t) => (
                <button key={t.lufs} className={`chip ${s.target === t.lufs ? "on" : ""}`} disabled={needsEngine || !s.normalize} onClick={() => set({ target: t.lufs })} title={t.note}>
                  {t.label} {t.lufs}
                </button>
              ))}
            </div>
          </div>
        </Row>
        <Row title="Peak protection" desc="A transparent limiter stops boosted songs from clipping. Always on with Orchard Audio." disabled={needsEngine}>
          <span className={`pill ${engineOn ? "ok" : ""}`}>{engineOn ? "On" : "Off"}</span>
        </Row>
        <Row title="Exponential volume curve" desc="Spends more of the slider on quiet levels, for finer control at low volume.">
          <Switch on={s.curve} onChange={(curve) => set({ curve })} label="Exponential volume curve" />
        </Row>
      </Group>
    </div>
  );
}

// --- EQ ----------------------------------------------------------------------------------

function EqSection() {
  const { s, set, status } = useAudio();
  const needsEngine = !(s.engine && status !== "unavailable");
  const fmtBand = (f: number) => (f >= 1000 ? `${f / 1000}k` : String(f));
  const setBand = (i: number, v: number) => {
    const eqGains = [...s.eqGains];
    eqGains[i] = v;
    set({ eqGains, eqPreset: "Custom", eqOn: true });
  };
  return (
    <div className="set-page">
      <h2 className="set-page-title">Equalizer</h2>
      <EngineNotice />
      <HeadphoneCorrection disabled={needsEngine} />
      <Group title="Equalizer">
        <Row title="Enable equalizer" desc="10-band EQ. Boosts are balanced with an automatic pre-amp so nothing clips." disabled={needsEngine}>
          <Switch on={s.eqOn} disabled={needsEngine} onChange={(eqOn) => set({ eqOn })} label="Equalizer" />
        </Row>
        <Row title="Preset" disabled={needsEngine}>
          <Select
            ariaLabel="EQ preset"
            value={EQ_PRESETS[s.eqPreset] ? s.eqPreset : "Custom"}
            disabled={needsEngine}
            options={[...Object.keys(EQ_PRESETS).map((p) => ({ value: p, label: p })), ...(EQ_PRESETS[s.eqPreset] ? [] : [{ value: "Custom", label: "Custom" }])]}
            onChange={(p) => {
              if (EQ_PRESETS[p]) set({ eqPreset: p, eqGains: EQ_PRESETS[p], eqOn: true });
            }}
          />
        </Row>
        <div className={`eq ${!s.eqOn || needsEngine ? "off" : ""}`}>
          {EQ_BANDS.map((f, i) => (
            <label key={f} className="eq-band">
              <span className="eq-db">{(s.eqGains[i] > 0 ? "+" : "") + (s.eqGains[i] ?? 0).toFixed(1)}</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={s.eqGains[i] ?? 0}
                disabled={needsEngine}
                onChange={(e) => setBand(i, Number(e.target.value))}
                onDoubleClick={() => setBand(i, 0)}
                aria-label={`${fmtBand(f)} Hz`}
              />
              <span className="eq-freq">{fmtBand(f)}</span>
            </label>
          ))}
        </div>
      </Group>

      <Group title="Stereo">
        <Row title="Stereo width" desc={s.width === 0 ? "Mono: both ears get the same mix (handy with one earbud)." : s.width === 1 ? "Normal" : s.width > 1 ? "Wider than the original mix" : "Narrower than the original mix"} disabled={needsEngine}>
          <Range value={s.width} min={0} max={1.6} step={0.1} ticks={8} disabled={needsEngine} onChange={(width) => set({ width: Math.round(width * 10) / 10 })} format={(v) => (v === 0 ? "Mono" : `${Math.round(v * 100)}%`)} />
        </Row>
        <Row title="Headphone crossfeed" desc={s.crossfeed ? "Blends a little of each side into the other ear, like listening on speakers. Less fatiguing for hard-panned mixes on headphones." : "Off"} disabled={needsEngine}>
          <Range value={s.crossfeed} min={0} max={1} step={0.1} ticks={10} disabled={needsEngine} onChange={(crossfeed) => set({ crossfeed: Math.round(crossfeed * 10) / 10 })} format={(v) => (v ? `${Math.round(v * 100)}%` : "Off")} />
        </Row>
      </Group>

      <Group title="Speed">
        <Row title="Playback speed control" desc="Slowed or sped-up listening.">
          <Switch on={s.speedControl} onChange={(speedControl) => set({ speedControl })} label="Playback speed control" />
        </Row>
        <Row title="Speed" desc={s.keepPitch ? "Pitch stays the same." : "Pitch follows the speed (nightcore / slowed)."} disabled={!s.speedControl}>
          <Range value={s.speed} min={0.5} max={1.5} step={0.05} ticks={10} disabled={!s.speedControl} onChange={(speed) => set({ speed: Math.round(speed * 100) / 100 })} format={(v) => `${v.toFixed(2)}×`} />
        </Row>
        <Row title="Keep original pitch" disabled={!s.speedControl}>
          <Switch on={s.keepPitch} disabled={!s.speedControl} onChange={(keepPitch) => set({ keepPitch })} label="Keep original pitch" />
        </Row>
      </Group>
    </div>
  );
}

// --- Appearance -------------------------------------------------------------------------

function AppearanceSection() {
  const { settings: a } = useStore(appearanceStore);
  const [accent, setAccent] = useState(loadSetting("accent", ACCENTS[0]));
  return (
    <div className="set-page">
      <h2 className="set-page-title">Appearance</h2>
      <Group title="Color">
        <Row title="Accent color" desc="Highlights, the play button and toggles.">
          <div className="swatches">
            {ACCENTS.map((c) => (
              <button
                key={c}
                className={`swatch ${c === accent ? "on" : ""}`}
                style={{ background: c }}
                aria-label={`Accent ${c}`}
                onClick={() => {
                  setAccent(c);
                  saveSetting("accent", c);
                  applyAccent(c);
                }}
              />
            ))}
          </div>
        </Row>
        <Row title="Ambient color" desc="The background glows with colors from the artwork of what's playing.">
          <Switch on={a.ambient} onChange={(ambient) => setAppearance({ ambient })} label="Ambient color" />
        </Row>
        <Row title="Glow intensity" disabled={!a.ambient}>
          <Range value={a.intensity} min={0.2} max={1} step={0.05} disabled={!a.ambient} onChange={(intensity) => setAppearance({ intensity })} format={(v) => `${Math.round(v * 100)}%`} />
        </Row>
        <Row title="Artwork behind headers" desc="A soft, blurred copy of the artwork behind album and playlist headers.">
          <Switch on={a.heroBlur} onChange={(heroBlur) => setAppearance({ heroBlur })} label="Artwork behind headers" />
        </Row>
      </Group>
      <Group title="Layout">
        <Row title="Song rows" desc="Compact hides the artist line under each song title.">
          <Segmented
            value={a.density}
            options={[
              { value: "comfortable", label: "Comfortable" },
              { value: "compact", label: "Compact" },
            ]}
            onChange={(density) => setAppearance({ density })}
          />
        </Row>
      </Group>
    </div>
  );
}

// --- General / About ---------------------------------------------------------------------

function GeneralSection() {
  const authorized = useStoreSelector(playerStore, (s) => s.authorized);
  const [appleUi, setAppleUi] = useState(isAppleUiVisible());
  const strategy = loadSetting<string | null>("queueStrategy", null);
  return (
    <div className="set-page">
      <h2 className="set-page-title">General</h2>
      <PlaybackGroup />
      <DesktopGroup />
      <Group title="Account">
        <Row title="Apple Music" desc={authorized ? "Signed in" : "Not signed in"}>
          {authorized && (
            <button className="btn small-btn" onClick={() => void signOut()}>
              Sign out
            </button>
          )}
        </Row>
      </Group>
      <Group title="Debugging">
        <Row title="Queue method" desc={`Which MusicKit queue format worked last: ${strategy ?? "not used yet"}`}>
          <button className="btn small-btn" onClick={() => saveSetting("queueStrategy", null)}>
            Reset
          </button>
        </Row>
        <Row title="Show Apple Music page" desc="Reveals the underlying music.apple.com UI (Ctrl+Shift+A).">
          <Switch
            on={appleUi}
            onChange={(v) => {
              setAppleUi(v);
              setAppleUiVisible(v);
            }}
            label="Show Apple Music page"
          />
        </Row>
        <Row title="Developer tools" desc="Console logs are prefixed with [orchard] (Ctrl+Shift+I).">
          <button className="btn small-btn" onClick={() => native.toggleDevTools()}>
            Open
          </button>
        </Row>
      </Group>
    </div>
  );
}

function AboutSection() {
  const status = native.status();
  return (
    <div className="set-page">
      <h2 className="set-page-title">About</h2>
      <Group title="Orchard">
        <Row title="Widevine DRM" desc={status.widevine.ok ? "Ready" : `Unavailable: ${status.widevine.detail}`}>
          <span className={`pill ${status.widevine.ok ? "ok" : "bad"}`}>{status.widevine.ok ? "OK" : "Missing"}</span>
        </Row>
        <Row title="Version" desc={`Orchard ${status.version} · Electron ${status.electron} · Chromium ${status.chrome} · ${status.platform}`} />
        <MemoryRow />
      </Group>
      <Updates />
      <ConnectionCheck />
      <EngineCheck />
      <Troubleshooting />
    </div>
  );
}

function Updates() {
  const u = useStore(updateStore);
  const busy = u.phase === "checking" || u.phase === "downloading" || u.phase === "installing";
  const percent = u.percent ?? 0;
  const status =
    u.phase === "unsupported"
      ? "Updates apply to the installed app. This copy is run from the source code."
      : u.phase === "checking"
        ? "Checking…"
        : u.phase === "latest"
          ? "You have the latest version."
          : u.phase === "available"
            ? `Orchard ${u.version} is available.`
            : u.phase === "downloading"
              ? `Downloading Orchard ${u.version}… ${percent}%`
              : u.phase === "ready"
                ? `Orchard ${u.version} is downloaded. Restart to update now, or it installs when you quit.`
                : u.phase === "installing"
                  ? "Restarting to update…"
                  : "Orchard checks GitHub for a new version every few hours.";
  return (
    <Group title="Updates">
      <Row title={`Orchard ${u.current}`} desc={<span role="status">{status}</span>}>
        {u.phase === "unsupported" || u.phase === "downloading" ? undefined : u.phase === "ready" || u.phase === "installing" ? (
          <button className="btn btn-primary small-btn" onClick={installUpdate} disabled={busy}>
            Restart and update
          </button>
        ) : u.phase === "available" ? (
          <button className="btn btn-primary small-btn" onClick={downloadUpdate}>
            Download
          </button>
        ) : (
          <button className="btn small-btn" onClick={checkForUpdate} disabled={busy}>
            Check for updates
          </button>
        )}
      </Row>
      {u.phase === "downloading" && (
        <div className="set-row">
          <div className="update-bar" role="progressbar" aria-label="Download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <i style={{ width: `${percent}%` }} />
          </div>
        </div>
      )}
      {u.error && (
        <div className="set-row">
          <div className="set-row-desc" role="status">
            {u.error}
          </div>
          {u.phase === "available" && (
            <div className="set-row-control">
              <button className="btn small-btn" onClick={checkForUpdate}>
                Check again
              </button>
            </div>
          )}
        </div>
      )}
      {u.version && u.notes && (
        <Row title={`What's new in ${u.version}`} stack>
          <div className="update-notes" tabIndex={0}>
            {u.notes}
          </div>
        </Row>
      )}
    </Group>
  );
}

/** Memory in use, updated every few seconds while this page is open. */
function MemoryRow() {
  const [use, setUse] = useState<Awaited<ReturnType<NonNullable<typeof native.memory>>>>(null);
  useEffect(() => {
    if (!native.memory) return;
    let alive = true;
    const read = () => void native.memory!().then((m) => alive && m && setUse(m), () => {});
    read();
    const t = setInterval(read, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  if (!use) return null;
  return (
    <Row title="Memory" desc={`Page ${use.page} MB · Graphics ${use.graphics} MB · App ${use.app} MB`}>
      <span className="pill">{use.total} MB</span>
    </Row>
  );
}

const CHECK_HOSTS: { host: string; label: string }[] = [
  { host: "amp-api.music.apple.com", label: "Library & catalog" },
  { host: "play.itunes.apple.com", label: "Song licenses (DRM)" },
  { host: "aod-ssl.itunes.apple.com", label: "Audio streams" },
  { host: "universal-activity-service.itunes.apple.com", label: "Play reporting" },
  { host: "is1-ssl.mzstatic.com", label: "Artwork" },
];
type CheckResult = { ms: number | null; error?: string };

async function timeHost(host: string): Promise<CheckResult> {
  const ctrl = new AbortController();
  const t0 = performance.now();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    await fetch(`https://${host}/?orchard-check=${Date.now()}`, { mode: "no-cors", cache: "no-store", signal: ctrl.signal });
    return { ms: Math.round(performance.now() - t0) };
  } catch (err) {
    return { ms: null, error: ctrl.signal.aborted ? "timed out (8s)" : err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/** Times a request to each Apple server Orchard needs, to tell a network problem from an app problem. */
function ConnectionCheck() {
  const [results, setResults] = useState<Record<string, CheckResult> | null>(null);
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    setResults({});
    await Promise.all(
      CHECK_HOSTS.map(async ({ host }) => {
        const r = await timeHost(host);
        setResults((prev) => ({ ...(prev ?? {}), [host]: r }));
      })
    );
    setRunning(false);
  };
  const bad = results ? Object.values(results).filter((r) => r.ms === null || r.ms > 2000).length : 0;
  return (
    <Group
      title="Connection check"
      note={
        results && !running
          ? bad
            ? "Some of Apple's servers are slow or unreachable from this PC. That causes slow starts and songs stopping mid-way. Common causes: a VPN, a firewall or antivirus filtering traffic, ad-blocking DNS (Pi-hole, NextDNS) blocking Apple hosts, or weak Wi-Fi."
            : "All of Apple's servers answered quickly. If playback still stalls, send the console log."
          : "Times a request to each Apple server Orchard needs to play music."
      }
    >
      <Row title="Apple Music servers" desc={running ? "Checking…" : results ? (bad ? `${bad} problem${bad === 1 ? "" : "s"} found` : "All good") : "Not run yet"}>
        <button className="btn small-btn" onClick={() => void run()} disabled={running}>
          {running ? "Checking…" : results ? "Run again" : "Run check"}
        </button>
      </Row>
      {results &&
        CHECK_HOSTS.map(({ host, label }) => {
          const r = results[host];
          const state = !r ? "…" : r.ms === null ? "bad" : r.ms > 2000 ? "warn" : "ok";
          return (
            <Row key={host} title={label} desc={host}>
              <span className={`pill ${state === "ok" ? "ok" : state === "…" ? "" : "bad"}`}>{!r ? "…" : r.ms === null ? r.error : `${r.ms} ms`}</span>
            </Row>
          );
        })}
    </Group>
  );
}

/** Library status, plus the two resets (see state/reset.ts). */
function Troubleshooting() {
  const lib = useStore(libraryStore);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      console.error("[orchard] reset failed", err);
      setBusy(false);
    }
  };
  const status = lib.refreshing
    ? "Checking…"
    : lib.error
      ? `Apple Music refused the last request: ${lib.error}`
      : lib.loaded
        ? `${lib.playlists.length} playlists loaded`
        : "Not loaded yet";
  return (
    <Group title="Troubleshooting" note="If your playlists or library look wrong or empty, try Reload library data first. Reset everything is the bigger hammer: you'll sign in to Apple Music again.">
      <Row title="Your library" desc={status}>
        <button className="btn small-btn" onClick={() => void loadPlaylists().catch(() => {})} disabled={lib.refreshing}>
          Check again
        </button>
      </Row>
      <Row title="Reload library data" desc="Throws away Orchard's saved copies of your playlists, albums, Home shelves and Friends, then loads them fresh from Apple Music. Nothing else changes.">
        <button className="btn small-btn" disabled={busy} onClick={() => void run(reloadLibraryData)}>
          Reload
        </button>
      </Row>
      <Row title="Reset everything" desc="Also signs you out and clears Apple Music's stored data and cookies in Orchard, then restarts it so you sign in fresh. Kept: Orchard's settings, your Listen List, New releases, your queue and loudness data.">
        <button
          className="btn small-btn btn-danger"
          disabled={busy}
          onClick={async () => {
            const ok = await confirmDialog({
              title: "Reset everything?",
              message: "Orchard will sign you out of Apple Music, clear Apple Music's stored data and cookies, and reload. You'll need to sign in again. Your Orchard settings, Listen List, New releases, queue and loudness data are kept. Your Apple Music library itself isn't touched.",
              confirmLabel: "Reset and sign out",
              danger: true,
            });
            if (ok) void run(resetEverything);
          }}
        >
          Reset…
        </button>
      </Row>
    </Group>
  );
}

function PlaybackGroup() {
  const p = useStore(playbackPrefsStore);
  return (
    <Group title="Playback">
      <Row title="Autoplay" desc="When your queue runs out, keep going with similar music (a station based on the last song).">
        <Switch on={p.autoplay} onChange={(autoplay) => setPlaybackPrefs({ autoplay })} label="Autoplay" />
      </Row>
      <Row title="Resume where you left off" desc="Reopen Orchard with your last queue, paused at the same spot.">
        <Switch on={p.resume} onChange={(resume) => setPlaybackPrefs({ resume })} label="Resume where you left off" />
      </Row>
      <Row title="Song notifications" desc="A small Windows notification when the song changes while Orchard is in the background.">
        <Switch on={p.notifications} onChange={(notifications) => setPlaybackPrefs({ notifications })} label="Song notifications" />
      </Row>
    </Group>
  );
}

function DesktopGroup() {
  const [prefs, setPrefs] = useState<DesktopPrefs | null>(null);
  useEffect(() => {
    void native.prefs?.get().then(setPrefs);
  }, []);
  if (!native.prefs || !prefs) return null;
  const set = (patch: Partial<DesktopPrefs>) => void native.prefs!.set(patch).then(setPrefs);
  return (
    <Group title="Desktop" note="Orchard also lives in the system tray (bottom-right of the taskbar): click it to show the window, right-click for play/pause and skip.">
      <Row title="Start with Windows" desc="Open Orchard when you sign in to Windows.">
        <Switch on={prefs.startWithWindows} onChange={(startWithWindows) => set({ startWithWindows })} label="Start with Windows" />
      </Row>
      <Row title="Start hidden in the tray" desc="When starting with Windows, don't show the window until you click the tray icon." disabled={!prefs.startWithWindows}>
        <Switch on={prefs.startMinimized} disabled={!prefs.startWithWindows} onChange={(startMinimized) => set({ startMinimized, closeToTray: startMinimized || prefs.closeToTray })} label="Start hidden" />
      </Row>
      <Row title="Close to tray" desc="Closing the window keeps the music playing in the tray. Quit from the tray menu.">
        <Switch on={prefs.closeToTray} onChange={(closeToTray) => set({ closeToTray })} label="Close to tray" />
      </Row>
    </Group>
  );
}

function LocalSection() {
  const st = useStore(localStore);
  useEffect(() => void loadLocal(), []);
  if (!st.available) return <div className="set-page">Local files need the Orchard desktop app.</div>;
  return (
    <div className="set-page">
      <h2 className="set-page-title">Local Files</h2>
      <Group title="Your music folders" note="Orchard plays these files itself, in their original quality (FLAC and WAV stay lossless). Lyrics come from a .lrc file next to the song, or LRCLIB. ALAC and AIFF can't be decoded here; import those to Apple Music.">
        {st.folders.map((f) => (
          <Row key={f} title={f.split(/[\\/]/).filter(Boolean).pop() ?? f} desc={f}>
            <button className="btn small-btn" onClick={() => void removeFolder(f)}>
              Remove
            </button>
          </Row>
        ))}
        <Row title={st.folders.length ? "Add another folder" : "Add a folder"} desc={st.scanning ? `Scanning… ${st.progress.done}/${st.progress.total}` : `${st.tracks.length} songs found`}>
          <div className="set-row-control">
            <button className="btn small-btn" onClick={() => void rescan()} disabled={st.scanning || !st.folders.length}>
              Rescan
            </button>
            <button className="btn small-btn btn-primary" onClick={() => void addFolder()}>
              Add Folder
            </button>
          </div>
        </Row>
      </Group>
      <Group
        title="Import to Apple Music"
        note="Drag songs onto Orchard (or use “Import to Apple Music” on Local Files) and Orchard copies them into this folder. The Apple Music app, when it's running, imports them and, with Sync Library on, uploads them so they appear in Orchard and on your other devices."
      >
        <Row title="Apple Music's auto-add folder" desc={st.importFolder ?? "Not found yet"}>
          <div className="set-row-control">
            <button className="btn small-btn" onClick={() => void ensureImportFolder(false)}>
              Find
            </button>
            <button
              className="btn small-btn"
              onClick={async () => {
                const picked = await native.local?.pickImportFolder();
                if (picked) setImportFolder(picked);
              }}
            >
              Choose…
            </button>
          </div>
        </Row>
      </Group>
    </div>
  );
}

function DiscordSection() {
  const d = useStore(discordStore);
  const [id, setId] = useState(d.clientId);
  const valid = /^\d{15,22}$/.test(id.trim());
  return (
    <div className="set-page">
      <h2 className="set-page-title">Discord</h2>
      <Group
        title="Rich Presence"
        note={
          <>
            Discord needs an “application” to show a status, and each app shows its own name. Create one (free, a minute): open{" "}
            <button className="link accent" onClick={() => native.openExternal("https://discord.com/developers/applications")}>
              discord.com/developers/applications
            </button>{" "}
            → New Application → name it what you'd like your status to say (e.g. “Apple Music”) → copy the Application ID here. The Discord desktop app
            must be running.
          </>
        }
      >
        <Row title="Show what you're listening to" desc="Song, artist, album art and a progress bar on your Discord profile. Clears while paused.">
          <Switch on={d.enabled} disabled={!valid && !d.enabled} onChange={(enabled) => setDiscord({ enabled, clientId: id.trim() })} label="Discord Rich Presence" />
        </Row>
        <Row title="Application ID" desc={valid ? "Looks good." : "A long number from the Discord developer portal."}>
          <input className="text-input" value={id} placeholder="e.g. 123456789012345678" onChange={(e) => setId(e.target.value)} onBlur={() => valid && setDiscord({ clientId: id.trim() })} spellCheck={false} />
        </Row>
        <Row title="“Listen on Apple Music” button" desc="Adds a button to your status that opens the song on Apple Music.">
          <Switch on={d.showButton} onChange={(showButton) => setDiscord({ showButton })} label="Listen button" />
        </Row>
      </Group>
    </div>
  );
}

/** What this playback engine can decode, which decides what Apple's player offers it. */
function EngineCheck() {
  const [rows, setRows] = useState<{ name: string; ok: boolean; note: string }[] | null>(null);
  useEffect(() => {
    const mse = (t: string) => {
      try {
        return typeof MediaSource !== "undefined" && MediaSource.isTypeSupported(t);
      } catch {
        return false;
      }
    };
    const drm = async (ks: string, codec: string) => {
      try {
        await navigator.requestMediaKeySystemAccess(ks, [{ initDataTypes: ["cenc"], audioCapabilities: [{ contentType: codec }] }]);
        return true;
      } catch {
        return false;
      }
    };
    void (async () => {
      setRows([
        { name: "AAC (Apple Music's web streams)", ok: mse('audio/mp4; codecs="mp4a.40.2"'), note: "What Orchard plays from Apple Music." },
        { name: "Dolby Digital Plus / Atmos (E-AC-3)", ok: mse('audio/mp4; codecs="ec-3"'), note: "Needed before Apple's player would offer Dolby Atmos." },
        { name: "Apple Lossless (ALAC)", ok: mse('audio/mp4; codecs="alac"'), note: "Needed for lossless streams." },
        { name: "FLAC (your local files)", ok: mse('audio/mp4; codecs="flac"') || !!document.createElement("audio").canPlayType("audio/flac"), note: "Lossless local playback." },
        { name: "Widevine DRM", ok: await drm("com.widevine.alpha", 'audio/mp4; codecs="mp4a.40.2"'), note: "The copy protection Orchard uses for Apple Music." },
        { name: "PlayReady DRM", ok: await drm("com.microsoft.playready.recommendation", 'audio/mp4; codecs="mp4a.40.2"'), note: "Microsoft's DRM (Edge / WebView2 only)." },
      ]);
    })();
  }, []);
  if (!rows) return null;
  return (
    <Group
      title="Playback engine"
      note={
        `Apple's web player decides which format to send. ${
          rows[1].ok ? "This engine can decode Dolby Digital Plus, so decoding isn't what's holding Atmos back. " : "This engine can't decode Dolby Digital Plus (E-AC-3), which Atmos needs. "
        }Format Apple is actually sending right now: ${streamName(audioStore.get().streamType)}.`
      }
    >
      {rows.map((r) => (
        <Row key={r.name} title={r.name} desc={r.note}>
          <span className={`pill ${r.ok ? "ok" : "bad"}`}>{r.ok ? "Supported" : "Not supported"}</span>
        </Row>
      ))}
    </Group>
  );
}

function LastfmSection() {
  const l = useStore(lastfmStore);
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"" | "connecting" | "waiting">("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => void refreshLastfm(), []);
  if (!l.available || !native.lastfm) return <div className="set-page">Last.fm needs the Orchard desktop app.</div>;
  const lf = native.lastfm;
  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(e));
    }
    await refreshLastfm();
  };
  const { configured, connected, user } = l.status;
  return (
    <div className="set-page">
      <h2 className="set-page-title">Last.fm</h2>
      {err && <div className="set-banner warn">{err}</div>}
      {!connected && (
        <Group
          title="1 · Your Last.fm API key"
          note={
            <>
              Last.fm gives every app its own free key. Open{" "}
              <button className="link accent" onClick={() => native.openExternal("https://www.last.fm/api/account/create")}>
                last.fm/api/account/create
              </button>
              , sign in, enter any application name (e.g. “Orchard”), leave the callback URL empty, and submit. Paste the <b>API key</b> and{" "}
              <b>Shared secret</b> here. The secret stays in Orchard's data folder and is never sent anywhere but Last.fm.
            </>
          }
        >
          <Row title="API key" desc={configured ? `Saved (${l.status.apiKey.slice(0, 6)}…). Paste a new one to replace it.` : "32 characters"}>
            <input className="text-input" value={key} onChange={(e) => setKey(e.target.value)} placeholder={configured ? "••••••••" : "API key"} spellCheck={false} />
          </Row>
          <Row title="Shared secret">
            <input className="text-input" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Shared secret" spellCheck={false} />
          </Row>
          <Row title="Save">
            <button
              className="btn small-btn btn-primary"
              disabled={!/^[0-9a-f]{32}$/i.test(key.trim()) || !/^[0-9a-f]{32}$/i.test(secret.trim())}
              onClick={() =>
                void run(async () => {
                  await lf.configure(key, secret);
                  setKey("");
                  setSecret("");
                })
              }
            >
              Save key
            </button>
          </Row>
        </Group>
      )}
      {configured && !connected && (
        <Group title="2 · Connect your account" note="Orchard opens Last.fm in your browser. Click “Yes, allow access”, come back, and press Finish.">
          <Row title="Connect" desc={busy === "waiting" ? "Approve Orchard in your browser, then press Finish." : "Opens Last.fm in your browser."}>
            <div className="set-row-control">
              <button className="btn small-btn" onClick={() => void run(async () => (setBusy("connecting"), await lf.begin(), setBusy("waiting")))}>
                {busy === "waiting" ? "Open again" : "Connect"}
              </button>
              <button className="btn small-btn btn-primary" disabled={busy !== "waiting"} onClick={() => void run(async () => (await lf.finish(), setBusy("")))}>
                Finish
              </button>
            </div>
          </Row>
        </Group>
      )}
      {connected && (
        <>
          <Group title="Account">
            <Row title={`Connected as ${user}`} desc={`${l.scrobbled.toLocaleString()} scrobbled from Orchard${l.queued ? ` · ${l.queued} waiting to send` : ""}${l.lastError ? ` · last error: ${l.lastError}` : ""}`}>
              <div className="set-row-control">
                <button className="btn small-btn" onClick={() => native.openExternal(`https://www.last.fm/user/${encodeURIComponent(user ?? "")}`)}>
                  Profile
                </button>
                <button className="btn small-btn" onClick={() => void run(() => lf.disconnect())}>
                  Disconnect
                </button>
              </div>
            </Row>
          </Group>
          <Group title="Scrobbling" note="A song is scrobbled after you've listened to half of it or 4 minutes (Last.fm's rule); skipping ahead doesn't count. Offline scrobbles are kept and sent later.">
            <Row title="Scrobble what I play" desc="Apple Music and local files. “Now playing” shows on your profile too.">
              <Switch on={l.settings.enabled} onChange={(enabled) => setLastfmSettings({ enabled })} label="Scrobble" />
            </Row>
            <Row title="Main artist only" desc="“Kanye West, Travis Scott” scrobbles as “Kanye West”, so plays land on the right artist page.">
              <Switch on={l.settings.mainArtistOnly} onChange={(mainArtistOnly) => setLastfmSettings({ mainArtistOnly })} label="Main artist only" />
            </Row>
            <Row title="Sync loves" desc="Loving a song in Orchard loves it on Last.fm too.">
              <Switch on={l.settings.loveSync} onChange={(loveSync) => setLastfmSettings({ loveSync })} label="Sync loves" />
            </Row>
          </Group>
        </>
      )}
    </div>
  );
}

// --- Headphone correction (AutoEQ) ------------------------------------------------------

let autoEqIndex: AutoEqEntry[] | null = null;
async function fetchText(url: string): Promise<string> {
  if (native.fetchText) return native.fetchText(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

function HeadphoneCorrection({ disabled }: { disabled: boolean }) {
  const { s, set } = useAudio();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState<AutoEqEntry[] | null>(autoEqIndex);
  const [status, setStatus] = useState<string | null>(null);
  const [paste, setPaste] = useState(false);
  const [pasted, setPasted] = useState("");

  const loadIndex = async () => {
    if (autoEqIndex) return;
    setStatus("Loading the AutoEQ headphone list…");
    try {
      autoEqIndex = parseAutoEqIndex(await fetchText(`${AUTOEQ_RAW}/INDEX.md`));
      setIndex(autoEqIndex);
      setStatus(autoEqIndex.length ? null : "The headphone list came back empty. You can paste a ParametricEQ.txt instead.");
    } catch (err) {
      setStatus(`Couldn't load the headphone list (${err instanceof Error ? err.message : String(err)}). You can paste a ParametricEQ.txt instead.`);
    }
  };
  const q = query.trim().toLowerCase();
  const results = q && index ? index.filter((e) => e.name.toLowerCase().includes(q)).slice(0, 12) : [];
  const estimates = q.length >= 3 ? ESTIMATED_PROFILES.filter((p) => p.name.toLowerCase().includes(q) || p.aliases.some((a) => a.includes(q) || q.includes(a))) : [];

  const choose = async (e: AutoEqEntry) => {
    setStatus(`Loading ${e.name}…`);
    try {
      const p = parseParametricEq(await fetchText(autoEqProfileUrl(e)), e.name);
      if (!p) throw new Error("no filters in the file");
      set({ correction: { ...p, source: e.source }, correctionOn: true });
      setQuery("");
      setStatus(null);
    } catch (err) {
      setStatus(`Couldn't load that profile: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <Group
      title="Headphone correction"
      note={
        <>
          Profiles from the open AutoEQ project, which measures thousands of headphones and computes an EQ that brings each one to a neutral, research-based target
          (the same idea as CiderAudio Expanded's headphone presets, for far more models). Applied before your own EQ.
        </>
      }
    >
      <Row title={s.correction ? s.correction.name : "Your headphones"} desc={s.correction ? `${s.correction.filters.length} filters · pre-amp ${s.correction.preamp} dB${s.correction.source ? (s.correction.source.startsWith("estimate") ? ` · ${s.correction.source}` : ` · measured by ${s.correction.source}`) : ""}` : "Search for your model to load its correction."} disabled={disabled}>
        <div className="set-row-control">
          {s.correction && <Switch on={s.correctionOn} disabled={disabled} onChange={(correctionOn) => set({ correctionOn })} label="Headphone correction" />}
          {s.correction && (
            <button className="btn small-btn" disabled={disabled} onClick={() => set({ correction: null, correctionOn: false })}>
              Remove
            </button>
          )}
        </div>
      </Row>
      <Row title="Find headphones" desc={status ?? (index ? `${index.length.toLocaleString()} models` : "e.g. “WH-1000XM5”, “AirPods Max”, “HD 600”")} disabled={disabled} stack>
        <div className="hp-search">
          <input className="text-input" value={query} disabled={disabled} onFocus={() => void loadIndex()} onChange={(e) => setQuery(e.target.value)} placeholder="Search headphones…" spellCheck={false} />
          <button className="link muted small" onClick={() => setPaste((v) => !v)}>
            {paste ? "Hide" : "or paste a ParametricEQ.txt"}
          </button>
        </div>
        {estimates.length > 0 && (
          <div className="hp-results">
            {estimates.map(({ aliases: _a, basis, ...p }) => (
              <button
                key={p.name}
                className="hp-result"
                title={basis}
                onClick={() => {
                  set({ correction: p, correctionOn: true });
                  setQuery("");
                  setStatus("AutoEQ has no measurement for this model, so this is a gentle estimate from reviews (hover the result for details).");
                }}
              >
                <span>{p.name}</span>
                <span className="muted small">estimated, not measured</span>
              </button>
            ))}
          </div>
        )}
        {results.length > 0 && (
          <div className="hp-results">
            {results.map((e) => (
              <button key={`${e.path}`} className="hp-result" onClick={() => void choose(e)}>
                <span>{e.name}</span>
                <span className="muted small">{e.source}</span>
              </button>
            ))}
          </div>
        )}
        {paste && (
          <div className="hp-paste">
            <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder={"Preamp: -6.2 dB\nFilter 1: ON LSC Fc 105 Hz Gain 7.0 dB Q 0.71\n…"} spellCheck={false} />
            <button
              className="btn small-btn btn-primary"
              disabled={!parseParametricEq(pasted)}
              onClick={() => {
                const p = parseParametricEq(pasted, "Custom profile");
                if (p) set({ correction: p, correctionOn: true });
                setPaste(false);
              }}
            >
              Use this profile
            </button>
          </div>
        )}
      </Row>
    </Group>
  );
}

/** Live answer to "will the next song fade?": where you're playing from, and the last fade. */
function FadeStatusRow({ settings: s, engineOff }: { settings: AudioSettings; engineOff: boolean }) {
  const f = useStore(fadeStatusStore);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);
  const label = [...FADE_CONTEXTS, { id: "local", label: "Local files" }].find((c) => c.id === f.context)?.label ?? "Everything else";
  const on = s.fadeContexts.includes(f.context);
  const ago = f.lastFadeAt ? Math.round((Date.now() - f.lastFadeAt) / 60_000) : null;
  const status = engineOff
    ? "Fades need Orchard Audio, which is off."
    : on
      ? `Playing from: ${label}. The next song change will crossfade.`
      : `Playing from: ${label}. Fades are off for ${label.toLowerCase()}, so songs won't fade. Turn on “${label}” above.`;
  const how = f.lastMode === "overlap" ? "overlapped" : f.lastMode === "fade" ? "faded out, then in" : "";
  const last = f.lastFadeAt ? `Last crossfade: ${f.lastFadeSeconds}s${how ? `, ${how}` : ""}, ${ago === 0 ? "just now" : `${ago} min ago`}.` : "No crossfade yet since Orchard started.";
  const issue = s.overlap && f.overlapIssue && on ? ` The last song couldn't overlap: ${f.overlapIssue}.` : "";
  return <Row title="Right now" desc={`${status} ${last}${issue}`} />;
}
