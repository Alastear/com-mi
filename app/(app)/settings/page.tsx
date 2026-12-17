import { CAPABILITY_SURFACES } from "@/lib/capabilities/registry";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { Bell, CreditCard, MessageSquare, Store, User } from "lucide-react";
import { ComingSoonBadge } from "@/components/locked-feature";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getLocale } from "@/lib/i18n/server";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { shopUrlPrefix } from "@/lib/site";
import { requireCreator } from "@/lib/auth-guard";
import { planDisplay, type PlanId } from "@/lib/billing/plans";
import { getDb, schema } from "@/lib/db";
import { getOwnShop } from "@/lib/queries/creator";
import { ensureShop } from "@/lib/shop/ensure";
import { UserAvatar } from "@/components/user-avatar";
import { ContactForm } from "./contact-form";
import { PayoutForm } from "./payout-form";
import { ShopThemeEditor } from "./shop-theme-editor";
import { ShopCreditControl } from "./shop-credit-control";
import { RequestAlerts } from "./request-alerts";
import { DiscordAlerts } from "./discord-alerts";
import { PushAlerts } from "./push-alerts";
import { pushSettings } from "@/lib/notifications/push/server";
import { discordSettings } from "@/lib/notifications/discord/server";
import { intlLocale } from "@/lib/format";
import { requestPreferences } from "@/lib/notifications/outbox/server";
import { readShopTheme } from "@/lib/shop/theme-schema";
import { visibleShopTheme } from "@/lib/shop/theme-policy";
import { loadShopAppearanceAccess, readCreditSetting } from "@/lib/shop/appearance-server";
import type { PromptPayType } from "@/lib/payments/promptpay-id";

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const { tab } = await searchParams;
  const selectedTab = typeof tab === "string" && ["shop", "payments", "notifications"].includes(tab) ? tab : "profile";
  const locale = await getLocale();
  const t = getDictionary(locale);

  const { user, session } = await requireCreator();
  await ensureShop(user.id, user.handle);
  const [shop, accounts, appearance, alerts, discord, push] = await Promise.all([
    getOwnShop(user.id),
    /**
     * ป้ายวิธีเข้าสู่ระบบต้องมาจากบัญชีที่ผูกไว้จริง
     * เดิมขึ้นว่า "เข้าสู่ระบบด้วย Google" ให้ทุกคน ทั้งที่เปิดอีเมล+รหัสผ่านได้แล้ว
     * (lib/auth.ts — เปิดเมื่อมี EMAIL_FROM) คนที่สมัครด้วยรหัสผ่านจึงถูกบอกเรื่องที่ไม่จริง
     */
    getDb()
      .select({ providerId: schema.account.providerId })
      .from(schema.account)
      .where(eq(schema.account.userId, user.id)),
    loadShopAppearanceAccess(user.id).catch(() => null),
    requestPreferences({ userId: user.id, sessionId: session.id }),
    discordSettings({ userId: user.id, sessionId: session.id }),
    pushSettings({ userId: user.id, sessionId: session.id }),
  ]);
  const hiddenCredit = await readCreditSetting(appearance).catch(() => null);
  const previewWork = shop?.portfolio.find(item => item.media?.contentType.startsWith("image/") || item.media?.posterUrl);
  const previewService = shop?.services.find(service => service.isActive);
  const providers = new Set(accounts.map((a) => a.providerId));
  const signInBadges = [
    providers.has("google") ? t.settings.signedInWithGoogle : null,
    // "credential" คือชื่อที่ Better Auth ใช้กับบัญชีอีเมล+รหัสผ่าน
    providers.has("credential") ? t.settings.signedInWithPassword : null,
  ].filter((x): x is string => x !== null);

  const plan = planDisplay((user.plan ?? "free") as PlanId);
  // Format PostgreSQL timestamps once, so the browser needn't parse database-specific
  // timestamps or reproduce the server's localized calendar during hydration.
  const notificationDate = (time: string) => new Date(time).toLocaleString(intlLocale(locale),
    { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" });

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 lg:py-8">
      <h1 className="text-xl font-semibold tracking-tight">{t.nav.settings}</h1>

      <Tabs key={selectedTab} defaultValue={selectedTab} className="mt-5">
        <TabsList className="grid w-full grid-cols-2 gap-1 sm:grid-cols-4 max-sm:[&>button]:px-1">
          <TabsTrigger value="profile">
            <User className="size-3.5" />
            {t.settings.profile}
          </TabsTrigger>
          <TabsTrigger value="shop">
            <Store className="size-3.5" />
            {t.nav.shop}
          </TabsTrigger>
          <TabsTrigger value="payments">
            <CreditCard className="size-3.5" />
            {t.settings.payments}
          </TabsTrigger>
          <TabsTrigger value="notifications">
            <Bell className="size-3.5" />
            {t.nav.inbox}
          </TabsTrigger>
        </TabsList>

        {/* โปรไฟล์ — ของจริงจาก session ทั้งหมด */}
        <TabsContent value="profile" className="mt-5">
          <Card className="gap-5 p-5">
            <div>
              <p className="font-medium">{t.settings.account}</p>
              <div className="mt-3 flex items-center gap-4">
                <UserAvatar
                  user={{
                    name: user.name,
                    email: user.email,
                    image: shop?.avatar?.url ?? user.image ?? null,
                  }}
                  className="size-16"
                />
                <div className="min-w-0">
                  <p className="font-medium">{user.name}</p>
                  <p className="truncate text-sm text-muted-foreground">{user.email}</p>
                  {signInBadges.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {signInBadges.map((label) => (
                        <Badge key={label} variant="secondary">
                          {label}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            <Separator />

            <div>
              <Label htmlFor="handle">{t.settings.handle}</Label>
              <div className="mt-1.5 flex items-center">
                <span className="rounded-l-lg border border-r-0 bg-muted px-3 py-2 text-sm text-muted-foreground">
                  {shopUrlPrefix()}
                </span>
                {/*
                  อ่านอย่างเดียว — เปลี่ยน handle = ลิงก์ที่ครีเอเตอร์แปะ bio ไว้ตายทันที
                  ปุ่มที่กดแล้วไม่บันทึกแย่กว่าไม่มีปุ่ม จึงล็อกไว้ตรง ๆ พร้อมบอกเหตุผล
                */}
                <Input
                  id="handle"
                  defaultValue={user.handle ?? ""}
                  readOnly
                  aria-describedby="handle-note"
                  className="rounded-l-none bg-muted/40"
                />
              </div>
              <p id="handle-note" className="mt-1.5 text-xs text-muted-foreground">
                {t.settings.handleLocked} — {t.settings.handleLockedHint}
              </p>
            </div>

            <Separator />

            <div>
              <p className="font-medium">{t.settings.contactTitle}</p>
              <div className="mt-3">
                <ContactForm initial={shop?.contactPhone ?? ""} />
              </div>
            </div>

            <Separator />

            <div className="flex flex-wrap items-center gap-3">
              <p className="flex-1 text-sm text-muted-foreground">{t.settings.editInShop}</p>
              <Button asChild size="sm" variant="outline">
                <Link href="/shop">{t.settings.goToShop}</Link>
              </Button>
            </div>
          </Card>
        </TabsContent>

        {/* หน้าร้าน */}
        <TabsContent value="shop" className="mt-5 space-y-4">
          {/*
            เดิมมีปุ่มเลือกสถานะซ้ำกับหน้า /shop แต่กดแล้วไม่บันทึกอะไรเลย
            แสดงสถานะจริงแล้วส่งไปแก้ที่เดียว ดีกว่ามีสองที่ที่ไม่ตรงกัน
          */}
          <Card className="flex-row flex-wrap items-center gap-4 p-5">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t.settings.shopStatusTitle}</p>
              <p className="text-sm text-muted-foreground">{t.settings.shopStatusDesc}</p>
            </div>
            <Badge variant="secondary">
              {t.shopStatus[(shop?.status ?? "open") as keyof typeof t.shopStatus]}
            </Badge>
            <Button asChild size="sm" variant="outline">
              <Link href="/shop">{t.common.edit}</Link>
            </Button>
          </Card>

          {shop && user.handle && appearance?.creatorPageId === shop.id && appearance.theme !== "off"
            ? <ShopThemeEditor key={`${shop.themeRevision}-${appearance.theme}`} revision={shop.themeRevision}
              initial={visibleShopTheme(readShopTheme(shop.theme), appearance.theme)} customAccent={appearance.theme === "accent"} shop={{
              name: shop.displayName, handle: user.handle, tagline: shop.tagline,
              avatar: shop.avatar?.url || user.image || null,
              image: previewWork?.media?.posterUrl || previewWork?.media?.url || previewService?.cover?.url || null,
              title: previewWork ? previewWork.title : previewService?.title ?? "",
            }} />
            : <Card className="gap-2 p-5">
                <div className="flex items-center gap-2">
                  <p className="font-medium">{t.settings.themeTitle}</p>
                  <ComingSoonBadge capabilities={CAPABILITY_SURFACES.settings.theme} />
                </div>
                <p className="text-sm text-muted-foreground">{t.settings.themeDesc}</p>
              </Card>}
          {user.handle && hiddenCredit !== null && <ShopCreditControl hidden={hiddenCredit} handle={user.handle} />}
        </TabsContent>

        {/* การรับเงิน */}
        <TabsContent value="payments" className="mt-5 space-y-4">
          <Card className="gap-4 p-5">
            <div>
              <p className="font-medium">PromptPay</p>
              <p className="text-sm text-muted-foreground">
                {t.settings.promptpayDesc}
              </p>
            </div>
            <PayoutForm
              initial={{
                type: (shop?.promptpayType ?? "phone") as PromptPayType,
                id: shop?.promptpayId ?? "",
                name: shop?.promptpayName ?? "",
                bankName: shop?.bankName ?? "",
                bankAccountNumber: shop?.bankAccountNumber ?? "",
                bankAccountName: shop?.bankAccountName ?? "",
                trueWalletPhone: shop?.trueWalletPhone ?? "",
                trueWalletName: shop?.trueWalletName ?? "",
              }}
            />
            <p className="rounded-lg bg-muted/60 p-3 text-xs leading-relaxed text-muted-foreground">
              {t.settings.noFeeNote}
            </p>
          </Card>

          {/*
            แพ็กเกจที่โชว์ต้องเป็นตัวที่ใช้ตัดสินลิมิตจริง (planDisplay → effectivePlan)
            ช่วงเบต้าทุกคนได้ Pro จึงไม่มีปุ่มอัปเกรด — ปุ่มที่ขายของที่ได้ไปแล้ว
            ทำให้คนเข้าใจว่ายังขาดอะไรอยู่
          */}
          <Card className="flex-row flex-wrap items-center gap-4 p-5">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{t.settings.currentPlan}</p>
              <p className="text-sm text-muted-foreground">
                {t.plan[plan.shown]}
                {plan.viaBeta ? ` · ${t.settings.planBetaNote}` : null}
              </p>
            </div>
            {plan.offerUpgrade ? (
              <Button asChild>
                <Link href="/pricing">{t.common.upgrade}</Link>
              </Button>
            ) : (
              <Button asChild variant="outline" size="sm">
                <Link href="/pricing">{t.settings.viewPlans}</Link>
              </Button>
            )}
          </Card>
        </TabsContent>

        {/* การแจ้งเตือน */}
        <TabsContent value="notifications" className="mt-5 space-y-4">
          {alerts && (alerts.editable
            ? <RequestAlerts key={user.id} owner={user.id} value={alerts.value} sandbox={alerts.sandbox} />
            : <Card className="gap-2 p-4 sm:p-5">
                <h2 className="font-semibold">{t.outbox.title}</h2>
                <p className="text-sm">{t.settings.notifyInApp}: {alerts.value.in_app ? t.common.on : t.outbox.off}</p>
                <p className="text-sm text-muted-foreground">{t.outbox.paused}</p>
              </Card>)}
          {push && <PushAlerts key={push.session} value={{
            ...push, devices: push.devices.map(device => ({
              ...device, created: notificationDate(device.created),
              lastSuccess: device.lastSuccess && notificationDate(device.lastSuccess),
            })),
          }} />}
          {discord && <DiscordAlerts key={discord.shop} owner={user.id} value={{
            ...discord, last_success: discord.last_success && notificationDate(discord.last_success),
          }} />}
          {[
            {
              icon: Bell,
              title: t.settings.notifyInApp,
              body: t.settings.notifyInAppBody,
              capabilities: undefined,
            },
            {
              icon: MessageSquare,
              title: t.settings.notifyEmail,
              body: t.settings.notifyEmailBody,
              capabilities: undefined,
            },
            {
              icon: Bell,
              title: t.push.title,
              body: t.settings.notifyPushBody,
              capabilities: CAPABILITY_SURFACES.settings.push,
            },
            {
              icon: MessageSquare,
              title: "Discord",
              body: t.settings.notifyDiscordBody,
              capabilities: CAPABILITY_SURFACES.settings.discord,
            },
          ].filter(n => (!alerts || n.capabilities) && (!discord || n.capabilities !== CAPABILITY_SURFACES.settings.discord)
            && (!push || n.capabilities !== CAPABILITY_SURFACES.settings.push)).map((n) => (
            <Card key={n.title} className="flex-row items-center gap-4 p-4">
              <div className="grid size-9 shrink-0 place-items-center rounded-lg border bg-muted/50">
                <n.icon className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 font-medium">{n.title}</p>
                <p className="text-sm text-muted-foreground">{n.body}</p>
              </div>
              {n.capabilities ? (
                <ComingSoonBadge capabilities={n.capabilities} />
              ) : (
                <Badge variant="secondary">{t.common.on}</Badge>
              )}
            </Card>
          ))}
        </TabsContent>
      </Tabs>
    </div>
  );
}
