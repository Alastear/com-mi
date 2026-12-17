"use client";
import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateRollout } from "@/lib/capabilities/rollout-actions";
import type { PilotCapability } from "@/lib/capabilities/rollout-policy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormSelect } from "@/components/ui/select";
import { useLocale } from "@/lib/i18n/client";

export function RolloutControls({ capability, kind, version, current, shopId }: { capability: PilotCapability; kind: "release" | "cohort"; version: number; current?: string; shopId?: string }) {
  const { locale, t } = useLocale();
  const th = locale === "th";
  const valueId = useId();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  return <form className="glass-panel space-y-3 rounded-xl border p-4" onSubmit={event => {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    start(async () => {
      try {
        const base = { capability, version, reason: data.get("reason") };
        const res = await updateRollout(kind === "release" ? { ...base, kind, status: data.get("value") } : { ...base, kind, creatorPageId: shopId ?? data.get("shop"), cohort: data.get("value") });
        if (!res.ok && res.error === "credit_store") { setMessage(t.admin.creditStoreNeeded); return; }
        if (!res.ok && res.error === "brief_store") { setMessage(t.admin.briefStoreNeeded); return; }
        if (!res.ok && res.error === "reference_store") { setMessage(t.references.storeNeeded); return; }
        if (!res.ok && res.error === "outbox_store") { setMessage(t.outbox.setup); return; }
        if (!res.ok && res.error === "discord_store") { setMessage(t.discord.setup); return; }
        if (!res.ok && res.error === "push_store") { setMessage(t.push.setup); return; }
        if (!res.ok && res.error === "waitlist_store") { setMessage(t.waitlist.setup); return; }
        if (!res.ok && res.error === "listing_store") { setMessage(t.sale.setup); return; }
        if (!res.ok && res.error === "auction_store") { setMessage(t.auction.setup); return; }
        if (!res.ok && res.error === "milestone_store") { setMessage(t.mil.setup); return; }
        setMessage(res.ok ? (th ? "บันทึกพร้อมประวัติแล้ว" : "Saved with audit record") : (th ? "บันทึกไม่ได้ ข้อมูลอาจเปลี่ยนหรือเหตุผลไม่ครบ กรุณาโหลดล่าสุด" : "Could not save. Check input or reload the latest version."));
        if (res.ok) { form.reset(); router.refresh(); }
      } catch { setMessage(th ? "ยังยืนยันผลไม่ได้ กรุณาโหลดล่าสุดก่อนลองอีกครั้ง" : "Result unconfirmed. Reload before retrying."); }
    });
  }}>
    <fieldset disabled={pending} className="space-y-3">
      <legend className="font-medium">{kind === "release" ? (th ? "สถานะฟีเจอร์ทั้งระบบ" : "Feature release status") : shopId ?? (th ? "เพิ่มร้านเข้ากลุ่มทดลอง" : "Add a pilot shop")}</legend>
      {kind === "cohort" && !shopId ? <label className="block space-y-1"><span>{th ? "รหัสร้าน (creator page ID)" : "Creator page ID"}</span><Input name="shop" required maxLength={150} /></label> : null}
      <div><Label htmlFor={valueId}>{th ? "เปลี่ยนเป็น" : "Change to"}</Label>
        <FormSelect id={valueId} name="value" disabled={pending} defaultValue={current ?? (kind === "release" ? "paused" : "beta")} className="mt-2 w-full"
          options={(kind === "release" ? ["internal", "beta", "paused"] : ["internal", "beta", "revoked"]).map(value => ({ value, label: value }))} /></div>
      <label className="block space-y-1"><span>{th ? "เหตุผล (อย่างน้อย 5 ตัวอักษร)" : "Reason (at least 5 characters)"}</span><Input name="reason" required minLength={5} maxLength={500} /></label>
      <Button type="submit">{pending ? (th ? "กำลังบันทึก…" : "Saving…") : (th ? "บันทึกการเปลี่ยนสิทธิ์" : "Save access change")}</Button>
    </fieldset>
    <p role="status" className="text-sm">{message}</p>
  </form>;
}
