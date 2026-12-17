// Notification-only worker. Never intercept or cache pages, API requests or files.
function reference(value) {
  if (typeof value?.device !== "string" || !/^psh_[a-f0-9]{64}$/.test(value.device) ||
    typeof value.receipt !== "string" || !/^(test|dlv_[0-9A-HJKMNP-TV-Z]{22})$/.test(value.receipt)) return null;
  return { device: value.device, receipt: value.receipt };
}

async function resolveAlert(ref, action) {
  try {
    const result = await fetch("/api/notifications/push", {
      credentials: "same-origin", redirect: "error", cache: "no-store",
      headers: { "X-Push-Device": ref.device, "X-Push-Delivery": ref.receipt, "X-Push-Action": action },
    });
    return result.ok ? await result.json() : null;
  } catch {
    return null;
  }
}

self.addEventListener("push", event => {
  let ref;
  try { ref = reference(event.data?.json()); } catch { return; }
  if (!ref) return;
  event.waitUntil((async () => {
    const alert = await resolveAlert(ref, "show");
    if (typeof alert?.body !== "string") return;
    await self.registration.showNotification("com-mi", {
      body: alert.body, icon: "/icon-192.png", tag: `com-mi:${ref.receipt}`, data: ref,
    });
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const ref = reference(event.notification.data);
  if (!ref) return;
  event.waitUntil((async () => {
    const alert = await resolveAlert(ref, "open");
    // A stale click must never reveal a route belonging to a previous account.
    let path = "/";
    if (alert && ref.receipt === "test") path = "/settings?tab=notifications";
    else if (typeof alert?.code === "string" && /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/.test(alert.code)) {
      path = `/orders/${alert.code}`;
    }
    await self.clients.openWindow(new URL(path, self.location.origin).href);
  })());
});
