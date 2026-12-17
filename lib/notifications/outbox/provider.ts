import { emailLayout } from "@/lib/email/send";
import { renderRequestNotice } from "@/lib/email/templates";
import { fill, getDictionary } from "@/lib/i18n/dictionaries";
import { SITE_NAME } from "@/lib/site";
import { confirmationCode, type WaitlistMail } from "@/lib/waitlist/delivery";
import { failure, type Outcome } from "./policy";

export type Mail = { id: string; attempt: number; email: string; locale: string } & ({ code: string; listing?: boolean } | WaitlistMail);

/** One HTTP attempt. A stable, minimal payload avoids leaking the brief and changing
 * the request on retry if the customer edits their name or the artist renames a menu. */
export async function sendRequestMail(mail: Mail, request = fetch, env = process.env): Promise<Outcome> {
  const key = env.RESEND_API_KEY?.trim(), from = env.EMAIL_FROM?.trim();
  if (!key || !from) return failure("configuration", mail.attempt);
  const locale = mail.locale === "en" ? "en" : "th";
  const t = getDictionary(locale).waitlist;
  const confirm = "kind" in mail && mail.kind === "waitlist_confirm";
  const pin = confirm ? confirmationCode(mail.entry, "resend", env.BETTER_AUTH_SECRET) : "";
  if (pin === null) return failure("configuration", mail.attempt);
  const { subject, body, ctaLabel, path } = "code" in mail ? renderRequestNotice(mail.code, locale, mail.listing) : {
    subject: confirm ? t.emailSubject : t.invited,
    body: fill(confirm ? t.emailBody : t.inviteBody, { pin, expires: mail.expires }),
    ctaLabel: t.myList, path: "/my/requests#waitlist",
  };
  const content = emailLayout({
    heading: subject, body, ctaLabel, ctaPath: path,
    footer: fill(getDictionary(locale).email.footer, { site: SITE_NAME }),
  });
  try {
    const response = await request("https://api.resend.com/emails", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8_000), cache: "no-store",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
        "Idempotency-Key": `${"code" in mail ? "order-created" : mail.kind}/${mail.id}` },
      body: JSON.stringify({ from, to: [mail.email], subject, ...content }),
    });
    const { status } = response;
    const retryAfter = response.headers.get("retry-after");
    if (status === 429) return failure("rate_limited", mail.attempt, retryAfter);
    if (status === 408 || status >= 500) return failure("provider_unavailable", mail.attempt, retryAfter);
    if (status === 401 || status === 403) return failure("configuration", mail.attempt);
    if (status === 409) {
      const body = await response.json().catch(() => null);
      return failure(body?.name === "concurrent_idempotent_requests" ? "in_progress" : "payload_conflict", mail.attempt);
    }
    if (!response.ok) return failure("rejected", mail.attempt);
    const data = await response.json().catch(() => null);
    return typeof data?.id === "string" && data.id ? { status: "sent" } : failure("invalid_response", mail.attempt);
  } catch (error) {
    return failure(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network", mail.attempt);
  }
}
