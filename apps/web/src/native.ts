/**
 * The iPhone app (Capacitor, ADR-016). The same web build runs inside it, built with
 * PUBLIC_PLATFORM=ios. Everything native sits behind IS_NATIVE, which is a build-time constant:
 * the web build drops these branches and never loads the Capacitor plugins.
 */
export const IS_NATIVE = import.meta.env.PUBLIC_PLATFORM === "ios";

const TOKEN_KEY = "bp.session";

// The signed session token. The app's web view can't keep the API's cookie (another site), so the
// server hands this token to the app's origin only, and it lives in the iOS Keychain.
let token: string | null = null;

export const authToken = () => token;

/** Loads the saved token and sets up the native shell. Call once before the first request. */
export async function initNative(): Promise<void> {
  if (!IS_NATIVE) return;
  try {
    const { SecureStoragePlugin } = await import("capacitor-secure-storage-plugin");
    token = (await SecureStoragePlugin.get({ key: TOKEN_KEY })).value || null;
  } catch {
    token = null; // nothing saved yet
  }
  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    await StatusBar.setStyle({ style: Style.Light });
  } catch {
    /* status bar styling is cosmetic */
  }
}

/** Remembers (or with null, forgets) the session token. */
export async function saveToken(next: string | null): Promise<void> {
  if (!IS_NATIVE || next === token) return;
  token = next;
  try {
    const { SecureStoragePlugin } = await import("capacitor-secure-storage-plugin");
    if (next) await SecureStoragePlugin.set({ key: TOKEN_KEY, value: next });
    else await SecureStoragePlugin.remove({ key: TOKEN_KEY }).catch(() => undefined);
  } catch (err) {
    // Keep this session signed in even if the Keychain refuses; the next launch asks to sign in again.
    console.warn("bp: could not save the session in the Keychain", err);
  }
}

/** Native share sheet in the app; the browser's where it has one. False when nothing could share. */
export async function shareContent(data: { title?: string; text?: string; url?: string }): Promise<boolean> {
  if (IS_NATIVE) {
    const { Share } = await import("@capacitor/share");
    await Share.share(data).catch(() => undefined); // cancelling the sheet is not an error
    return true;
  }
  if (!navigator.share) return false;
  await navigator.share(data).catch(() => undefined);
  return true;
}

/** A short buzz when a timer ends. */
export async function buzz(): Promise<void> {
  if (IS_NATIVE) {
    const { Haptics, NotificationType } = await import("@capacitor/haptics");
    await Haptics.notification({ type: NotificationType.Success }).catch(() => undefined);
    return;
  }
  navigator.vibrate?.([200, 100, 200]);
}

/** Keeps the screen on while cooking. Returns a release function. */
export async function keepAwake(): Promise<() => void> {
  if (IS_NATIVE) {
    const { KeepAwake } = await import("@capacitor-community/keep-awake");
    await KeepAwake.keepAwake().catch(() => undefined);
    return () => void KeepAwake.allowSleep().catch(() => undefined);
  }
  const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
  const lock = await nav.wakeLock?.request("screen").catch(() => null);
  return () => void lock?.release().catch(() => {});
}

/**
 * Alerts the cook when a timer ends while the phone is locked or the app is in the background.
 * Web: does nothing (the page can't run in the background). Returns a cancel function.
 */
export async function scheduleTimerAlert(at: Date, title: string, body: string): Promise<() => void> {
  if (!IS_NATIVE) return () => {};
  const { LocalNotifications } = await import("@capacitor/local-notifications");
  try {
    let perm = await LocalNotifications.checkPermissions();
    if (perm.display === "prompt" || perm.display === "prompt-with-rationale") perm = await LocalNotifications.requestPermissions();
    if (perm.display !== "granted") return () => {};
    const id = Math.floor(Math.random() * 2_000_000_000) + 1;
    await LocalNotifications.schedule({ notifications: [{ id, title, body, schedule: { at, allowWhileIdle: true } }] });
    return () => void LocalNotifications.cancel({ notifications: [{ id }] }).catch(() => undefined);
  } catch {
    return () => {};
  }
}
