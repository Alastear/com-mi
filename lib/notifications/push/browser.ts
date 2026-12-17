"use client";

export function support() {
  const ios = /iP(ad|hone|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios && !matchMedia("(display-mode: standalone)").matches && !(navigator as Navigator & { standalone?: boolean }).standalone) {
    return "install";
  }
  if (!isSecureContext || !("serviceWorker" in navigator) || !("Notification" in window) ||
      !("PushManager" in window) || typeof Notification.requestPermission !== "function") return "unsupported";
  return Notification.permission === "denied" ? "denied" : "supported";
}

async function registration() {
  const sw = await navigator.serviceWorker?.getRegistration("/");
  return sw?.active?.scriptURL === new URL("/sw.js", location.origin).href ? sw : null;
}

function decodeKey(key: string) {
  return Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
}

function sameKey(sub: PushSubscription, key: string) {
  const previous = sub.options.applicationServerKey;
  if (!previous) return true;
  const bytes = new Uint8Array(previous);
  return bytes.length === 65 && decodeKey(key).every((byte, index) => bytes[index] === byte);
}

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

export async function browserConnected(key: string, id: string, binding: string | null) {
  if (Notification.permission !== "granted") return false;
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub || !sameKey(sub, key) || (sub.expirationTime !== null && sub.expirationTime <= Date.now())) return false;
  return await digest(id + await digest(sub.endpoint)) === binding;
}

/** Called directly from the opt-in click, never while rendering or checking existing access. */
export async function subscribeBrowser(key: string, renew: boolean) {
  if (support() !== "supported") return null;
  const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (permission !== "granted") return null;
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  const sw = await navigator.serviceWorker.ready;
  // subscribe() alone may hand back the same expired endpoint or reject a changed VAPID key.
  const existing = await sw.pushManager.getSubscription();
  if (existing && (renew || !sameKey(existing, key))) await existing.unsubscribe();
  const sub = await sw.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(key) });
  return { endpoint: sub.endpoint, keys: sub.toJSON().keys };
}

// Session deletion or explicit removal has already revoked server access. Browser
// cleanup is best effort, including when the user has since denied permission.
export async function clearBrowserPush() {
  try {
    const sw = await registration();
    if (!sw) return;
    await Promise.allSettled([
      sw.getNotifications().then(all => all.forEach(item => item.close())),
      sw.pushManager.getSubscription().then(sub => sub?.unsubscribe()),
    ]);
  } catch { /* The browser may no longer expose the registration. */ }
}
