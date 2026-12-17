# com-mi

ระบบรับงาน commission สำหรับครีเอเตอร์ไทย — หน้าร้านที่แปะลิงก์ใน bio ได้
พร้อมคิวงาน ฟอร์มบรีฟ การชำระเงินผ่าน PromptPay และการส่งมอบไฟล์ที่ล็อกไว้จนกว่าจะจ่ายครบ

**เราไม่ถือเงินของใคร** ลูกค้าโอนเข้าบัญชีครีเอเตอร์โดยตรง แพลตฟอร์มเก็บค่าสมาชิกรายเดือน
ไม่หักเปอร์เซ็นต์จากออเดอร์ — เหตุผลทางกฎหมายอยู่ใน `docs/00-product-overview.md §5.1`

## เริ่มพัฒนา

```bash
pnpm install
cp .env.example .env.development.local   # แล้วเติมค่าจริง
pnpm db:migrate --target-env .env.development.local --production-env .env.production.audit.local
# ตรวจรายการที่ค้างแล้วรันคำสั่งเดิมพร้อม --apply เมื่อต้องลง schema
pnpm dev                                  # http://localhost:3450
```

ดู[การเตรียม target และ baseline](docs/STAGING-SETUP.md) ก่อนใช้ DB/R2 คำสั่งที่เขียนข้อมูลทดสอบต้องชี้ปลายทางแยกโดยตรง ถ้ายังไม่มี config ใช้ `pnpm beta:drill` ซ้อมลง schema และกู้ข้อมูลจำลองได้ในเครื่อง

## คำสั่งที่ใช้บ่อย

| คำสั่ง | ทำอะไร |
|---|---|
| `pnpm dev` | รันเซิร์ฟเวอร์ dev (พอร์ต 3450) |
| `pnpm beta:check <target> <production-baseline> [restore]` | ตรวจ config แบบ offline ไม่อ่าน fallback และไม่แสดง secret |
| `pnpm beta:drill` | ซ้อมกู้ PostgreSQL และไฟล์จำลองในเครื่อง ต้องมี PostgreSQL server และ client ใน PATH |
| `pnpm beta:restore-check` | [เก็บและเทียบหลักฐานกู้คืนบน staging](docs/STAGING-SETUP.md#provider-drill) |
| `pnpm test` | เทสต์ตรรกะที่พลาดแล้วเสียเงินจริง (state machine, ราคา, PromptPay) |
| `pnpm lint` · `pnpm build` | ตรวจก่อน commit เสมอ |
| `pnpm db:generate` · `pnpm db:migrate` | สร้าง migration · ตรวจประวัติบน target (ลงจริงเมื่อระบุ `--apply`) |
| `pnpm db:check` · `pnpm r2:check` | ตรวจ Neon HTTP · ตรวจ R2 ทั้งสองถัง (แยกสิทธิ์, CORS, อัปเป็นชิ้น) |
| `pnpm db:seed-demo` | สร้างร้านตัวอย่าง `@nongfah` |
| `pnpm db:reset-creator <email>` | ล้างร้านของผู้ใช้คนหนึ่งเพื่อเดิน onboarding ใหม่ |

สำหรับ `db:check`, `db:migrate`, `r2:check`, seed และ reset ให้ต่อท้ายด้วย `--target-env <ไฟล์ทดสอบ> --production-env <ไฟล์เทียบ production>` ตาม[ลำดับตรวจ](docs/STAGING-SETUP.md#ลำดับตรวจ-staging)

## เอกสาร

เริ่มจาก [แผน Beta และเตรียมขาย](PLAN.md) และ [รายงานตรวจระบบ 3 ต.ค. 2026](docs/SYSTEM-AUDIT.md) สำหรับสถานะปัจจุบันและงานที่ต้องทำก่อนเปิดใช้จริง

แผนงานถัดไป: [ฟีเจอร์ “เร็ว ๆ นี้” และ backlog](docs/COMING-SOON-PLAN.md)

ความคืบหน้า implementation: [รอบพื้นฐาน FND และรายการเตรียม staging](docs/FOUNDATION-IMPLEMENTATION.md)

งาน UI ล่าสุด: [แผนหน้าแรกและผลตรวจ responsive](docs/HOMEPAGE-ART-DIRECTION.md)

อ่าน `docs/` ก่อนแก้อะไรที่ไม่ชัดเจน — บันทึกไว้ว่า**ทำไม**ถึงตัดสินใจแบบนั้น
ไม่ใช่แค่ว่าทำอะไรไปบ้าง โดยเฉพาะกับดักที่เจอมาแล้วจริง ๆ

| ไฟล์ | เนื้อหา |
|---|---|
| `00-product-overview.md` | ตลาด คู่แข่ง โมเดลธุรกิจ และ**ราคาที่ต้องจ่ายของการไม่ถือเงิน** |
| `01-architecture.md` | สแตก กลยุทธ์ render และกับดักที่เคยพลาดมาแล้ว |
| `02-data-model.md` | schema + state machine ของออเดอร์ |
| `03-plans-and-entitlements.md` | แพ็กเกจและลิมิต (แหล่งความจริงคือ `lib/billing/plans.ts`) |
| `05-roadmap.md` | ทำอะไรไปแล้ว เหลืออะไร และ**อะไรที่ตัดทิ้งเพราะอะไร** |

## กติกาที่ห้ามพลาด

- **ห้ามใส่ข้อความที่ผู้ใช้เห็นลงในโค้ดตรง ๆ** ทุกคำอยู่ใน `lib/i18n/dictionaries.ts` ทั้งไทยและอังกฤษ
- **เงินเป็นจำนวนเต็มหน่วยสตางค์เสมอ** ห้ามใช้ float
- **ราคาคำนวณใหม่ฝั่ง server ทุกครั้ง** request ส่งมาแค่ id ของสิ่งที่เลือก
- **สถานะออเดอร์เปลี่ยนผ่าน `assertTransition()` ที่เดียว** ห้ามเขียน `status` ตรง ๆ
- **แก้ `lib/payments/promptpay.ts` เมื่อไร ต้องสแกน QR ด้วยแอปธนาคารจริงใหม่ทุกครั้ง** —
  เทสต์พิสูจน์ได้แค่ว่าสตริงตรงสเปก ไม่ได้พิสูจน์ว่าเงินไปถึงบัญชีที่ถูกต้อง
- **ห้ามใส่เบอร์โทรหรืออีเมลจริงของใครในโค้ด** ใช้ `.env` ที่ไม่เข้า git

Next.js เวอร์ชันนี้มี breaking change จากที่คุ้นเคย — อ่าน `node_modules/next/dist/docs/`
ก่อนเขียนโค้ดที่แตะ API ของ Next (`middleware.ts` เปลี่ยนชื่อเป็น `proxy.ts` เป็นต้น)

## กับดัก DNS: wildcard กับ empty non-terminal

โซน `poruyrai.xyz` มี `ALIAS * → cname.vercel-dns-017.com` เป็นตัวพาซับโดเมนทั้งหมด
`com-mi.poruyrai.xyz` จึงเคยทำงานได้โดยไม่มีเรคคอร์ดของตัวเอง

พอเพิ่มเรคคอร์ดของ Resend ไว้ใต้ `send.com-mi` และ `resend._domainkey.com-mi`
ชื่อ `com-mi.poruyrai.xyz` กลายเป็น **empty non-terminal** — โหนดที่มีอยู่ในโซน
แต่ไม่มีเรคคอร์ดของตัวเอง และตาม RFC 4592 wildcard **จะไม่ครอบให้อีกต่อไป**
ผลคือเว็บหายทั้งเว็บ

สิ่งที่ทำให้หาสาเหตุยาก: มันไม่พังตอนแก้ DNS แต่พังตอน**แคชเดิมหมดอายุ**
ตอนเพิ่มเรคคอร์ดเสร็จใหม่ ๆ ทดสอบผ่านหมดทุกหน้า

**กฎ:** ซับโดเมนไหนที่ต้องเสิร์ฟเว็บ ต้องมีเรคคอร์ดของตัวเองเสมอ ห้ามพึ่ง wildcard
โดยเฉพาะเมื่อจะเพิ่มเรคคอร์ดลูกไว้ข้างใต้ (SPF/DKIM ของอีเมลคือเคสที่เจอบ่อยที่สุด)
