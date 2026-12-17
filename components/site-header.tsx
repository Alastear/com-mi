"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { Route } from "next";
import { LayoutDashboard, LogOut, Receipt, Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Logo } from "@/components/brand";
import { LanguageToggle, ThemeToggle } from "@/components/toggles";
import { useDict } from "@/lib/i18n/client";
import { signOut } from "@/lib/auth-client";
import { NotificationBell } from "@/components/notification-bell";
import { UserAvatar } from "@/components/user-avatar";

/**
 * ผู้ใช้ที่ล็อกอินอยู่ ส่งมาจาก layout ฝั่ง server
 *
 * ส่งเป็น prop แทนที่จะให้ header ยิง useSession() เอง เพราะ layout เป็น Server Component
 * ที่รู้ session อยู่แล้ว — ยิงซ้ำฝั่ง client จะได้ปุ่ม "เข้าสู่ระบบ" กระพริบก่อนหนึ่งจังหวะ
 * ทุกครั้งที่โหลดหน้า ทั้งที่ผู้ใช้ล็อกอินอยู่
 */
export type HeaderUser = {
  name: string;
  email: string;
  image?: string | null;
  /**
   * มี handle = เปิดร้านแล้ว = เป็นครีเอเตอร์
   *
   * ไม่ได้ใช้คอลัมน์ `role` แยก เพราะจะกลายเป็นความจริงชุดที่สองที่ขัดกับ
   * การมีอยู่ของหน้าร้านได้ — และคนคนเดียวเป็นทั้งคนซื้อและครีเอเตอร์พร้อมกันอยู่แล้ว
   */
  handle?: string | null;
};

export function SiteHeader({ user }: { user?: HeaderUser | null }) {
  const t = useDict();
  const router = useRouter();
  const pathname = usePathname();

  async function handleSignOut() {
    await signOut();
    router.push("/");
    router.refresh();
  }

  /** เมนูของคนที่ล็อกอินอยู่ — คนซื้อเห็น "เปิดร้าน" ครีเอเตอร์เห็น "หลังบ้าน" */
  const accountLinks: Array<{ href: Route; label: string; icon: typeof Receipt }> = [
    { href: "/my/requests", label: t.nav.myRequests, icon: Receipt },
    user?.handle
      ? { href: "/dashboard", label: t.nav.creatorArea, icon: LayoutDashboard }
      : { href: "/onboarding", label: t.nav.openShop, icon: Store },
  ];

  /**
   * หน้าแรกเป็นหน้าหาครีเอเตอร์แล้ว เมนูจึงพาไปที่ "รายการเต็ม" ไม่ใช่ย้อนกลับหน้าเดิม
   * และต้องมีทางเข้าฝั่งครีเอเตอร์ให้ชัด เพราะเนื้อหานั้นไม่ได้อยู่หน้าแรกอีกต่อไป
   */
  const links: Array<{ href: Route; label: string }> = [
    { href: "/explore", label: t.nav.explore },
    { href: "/for-creators", label: t.nav.forCreators },
    { href: "/pricing", label: t.nav.pricing },
  ];

  return (
    <header className="glass-bar z-40 border-b md:sticky md:top-0">
      <div className="page-width flex flex-wrap items-center gap-x-1 max-[360px]:px-3 md:h-16 md:flex-nowrap md:gap-3">
        <Logo className="max-[360px]:gap-1 max-[360px]:text-lg" />

        <nav aria-label={t.nav.menu} className="order-last flex w-full flex-wrap items-center justify-between gap-1 border-t py-1 md:order-none md:ml-5 md:w-auto md:gap-2 md:border-0 md:py-0">
          {links.map((l) => (
            <Link key={l.href} href={l.href} aria-current={pathname === l.href ? "page" : undefined}
              className="inline-flex min-h-11 items-center rounded-lg px-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground aria-[current]:bg-accent aria-[current]:text-primary sm:px-3">
              {l.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex min-h-14 items-center gap-0.5 md:gap-1">
          {user ? <NotificationBell /> : null}
          <div className="flex items-center md:mr-2 md:border-r md:pr-2"><LanguageToggle /><ThemeToggle /></div>
          {user ? (
            /*
             * เดิมปุ่มนี้ลิงก์ตรงไป /dashboard ซึ่งบังคับให้ทุกคนต้องจอง handle ก่อน
             * คนที่มาจ้างวาดจึงถูกดันเป็นครีเอเตอร์ทั้งที่ไม่ได้ต้องการ — ตอนนี้เป็นเมนู
             * ที่พาไปคำขอของตัวเองก่อน ส่วนการเปิดร้านเป็นทางเลือกที่กดเองเมื่อไรก็ได้
             */
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="gap-2">
                  <div aria-hidden><UserAvatar user={user} className="size-6" /></div>
                  <span className="max-lg:sr-only lg:max-w-32 lg:truncate">{user.name}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="truncate font-normal text-muted-foreground">
                  {user.email}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {accountLinks.map((l) => (
                  <DropdownMenuItem key={l.href} asChild>
                    <Link href={l.href}>
                      <l.icon className="size-4" />
                      {l.label}
                    </Link>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleSignOut}>
                  <LogOut className="size-4" />
                  {t.common.signOut}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button asChild size="sm">
              <Link href="/sign-in">{t.common.signIn}</Link>
            </Button>
          )}

        </div>
      </div>
    </header>
  );
}
