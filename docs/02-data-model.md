# 02 — Data Model

Postgres (Neon) + Drizzle ORM
กติกาทั่วไป: PK เป็น `text` เก็บ **ULID** (เรียงตามเวลาได้ ทำ index ดีกว่า UUIDv4), `created_at`/`updated_at` เป็น `timestamptz`, ราคาเก็บเป็น **integer หน่วยสตางค์** (ห้ามใช้ float กับเงิน)

---

## 1. แผนที่ schema

```
identity            creator                    commerce
─────────           ────────                   ────────
user ──┬─ session   creator_page ──┬─ service ──┬─ service_option
       ├─ account   │              │            └─ service_tier
       └─ profile   ├─ portfolio_item
                    ├─ opening (slot batch)
subscription        └─ listing ── auction ── bid
usage_counter
                              order flow
                              ──────────
                    order ──┬─ order_item      (snapshot ราคา)
                            ├─ order_answer    (คำตอบฟอร์มบรีฟ)
                            ├─ order_quote ── milestone_agreement_version
                            ├─ order_milestone ── milestone_delivery
                            ├─ message ── media
                            ├─ payment_record ── payment_allocation
                            ├─ milestone_refund
                            ├─ delivery
                            └─ review

system: media · notification · notification_pref · push_subscription
        rate_limit · audit_log · webhook_event · report · waitlist_entry
```

---

## 2. Identity & Billing

### `user` (จัดการโดย Better Auth)
| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| id | text PK | |
| name | text | จาก Google |
| email | text unique | |
| emailVerified | boolean | |
| image | text | avatar จาก Google |
| **handle** | text unique nullable | additionalField — ชื่อ URL `/@handle` |
| **plan** | text default `'free'` | `free` \| `pro` \| `studio` |
| **planUntil** | timestamptz nullable | |
| **role** | text default `'user'` | `user` \| `admin` |
| createdAt / updatedAt | timestamptz | |

`session`, `account`, `verification` — ตามที่ Better Auth กำหนด ไม่แก้

> `plan` และ `planUntil` อยู่บน `user` ตรวจจากข้อมูลปัจจุบันเมื่อประเมินสิทธิ์ ไม่ใช้สำเนาในคุกกี้

### `profile`
ข้อมูลที่ผู้ใช้แก้เองได้ แยกจาก `user` ที่ Better Auth เขียนทับ
| คอลัมน์ | ชนิด |
|---|---|
| userId | text PK FK→user |
| displayName | text |
| avatarMediaId | text FK→media nullable |
| locale | text default `'th'` |
| timezone | text default `'Asia/Bangkok'` |
| country | text |

### `subscription`
| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| id | text PK | |
| userId | text FK unique | |
| plan | text | |
| status | text | `active` `past_due` `canceled` `trialing` |
| interval | text | `month` \| `year` |
| stripeCustomerId | text | |
| stripeSubscriptionId | text unique | |
| currentPeriodEnd | timestamptz | |
| cancelAtPeriodEnd | boolean | |

`user.plan` คือ **denormalized cache** ของตารางนี้ อัปเดตพร้อมกันใน webhook handler เดียว

### `usage_counter`
นับโควตาโดยไม่ต้อง `COUNT(*)` ทุกครั้ง
| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| userId | text | PK ร่วม |
| key | text | `storage_bytes` `active_orders` `services` `portfolio_items` `push_sent_month` |
| period | text | `'lifetime'` หรือ `'2026-08'` |
| value | bigint | |

PK: `(userId, key, period)` — อัปเดตด้วย `INSERT ... ON CONFLICT DO UPDATE SET value = value + $delta`
มี cron รายวัน reconcile กับค่าจริงเผื่อ drift

---

## 3. Creator

### `creator_page`
| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| id | text PK | |
| userId | text FK unique | Phase 1 = 1 คน 1 ร้าน (Studio ค่อยเป็น 1:N) |
| handle | text unique | lowercase, `^[a-z0-9_]{3,30}$`, มี reserved list |
| displayName | text | |
| tagline | text | |
| about | text | markdown จำกัด tag |
| bannerMediaId | text FK→media | |
| **status** | text | `open` `closed` `waitlist` `vacation` ⭐ ชุมชนอาร์ตให้ความสำคัญกับสถานะนี้มาก |
| statusNote | text | เช่น "เปิดรอบหน้า 15 ก.ย." |
| currency | text default `'THB'` | |
| **tos** | text | markdown — ข้อตกลงรับงาน |
| tosVersion | int default 1 | เพิ่มทุกครั้งที่แก้ ผูกกับ `order.tosVersionAccepted` |
| theme | jsonb | `{ accent, surface, font, layout }` — Pro เท่านั้น |
| socials | jsonb | `[{ platform, url }]` |
| isMature | boolean | ธง NSFW → มี interstitial ก่อนเข้า |
| isPublished | boolean | |
| showQueuePublicly | boolean | |
| viewCount | int | เพิ่มแบบ batch ไม่ใช่ทุก request |

**Reserved handles** ต้อง seed ไว้: `api` `app` `admin` `dashboard` `explore` `pricing` `legal` `sign-in` `settings` `orders` `my` `listings` `about` `help` `support` `_next` `static` `blog` `docs`

### `service` — เมนู commission
| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| id | text PK | |
| creatorPageId | text FK | |
| slug | text | unique ร่วมกับ creatorPageId |
| title | text | |
| description | text | markdown |
| **kind** | text | `illustration` `emote` `chibi` `reference_sheet` `animation` `video_edit` `model_3d` `live2d` `adopt` `ych` `design` `other` |
| **mode** | text | `instant` \| `proposal` ⭐ ตามโมเดล VGen |
| basePriceCents | int | |
| deliveryDays | int | |
| revisionsIncluded | int default 2 | |
| extraRevisionPriceCents | int nullable | |
| commercialUsePriceCents | int nullable | ราคาสิทธิ์เชิงพาณิชย์เพิ่ม |
| maxConcurrentSlots | int nullable | จำกัดจำนวนงานประเภทนี้ที่รับพร้อมกัน |
| coverMediaId | text FK→media | |
| **formSchema** | jsonb | ฟิลด์บรีฟที่ครีเอเตอร์ออกแบบเอง (ดู §7) |
| isActive | boolean | |
| sortOrder | int | |

### `service_tier` — ระดับความละเอียด (sketch / flat / full render)
| id | serviceId | label | priceDeltaCents | previewMediaId | sortOrder |

### `service_option` — add-on
| id | serviceId | groupLabel | label | priceDeltaCents | inputType (`checkbox`\|`radio`\|`quantity`) | maxQuantity | sortOrder |

> ราคาสุดท้าย = `basePrice + tier.priceDelta + Σ(option.priceDelta × qty)` — คำนวณทั้งฝั่ง client (แสดงผลสด) และ **ฝั่ง server อีกรอบตอน submit** (อย่าเชื่อราคาจาก client)

### `portfolio_item`
| id | creatorPageId | mediaId | title | tags text[] | linkedServiceId nullable | sortOrder | isFeatured |

`linkedServiceId` ทำให้กดจากผลงานไปสั่งงานแบบนั้นได้เลย — ทางลัดที่เพิ่ม conversion ชัดเจน

### [รายชื่อรอและรอบรับงาน](../lib/db/schema/waitlist.ts) — 0036

| ตาราง | ข้อมูลและข้อบังคับ |
|---|---|
| `waitlist_entry` | ร้าน เมนู ลูกค้า โหมด รุ่นความยินยอม เวลาเข้าและจบรายการ มีได้หนึ่งรายการที่ยังไม่จบต่อลูกค้าต่อเมนู ยืนยันอีเมลด้วย `email_hash` ผูกกับรหัสรายการและ `email_confirmed_at` |
| `waitlist_opening` | รอบเดียวที่เปิดอยู่ต่อเมนู เจ้าของ รุ่นสิทธิ์ของ REL และ WTL รวมใน `audience_hash` จำนวนช่อง 1–20 เวลาต่อคน 24/48/72 ชั่วโมง เวลาเปิดและปิด |
| `waitlist_invitation` | การจองช่อง มี `slot, issued_at, expires_at, released_at, claimed_at, order_id` ไม่ซ้ำต่อรายการ ต่อคนในรอบ และต่อออเดอร์ แต่ละช่องในรอบมีสิทธิ์ที่ยังไม่คืนได้เพียงใบเดียว |

เวลาใช้ `statement_timestamp()` หลังล็อกร้าน [SQL](../lib/waitlist/sql.ts) ตรวจวันหมดอายุทุกครั้ง สิทธิ์ที่หมดอายุหรือปิดรอบใช้ไม่ได้ทันทีแม้ยังไม่ลงเวลา `released_at` ผู้ถือกดนำรายการเก่าออกเพื่อลงชื่อใหม่ได้ ช่องที่ส่งบรีฟแล้วนับว่าใช้ไปตลอดรอบ ไม่วนกลับเมื่อออเดอร์ยกเลิก ดู[กติกาโควตาและเงิน](ROLLOUT-IMPLEMENTATION.md#wtl)

---

## 4. Order flow

### `order`
| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| id | text PK ULID | |
| **code** | text unique | 8 ตัวอักษรอ่านออก (ตัด O/0/I/1) — ใช้ใน URL แทน id |
| creatorPageId | text FK | |
| clientUserId | text FK | |
| serviceId | text FK nullable | nullable เพราะ service อาจถูกลบทีหลัง |
| **status** | text | ดู §5 |
| priority | int default 0 | สำหรับจัดเรียงคิว |
| queuePosition | int nullable | คำนวณตอนเข้าคิว |
| currency | text | |
| subtotalCents / addonsCents / discountCents / **totalCents** | int | |
| amountPaidCents | int default 0 | รวมจาก `payment_record` |
| revisionsUsed | int default 0 | |
| revisionsAllowed | int | snapshot จาก service ตอนสั่ง |
| tosVersionAccepted | int | หลักฐานว่ายอมรับ TOS เวอร์ชันไหน |
| acceptedTosAt | timestamptz | |
| dueAt | timestamptz nullable | |
| quoteExpiresAt | timestamptz nullable | |
| isPublicInQueue | boolean default true | โชว์ในคิวสาธารณะแบบไม่ระบุตัวตน |
| privateNote | text | โน้ตของครีเอเตอร์ ลูกค้าไม่เห็น |
| createdAt / updatedAt / completedAt | timestamptz | |

Index: `(creatorPageId, status, createdAt)`, `(clientUserId, createdAt)`, `code`

### `order_item` — snapshot ที่แช่แข็งแล้ว
| id | orderId | label | kind (`base`\|`tier`\|`option`\|`custom`) | unitPriceCents | quantity | sourceId |

**สำคัญ:** เก็บ label + ราคาเป็นข้อความ ไม่ join กลับไป `service` เพื่อแสดงผล
ถ้าครีเอเตอร์ขึ้นราคาหรือลบ service ทีหลัง ออเดอร์เก่าต้องยังแสดงราคาเดิมได้ (ต้องใช้เป็นหลักฐาน)

### `order_answer` — คำตอบฟอร์มบรีฟ
| id | orderId | fieldKey | fieldLabel | value jsonb |

เก็บ `fieldLabel` ด้วยเหตุผลเดียวกับข้างบน — ครีเอเตอร์แก้ฟอร์มได้ แต่ออเดอร์เก่าต้องอ่านรู้เรื่อง

### [งานหลายงวด](../lib/db/schema/milestone.ts) — 0039

| ตาราง | เงื่อนไข |
|---|---|
| `milestone_agreement_version` | ตรึงเงื่อนไข 2–8 งวด สกุลเงิน ยอดรวม มัดจำ และผู้เสนอ ตัดสินได้ครั้งเดียว ฉบับปัจจุบันคือ `accepted` รุ่นสูงสุด มีข้อเสนอแก้ไขค้างได้หนึ่งฉบับ |
| `order_milestone` | คีย์ `(order_id, position)` เก็บขั้นงาน รุ่น จำนวนแก้ที่ใช้ และภาพ/รายการไฟล์ที่เข้าสู่การตรวจ |
| `payment_allocation` | คีย์ `(payment_id, position)` หนึ่งยอดข้ามงวดได้ เก็บรุ่นที่ใช้จัดสรร ไม่เปลี่ยนแถวเดิมเมื่อ void |
| `milestone_delivery` | ผูกหนึ่งชุดที่ปล่อยจริงกับงวดและรุ่นที่ตกลง ไม่ซ้ำทั้งรหัสการส่งและคู่งาน/งวด |
| `milestone_refund` | UUID กันส่งซ้ำ ระบุผู้บันทึก จำนวนและหลักฐานอ้างอิงการคืนภายนอกหลังยกเลิก ไม่ลดยอดรับหรือออกคำสั่งโอน |

[มุมมอง `milestone_balance`](../lib/db/migrations/0039_order_milestones.sql) อ่านยอดที่ยังยืนยันจริงของแต่ละงวด แยกจากการเคยได้รับจัดสรรที่ใช้ล็อกเงื่อนไข แม้ void แล้วก็ยังเก็บหลักฐานไว้ การขอแก้ใช้จำนวนครั้งต่อช่วงและ event ใน `message` ดู[กติกา](MILESTONES.md)

### `message` — เธรดผูกกับออเดอร์
| id | orderId | senderUserId | body | attachmentMediaIds text[] | isSystemEvent | createdAt | readByCreatorAt | readByClientAt |

`isSystemEvent = true` ใช้เก็บ event เช่น "สถานะเปลี่ยนเป็น in_progress" → timeline กับแชทอยู่ในสตรีมเดียว UI ง่ายขึ้นมาก

### `payment_record` — บันทึกการชำระ (ไม่ใช่การประมวลผล)
| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| id | text PK | |
| orderId | text FK | |
| **method** | text | `promptpay` `bank_transfer` `paypal` `stripe_link` `kofi` `other` |
| amountCents | int | |
| paidAt | timestamptz | |
| proofMediaId | text FK nullable | สลิปที่ลูกค้าแนบ |
| **verifiedByUserId** | text nullable | ครีเอเตอร์กดยืนยันว่าเงินเข้าจริง |
| verifiedAt | timestamptz nullable | |
| note | text | |

> ตารางนี้ออกแบบให้รองรับ escrow ในอนาคตด้วย — แค่เพิ่ม `method='stripe_connect'` + `stripePaymentIntentId` แล้วให้ระบบ verify อัตโนมัติแทนคน ไม่ต้อง migrate โครงสร้าง

### `delivery`
| id | orderId | mediaIds text[] | note | licenseType (`personal`\|`commercial`\|`exclusive`) | releasedAt nullable | downloadedAt nullable |

`releasedAt` เป็น null จนกว่า `order.amountPaidCents >= order.totalCents` → signed URL ถึงจะออกให้

### `review`
| id | orderId unique | creatorPageId | clientUserId | rating (1–5) | body | isPublic | creatorReply | creatorRepliedAt nullable | updatedAt nullable | createdAt |

- รีวิวได้เฉพาะออเดอร์ที่ `status = 'completed'` **และ** ร้านยืนยันรับเงินแล้ว (`amountPaidCents > 0`) — ออเดอร์ไม่มีเงินเข้าสร้างได้ฟรีด้วยบัญชีปลอม
- หนึ่งออเดอร์หนึ่งรีวิว (unique `orderId`) · ลูกค้าแก้ได้ 7 วันนับจาก `createdAt` · ร้านตอบได้ครั้งเดียว (`creatorRepliedAt`)
- หน้าร้านโชว์แค่ตัวอักษรแรกของชื่อลูกค้ากับเดือนที่สั่ง — ไม่โชว์ชื่อเต็มหรือ handle
- กติกาอยู่ใน `lib/reputation/review-rules.ts` ด่านจริงอยู่ใน SQL ของ `lib/reputation/actions.ts`

**ประวัติร้าน** (`lib/queries/reputation.ts`) คำนวณสดจากออเดอร์ที่มีเงินเข้า: งานเสร็จ, ส่งงานครั้งแรกตรงกำหนด, ค่ากลางเวลาจากมัดจำถึงส่งงานครั้งแรก, ร้านยกเลิกหลังรับเงิน — ซ่อนจนกว่าจะมีงานเสร็จ 5 งาน

---

## 5. State machine ของออเดอร์

```
                ┌──────────── declined ────┐
                │                          │
  requested ────┼──> reviewing ──> quoted ─┼──> accepted ──> in_progress
      │         │                    │     │                     │
      │         └──> (instant mode ข้ามไป accepted ทันที)         ↓
      │                              │                     ┌─ in_review ─┐
      └──> expired ←─────────────────┘                     │             │
                                                     revision_requested  │
                                                           │             ↓
                                              cancelled ←──┴────────> delivered
                                                                         │
                                                                    completed
```

| สถานะ | ใครทำให้เกิด | อนุญาตให้ไปต่อที่ |
|---|---|---|
| `requested` | ลูกค้าส่งคำขอ | `reviewing` `accepted` `declined` `cancelled` `expired` |
| `reviewing` | ครีเอเตอร์เปิดอ่าน | `quoted` `declined` |
| `quoted` | ครีเอเตอร์ส่งใบเสนอราคา | `accepted` `declined` `expired` |
| `accepted` | รับงานหรือตกลงราคาแล้ว อาจยังไม่ได้ชำระ | `in_progress` เมื่อผ่านด่านมัดจำ, `cancelled`, `expired` เฉพาะการจองราคาคงที่ที่หมดเวลา |
| `in_progress` | ครีเอเตอร์เริ่มงาน | `in_review` `cancelled` |
| `in_review` | ครีเอเตอร์ส่ง WIP ให้ดู | `revision_requested` `delivered` `in_progress` (ครีเอเตอร์ถอยกลับเอง ไม่นับสิทธิ์แก้) |
| `revision_requested` | ลูกค้าขอแก้ | `in_progress` |
| `delivered` | ครีเอเตอร์ส่งไฟล์จริง | `completed` |
| `completed` | ลูกค้ายืนยันรับงาน / ผ่านไป 7 วันอัตโนมัติ | — |
| `declined` `cancelled` `expired` | terminal | — |

implement เป็นตารางเดียวใน `lib/orders/state-machine.ts`:
```ts
const TRANSITIONS: Record<Status, { to: Status; by: Actor[] }[]> = { ... }
export function assertTransition(from: Status, to: Status, actor: Actor) { ... }
```
ทุก transition เขียน `message` แบบ `isSystemEvent` + `audit_log` + ยิง notification ในฟังก์ชันเดียว

---

## 6. Adopts / YCH

### [รายการราคาคงที่](../lib/db/schema/listing.ts) — 0037

| ตาราง | ข้อมูลและข้อบังคับ |
|---|---|
| `listing` | ร้าน ประเภท `adopt` (1 ช่อง) หรือ `ych` (1–20 ช่อง) สถานะ `draft` / `published` / `paused` / `archived` และเลขรุ่นล่าสุด สถานะ `sold` คำนวณจากช่องที่มี `sold_at` ครบ ไม่ใช้ตัวนับแยก |
| `listing_version` | เพิ่มรุ่นใหม่ต่อ `(listing_id, revision)` เก็บชื่อ รายละเอียด ภาพตัวอย่างสาธารณะ สิทธิ์ ราคาเป็นหน่วยย่อย สกุลเงินและจำนวนวันส่งงาน เก็บไฟล์ของรุ่นที่ใช้ปัจจุบันและทุกรุ่นที่ผูกสัญญา |
| `listing_reservation` | หนึ่งแถวต่อ `order_id` อ้างถึงรุ่นโดยตรง มีผู้ซื้อ ช่อง `reserved_at`, `expires_at`, `released_at`, `sold_at` คีย์ `(client_user_id, request_id)` กันกดซ้ำแม้คืนช่องแล้ว ช่องและผู้ซื้อที่ยังไม่คืนต้องไม่ซ้ำในรายการเดียวกันข้ามทุกรุ่น |

[ตอนจอง](../lib/listings/sql.ts) ล็อกร้านก่อนตรวจสิทธิ์ โควตา รุ่น และแฮชเงื่อนไขร้าน สร้างออเดอร์ `accepted` ด้วย `service_id=null`, `deposit_cents=total_cents`, `order_item` เก็บราคากับชื่อและ `source_id` ของรายการ `tos_snapshot` เก็บเงื่อนไขร้านตามด้วยสิทธิ์ใช้งาน ใช้ `payment_record` และนาฬิกาส่งงานเดิม ให้เวลาแจ้งโอน 24 ชั่วโมง

[Trigger](../lib/db/migrations/0037_fixed_listings.sql) ป้องกันแก้สัญญา ปฏิเสธเงินใหม่ที่เลยกำหนดโดยยังไม่มียอด และบันทึกการขายหรือคืนช่องพร้อมการเปลี่ยนออเดอร์ หลังล็อกออเดอร์ต้องตรวจยอดและรายการรอตรวจในคำสั่งถัดไปก่อนหมดอายุ ดู[กรณีเงินค้าง](ROLLOUT-IMPLEMENTATION.md#lst)

### [ประมูล](../lib/db/schema/auction.ts) — 0038

| ตาราง | ข้อมูลและข้อบังคับ |
|---|---|
| `auction` | หนึ่งรอบต่อ `(listing_id, revision)` ของรายการ `auction` หนึ่งช่อง ราคาเริ่มต้นอยู่ที่ `listing_version` เก็บผู้ขาย เงื่อนไขร้าน `policy=1` ยอดเพิ่ม เวลาเริ่ม เวลาปิดเดิมและเวลาปิดล่าสุด `version` คือจำนวนราคาที่รับ `offered_bid_id` มีค่าเฉพาะข้อเสนอส่วนตัวรอบใหม่ |
| `bid` | เพิ่มอย่างเดียว เก็บผู้เสนอ ยอดเป็นหน่วยย่อย ผล เวลา และเวลาปิดหลังตัดสิน `(client_user_id, request_id)` กันส่งซ้ำ และ `(auction_id, version)` ไม่ซ้ำเมื่อ `accepted` แถวที่รับล่าสุดเป็นราคานำ |
| `auction_resolution` | เพิ่มอย่างเดียว รอบละหนึ่งแถว `won` มี `bid_id` และ `order_id` ไม่ซ้ำ กรณี `empty`, `cancelled`, `blocked`, `lapsed` ไม่มีทั้งสองค่า |
| `auction_report` | รหัสรอบ ผู้รายงาน เหตุผลและเวลารายงาน หนึ่งรายงานต่อคนต่อรอบ อ่านได้เฉพาะผู้ดูแล |
| `domain_event` | อ้างถึงออเดอร์ รายชื่อรอ หรือรอบประมูลอย่างใดอย่างหนึ่งเท่านั้น คีย์ `(auction_id, kind, version)` กันเหตุการณ์ซ้ำ กระดิ่งและใบรับเขียนพร้อมการเปลี่ยนแปลง |

[เสนอราคา](../lib/auctions/sql.ts) ล็อก `creator_page` ก่อนตรวจผู้ใช้ รุ่น ยอดและเวลา `statement_timestamp()` ในคำสั่งถัดไป เมื่อรับราคา [trigger](../lib/db/migrations/0038_auction_rounds.sql) เพิ่มรุ่นพร้อมเปลี่ยนเวลาปิดเป็น `min(original + 30 นาที, max(ends, placed + 2 นาที))` การส่งซ้ำไม่เลื่อนเวลา

[ปิดรอบ](../lib/auctions/settlement.ts) ตรวจซ้ำหลังล็อก เปลี่ยนช่องที่กันไว้เป็นออเดอร์และ `listing_reservation` ในธุรกรรมเดียว ยอดจริงมาจากราคาใน `bid` เก็บเวลาเสนอเป็นเวลาตกลง ผู้ชนะมีเวลาแจ้งโอน 24 ชั่วโมงนับจาก `order.created_at` ที่ DB กำหนดหลังล็อก สำหรับผู้ได้อันดับถัดไปเก็บเวลาตอบรับและยึดเวลาสิ้นสุดข้อเสนอเดิม ดู[ขั้นตอนทดลอง](ROLLOUT-IMPLEMENTATION.md#auc)

---

## 7. Form builder schema (`service.formSchema`)

ฟอร์มบรีฟที่ครีเอเตอร์ออกแบบเอง เก็บเป็น JSON แทนที่จะสร้างตารางต่อฟิลด์

```ts
type FormSchema = {
  version: 1
  fields: Array<{
    key: string                    // stable key, ห้ามเปลี่ยนหลังมีออเดอร์แล้ว
    label: string
    type: 'text' | 'textarea' | 'select' | 'multiselect' | 'number'
        | 'checkbox' | 'file' | 'url' | 'color' | 'date'
    required?: boolean
    placeholder?: string
    help?: string
    options?: Array<{ label: string; value: string }>
    maxFiles?: number              // สำหรับ type: 'file'
    showWhen?: { key: string; equals: string }   // conditional — Pro เท่านั้น
  }>
}
```

**Free tier** ได้ฟอร์ม preset 3 แบบให้เลือก (ตัวละคร / อิโมท / วิดีโอ) แก้ label ได้ แต่เพิ่ม/ลบฟิลด์ไม่ได้
**Pro** สร้างฟอร์มเองได้เต็มรูปแบบ + conditional field

Validate ด้วย Zod ที่สร้างจาก schema แบบ runtime:
```ts
export function buildZodFromFormSchema(s: FormSchema): z.ZodType { ... }
```

---

## 8. Media

### `media`
| คอลัมน์ | ชนิด | หมายเหตุ |
|---|---|---|
| id | text PK | |
| ownerUserId | text FK | |
| orderId | text FK nullable | |
| **kind** | text | `avatar` `banner` `portfolio` `service_cover` `reference` `wip` `final` `payment_proof` `listing` |
| pathname | text | path ใน Blob store (ใช้ตอน `del()`) |
| url | text | |
| access | text | `public` \| `private` |
| contentType | text | |
| bytes | bigint | |
| width / height | int | |
| **thumbhash** | text | ~28 bytes → placeholder โดยไม่ต้องยิง request |
| variantOf | text FK nullable | ชี้ไปไฟล์ต้นทาง (thumb/display ชี้ไป original) |
| variantLabel | text nullable | `thumb` \| `display` \| `original` |
| isWatermarked | boolean | |
| **status** | text | `orphan` → `linked` (ดู GC ใน `01-architecture §5`) |
| createdAt | timestamptz | |

---

## 9. Notifications

**อัปเดต 17 ธันวาคม 2026:** `notification` และ `notification_pref` ด้านล่างเป็นแบบร่างเดิม โค้ดจริงเก็บ `notification.type` + `data` แล้วแปลตอนอ่าน สำหรับคำขอใหม่ของร้านทดลอง [0033](../lib/db/schema/outbox.ts) เพิ่ม `domain_event` (order, kind, version), `notification_delivery`, `notification_preference` (user, kind), `notification_worker` และ `notification_retry_audit` ดู[ตารางช่องทางและการกู้คิว](ROLLOUT-IMPLEMENTATION.md#rel)

### `notification`
ตั้งแต่ [0036](../lib/db/migrations/0036_waitlist_capacity.sql) `domain_event` อ้างอิงออเดอร์หรือรายการรออย่างใดอย่างหนึ่ง กรณีรายการรอใช้ `waitlist_confirm` และ `waitlist_invited` ไม่ซ้ำต่อ `(entry_id, kind, version)` การเชิญลงกระดิ่งและใบรับการส่งในธุรกรรมเดียวกับการจองช่อง

| id | userId | type | title | body | url | entityType | entityId | readAt nullable | createdAt |

Index: `(userId, readAt, createdAt DESC)` — partial index `WHERE read_at IS NULL` ทำให้นับ unread ถูกมาก

### `notification_pref`
| userId | eventType | channels text[] | PK `(userId, eventType)` |

`eventType`: `order.created` `order.accepted` `order.message` `order.revision` `order.paid` `order.completed` `auction.outbid` `auction.ending` `auction.won` `deadline.soon` `waitlist.opened` `system.billing`
`channels`: `inapp` `email` `push` `discord` `line`

### [`push_subscription`](../lib/db/schema/push.ts) — 0035

- `id` ใหม่ทุกครั้งที่เปิด, `session_id` และ `endpoint_hash` ไม่ซ้ำ ผูก `owner_user_id` และ `creator_page_id` ทั้งสาม FK ลบตามแถวต้นทาง `slot` 1–5 ไม่ซ้ำต่อเจ้าของ
- `mode` แยก `sandbox` จาก `web_push` เก็บเฉพาะ SHA-256 ของ endpoint สำหรับตรวจซ้ำ ส่วน endpoint, `p256dh`, `auth` เก็บรวมใน `encrypted_target` ด้วย AES-256-GCM และ `key_version` มี `created_at`, `last_success_at`, `last_error_code` เป็นข้อมูลสถานะ
- [0035](../lib/db/migrations/0035_web_push.sql) แยก unique index ของ `notification_delivery` ช่องทางอื่นใช้ `(event_id, recipient_id, channel)` ตามเดิม ส่วน `web_push` ใช้ `(event_id, recipient_id, audience_hash)` โดย hash ผูกเจ้าของ ร้าน อุปกรณ์ session และรุ่นของทั้งสองกลุ่มทดลอง
- ลบเมื่อปิด ออกจากระบบ เปลี่ยนบัญชี หรือผู้ให้บริการตอบ 404/410 หยุดส่งทันทีเมื่อ session หมดอายุ และเก็บกวาดแถวที่หมดอายุในรอบ worker ดู[การจัดการอุปกรณ์](ROLLOUT-IMPLEMENTATION.md#push)

### `notification_channel` — ปลายทางภายนอก
| id | userId | channel (`discord`\|`line`\|`email_alt`) | target (webhook URL / token) | isEnabled | verifiedAt |

`target` ต้อง **เข้ารหัสก่อนเก็บ** (webhook URL ของ Discord = ความลับ ใครได้ไปสแปมได้)

---

## 10. System

| ตาราง | คอลัมน์ | ใช้ทำอะไร |
|---|---|---|
| `rate_limit` | `key` PK, `tokens` int, `resetAt` | token bucket ใน Postgres — upsert เดียวจบ ไม่ต้องมี Redis |
| `audit_log` | id, actorUserId, entityType, entityId, action, diff jsonb, ip, createdAt | หลักฐานเวลามีข้อพิพาท + debug |
| `webhook_event` | id (event id จาก Stripe) PK, type, processedAt | กัน replay / duplicate |
| `waitlist_entry` | ดู [schema 0036](../lib/db/schema/waitlist.ts) | ลูกค้าลงชื่อรายเมนู ร้านเปิดรอบตามจำนวนช่อง |
| `report` | id, reporterUserId, entityType, entityId, reason, status, handledBy | abuse report |

---

## 11. หมายเหตุด้าน performance

1. **ห้าม `COUNT(*)` บนหน้าที่โหลดบ่อย** — ใช้ `usage_counter` และคอลัมน์ denormalized (`auction.bidCount`, `opening.filledSlots`)
2. **Partial index** สำหรับ query ที่ใช้จริง:
   ```sql
   CREATE INDEX ON "order" (creator_page_id, created_at DESC)
     WHERE status IN ('requested','reviewing','quoted','accepted','in_progress','in_review','revision_requested');
   CREATE INDEX ON notification (user_id, created_at DESC) WHERE read_at IS NULL;
   CREATE INDEX ON auction (ends_at) WHERE status = 'open';
   ```
3. **Full-text search** ใช้ `pg_trgm` + GIN บน `creator_page.display_name` และ `service.title` — ไม่ต้องต่อ search engine แยก
4. **JSONB เท่าที่จำเป็น** — `formSchema`, `theme`, `socials`, `audit_log.diff` เท่านั้น ที่เหลือเป็นคอลัมน์จริงเพื่อให้ index ได้
5. **Soft delete เฉพาะที่จำเป็น** — `service` และ `creator_page` ใช้ `deletedAt` (เพราะออเดอร์เก่าอ้างถึง), ที่เหลือลบจริง
