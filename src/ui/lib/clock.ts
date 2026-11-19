/**
 * A smooth playback clock for lyrics.
 *
 * MusicKit's `currentPlaybackTime` only moves in whole seconds, which made
 * the word highlight sit still for a second and then jump. We prefer the
 * media element's own `currentTime` (precise), and otherwise interpolate
 * between MusicKit's ticks with the wall clock: every time the reported
 * second changes, the true time is right at that boundary, so we re-anchor
 * there and count forward until the next tick.
 */
export class SmoothClock {
  private anchorT = 0;
  private anchorAt = 0;
  private lastReported = Number.NaN;
  private playing = false;
  private lastOut = 0;

  reset(): void {
    this.lastReported = Number.NaN;
    this.lastOut = 0;
  }

  /**
   * @param reported MusicKit's time (may be whole seconds)
   * @param playing  whether audio is advancing
   * @param now      performance.now()
   * @param precise  the media element's currentTime, if available
   */
  sample(reported: number, playing: boolean, now: number, precise?: number): number {
    if (!Number.isFinite(reported)) reported = 0;
    if (precise !== undefined && Number.isFinite(precise) && Math.abs(precise - reported) < 1.5) {
      this.anchorT = precise;
      this.anchorAt = now;
      this.lastReported = reported;
      this.playing = playing;
      return (this.lastOut = precise);
    }

    const predict = () => (this.playing ? this.anchorT + (now - this.anchorAt) / 1000 : this.anchorT);

    if (playing !== this.playing) {
      // Freeze or resume at the current estimate.
      this.anchorT = predict();
      this.anchorAt = now;
      this.playing = playing;
    }

    if (reported !== this.lastReported) {
      const predicted = predict();
      const first = Number.isNaN(this.lastReported);
      const jumped = Math.abs(reported - predicted) > 1.5;
      if (first || jumped || reported > this.lastReported || !playing) {
        this.anchorT = reported;
        this.anchorAt = now;
      }
      this.lastReported = reported;
    }

    let t = predict();
    // Never run more than a tick ahead of (or behind) what MusicKit says.
    t = Math.min(reported + 1.05, Math.max(reported - 0.6, t));
    // Don't wobble backwards during normal playback (small corrections only forwards).
    if (playing && t < this.lastOut && this.lastOut - t < 0.35) t = this.lastOut;
    return (this.lastOut = t);
  }
}
