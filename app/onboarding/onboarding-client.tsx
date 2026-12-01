"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo } from "@/components/brand";
import { useDict } from "@/lib/i18n/client";
import { checkHandle } from "@/lib/handles";
import { claimHandle, type ClaimResult } from "./actions";
import { cn } from "@/lib/utils";
import { shopUrlDisplay } from "@/lib/site";

export function OnboardingClient() {
  const t = useDict();
  const [handle, setHandle] = useState("");
  const [state, action, pending] = useActionState<ClaimResult, FormData>(claimHandle, undefined);

  // ตรวจรูปแบบฝั่ง client เพื่อ feedback ทันที — ฝั่ง server ตรวจซ้ำเสมอ
  const local = checkHandle(handle);
  const serverError = state?.attempted === handle ? state.error : null;
  const message =
    serverError === "taken"
      ? t.onboarding.taken
      : serverError === "reserved" || (!local.ok && local.reason === "reserved")
        ? t.onboarding.reserved
        : !local.ok && handle.length > 0
          ? t.onboarding.format
          : null;

  const valid = local.ok && !serverError;

  return (
    <main id="main-content" tabIndex={-1} className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <Logo />
        </div>

        <Card className="gap-5 p-6 sm:p-8">
          <div>
            <h1 className="text-2xl font-semibold">{t.onboarding.title}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t.onboarding.subtitle}</p>
          </div>

          <form action={action} className="space-y-4">
            <div>
              <Label htmlFor="handle">{t.settings.handle}</Label>
              <div className="mt-1.5 flex items-center">
                <span aria-hidden className="grid min-h-11 place-items-center rounded-l-lg border border-r-0 bg-muted px-3 text-muted-foreground">@</span>
                <Input
                  id="handle"
                  name="handle"
                  value={handle}
                  autoComplete="off"
                  maxLength={30}
                  required
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(e) => setHandle(e.target.value.toLowerCase())}
                  className="rounded-l-none"
                  aria-invalid={message ? true : undefined}
                  aria-describedby="handle-msg"
                />
              </div>

              <p
                id="handle-msg"
                className={cn(
                  "mt-1.5 flex items-center gap-1.5 text-xs",
                  message ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {message ? (
                  <>
                    <X className="size-3.5 shrink-0" />
                    {message}
                  </>
                ) : valid ? (
                  <>
                    <Check className="size-3.5 shrink-0 text-success" />
                    {shopUrlDisplay(local.handle)}
                  </>
                ) : (
                  t.onboarding.hint
                )}
              </p>
            </div>

            <Button type="submit" className="w-full" disabled={!valid || pending}>
              {t.onboarding.submit}
              <ArrowRight className="size-4" />
            </Button>
          </form>

          <div className="border-t pt-4">
            <Button asChild variant="ghost" size="sm" className="-ml-2">
              <Link href="/explore">{t.onboarding.buyerBack}</Link>
            </Button>
          </div>
        </Card>
      </div>
    </main>
  );
}
