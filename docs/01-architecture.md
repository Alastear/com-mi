# 01 — Architecture & Cost Strategy

---

## 1. Stack (เวอร์ชันที่ตรวจสอบจาก npm registry แล้ว ณ ส.ค. 2026)

| ชั้น | เทคโนโลยี | เวอร์ชัน | เหตุผล |
|---|---|---|---|
| Framework | **Next.js** (App Router) | `16.2.12` | ตามที่ระบุ + Cache Components/PPR ช่วยลดต้นทุน DB โดยตรง |
| UI runtime | **React** | `19.2.8` | มากับ Next 16 |
| Language | **TypeScript** | `5.x` strict | |
| Styling | **Tailwind CSS** | `4.3.3` | CSS-first config, ไม่ต้องมี `tailwind.config.js` |
| Components | **shadcn/ui** (บน Base UI) | latest | copy-in ไม่ใช่ dependency → คุม bundle ได้เอง |
| DB | **Neon Postgres** | — | ตามที่ระบุ, scale-to-zero |
| DB driver | **@neondatabase/serverless** | `1.1.0` | HTTP driver ไม่ต้องมี connection pool → Neon หลับได้จริง |
| ORM | **Drizzle ORM** | `0.45.2` | SQL-first, bundle เล็ก, migration เป็นไฟล์ SQL อ่านออก |
| Auth | **Better Auth** | `1.6.25` | ดู §3 |
| Storage | **Cloudflare R2** ผ่าน `@aws-sdk/client-s3` | `3.x` | ไม่คิดค่า egress — รูปหน้าร้านโดนเปิดซ้ำมากที่สุด (ย้ายจาก Vercel Blob 2026-09) |
| Billing | **stripe** | `22.4.0` | Stripe เปิดให้ธุรกิจไทยแล้ว + PromptPay + subscription |
| Email | **resend** | `6.18.1` | free 3,000 ฉบับ/เดือน, React Email |
| Web Push | **web-push** | `4.0.0` | สร้างข้อความเข้ารหัสและลงนาม VAPID ส่งผ่าน push service ของเบราว์เซอร์ |
| Validation | **zod** | `4.4.3` | |
| URL state | **nuqs** | `2.9.4` | filter/tab state ใน URL → ลด client state, แชร์ลิงก์ได้ |
| Charts | **Recharts** หรือ SVG เอง | — | เฉพาะหน้า analytics (lazy load) |

### สิ่งที่ตั้งใจ *ไม่* ใส่
- ❌ Redis / Upstash — rate limit ทำใน Postgres ได้ ไม่ต้องเพิ่ม vendor + ค่าใช้จ่าย
- ❌ tRPC — Server Actions + Zod ครอบคลุมแล้ว
- ❌ Prisma — engine binary ใหญ่ ทำ cold start แย่ลง
- ❌ Edge Runtime — Vercel เลิกแนะนำแล้ว, Fluid Compute ให้ Node.js เต็มรูปแบบในราคาเท่ากัน
- ❌ State library (Redux/Zustand) — RSC + Server Actions + nuqs พอ

---

## 2. Rendering strategy — หัวใจของการประหยัดทรัพยากร

เปิด Cache Components:

```ts
// next.config.ts
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  cacheComponents: true,   // เปิด `use cache` + cacheLife + cacheTag + PPR เป็น default
  images: {
    // ดู §5 — เราจะไม่ใช้ Vercel Image Optimization
    unoptimized: true,
  },
  typedRoutes: true,
}

export default nextConfig
```

> `cacheComponents` รวม flag `ppr`, `useCache`, `dynamicIO` ไว้ในตัวเดียว และ `experimental.ppr` ถูกถอดออกแล้วใน v16
> ทุกอย่าง **dynamic by default** — เราเลือกเองว่าจะ cache ตรงไหน

### แผนที่การ render ต่อหน้า

| หน้า | กลยุทธ์ | cacheLife | invalidate ด้วย |
|---|---|---|---|
| `/` landing, `/pricing`, `/legal/*` | static ล้วน | `max` | deploy |
| `/@[handle]` หน้าร้าน | `use cache` + `cacheTag('creator:'+handle)` | `hours` | `updateTag()` ตอนครีเอเตอร์กด save |
| `/@[handle]/s/[slug]` | `use cache` + `cacheTag('service:'+id)` | `hours` | `updateTag()` |
| `/@[handle]/queue` คิวสาธารณะ | `use cache` + `cacheTag('queue:'+creatorId)` | `minutes` | `updateTag()` ตอนสถานะ order เปลี่ยน |
| `/explore` | `use cache` | `hours` | cron รายวัน |
| `/@[handle]/a/[id]` ประมูล | dynamic ตรวจสิทธิ์และราคาจาก DB แยกผู้ชม | — | รีเฟรชหลังเสนอราคา เมื่อถึงเวลาปิด และทุก 15 วินาทีที่เปิดดู |
| `/dashboard/**` backoffice | dynamic ทั้งหมด ไม่ cache | — | — |
| `/my/**` ฝั่งลูกค้า | dynamic | — | — |

**ผลลัพธ์:** traffic ส่วนใหญ่ (คนกดลิงก์จาก bio Twitter มาดูหน้าร้าน) จะถูกเสิร์ฟจาก CDN cache **โดยไม่แตะ Neon เลย**
ซึ่งสำคัญมากเพราะ Neon free plan ให้ **100 CU-hours/เดือน** และหลับหลังไม่มี query 5 นาที ([Neon pricing](https://neon.com/pricing)) — ถ้าปล่อยให้ทุก pageview ยิง query, DB จะตื่นตลอดเวลาและโควตาหมดใน ~2 สัปดาห์

### ตัวอย่างรูปแบบที่จะใช้จริง

```ts
// lib/queries/creator.ts
import { cacheLife, cacheTag } from 'next/cache'

export async function getCreatorPage(handle: string) {
  'use cache'
  cacheLife('hours')
  cacheTag(`creator:${handle}`)

  return db.query.creatorPage.findFirst({
    where: eq(creatorPage.handle, handle),
    with: { services: true, portfolio: { limit: 12 }, reviews: { limit: 5 } },
  })
}
```

### ⚠️ กับดัก: `loading.tsx` ทำให้ 404 กลายเป็น 200 (soft-404)

**เจอจริงตอนสร้าง prototype และแก้แล้ว — อย่าเผลอทำซ้ำ**

วาง `loading.tsx` ไว้ที่ `app/(public)/[handle]/` → Next สร้าง Suspense boundary ครอบ segment นั้น
**และ segment ลูกทั้งหมด** แล้วเริ่ม stream response ทันที
header `200` จึงถูกส่งออกไปก่อนที่ page จะได้เรียก `notFound()`

ผลลัพธ์: `/handle-ที่ไม่มีอยู่` คืน **HTTP 200 พร้อมเนื้อหาหน้า 404**
Google จะ index หน้าที่ไม่มีอยู่จริง — ร้ายแรงมากสำหรับโปรดักต์ที่โตด้วยการแชร์ลิงก์หน้าร้าน

| วิธีแก้ | ได้ผลไหม | หมายเหตุ |
|---|---|---|
| ย้ายการเช็คไปที่ `layout.tsx` ของ `[handle]` | ✅ สำหรับ segment นั้น | layout รันจบก่อน fallback ถูกส่งออก |
| เพิ่ม `layout.tsx` ที่ `s/[slug]` ด้วย | ❌ | layout ลูกยังอยู่ใน boundary ของ `loading.tsx` ตัวบน — ยังคืน 200 |
| **ไม่ใช้ `loading.tsx` เลย ใช้ `<Suspense>` ครอบเฉพาะส่วนที่ดึงข้อมูลในหน้า** | ✅ ทั้ง subtree | **เลือกวิธีนี้** — และตรงกับ PPR ที่วางไว้อยู่แล้ว |

โครงที่ใช้จริง: `app/(public)/[handle]/layout.tsx` เช็คว่ามี handle นี้จริงไหม (404 เร็วและถูกต้อง)
ส่วน skeleton อยู่ใน `components/creator-page-skeleton.tsx` รอเอาไปใส่ `<Suspense>` ตอนมี data layer

> ตรวจ regression ด้วยคำสั่งเดียว:
> ```bash
> curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3450/handle-ที่ไม่มีอยู่   # ต้องได้ 404
> ```

### ⚠️ กับดัก: `params` ไม่ถูกถอด percent-encoding (เจอตอนทำ service editor)

Next ส่งค่าใน `params` มา **ดิบ ๆ ตามที่อยู่ใน URL** ไม่ได้ `decodeURIComponent` ให้

`/@somchai/s/วาดภาพครึ่งตัว` → `params.slug === "%E0%B8%A7%E0%B8%B2%E0%B8%94..."`
เอาไปเทียบกับ slug ใน DB จึงไม่มีวันตรง หน้าเมนูภาษาไทยขึ้น 404 ทั้งหมด

อันตรายเป็นพิเศษเพราะ **slug ภาษาอังกฤษไม่มีอะไรให้เข้ารหัส เลยผ่านปกติ** —
เทสต์ด้วยข้อมูลอังกฤษอย่างเดียวจะไม่เจอบั๊กนี้เลย ทั้งที่ผู้ใช้จริงเป็นคนไทย

ถอดที่ชั้น query จุดเดียว (`lib/queries/creator.ts`) ไม่ใช่ที่แต่ละ page —
`params` ถูกอ่านจากหลายที่ (page, `generateMetadata`, layout, `opengraph-image`)
ลืมที่ใดที่หนึ่งจะพังเฉพาะทางนั้นแบบเงียบ ๆ

เรื่องเดียวกันกับ slug: regex ต้องมี `\p{M}` ด้วย ไม่ใช่แค่ `\p{L}`
สระบน/ล่างและวรรณยุกต์ไทย (ิ ึ ั ่ ้) เป็น Mark ไม่ใช่ Letter
ถ้าตัดทิ้ง "ครึ่ง" กับ "ครัง" จะเหลือ "ครง" เหมือนกัน คนละคำแต่ slug ชนกัน

```ts
// app/(app)/page/actions.ts
'use server'
import { updateTag } from 'next/cache'

export async function saveCreatorPage(input: Input) {
  const { user } = await requireSession()
  const parsed = CreatorPageSchema.parse(input)
  await db.update(creatorPage).set(parsed).where(eq(creatorPage.userId, user.id))
  updateTag(`creator:${parsed.handle}`)   // cache หน้าร้านถูกล้างทันที
}
```

---

## 3. Authentication

### เลือก Better Auth ไม่ใช่ Auth.js/NextAuth

Auth.js ประกาศรวมเข้ากับ Better Auth และทีม Auth.js เองแนะนำให้โปรเจกต์ใหม่ใช้ Better Auth
([Neon guide](https://neon.com/guides/nextauth-neon-auth-better-auth-postgres), [LogRocket 2026](https://blog.logrocket.com/best-auth-library-nextjs-2026/))
สำหรับสแตก Drizzle + Neon โดยเฉพาะ Better Auth มี adapter ตรงและ type-safe เต็มรูปแบบ

```ts
// lib/auth.ts
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { db } from '@/lib/db'
import * as schema from '@/lib/db/schema'

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 30,      // 30 วัน
    updateAge: 60 * 60 * 24,           // ต่ออายุวันละครั้ง (ลด write ลง DB)
    cookieCache: { enabled: false },   // ตรวจ session ปัจจุบันทุก request
  },
  user: {
    additionalFields: {
      handle:    { type: 'string', required: false, input: false },
      plan:      { type: 'string', defaultValue: 'free', input: false },
      planUntil: { type: 'date',   required: false, input: false },
    },
  },
})
```

### ⚠️ กับดัก: `auth` instance ต้อง lazy เหมือน `getDb()`

**เจอจริงตอนทำ Phase 0 — `next build` พังทั้ง build**

`betterAuth({ database: drizzleAdapter(getDb(), …) })` ที่เขียนไว้ระดับโมดูล จะเรียก `getDb()`
ตั้งแต่ตอนที่ Next ประเมินโมดูลของ route ในขั้น **"Collecting page data"** ระหว่าง build
→ `Error: DATABASE_URL is not set` → build ตาย

เกิดได้สองสถานการณ์:
1. build ในเครื่อง — production build **ไม่โหลด `.env.development.local`** (โหลดแค่ `.env.local`, `.env.production*`, `.env`)
2. deploy ครั้งแรก — ก่อน env ถูก provision

```ts
// lib/auth.ts — singleton แบบ lazy
let _auth: ReturnType<typeof createAuth> | null = null;
export function getAuth() {
  if (!_auth) _auth = createAuth();
  return _auth;
}

// app/api/auth/[...all]/route.ts — เรียกข้างใน handler ไม่ใช่ที่ top level
export async function GET(req: Request)  { return toNextJsHandler(getAuth()).GET(req) }
export async function POST(req: Request) { return toNextJsHandler(getAuth()).POST(req) }
```

### ⚠️ กับดัก: `matcher` ใน `proxy.ts` ต้องเป็น literal ล้วน

`matcher: PATHS.map((p) => \`${p}/:path*\`)` ทำให้ build พังทันที —
Next วิเคราะห์ค่านี้ตอน compile จึงรับได้แค่ string / array ที่เขียนตรง ๆ เท่านั้น
เพิ่ม route ใหม่ในกลุ่ม `(app)` แล้วต้องมาเติมใน matcher ด้วยมือทุกครั้ง

---

### Session และการเพิกถอนสิทธิ์

ปิด `cookieCache` ใน [lib/auth.ts](../lib/auth.ts) เพราะสำเนาที่เซ็นแล้วเคยให้เข้าหน้าส่วนตัวต่อได้แม้เพิกถอน session ใน DB แล้ว คุกกี้ยังใช้ระบุ session แต่ [getSession](../lib/auth-guard.ts) ตรวจข้อมูลปัจจุบันและไม่รับบัญชีที่ถูกระงับ เมื่อเปลี่ยน `handle` ระหว่าง onboarding ให้ redirect ไปหน้าถัดไปได้เลย

React `cache()` รวมการอ่านซ้ำของ layout และ page ภายในการ render เดียวเท่านั้น Server Action และ Route Handler ต้องตรวจสิทธิ์เองทุกครั้ง `requireAdmin` ตรวจ role บัญชีและ session ที่ยังไม่หมดอายุใน query เดียว การเขียนออเดอร์และตั้งค่าช่องทางตรวจซ้ำใน SQL ใกล้จุดบันทึก

ทดสอบด้วยคุกกี้ที่เซ็นจากรุ่นเดิมในระบบจำลอง: หลังลบ session แล้ว `/dashboard` ส่งกลับไป `/sign-in` และ `/api/notifications` ตอบ 401 ตั้งแต่ request ถัดไป

### ช่องทางเข้าสู่ระบบ

รองรับ Google และอีเมล/รหัสผ่านพร้อม OTP เมื่อตั้งค่าระบบอีเมล ดูเงื่อนไขใน [lib/auth.ts](../lib/auth.ts) ส่วน [Discord](ROLLOUT-IMPLEMENTATION.md#dsc) ใช้ webhook ของร้าน ไม่ผูกกับบัญชีเข้าสู่ระบบ

### Route protection ด้วย `proxy.ts` (Next 16 เปลี่ยนชื่อจาก `middleware.ts`)

```ts
// proxy.ts  ← ชื่อไฟล์ใหม่ของ Next.js 16
import { NextResponse, type NextRequest } from 'next/server'
import { getSessionCookie } from 'better-auth/cookies'

export function proxy(req: NextRequest) {
  // เช็คแค่ "มีคุกกี้ไหม" เท่านั้น — ไม่ query DB ที่ชั้นนี้
  if (!getSessionCookie(req)) {
    const url = new URL('/sign-in', req.url)
    url.searchParams.set('next', req.nextUrl.pathname)
    return NextResponse.redirect(url)
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/dashboard/:path*', '/orders/:path*', '/services/:path*', '/settings/:path*', '/my/:path*'],
}
```

> **หลักการความปลอดภัย:** proxy เป็นแค่ UX gate เท่านั้น (กันหน้าจอกระพริบ)
> การตรวจสิทธิ์จริงต้องอยู่ใน Server Action / Route Handler ทุกจุดเสมอ — ดู §7

---

## 4. Database layer

```ts
// lib/db/index.ts
import { drizzle } from 'drizzle-orm/neon-http'
import { neon } from '@neondatabase/serverless'
import * as schema from './schema'

function createDb() {
  const sql = neon(process.env.DATABASE_URL!)
  return drizzle(sql, { schema })
}

// lazy init — ห้ามเรียก neon() ที่ top level
let _db: ReturnType<typeof createDb> | null = null
export function getDb() {
  if (!_db) _db = createDb()
  return _db
}
```

> ⚠️ **สองกับดักที่ต้องรู้ไว้ก่อน:**
> 1. `neon()` จะ **throw ถ้าไม่มี `DATABASE_URL`** และ Next.js รันโค้ด top-level ตอน build → `next build` จะพังใน deploy ครั้งแรกก่อนที่ Marketplace จะ provision env ให้ ดังนั้นต้อง lazy init เสมอ
> 2. **ห้ามห่อ db client ด้วย JavaScript `Proxy`** เพื่อทำ lazy init — เป็น pattern ที่เจอบ่อยแต่พังกับ auth library ที่ตรวจสอบ property ของ adapter object ผลคือ request ค้างโดยไม่มี error ให้ดู ใช้ฟังก์ชัน `getDb()` ธรรมดาแทน

**ทำไมใช้ `neon-http` ไม่ใช่ `neon-serverless` (WebSocket):**
HTTP driver คือ stateless one-shot ต่อ query ไม่ต้องเปิด/ปิด connection ไม่ต้องมี pooler
ผลคือไม่มี idle connection ค้างไว้ → Neon ตัดสินใจ scale-to-zero ได้เร็ว → ประหยัด CU-hours จริง

**เมื่อไหร่ที่ต้องใช้ WebSocket driver:** เฉพาะจุดที่ต้อง interactive transaction จริง ๆ
การปิดประมูลและการแปลงคำเชิญเป็นออเดอร์ใช้ `db.batch()` กับ CTE ผ่าน HTTP ได้แล้ว ให้แยก client ตัวที่สองเฉพาะกรณีที่เลี่ยง interactive transaction ไม่ได้

**การจัดสรรช่อง CAP-01:** [คำขอหน้าร้าน ใบเชิญ และการจอง](../lib/orders/new-order.ts) [รอบรายชื่อรอ](../lib/waitlist/sql.ts) และ[การประมูล](../lib/auctions/sql.ts) ใช้ Neon HTTP `db.batch()` เริ่มด้วย `SELECT ... FOR NO KEY UPDATE` ที่ `creator_page` เดียวกันเสมอ ให้อ่านโควตาและสิทธิ์ด้วยคำสั่งถัดไปในธุรกรรม `READ COMMITTED` จึงเห็นผลของงานที่เพิ่งปล่อยล็อก ใช้ `statement_timestamp()` หลังรอล็อกตัดสินวันหมดอายุ ไม่ใช้เวลาที่ส่งมาจากเครื่องลูกค้าหรือเวลาเริ่มธุรกรรม การใช้ช่องไม่สำเร็จทำให้ยกเลิกทั้งชุดรวมบรีฟ รูปอ้างอิงและการแจ้งเตือน [ทดสอบหลาย session](../scripts/check-outbox-concurrency.mts)

### Migration
- `drizzle-kit generate` → ได้ไฟล์ `.sql` ที่ commit ลง git อ่านรีวิวได้
- [CI](../.github/workflows/quality.yml) ทดสอบ migration บน PostgreSQL ชั่วคราว การ deploy ไม่รัน migration บนฐานปลายทาง ต้องยืนยันสภาพแวดล้อมตาม[ขั้นตอน staging](STAGING-SETUP.md) ก่อนลง schema และเปิดกลุ่ม
- แยก **Neon branch** สำหรับทดสอบจาก production ตรวจปลายทางและข้อมูลใน branch ก่อนใช้งาน

> ใช้ `pnpm db:migrate --target-env .env.staging.local --production-env .env.production.audit.local` ตรวจประวัติและรายการค้างก่อน เติม `--apply` เพื่อรัน Drizzle migrator บนฐานทดสอบที่ผ่าน preflight ดู[ลำดับตรวจ](STAGING-SETUP.md#ลำดับตรวจ-staging) ห้ามโหลด `.env.local` เป็น fallback ในคำสั่ง staging

### Provisioning
ใช้ Vercel Marketplace เพื่อให้ env var ถูก inject เข้า project อัตโนมัติ ไม่ต้องตั้งเอง:
```bash
vercel integration add neon      # ได้ DATABASE_URL
# R2: สร้างสองถังใน Cloudflare dashboard แล้วใส่ R2_* ทั้ง 8 ตัวเอง (ดู §10) — แยกชุดต่อ environment
vercel env pull .env.local --yes
```

---

## 5. Media pipeline — จุดที่ประหยัดได้มากที่สุด

ไฟล์ทั้งหมดอยู่ที่ **Cloudflare R2** สองถัง (ย้ายจาก Vercel Blob เมื่อ 2026-09):

| ถัง | เก็บอะไร | เปิดอ่านอย่างไร |
|---|---|---|
| `R2_PUBLIC_BUCKET` | avatar, banner, portfolio, service_cover | ตรงจาก `R2_PUBLIC_BASE_URL` (cache ได้ตลอด — key ไม่ซ้ำและไม่ถูกเขียนทับ) |
| `R2_PRIVATE_BUCKET` | final (ไฟล์ส่งมอบ) | URL ที่เซ็นทีละครั้ง อายุ 15 นาที ออกเมื่อจ่ายครบเท่านั้น |

กุญแจ API แยกสองตัว ผูกได้ถังเดียวต่อตัว — กุญแจถังสาธารณะหลุดก็เปิดไฟล์ส่งมอบไม่ได้
R2 ไม่คิดค่า egress ส่วนที่แพงที่สุดของ Blob (ค่า transfer ของรูปที่คนเปิดซ้ำ) จึงหายไปทั้งก้อน

### กฎ 4 ข้อ

**1. Client-direct upload เสมอ — ไฟล์ต้องไม่ผ่าน serverless function**

Vercel function มีเพดาน request body **4.5 MB** และไฟล์ที่ผ่าน function จะโดนคิดค่า transfer สองต่อ
เบราว์เซอร์จึง PUT ตรงไป R2 ด้วย URL ที่เซิร์ฟเวอร์เซ็นให้ (`lib/uploads/`):

1. `startMediaUpload` / `startDeliveryUpload` (Server Action) — ตรวจสิทธิ์ ชนิด ขนาด โควตา
   แล้วสุ่ม key เอง บันทึกแถว `upload_intent` และคืน URL ที่เซ็นไว้
2. เบราว์เซอร์ PUT ไฟล์ (ไฟล์ส่งมอบอัปเป็นชิ้นละ 8 MiB พร้อมกัน 4 ชิ้น
   ชิ้นที่ล้มลองซ้ำได้ราวสองนาทีครึ่งและรอเน็ตกลับมาก่อน ล้มจนหมดรอบ = ทั้งไฟล์ล้ม
   ทุกชิ้นที่ค้างถูกยกเลิก และคำขอถูกปิดด้วย `cancelUpload` — ยังไม่มีการอัปต่อจากที่ค้าง)
3. `registerMedia` / `registerDeliveryFile` — client ส่งมาแค่ id ของ `upload_intent`
   เซิร์ฟเวอร์ใช้คำขอนั้น (ครั้งเดียว) ตรวจขนาดจริงในถัง แล้วบันทึกลง `media`
   ไฟล์ส่งมอบเช็คสถานะออเดอร์ซ้ำตอนบันทึก (ปิดงานไปแล้ว = ไม่รับ) และเรียกซ้ำได้ปลอดภัย
   เมื่อเน็ตหลุด — ได้แถวเดิมคืน ไม่ได้แถวที่สอง

**ขนาด ชนิดไฟล์ และ `if-none-match: *` ถูกเซ็นลงใน URL** — R2 ตอบ 403 ถ้าไม่ตรง
(และ 412 ถ้าจะเขียนทับ) ขนาดที่อนุมัติไปจึงเป็นขนาดจริง ไม่ต้องไปลบทิ้งหลังอัปเสร็จ
แบบสมัย Blob ที่บังคับเพดานกับ multipart ไม่ได้

**โควตา = ไฟล์ใน `media` + คำขอที่อนุมัติแล้วแต่ยังไม่บันทึกและยังไม่หมดอายุ** (`usedBytesSql`
ใน `lib/uploads/intent.ts`) — คำขอ "จอง" พื้นที่ไว้ ไม่งั้นขอ URL ซ้ำ ๆ แล้วอัปโดยไม่บันทึก
จะกองไฟล์ในถังได้ไม่จำกัด ทุกจุดที่เพิ่มไบต์ (ออกคำขอ บันทึก `media`) เป็น insert แบบมีเงื่อนไข
หลัง `pg_advisory_xact_lock` ของผู้ใช้คนนั้นใน `db.batch()` เดียว สองแท็บพร้อมกันจึงเกินโควตาไม่ได้
คำขอไฟล์ส่งมอบของไฟล์เดิม (ออเดอร์ ชื่อ ขนาดเดียวกัน) ที่ยังค้างถูกปิดและยกเลิก multipart
ตอนขอใหม่ — กดลองใหม่หลังเน็ตหลุดจึงไม่ติดโควตาที่ตัวเองจองค้างไว้

⚠️ SDK ต้องตั้ง `requestChecksumCalculation: "WHEN_REQUIRED"` — ค่าเริ่มต้นใส่ CRC32
ลง URL ที่เซ็น ซึ่งเบราว์เซอร์ส่งให้ตรงไม่ได้ อัปโหลดจะได้ 403 ทุกครั้ง

**2. ย่อ + แปลงเป็น WebP ใน browser ก่อนอัปโหลด**

```ts
// lib/media/prepare.ts — ทำงานฝั่ง client ทั้งหมด
const SIZES = { thumb: 480, display: 1440 } as const

export async function prepareImage(file: File) {
  const bitmap = await createImageBitmap(file)
  const variants = await Promise.all(
    Object.entries(SIZES).map(([name, w]) => renderVariant(bitmap, name, w))
  )
  return {
    variants,                                   // WebP q=0.82
    original: file,                             // เก็บเฉพาะ plan ที่อนุญาต
    thumbhash: await computeThumbHash(bitmap),  // ~28 bytes เก็บลง DB
    width: bitmap.width,
    height: bitmap.height,
  }
}
```
ภาพ PNG 8 MB จากโปรแกรมวาด → WebP display ~250 KB + thumb ~30 KB
**ลดพื้นที่ ~25 เท่า** แปลว่า 1 GB ฟรีของ Hobby รองรับผลงานได้หลักพันชิ้นแทนที่จะเป็นหลักร้อย

**3. ไม่ใช้ Vercel Image Optimization**

เราย่อภาพเองตั้งแต่ต้นทางแล้ว ภาพจาก R2 ก็เสิร์ฟตรงจากโดเมนของถังอยู่แล้ว
การส่งต่อเข้า `/_next/image` จะกินโควตา image transformation โดยไม่ได้อะไรเพิ่ม
→ ตั้ง `images.unoptimized: true` แล้วใช้ `<Image>` เพื่อเอา layout/lazy-load/aspect-ratio อย่างเดียว
→ ใช้ `thumbhash` ที่เก็บไว้เป็น `placeholder="blur"` (ไม่ต้องยิง request เพิ่ม)

**4. Garbage collection**

ไฟล์ที่อัปโหลดแล้วแต่ผู้ใช้ปิดหน้าไปก่อน submit จะกลายเป็นขยะ
→ `media.status = 'orphan'` ตอนอัปโหลด, เปลี่ยนเป็น `'linked'` เมื่อ submit สำเร็จ
→ cron รายวันลบ orphan ที่เก่ากว่า 24 ชม. + ไฟล์ของ order ที่ยกเลิกและเกิน retention
→ คำขออัปโหลดที่ไม่มีแถว `media` ชี้ถึง: ลบไฟล์/ยกเลิก multipart เมื่อพ้น 24 ชม.
  หรือเมื่อไม่เคยถูกใช้และหมดอายุเกิน 10 นาที (ไล่จากเก่าสุด 500 แถวต่อรอบ — `lib/media/cleanup.ts`)

### ตั้งค่าถัง (ครั้งเดียว)

`pnpm r2:check --target-env .env.staging.local --production-env .env.production.audit.local` ตรวจ CORS ของ app origin ที่ระบุ, ETag, การแยกสิทธิ์ของกุญแจ, ลิงก์อัป/โหลดที่เซ็นแล้วและเนื้อไฟล์ทั้งสองถัง
⚠️ **ไม่ได้ตรวจทุกข้อ** — สองข้อต้องดูเองใน Cloudflare dashboard:
  - r2.dev ของถังส่วนตัว **ปิด** และไม่มี custom domain — สคริปต์ยิง GET แบบไม่เซ็นไปที่
    S3 endpoint ซึ่งปฏิเสธคำขอไม่เซ็นทุกอันอยู่แล้ว จึงจับกรณีมีคนเปิด r2.dev ไม่ได้
    (เปิดเมื่อไร ไฟล์ส่งมอบทุกไฟล์เปิดได้ด้วย key อย่างเดียว)
  - Lifecycle rule ยกเลิก multipart ที่ค้าง

- **CORS** ทั้งสองถัง: `AllowedOrigins` เฉพาะโดเมนของเว็บ (+ `http://localhost:3450`),
  `AllowedMethods` PUT/GET/HEAD, `AllowedHeaders` content-type, cache-control, content-disposition,
  if-none-match และ **`ExposeHeaders: ["ETag"]`** — ไม่มีตัวนี้เบราว์เซอร์อ่าน ETag ของแต่ละชิ้นไม่ได้
  อัปไฟล์ส่งมอบไม่ได้ทั้งระบบ
  ⚠️ อัปโหลดได้เฉพาะจาก origin ที่อยู่ในรายการ — Vercel Preview (`*.vercel.app`) และ alias
  `*.vercel.app` ของ production ถูก CORS ปฏิเสธ ทุกการอัปขึ้นแค่ "อัปโหลดไม่สำเร็จ"
  และไม่มี log ฝั่งเซิร์ฟเวอร์ (เบราว์เซอร์บล็อกเอง) — อีกทั้ง env R2 ของ Preview ชี้ถังเดียวกับ
  production ถ้าจะทดสอบบน Preview ต้องแยกถัง (และกุญแจ) ให้ Preview แล้วเพิ่ม origin ของมันในถังนั้น
- ถังส่วนตัว: **ไม่มี** custom domain และปิด r2.dev (ตรวจเองใน dashboard — ดูด้านบน)
- Lifecycle: ยกเลิก multipart ที่ค้างอัตโนมัติ — **ห้าม**ตั้งกฎลบ object
- `R2_PUBLIC_BASE_URL` ตอนนี้เป็น `pub-….r2.dev` (มี rate limit ใช้ได้ช่วง beta)
  ย้ายไปโดเมนจริงเมื่อไร: ผูก custom domain กับถัง แก้ env แล้วแก้ `media.url` / `media.poster_url`
  ที่ขึ้นต้นด้วย base เดิมด้วย `replace()` คำสั่งเดียว (URL เต็มถูกเก็บในแถว)

<a id="legacy-blob"></a>

### ย้ายไฟล์เก่าจาก Vercel Blob (ครั้งเดียว) — `scripts/migrate-blob-to-r2.mts`

ขั้นตอนเดิมด้านล่างใช้ซ้อมกับ **staging เท่านั้น** ทุกคำสั่ง `storage:migrate` ต้องต่อท้าย `--target-env .env.staging.local --production-env .env.production.audit.local` ใส่โทเคน Blob ทดสอบแยกทั้งสอง store และรวมโทเคนเดิมใน baseline ถ้ายังใช้อยู่ สคริปต์ตรวจ store ของ URL ต้นทางกับโทเคน เทียบ SHA-256 ก่อนแก้แถว และหยุดเมื่อ key เดิมมีเนื้อหาต่างกัน

1. `pnpm storage:migrate` (ดูอย่างเดียว) → `pnpm storage:migrate --apply`
2. deploy โค้ดที่ใช้ R2
3. ⚠️ **รัน `pnpm storage:migrate --apply` อีกครั้งหลัง deploy ใช้งานได้แล้ว** —
   สคริปต์ย้ายเฉพาะแถวที่มีอยู่ตอนรัน ไฟล์ที่ถูกอัปผ่านโค้ดชุดเก่าระหว่างข้อ 1 ถึง deploy เสร็จ
   ยังอยู่บน Blob: ไฟล์ส่งมอบแบบนั้นลูกค้ากดโหลดแล้วได้ 404 จาก R2 ส่วนรูปสาธารณะจะพัง
   ทันทีที่ลบ Blob store ทิ้ง รันซ้ำปลอดภัย (แถวที่ย้ายแล้วไม่ตรงเงื่อนไข ไฟล์ที่มีใน R2 แล้วข้าม)
4. ก่อนลบ Blob store (เก็บไว้เป็นทางถอยอย่างน้อย 30 วัน) `pnpm storage:migrate` ต้องรายงาน 0 แถว

### เก็บอะไรใน R2 vs Neon

| ข้อมูล | เก็บที่ | เหตุผล |
|---|---|---|
| รูป/วิดีโอ/ไฟล์ส่งมอบทั้งหมด | R2 | — |
| metadata ของไฟล์ (url, ขนาด, มิติ, thumbhash) | Neon | ต้อง query/join |
| ข้อความในเธรด | Neon | สั้น, ต้อง search |
| ใบเสนอราคา/ใบเสร็จ PDF | สร้างสด ๆ ตอนขอ ไม่เก็บ | ประหยัด storage, ข้อมูลอยู่ใน DB อยู่แล้ว |
| audit log เก่ากว่า 90 วัน | ย้ายเป็น JSON ลง R2 แล้วลบจาก Neon | Neon storage $0.35/GB แพงกว่า R2 ~20 เท่า |

---

## 6. Realtime & Notifications — ตัดสินใจแบบเน้นต้นทุน

### ทำไมไม่ใช้ WebSocket / SSE ค้างไว้

Vercel Fluid Compute คิดเงินตาม **active CPU + provisioned memory + invocations**
การเปิด SSE ค้างไว้ = function ถูกจอง memory ไว้ตลอดเวลาที่ผู้ใช้เปิดแท็บ
ครีเอเตอร์ 100 คนเปิดแท็บทิ้งไว้ = 100 function ค้าง ซึ่งแพงกว่าประโยชน์ที่ได้มาก

### สิ่งที่จะทำแทน — 3 ชั้น

| ชั้น | เทคนิค | ใช้กับ | ต้นทุน |
|---|---|---|---|
| **Instant (นอกแท็บ)** | **Web Push (VAPID)** | ออเดอร์ใหม่ของร้านที่เข้ากลุ่มและอุปกรณ์ที่สมัครไว้ | ~0 (browser push service ฟรี) |
| **Near-real-time (ในแท็บ)** | **Polling แบบฉลาด** | badge จำนวนแจ้งเตือน, เธรดที่เปิดอยู่ | ต่ำมาก |
| **สรุป** | **Email (Resend)** | digest รายวัน, ใบเสร็จ, เตือน deadline | ฟรี 3k/เดือน |

**Polling แบบฉลาด** — รายละเอียดที่ทำให้ถูก:
```ts
// หยุด poll เมื่อแท็บไม่ active + ถอยจังหวะเมื่อไม่มีอะไรใหม่ + ใช้ ETag
const delay = Math.min(60_000, 5_000 * 2 ** consecutiveEmptyPolls)
if (document.visibilityState !== 'visible') return  // ไม่ยิงเลย
```
[`/api/notifications`](../app/api/notifications/route.ts) ตรวจ session และอ่านยอดที่ยังไม่อ่านกับรายการล่าสุดจาก DB ก่อนเทียบ `If-None-Match` ตอบ `304 Not Modified` เมื่อข้อมูลตรงกัน ทั้ง 200 และ 304 ใช้ `private, no-store`

**สถานะปัจจุบัน:** ดู[ตารางช่องทางและกลุ่มทดลอง](ROLLOUT-IMPLEMENTATION.md#rel) รายการด้านล่างเป็นแนวทางพัฒนา ไม่ใช่สิ่งที่ขายแล้ว

### ช่องทางแจ้งเตือนของ Pro
1. **[Web Push](ROLLOUT-IMPLEMENTATION.md#push)** — เฉพาะคำขอใหม่ผ่าน REL แยกรายเครื่อง [service worker](../public/sw.js) ใช้รหัสอ้างอิงตรวจสิทธิ์กับ [API](../app/api/notifications/push/route.ts) ก่อนแสดงและก่อนเปิดงาน ไม่มี offline cache
2. **Discord webhook** — ร้านทดลองเชื่อมหนึ่งปลายทาง ทดสอบและเปิดใช้เองสำหรับคำขอใหม่ผ่าน REL
3. **LINE Messaging API** — สำคัญสำหรับตลาดไทย แต่ต้องสมัคร LINE Official Account → ยกไป Phase 3
4. **Email ทันที** ผ่าน Resend
5. **[รายชื่อรอ](ROLLOUT-IMPLEMENTATION.md#wtl)** — เชิญลูกค้าตามช่องว่างผ่านกระดิ่ง และอีเมลเมื่อยืนยันด้วยรหัสเฉพาะรายการแล้ว ใช้ REL ร่วมกับคำขอใหม่ แต่การตั้งค่าอีเมลของศิลปินไม่ใช่ความยินยอมของลูกค้า

---

## 7. Background jobs — ข้อจำกัดที่ต้องออกแบบรอบ

**Vercel Hobby รัน cron ได้แค่วันละครั้ง** และเวลาคลาดเคลื่อนได้ถึง 1 ชั่วโมง
Pro ถึงจะได้ per-minute ([Vercel limits](https://vercel.com/docs/limits))

### การตกลงและส่งมอบงานหลายงวด

[MIL](MILESTONES.md) ใช้ `order_quote` ที่มีรหัส `mil_` และลูกค้ายืนยันฉบับนั้นชัดเจน บนฐานก่อน 0039 ระบบยังแสดงงานเดิมและใช้ใบเสนอราคาแบบยอดเดียวได้ หน้าร้านไม่มีสิทธิ์เลือกเองเมื่อยังไม่อยู่ในกลุ่มทดลอง หากงานลงนามแล้วแต่ schema ขาดส่วนสำคัญ ระบบปฏิเสธการดำเนินงานแทนการกลับไปใช้กฎยอดเดียว

การรับใบใช้ `FOR NO KEY UPDATE` ตามลำดับล็อกของใบเสนอราคา การแก้ไข ยืนยันเงิน void ตรวจงาน ปล่อยไฟล์และบันทึกการออก URL ใช้ [ล็อกออเดอร์](../lib/orders/lock.ts) ก่อนคำสั่งที่อ่านยอดล่าสุด คำสั่งเปลี่ยนงวดตรวจทั้งรุ่นข้อตกลงและรุ่นงวด เขียน timeline, `domain_event` และการแจ้งเตือนในเว็บพร้อมกัน การจัดสรรและการปรับสถานะงานหลักทำใน [trigger 0039](../lib/db/migrations/0039_order_milestones.sql) ในธุรกรรมเดียวกัน

ระหว่างงวดย่อยสถานะงานหลักเป็น `in_progress` ตลอด จึงไม่เข้าเงื่อนไขเตือนหรือปิดของ lifecycle และไม่นับเป็นการส่งงานสุดท้ายในสถิติ การปล่อยงวดสุดท้ายเมื่อเงินครบเท่านั้นที่ตั้ง `delivered` แล้วส่งต่อให้วงจรเดิม

### ปิดประมูลทั้งตอนมีผู้ชมและด้วยงานตามเวลา

หน้า GET และ prefetch อ่านข้อมูลอย่างเดียว [นาฬิกาบนหน้า](../components/auction-clock.tsx) ใช้เวลาคงเหลือจาก DB เมื่อถึงเวลาเรียก Server Action ให้[ตรวจรอบ](../lib/auctions/server.ts) เช่นเดียวกับคำขอเสนอราคาที่มาช้า เวลาจากเครื่องผู้ใช้ไม่ตัดสินผล การสร้างออเดอร์ตรวจ `statement_timestamp()` และราคานำอีกครั้งหลังล็อกร้าน

ตั้ง `GET /api/cron/auctions` ทุกนาทีเพื่อตรวจรอบที่ไม่มีผู้ชมและเตือนในเว็บ หากใช้ cron รายวันอย่างเดียว ยังไม่ผ่านเงื่อนไขเปิด[กลุ่มประมูล](ROLLOUT-IMPLEMENTATION.md#auc) การหมดเวลาแจ้งโอนใช้ lifecycle ของรายการขาย

### งานตามเวลา

| Route | หน้าที่ | ตารางใน [vercel.json](../vercel.json) (UTC) |
|---|---|---|
| `/api/cron/cleanup` | เก็บกวาดไฟล์และตรวจวงจรออเดอร์ รวมกำหนดแจ้งโอนของการจองและประมูล | `0 19 * * *` |
| `/api/cron/notifications` | ส่งคิว REL และจัดสรรสิทธิ์รายชื่อรอที่คืนมา | `0 7 * * *` เป็นรอบสำรอง |
| `/api/cron/auctions` | ปิดรอบและเตือนก่อนปิด | ยังไม่ได้ตั้ง ต้องมีรอบทุกนาทีก่อนเปิดกลุ่ม |

ทุก route ตรวจ `Authorization: Bearer ${CRON_SECRET}` เรียกด้วย `?dry=1` เพื่อตรวจโดยไม่เขียนข้อมูล

---

## 8. Security

| ประเด็น | มาตรการ |
|---|---|
| **Authorization** | ทุก Server Action เริ่มด้วย `requireSession()` แล้วตามด้วย `assertOwner(entity)` — ห้ามเชื่อ `proxy.ts` เด็ดขาด |
| **Input** | Zod schema ที่ boundary ทุกจุด, `.strict()` เพื่อกัน mass-assignment |
| **IDOR** | order ใช้ ULID + `orderCode` แบบสุ่ม 8 ตัว, ทุก query มี `WHERE creatorId = $me OR clientId = $me` |
| **สแปมคำขอ** | Vercel BotID บนฟอร์ม + rate limit + บังคับ login ก่อน submit |
| **Rate limit** | Token bucket ใน Postgres (`rate_limit` table, upsert เดียวจบ) — ไม่ต้องเพิ่ม Redis |
| **ไฟล์ส่งมอบ** | ถัง R2 ส่วนตัว + presigned URL อายุ 15 นาที ออกให้เฉพาะเมื่อ payment ครบ |
| **XSS** | เนื้อหาจากผู้ใช้เป็น markdown จำกัด tag → sanitize ด้วย `rehype-sanitize` ห้าม `dangerouslySetInnerHTML` ดิบ |
| **Webhook** | ตรวจ Stripe signature เสมอ + ตาราง `webhook_event` กัน replay |
| **Secrets** | `vercel env` เท่านั้น, ไม่มี secret ใน client bundle, VAPID private key และกุญแจ R2 อยู่ server อย่างเดียว (`lib/storage/r2.ts` import `server-only`) |
| **CSP** | ตั้ง header ใน `proxy.ts` — `script-src 'self'`, `img-src` เฉพาะโดเมนของ `R2_PUBLIC_BASE_URL` |

### Helper ที่ต้องมีตั้งแต่วันแรก
```ts
// lib/auth/guard.ts
export async function requireSession() { /* คืน user หรือ redirect */ }
export async function requireCreator() { /* ต้องมี creatorPage แล้ว */ }
export async function requireOrderAccess(orderCode: string, as?: 'creator' | 'client') { }
export async function requirePlan(feature: FeatureKey) { /* ดู 03-plans */ }
```

---

## 9. โครงสร้างโฟลเดอร์

```
.
├── app/
│   ├── (marketing)/        landing, pricing, explore, legal
│   ├── (public)/           @handle, listings — cache หนัก
│   ├── (auth)/             sign-in, onboarding
│   ├── (app)/              backoffice ครีเอเตอร์ — dynamic
│   ├── (client)/           my/requests — ฝั่งลูกค้า
│   └── api/                auth, stripe, cron, og
├── components/
│   ├── ui/                 shadcn primitives
│   ├── forms/              form builder + field renderer
│   ├── media/              uploader, gallery, thumbhash image
│   └── app/                shell, sidebar, kanban ฯลฯ
├── lib/
│   ├── db/                 schema.ts, index.ts, migrations/
│   ├── auth/               auth.ts, guard.ts
│   ├── billing/            plans.ts, entitlements.ts, stripe.ts
│   ├── media/              prepare.ts, thumbhash.ts, quota.ts
│   ├── notify/             dispatch.ts, channels/*
│   ├── orders/             state-machine.ts, pricing.ts
│   ├── queries/            read model (มี 'use cache')
│   └── i18n/               th.ts, en.ts
├── docs/                   เอกสารชุดนี้
├── proxy.ts                (แทน middleware.ts ใน Next 16)
├── vercel.ts               config + crons
└── next.config.ts
```

---

## 10. Environment variables

```bash
DATABASE_URL=                     # Neon pooled connection string
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
R2_ACCOUNT_ID=
R2_PUBLIC_BUCKET=
R2_PUBLIC_ACCESS_KEY_ID=          # token "Object Read & Write" ผูกถังสาธารณะถังเดียว
R2_PUBLIC_SECRET_ACCESS_KEY=
R2_PUBLIC_BASE_URL=               # ไม่มี / ท้าย
R2_PRIVATE_BUCKET=
R2_PRIVATE_ACCESS_KEY_ID=         # token แยก ผูกถังส่วนตัวถังเดียว
R2_PRIVATE_SECRET_ACCESS_KEY=
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
STRIPE_PRICE_PRO_MONTHLY=
STRIPE_PRICE_PRO_YEARLY=
RESEND_API_KEY=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
NEXT_PUBLIC_VAPID_PUBLIC_KEY=
CRON_SECRET=
NEXT_PUBLIC_APP_URL=
```
จัดการด้วย `vercel env pull` → `.env.local` (อย่า commit)

---

## 11. สรุปงบประมาณโครงสร้างพื้นฐาน

| บริการ | ฟรีถึงเมื่อไหร่ | จุดที่จะเริ่มเสียเงิน |
|---|---|---|
| Vercel Hobby | ตลอด สำหรับ non-commercial | ต้องขึ้น Pro ($20/เดือน) เมื่อ (ก) เริ่มเก็บเงินจริง หรือ (ข) ต้องการ cron ถี่กว่าวันละครั้ง |
| Neon Free | 100 CU-hours + 0.5 GB | ~150–300 ครีเอเตอร์ active ถ้า cache ดี → Launch plan |
| Cloudflare R2 | 10 GB + ไม่คิดค่า egress | เกิน 10 GB → $0.015/GB-เดือน (ค่าอ่าน/เขียนต่อครั้งฟรีจนถึงหลักล้านครั้ง) |
| Resend | 3,000 อีเมล/เดือน | ~300 ครีเอเตอร์ active |
| Stripe | ไม่มีค่าแรกเข้า | หัก ~3.65% ต่อธุรกรรม subscription |

**ประมาณการ:** ครีเอเตอร์ active 500 คน ≈ **$25–40/เดือน** รวมทุกอย่าง
ถ้า conversion 4% → Pro 20 คน × ฿159 ≈ ฿3,180/เดือน ≈ $88 → คุ้มทุนตั้งแต่สเกลเล็ก
