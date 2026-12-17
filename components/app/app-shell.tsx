"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3,
  Gavel,
  Images,
  FolderOpen,
  LayoutDashboard,
  ListChecks,
  Menu,
  Settings,
  Store,
  LayoutList,
  Users,
  Send,
  ExternalLink,
  FileDown,
} from "lucide-react";
import { Logo } from "@/components/brand";
import { Disclosure } from "@/components/disclosure";
import { ComingSoonBadge } from "@/components/locked-feature";
import { CAPABILITY_SURFACES, capabilityPresentation } from "@/lib/capabilities/registry";
import { planDisplay, type PlanId } from "@/lib/billing/plans";
import { LanguageToggle, ThemeToggle } from "@/components/toggles";
import { UserAvatar } from "@/components/user-avatar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useState } from "react";
import { NotificationBell } from "@/components/notification-bell";
import { useDict, useLocale } from "@/lib/i18n/client";
import { signOut } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { shopHref } from "@/lib/routes";
import { shopUrlDisplay } from "@/lib/site";

/**
 * สถานะจาก registry ใช้ร่วมทั้ง desktop/mobile — planned/internal/beta/paused
 * อยู่ในกลุ่ม upcoming ยกเว้นเครื่องมือที่เปิดจริงให้ร้านนี้แล้ว
 * ป้ายไม่ใช่ permission gate: query/action ของฟีเจอร์จริงต้องตรวจฝั่ง server เสมอ
 */
type Tools = { analyticsTool: "analytics" | "csv_export" | null; clients: boolean; listings: boolean };

function useNavItems({ analyticsTool, clients, listings }: Tools) {
  const t = useDict();
  const { locale } = useLocale();
  return [
    { href: "/dashboard", label: t.nav.dashboard, icon: LayoutDashboard },
    { href: "/orders", label: t.nav.orders, icon: ListChecks },
    { href: "/shop", label: t.nav.shop, icon: Store },
    { href: "/services", label: t.nav.services, icon: LayoutList },
    { href: "/invites", label: t.nav.invites, icon: Send },
    { href: "/listings", label: t.nav.listings, icon: Gavel,
      ...(listings ? { capabilities: CAPABILITY_SURFACES.nav["/listings"] } : capabilityPresentation(CAPABILITY_SURFACES.nav["/listings"])) },
    { href: "/portfolio", label: t.nav.portfolio, icon: Images },
    { href: "/files", label: locale === "th" ? "จัดการไฟล์" : "Files", icon: FolderOpen },
    { href: "/clients", label: t.nav.clients, icon: Users,
      ...(clients ? { capabilities: CAPABILITY_SURFACES.nav["/clients"] } : capabilityPresentation(CAPABILITY_SURFACES.nav["/clients"])) },
    { href: "/analytics", label: analyticsTool === "csv_export" ? t.analytics.csv.nav : t.nav.analytics, icon: analyticsTool === "csv_export" ? FileDown : BarChart3,
      ...(analyticsTool ? { capabilities: [analyticsTool] } : capabilityPresentation(CAPABILITY_SURFACES.nav["/analytics"])) },
    { href: "/settings", label: t.nav.settings, icon: Settings },
  ] as const;
}

function NavList({ onNavigate, tools }: { onNavigate?: () => void; tools: Tools }) {
  const pathname = usePathname();
  const items = useNavItems(tools);
  const t = useDict();
  const groups = [
    { title: t.redesign.workspace, items: items.filter((i) => ["/dashboard", "/orders", "/invites"].includes(i.href)) },
    { title: t.redesign.manageShop, items: items.filter((i) => ["/shop", "/services", "/portfolio", "/files", "/settings"].includes(i.href) || ("capabilities" in i && !i.soon)) },
  ];
  const upcoming = items.filter((i) => "soon" in i && i.soon);
  function navLink(item: (typeof items)[number]) {
    const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
    return (
      <Link key={item.href} href={item.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
        className={cn("flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
          active ? "bg-accent font-semibold text-accent-foreground ring-1 ring-primary/15" : "text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground")}>
        <item.icon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">{item.label}</span>
        {"soon" in item && item.soon && <ComingSoonBadge capabilities={item.capabilities} />}
      </Link>
    );
  }
  return (
    <nav className="flex flex-col gap-4 p-3">
      {groups.map((group) => <div key={group.title}>
        <p className="mb-1 px-3 text-xs font-medium text-muted-foreground">{group.title}</p>
        {group.items.map(navLink)}
      </div>)}
      {upcoming.length > 0 && <Disclosure title={t.redesign.upcoming} className="mx-2 text-muted-foreground" open={upcoming.some((i) => pathname === i.href || pathname.startsWith(`${i.href}/`)) || undefined}>
        {upcoming.map(navLink)}
      </Disclosure>}
    </nav>
  );
}

export type SessionUser = {
  name: string;
  email: string;
  image: string | null;
  handle: string | null;
  plan: string;
};

export function AppShell({
  user,
  children,
  tools,
}: {
  user: SessionUser;
  children: React.ReactNode;
  tools: Tools;
}) {
  const t = useDict();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();
  const currentPage = useNavItems(tools).find((item) => pathname === item.href || pathname.startsWith(`${item.href}/`));
  /**
   * ⚠️ ป้ายแพ็กเกจต้องมาจากแพ็กเกจที่ใช้จริง ไม่ใช่ค่าที่เก็บใน DB
   * เดิมอ่าน `user.plan` ตรง ๆ ช่วงเบต้าทุกคนจึงเห็น "Free" + ปุ่มอัปเกรดทุกหน้า
   * ทั้งที่ได้ลิมิตของ Pro อยู่แล้ว (effectivePlan) และข้อความชวนอัปเกรดก็สัญญา
   * "แจ้งเตือนทันที" ซึ่งยังไม่มีโค้ดรองรับ
   */
  const plan = planDisplay(user.plan as PlanId);
  const isPro = plan.shown !== "free";
  // ยังไม่ได้ตั้ง handle = ยังไม่ได้ทำ onboarding — ชี้ไปหน้า onboarding แทนหน้าร้าน
  const shopPageHref = user.handle ? shopHref(user.handle) : "/onboarding";

  async function handleSignOut() {
    await signOut();
    router.push("/");
    router.refresh();
  }

  return (
    <div className="flex min-h-full flex-1">
      {/* Sidebar — desktop */}
      <aside aria-label={t.redesign.workspace} className="glass-panel sticky top-0 hidden h-dvh w-64 shrink-0 flex-col overflow-y-auto border-r lg:flex">
        <div className="flex h-16 shrink-0 items-center border-b px-6">
          <Logo href="/dashboard" />
        </div>
        <NavList tools={tools} />

        <div className="mt-auto p-3">
          <div className="border-t px-3 pt-3">
            <div className="flex items-center gap-2">
              <Badge variant={isPro ? "default" : "secondary"}>
                {t.plan[plan.shown]}
              </Badge>
            </div>
            {plan.offerUpgrade ? (
              <>
                <Button asChild size="sm" className="mt-3 w-full">
                  <Link href="/pricing">{t.common.upgrade}</Link>
                </Button>
              </>
            ) : plan.viaBeta ? (
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                {t.settings.planBetaNote}
              </p>
            ) : null}
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Topbar */}
        <header className="glass-bar sticky top-0 z-30 flex h-16 items-center gap-2 border-b px-4 lg:px-8">
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label={t.redesign.menu}>
                <Menu className="size-4" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" aria-describedby={undefined} className="w-72 data-[side=left]:w-72 max-w-[calc(100vw-2rem)] p-0">
              <SheetTitle className="flex h-18 shrink-0 items-center px-6">
                <Logo href="/dashboard" />
              </SheetTitle>
              <NavList tools={tools} onNavigate={() => setMenuOpen(false)} />
            </SheetContent>
          </Sheet>

          <p className="hidden text-sm font-semibold md:block">{currentPage?.label ?? t.redesign.workspace}</p>
          {user.handle ? (
            <Link
              href={shopPageHref}
              className="ml-4 hidden min-w-0 items-center gap-2 truncate border-l pl-4 text-xs text-muted-foreground hover:text-primary xl:flex"
            >
              {shopUrlDisplay(user.handle)}<ExternalLink className="size-3 shrink-0" aria-hidden />
            </Link>
          ) : (
            <Link href="/onboarding" className="hidden text-sm text-primary sm:block">
              {t.auth.finishSetup}
            </Link>
          )}

          <div className="ml-auto flex items-center gap-1">
            <NotificationBell />
            <LanguageToggle />
            <ThemeToggle />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="ml-1 rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  aria-label={user.name}
                >
                  <UserAvatar user={user} className="size-8" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel>
                  <p className="truncate text-sm">{user.name}</p>
                  <p className="truncate text-xs font-normal text-muted-foreground">
                    {user.handle ? `@${user.handle}` : user.email}
                  </p>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href={shopPageHref}>{t.studio.preview}</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/explore">{t.nav.explore}</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/my/requests">{t.nav.myRequests}</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/settings">{t.nav.settings}</Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleSignOut}>{t.common.signOut}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
