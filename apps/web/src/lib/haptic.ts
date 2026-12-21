/**
 * A short vibration where the device supports it (`navigator.vibrate`, DESIGN 7 and audit A23: 10 ms on a swipe
 * commit, 30 ms on Eat this, 10 ms on a new stamp). Silently nothing elsewhere (iOS Safari has no Vibration API),
 * so a haptic is only ever a complement to what the screen shows.
 */
export function haptic(ms: number): void {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(ms);
  } catch {
    // No haptics here.
  }
}
