"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, Loader2, Minus, Plus, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { ArtImage } from "@/components/art-image";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { BriefQuestions } from "@/components/brief-questions";
import { BriefReferenceInput } from "@/components/brief-reference-input";
import { ReferenceList } from "@/components/reference-list";
import { reloadReferences } from "@/lib/references/actions";
import type { ReferenceIntake } from "@/lib/references/server";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useLocale } from "@/lib/i18n/client";
import { answerEntries, FieldSchema, legacyBrief, reconcileBrief, validateAnswers, WireAnswers, type Answers, type PublicBrief } from "@/lib/briefs/form";
import { formatLineAmount, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { dynamicHref } from "@/lib/routes";
import type { getShopByHandle } from "@/lib/queries/creator";
import { createOrder } from "@/lib/orders/create";
import { depositSummary, isMultiplierOption, quoteOrder } from "@/lib/orders/pricing";
import { fill } from "@/lib/i18n/dictionaries";

type Shop = NonNullable<Awaited<ReturnType<typeof getShopByHandle>>>;
type ShopService = Shop["services"][number];

type Step = 0 | 1 | 2;

export function ServiceOrderFlow({
  service,
  shop,
  signedIn,
  waitlist,
  initialBrief,
  initialReferences,
}: {
  service: ShopService;
  shop: Pick<Shop, "currency" | "tos"> & { owner: Pick<Shop["owner"], "handle"> };
  signedIn: boolean;
  waitlist?: string;
  initialBrief: PublicBrief;
  initialReferences: ReferenceIntake;
}) {
  const { t, locale } = useLocale();

  const router = useRouter();
  const pathname = usePathname();
  const [pending, startSubmit] = useTransition();

  const firstStep = service.tiers.length > 1 || service.options.length ? 0 : 1;
  const [step, setStep] = useState<Step>(firstStep);
  const [tierId, setTierId] = useState(() => service.tiers.reduce<ShopService["tiers"][number] | undefined>(
    (low, next) => !low || next.priceDeltaCents < low.priceDeltaCents ? next : low, undefined)?.id ?? "");
  const [options, setOptions] = useState<Record<string, number>>({});
  // Pin what this client actually saw. A revalidated page must not silently confirm a newer version.
  const [form, setForm] = useState(initialBrief);
  const [references, setReferences] = useState(initialReferences);
  const [referenceReview,setReferenceReview] = useState(false);
  const [referenceBlocked,setReferenceBlocked] = useState(false);
  const [brief, setBrief] = useState<Answers>({});
  const [review, setReview] = useState<ReturnType<typeof reconcileBrief>["changes"] | null>(null);
  const [showIssues, setShowIssues] = useState(false);
  const terms = shop.tos.join("\n");
  const [acceptedTerms, setAcceptedTerms] = useState<string | null>(null);
  const tosAccepted = shop.tos.length === 0 || terms === acceptedTerms;
  const [hideFromQueue, setHideFromQueue] = useState(false);

  const tier = service.tiers.find((x) => x.id === tierId) ?? service.tiers[0] ?? null;

  /**
   * ยอดที่โชว์มาจาก `quoteOrder` ตัวเดียวกับที่ server ใช้ตอนบันทึกจริง
   * ถ้าแยกเป็นสองสูตร วันหนึ่งจะเพี้ยนกันแล้วลูกค้าเห็นราคาไม่ตรงกับที่ถูกเรียกเก็บ
   */
  const quote = useMemo(
    () =>
      quoteOrder(
        {
          title: service.title,
          basePriceCents: service.basePriceCents,
          tiers: service.tiers,
          options: service.options,
        },
        {
          tierId: tier?.id ?? null,
          options: Object.entries(options).map(([optionId, quantity]) => ({ optionId, quantity })),
        },
      ),
    [service, tier, options],
  );

  const total = quote.totalCents;
  // สูตรเดียวกับที่ `createOrder` เขียนลงออเดอร์ — ลูกค้าเห็นเท่าไหร่ ออเดอร์เรียกเท่านั้น
  const deposit = depositSummary(total, service.depositPercent);
  const money = (cents: number) => formatMoney(cents, shop.currency, locale);

  /**
   * ข้อความมัดจำ — เมนูแบบเสนอราคาพูดเป็นเปอร์เซ็นต์ ไม่ใช่จำนวนเงิน
   *
   * ⚠️ ยอดรวมของเมนูแบบเสนอราคาคือ "ราคาเริ่มต้น" ราคาจริงมาจากใบเสนอราคาของครีเอเตอร์
   * (ซึ่งตั้งมัดจำของมันเองได้) เดิมขึ้น "มัดจำ ฿400 ก่อนเริ่มงาน" คิดจากราคาเริ่มต้น
   * ลูกค้าจำตัวเลขนั้นไว้ แล้วเจอใบเสนอราคาที่เรียกมัดจำคนละก้อน — เหมือนโดนขึ้นราคา
   * เมนูสั่งได้ทันทียังพูดเป็นเงินเหมือนเดิม เพราะตัวเลขนั้นคือที่ออเดอร์จะเรียกเก็บจริง
   */
  const isProposal = service.mode === "proposal";
  const depositNotice =
    deposit.kind === "none" ? null : (
      <div className="rounded-lg bg-muted/60 px-3 py-2">
        <p className="tabular text-sm font-medium">
          {isProposal
            ? service.depositPercent >= 100
              ? t.service.fullAgreedBeforeStart
              : fill(t.service.depositPercentBeforeStart, { n: service.depositPercent })
            : fill(
                deposit.kind === "full" ? t.service.fullBeforeStart : t.service.depositBeforeStart,
                { amount: money(deposit.cents) },
              )}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {isProposal
            ? service.depositPercent >= 100
              ? t.service.proposalFullThen
              : t.service.proposalDepositThen
            : deposit.kind === "full"
              ? t.service.fullThen
              : t.service.depositThen}
        </p>
      </div>
    );

  const entries = answerEntries(brief);
  const checked = validateAnswers(form, entries);
  const panelTitle = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  function goTo(next: Step) {
    moved.current = true;
    setStep(next);
  }
  useEffect(() => {
    if (moved.current) panelTitle.current?.focus();
  }, [step]);

  const steps = [t.service.stepPackage, t.service.stepBrief, t.service.stepConfirm];

  function toggleOption(id: string, next: number) {
    setOptions((prev) => ({ ...prev, [id]: Math.max(0, next) }));
  }

  /**
   * เก็บร่างไว้ใน localStorage แล้วกู้กลับตอนกลับมาจากหน้าล็อกอิน
   *
   * ลูกค้าส่วนใหญ่มาจากลิงก์ใน bio โดยยังไม่เคยล็อกอิน ถ้ากรอกบรีฟยาว ๆ เสร็จ
   * แล้วโดนเด้งไปล็อกอินจนข้อมูลหาย ส่วนใหญ่จะไม่กลับมากรอกใหม่
   */
  const draftKey = `draft:${shop.owner.handle}:${service.slug}`;
  const restored = useRef(false);

  /**
   * อ่าน localStorage ต้องทำหลัง hydrate เท่านั้น — ถ้าอ่านตอน render
   * ฝั่ง server จะได้ฟอร์มเปล่าแต่ฝั่ง client ได้ฟอร์มที่มีข้อมูล แล้ว hydration พัง
   *
   * eslint-disable ตรงนี้ตั้งใจ: กฎมีไว้กันการ setState ที่ทำให้ render วนซ้ำ
   * ส่วนนี้อ่าน external store ครั้งเดียวตลอดอายุ component (กันด้วย `restored`)
   * ซึ่งเป็นเคสที่ effect ถูกออกแบบมาให้ใช้
   */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const d = JSON.parse(raw) as {
        tierId?: string;
        options?: Record<string, number>;
        brief?: Answers;
        form?: PublicBrief;
        hideFromQueue?: boolean;
        returnToBrief?: boolean;
      };
      if (d.tierId) setTierId(d.tierId);
      if (d.options) setOptions(d.options);
      if (d.hideFromQueue) setHideFromQueue(true);
      if (d.brief) {
        const previous = d.form ?? legacyBrief(t);
        if (typeof previous.versionId !== "string" || !Array.isArray(previous.fields) || previous.fields.length > 20 ||
          !previous.fields.every(f => FieldSchema.safeParse(f).success)) return;
        const raw = WireAnswers.safeParse(Object.entries(d.brief).map(([key,value]) => ({key,value})));
        if (!raw.success) return;
        const { kept, changes } = reconcileBrief(previous, initialBrief, Object.fromEntries(raw.data.map(a => [a.key, a.value])));
        const changed = previous.versionId !== initialBrief.versionId;
        setBrief(kept);
        if (changed) setReview(changes);
        setStep(!d.returnToBrief && !changed && validateAnswers(initialBrief, answerEntries(kept)).valid ? 2 : 1);
        toast.info(t.order.draftRestored);
      }
    } catch {
      // ร่างเสียก็แค่เริ่มใหม่ ไม่ต้องแจ้งอะไร
      // Storage may also be unavailable (for example in a private window).
    }
  }, [draftKey, t, initialBrief]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function saveDraft(returnToBrief: boolean) {
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({ tierId: tier?.id, options, brief, form, hideFromQueue, returnToBrief }),
      );
    } catch {
      // โหมดส่วนตัวบางเบราว์เซอร์เขียนไม่ได้ — ปล่อยผ่าน ไม่ใช่เรื่องคอขาดบาดตาย
    }
  }

  function signInWithDraft(returnToBrief = false) {
    saveDraft(returnToBrief);
    router.push(dynamicHref(`/sign-in?next=${encodeURIComponent(pathname)}`));
  }

  function submit() {
    if (!signedIn) return signInWithDraft();
    if (!checked.valid || !tosAccepted || referenceBlocked) return;
    startSubmit(async () => {
      const res = await createOrder({
        handle: shop.owner.handle ?? "",
        slug: service.slug,
        waitlist,
        tierId: tier?.id ?? null,
        options: Object.entries(options)
          .filter(([, q]) => q > 0)
          .map(([optionId, quantity]) => ({ optionId, quantity })),
        formVersionId: form.versionId,
        briefLocale: locale,
        answers: entries,
        referenceIds: references.files.map(f => f.id),
        acceptTos: true,
        expectedTerms: terms,
        isPublicInQueue: !hideFromQueue,
        // ตัวเลขที่ลูกค้าเห็นอยู่ตอนกด — server เทียบกับที่คิดได้ ไม่ตรง = `changed` ไม่สร้างออเดอร์
        expectedTotalCents: total,
        expectedCurrency: shop.currency,
        expectedDepositCents: deposit.kind === "none" ? 0 : deposit.cents,
      }).catch(() => null);
      if (!res) { toast.error(t.orderError.generic); return; }

      if (res.ok || res.error === "references_sent") {
        try { localStorage.removeItem(draftKey); } catch { /* Storage is optional. */ }
        if (res.ok) toast.success(t.order.sent, { description: t.order.sentHint });
        else toast.info(t.references.alreadySent);
        router.push(dynamicHref(`/my/requests/${res.code}`));
        return;
      }

      /**
       * ครีเอเตอร์แก้เมนูระหว่างที่ฟอร์มเปิดค้าง — ดึงเมนูล่าสุดมาวาดใหม่ แล้วให้ลูกค้ากดเองอีกครั้ง
       * ไม่ส่งซ้ำให้อัตโนมัติ: จุดประสงค์ทั้งหมดคือให้เห็นตัวเลขใหม่ก่อนผูกพัน
       * สิ่งที่กรอกไว้ยังอยู่ครบ (state ของฟอร์มไม่ถูกล้างตอน refresh)
       */
      if (res.error === "changed") {
        setAcceptedTerms(null);
        toast.error(t.orderError.changed);
        router.refresh();
        return;
      }
      if (res.error === "brief_changed") {
        const { kept, changes } = reconcileBrief(form, res.brief, brief);
        setBrief(kept); setForm(res.brief); setReview(changes);
        setAcceptedTerms(null); setShowIssues(false); goTo(1);
        return;
      }
      if (res.error === "brief_invalid") { setShowIssues(true); goTo(1); return; }
      if (res.error === "references_changed") {
        setAcceptedTerms(null); setReferenceReview(true);
        try { setReferences(await reloadReferences(service.id)); } catch { toast.error(t.orderError.generic); }
        goTo(1); return;
      }

      if (res.error === "unauthenticated") {
        toast.info(t.orderError.signInFirst);
        signInWithDraft();
        return;
      }
      if (res.error === "seat_lost" || (waitlist && res.error === "shop_closed")) {
        toast.error(t.waitlist.lost);
        router.refresh();
        return;
      }

      toast.error(
        res.error === "not_found"
          ? t.orderError.notFound
          : res.error === "shop_closed"
            ? t.orderError.shopClosed
            : res.error === "own_shop"
              ? t.orderError.ownShop
              : res.error === "creator_full"
                ? t.orderError.creatorFull
                : res.error === "rate_limited"
                  ? fill(t.orderError.rateLimited, {
                      n: Math.ceil((res.retryAfterSeconds ?? 60) / 60),
                    })
                  : t.orderError.generic,
      );
    });
  }

  return (
    <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start">
      {/* ── ซ้าย: ขั้นตอน ─────────────────────────────── */}
      <div>
        {/* ตัวบอกขั้นตอน */}
        <ol className="flex items-center gap-2 text-sm">
          {steps.map((label, i) => i >= firstStep && (
            <li key={label} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => i < step && goTo(i as Step)}
                 disabled={i > step || referenceBlocked || pending}
                aria-current={i === step ? "step" : undefined}
                className={cn(
                  "flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-2.5 py-2 transition-colors",
                  i === step && "bg-primary/12 text-primary",
                  i < step && "text-muted-foreground hover:text-foreground",
                  i > step && "text-muted-foreground/50",
                )}
              >
                <span
                  className={cn(
                    "tabular grid size-5 place-items-center rounded-full text-xs font-semibold",
                    i === step
                      ? "bg-primary text-primary-foreground"
                      : i < step
                        ? "bg-success text-success-foreground"
                        : "bg-muted",
                  )}
                >
                  {i < step ? <Check className="size-3" /> : i - firstStep + 1}
                </span>
                {/* ต้องเป็น sr-only ไม่ใช่ hidden — ไม่งั้นปุ่มขั้นตอนไม่มีชื่อบนมือถือ
                    (ไอคอน Check ของ lucide เป็น aria-hidden ในตัว) */}
                <span className="sr-only sm:not-sr-only">{label}</span>
              </button>
              {i < steps.length - 1 && <span className="h-px w-4 bg-border sm:w-8" />}
            </li>
          ))}
        </ol>

        <h2 tabIndex={-1} ref={panelTitle} className="mt-5 scroll-mt-20 text-xl font-semibold">{steps[step]}</h2>
        <div className="mt-4">
          {step === 0 && (
            <div className="space-y-8">
              {/* ระดับความละเอียด */}
              {service.tiers.length > 0 && <fieldset>
                <legend className="text-sm font-medium">{t.service.tier}</legend>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  {service.tiers.map((x) => {
                    const active = x.id === tier?.id;
                    return (
                      <label
                        key={x.id}
                        className={cn(
                          "relative cursor-pointer overflow-hidden rounded-lg border bg-card text-left transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary",
                          active
                            ? "border-primary ring-2 ring-primary/25"
                            : "hover:border-foreground/25",
                        )}
                      >
                        {x.preview?.url && <ArtImage src={x.preview.url} alt="" ratio={1.4} rounded={false} />}
                        <div className="p-3">
                          <input type="radio" name="tier" value={x.id} checked={active} onChange={() => setTierId(x.id)} className="float-right mt-1 ml-2 size-4 accent-primary" />
                          <p className="text-sm font-medium">{x.label}</p>
                          <p className="tabular text-sm text-muted-foreground">
                            {formatMoney(
                              service.basePriceCents + x.priceDeltaCents,
                              shop.currency,
                              locale,
                            )}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </fieldset>}

              {/* ตัวเลือกเพิ่มเติม */}
              {service.options.length > 0 && <fieldset>
                <legend className="text-sm font-medium">{t.service.addons}</legend>
                <div className="mt-3 space-y-2">
                  {service.options.map((opt) => {
                    const qty = options[opt.id] ?? 0;
                    return (
                      <div
                        key={opt.id}
                        className="flex flex-wrap items-center gap-2 rounded-lg border p-3 sm:gap-3"
                      >
                        {opt.inputType === "checkbox" ? (
                          <Checkbox
                            id={opt.id}
                            checked={qty > 0}
                            onCheckedChange={(v) => toggleOption(opt.id, v ? 1 : 0)}
                          />
                        ) : null}

                        <div className="min-w-0 flex-1">
                          <Label htmlFor={opt.id} className="cursor-pointer font-normal">
                            {opt.label}
                          </Label>
                          <p className="text-xs text-muted-foreground">{opt.groupLabel}</p>
                        </div>

                        {opt.inputType === "quantity" ? (
                          <div role="group" aria-label={opt.label} className="flex items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              className="size-10"
                              onClick={() => toggleOption(opt.id, qty - 1)}
                              disabled={qty === 0}
                              aria-label="-"
                            >
                              <Minus className="size-3" />
                            </Button>
                            <span className="tabular w-6 text-center text-sm">{qty}</span>
                            <Button
                              type="button"
                              variant="outline"
                              size="icon"
                              className="size-10"
                              onClick={() => toggleOption(opt.id, qty + 1)}
                              disabled={qty >= (opt.maxQuantity ?? 9)}
                              aria-label="+"
                            >
                              <Plus className="size-3" />
                            </Button>
                          </div>
                        ) : null}

                        {/*
                          ตัวคูณยังไม่มีจำนวนเงินตอนนี้ เพราะขึ้นกับยอดรวมที่ยังเลือกไม่เสร็จ
                          โชว์อัตราไว้ก่อน แล้วบรรทัดสรุปด้านล่างจะบอกเงินจริงเมื่อติ๊กแล้ว
                        */}
                        <span className="tabular w-20 text-right text-sm text-muted-foreground">
                          {isMultiplierOption(opt)
                            ? `×${(opt.priceMultiplierBp ?? 0) / 10_000}`
                            : `+${formatMoney(opt.priceDeltaCents, shop.currency, locale)}`}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </fieldset>}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-5">
              {review && <div role="status" className="space-y-1 rounded-lg border p-4 text-sm [overflow-wrap:anywhere]">
                <p className="font-semibold">{t.forms.changedTitle}</p><p>{t.forms.review}</p>
                <ul>{review.map((c,i) => <li key={i}>{t.forms.changes[c.kind]}: {c.label}
                  {c.previous !== undefined && <p className="whitespace-pre-wrap text-muted-foreground">{t.forms.previous}: {Array.isArray(c.previous) ? c.previous.join(", ") : c.previous}</p>}
                </li>)}</ul></div>}
              <BriefQuestions form={form} answers={brief} issues={showIssues ? checked.issues : {}}
                onChange={(id, value) => setBrief(prev => ({ ...prev, [id]: value }))} />
              {referenceReview && <p role="status" className="rounded-lg border p-3 text-sm">{t.references.review} {!references.enabled && t.references.errors.unavailable}</p>}
              {references.enabled && <BriefReferenceInput serviceId={service.id} files={references.files} signedIn={signedIn}
                signIn={() => signInWithDraft(true)} onBlockedChange={setReferenceBlocked}
                onFile={file => setReferences(r => r.files.some(f => f.id === file.id) ? r : {...r, files:[...r.files,file]})}
                onRemove={id => setReferences(r => ({...r,files:r.files.filter(f => f.id !== id)}))} />}
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              {/*
                ยอดที่ต้องจ่ายต้องอยู่เหนือปุ่มส่งเสมอ — บนมือถือการ์ดสรุปราคาไปอยู่ใต้ปุ่มส่ง
                ลูกค้าจึงติ๊กยอมรับแล้วกดส่งโดยไม่เคยเห็นมัดจำ จอใหญ่ไม่ต้องซ้ำ การ์ดด้านข้างติดจออยู่แล้ว
              */}
              <Card className="gap-3 p-4 xl:hidden">
                <div className="flex items-baseline justify-between">
                  <span className="text-sm font-medium">{isProposal ? t.service.startingAt : t.service.total}</span>
                  <span className="tabular text-lg font-semibold">{money(total)}</span>
                </div>
                {depositNotice}
              </Card>

              <Card className="gap-3 p-4">
                <p className="text-sm font-medium">{t.order.brief}</p>
                <dl className="space-y-2 text-sm">
                  {checked.rows.map(row => (
                    <div key={row.key} className="grid grid-cols-1 gap-2 [overflow-wrap:anywhere] sm:grid-cols-[140px_minmax(0,1fr)]">
                      <dt className="text-muted-foreground">{row.label}</dt>
                      <dd className="whitespace-pre-wrap">{Array.isArray(row.value) ? row.value.join("\n") : row.value}</dd>
                    </div>
                  ))}
                </dl>
                {!checked.rows.length && <p className="text-sm text-muted-foreground">{t.forms.emptyAnswers}</p>}
                {references.files.length > 0 && <><p className="text-sm font-medium">{t.references.title}</p>
                  <ReferenceList files={references.files} labels={t.references} /></>}
              </Card>

              {shop.tos.length > 0 && <Card className="gap-3 p-4">
                <p className="flex items-center gap-2 text-sm font-medium">
                  <ShieldCheck className="size-4 text-primary" />
                  {t.creator.tosTitle}
                </p>
                {/*
                  ⚠️ ห้าม slice — เคยโชว์แค่ 3 ข้อแรกทั้งที่ `createOrder` แช่ทั้งอาร์เรย์
                  ลงใน `tosSnapshot` ลูกค้าจึงติ๊ก "ยอมรับ" กับข้อที่ไม่เคยเห็น
                  ยาวก็ให้เลื่อนเอา ดีกว่าผูกพันคนกับสิ่งที่เราไม่ได้แสดง
                */}
                <ol className="max-h-56 space-y-2 overflow-y-auto text-sm text-muted-foreground">
                  {shop.tos.map((line, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="tabular">{i + 1}.</span>
                      <span>{line}</span>
                    </li>
                  ))}
                </ol>
                {signedIn && <>
                  <Separator />
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                    <Checkbox checked={tosAccepted} onCheckedChange={(v) => setAcceptedTerms(v === true ? terms : null)} className="mt-0.5" />
                    <span>{t.service.acceptTos}</span>
                  </label>
                </>}
              </Card>}

              <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                <Checkbox
                  checked={hideFromQueue}
                  onCheckedChange={(v) => setHideFromQueue(v === true)}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  {t.order.hideFromQueue}
                  <span className="block text-xs text-muted-foreground">
                    {t.order.hideFromQueueHint}
                  </span>
                </span>
              </label>

            </div>
          )}
        </div>

        {/* ปุ่มเดินหน้า/ถอยหลัง */}
        <div className="mt-8 flex flex-wrap items-center gap-3">
          {step > firstStep && (
            <Button variant="outline" disabled={referenceBlocked || pending} onClick={() => goTo((step - 1) as Step)}>
              <ArrowLeft className="size-4" />
              {t.common.back}
            </Button>
          )}
          {step < 2 ? (
            <Button
              className="ml-auto"
              disabled={referenceBlocked}
              onClick={() => {
                if (step === 1 && !checked.valid) {
                  setShowIssues(true); document.getElementById(Object.keys(checked.issues)[0])?.focus(); return;
                }
                goTo((step + 1) as Step);
              }}
            >
              {t.common.next}
              <ArrowRight className="size-4" />
            </Button>
          ) : (
            <Button className="ml-auto" onClick={submit} disabled={!checked.valid || (signedIn && !tosAccepted) || pending}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              {signedIn ? waitlist ? t.waitlist.submit : t.service.submitRequest : t.brief.signInNote}
            </Button>
          )}
        </div>
      </div>

      {/* ── ขวา: สรุปราคา (sticky) ────────────────────── */}
      <Card className="gap-0 p-5 xl:sticky xl:top-24">
        <div className="flex items-start justify-between gap-2">
          <p className="font-medium">{service.title}</p>
          <Badge variant={service.mode === "instant" ? "default" : "secondary"}>
            {service.mode === "instant" ? t.service.instantOrder : t.service.customProposal}
          </Badge>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {service.mode === "instant"
            ? t.service.instantOrderHint
            : t.service.customProposalHint}
        </p>

        <Separator className="my-4" />

        <ul className="space-y-2 text-sm">
          {quote.lines.map((line, i) => (
            <li key={`${line.kind}-${line.sourceId ?? i}`} className="flex justify-between gap-3">
              <span className="text-muted-foreground">
                {line.multiplierBp
                  ? `${line.label} (×${line.multiplierBp / 10_000})`
                  : line.quantity > 1
                    ? `${line.label} × ${line.quantity}`
                    : line.label}
              </span>
              {/* ระดับที่ไม่บวกเงินขึ้นว่า "รวมในราคา" ไม่ใช่ "฿0" — ดู formatLineAmount */}
              <span className="tabular shrink-0">
                {formatLineAmount(
                  line.unitPriceCents * line.quantity,
                  line.kind,
                  t.service.includedInPrice,
                  shop.currency,
                  locale,
                )}
              </span>
            </li>
          ))}
        </ul>

        <Separator className="my-4" />

        <div className="flex items-baseline justify-between">
          <span className="font-medium">{isProposal ? t.service.startingAt : t.service.total}</span>
          <span className="tabular text-2xl font-semibold">
            {formatMoney(total, shop.currency, locale)}
          </span>
        </div>

        {/*
          ต้องบอกก่อนกดส่ง ไม่ใช่ไปเจอทีหลังบนหน้าออเดอร์ — ข้อตกลงร้านเขียนแค่
          "มัดจำตามที่ระบุในแต่ละแพ็กเกจ" ตัวเลขจริงมีที่นี่ที่เดียวก่อนออเดอร์เกิด
          ยอดเปลี่ยนตามระดับ/ตัวเลือกที่ติ๊ก เพราะคิดจากยอดรวมสด ๆ
        */}
        {depositNotice ? <div className="mt-3">{depositNotice}</div> : null}

        <dl className="mt-4 space-y-1.5 text-xs text-muted-foreground">
          <div className="flex justify-between">
            <dt>{t.service.deliveryIn}</dt>
            <dd className="tabular">
              {service.deliveryDays} {t.common.days}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt>{t.service.revisions}</dt>
            <dd className="tabular">
              {service.revisionsIncluded} {t.service.times}
            </dd>
          </div>
        </dl>

      </Card>
    </div>
  );
}
