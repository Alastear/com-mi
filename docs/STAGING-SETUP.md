# เตรียม staging สำหรับ FND

ใช้ประกอบ [FOUNDATION-IMPLEMENTATION.md](FOUNDATION-IMPLEMENTATION.md)
ไฟล์ `.env.local` ที่เชื่อมต่อได้ไม่ใช่หลักฐานว่าแยกจาก production
ห้ามเปลี่ยนเพียง APP_ENV เพื่อให้ preflight ผ่านโดยไม่ได้แยก resource จริง

**17 ธันวาคม 2026:** [ซ้อมกู้ในเครื่อง](#local-drill) ผ่านแล้ว ส่วน [Neon/R2](#provider-drill) ยังรอเจ้าของเตรียม staging, baseline และปลายทางกู้แยกกัน Preview ปัจจุบันใช้ตัวแปร R2 ร่วมกับ Production และมีคีย์ส่งอีเมล จึงไม่ใช้เป็นเป้าหมาย

## สิ่งที่เจ้าของระบบเตรียม

### กรณียังไม่มี production และใช้ local เป็นระบบทดสอบ

เมื่อเจ้าของยืนยันว่า DB ใน `.env.local` ใช้ทดสอบ สามารถรัน DB-only checks ด้วย explicit attestation ได้:

```sh
pnpm db:fixtures create qa-run-01 --target-env .env.local --confirmed-local-test
pnpm db:fixtures-check qa-run-01 --target-env .env.local --confirmed-local-test
pnpm db:rollout-check qa-run-01 --target-env .env.local --confirmed-local-test
pnpm db:fixtures clean qa-run-01 --target-env .env.local --confirmed-local-test
```

โหมดนี้ใช้เฉพาะสามคำสั่ง DB-only ข้างต้น ต้องมี app URL แบบ loopback และ APP_ENV ว่างหรือ development; อ่านเฉพาะไฟล์ที่ระบุ
และล้างค่า EMAIL_FROM/RESEND_API_KEY/VAPID_PRIVATE_KEY ใน config ของสคริปต์ ไม่แก้ไฟล์ env
เป็นการยืนยันจากผู้ดูแลว่า DB ใช้ทดสอบ ไม่ใช่หลักฐานว่า resource แยกจาก production
เมื่อมี production แล้วให้ใช้ขั้นตอน target/baseline ด้านล่าง

7 ตุลาคม 2026: รัน migrations 0028–0029 และ create/check/rollout-check/clean สำเร็จ
ด้วย run ID `qa-20261007-crm`; ตรวจซ้ำไม่มี user/shop/order ของ fixture เหลือ

### กรณีแยก staging จาก production

1. ฐานข้อมูลทดสอบที่แยก host/branch จาก production และไม่มีข้อมูลส่วนตัวลูกค้าจริง
2. R2 public/private buckets สำหรับ staging พร้อม credentials แยกกันและแยกจาก production
3. URL แอปทดสอบและ auth origin เดียวกัน รวม public asset origin ที่แยกจาก production
4. Auth secret และ cron secret ใหม่ ไม่ใช้ค่าจาก production
5. `.env.production.audit.local` จาก config production ที่ยืนยันแล้ว สำหรับเปรียบเทียบแบบ offline
   ไม่ส่งค่าลับในแชทหรือ commit เข้า Git
6. `.env.restore.local` ของปลายทางใหม่สำหรับกู้คืน สร้างเหมือน target แต่ใช้ DB, รหัสผ่าน, buckets, origin และกุญแจคนละชุดกับ **ทั้งสอง** ฝั่ง ตั้ง `APP_ENV=staging` และ `NOTIFICATION_OUTBOX=sandbox` ทั้งต้นทางและปลายทาง

## ไฟล์ target

สร้าง `.env.staging.local` ให้ครบในตัวเอง ค่าด้านล่างเป็น placeholder ต้องแทนค่าจริง
ไม่ copy production ลง target และไม่มีการดึง fallback จาก `.env.local`

```dotenv
APP_ENV=staging
SITE_NOINDEX=1
DATABASE_URL=<isolated-staging-postgres-url>
BETTER_AUTH_SECRET=<new-staging-auth-secret>
BETTER_AUTH_URL=https://<staging-app-host>
NEXT_PUBLIC_APP_URL=https://<staging-app-host>
CRON_SECRET=<new-staging-cron-secret>
R2_ACCOUNT_ID=<account-id>
R2_PUBLIC_BUCKET=<staging-public-bucket>
R2_PRIVATE_BUCKET=<staging-private-bucket>
R2_PUBLIC_BASE_URL=https://<staging-public-assets-host>
R2_PUBLIC_ACCESS_KEY_ID=<staging-public-key-id>
R2_PUBLIC_SECRET_ACCESS_KEY=<staging-public-secret>
R2_PRIVATE_ACCESS_KEY_ID=<staging-private-key-id>
R2_PRIVATE_SECRET_ACCESS_KEY=<staging-private-secret>
EMAIL_FROM=
RESEND_API_KEY=
NOTIFICATION_OUTBOX=sandbox
DISCORD_DELIVERY=
DISCORD_WEBHOOK_KEY_V1=
WEB_PUSH_DELIVERY=
WEB_PUSH_KEY_V1=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=
```

เว้น `EMAIL_FROM` และ `RESEND_API_KEY` ว่างทั้งในไฟล์และ process ที่รันเว็บ เพราะอีเมลเดิมใช้ผู้ส่งสำรองได้หากมีคีย์ แม้คิว REL จะอยู่ในโหมดจำลอง ตรวจว่าไม่มีค่าจาก `.env.local` หรือ shell แทรกเข้ามาตอนรัน Next.js

สำหรับ[การทดลอง Discord](ROLLOUT-IMPLEMENTATION.md#dsc) ให้ตั้งทั้ง `NOTIFICATION_OUTBOX` และ `DISCORD_DELIVERY` เป็น `sandbox` และสร้าง `DISCORD_WEBHOOK_KEY_V1` แบบสุ่ม 32 ไบต์เข้ารหัส base64 แยกต่อสภาพแวดล้อม หาก production กำหนดกุญแจแล้ว ต้องรวมไว้ใน baseline เพื่อเทียบด้วย `beta:check` ไม่ยอมรับโหมดส่งจริงบน staging

สำหรับ[การทดลอง Web Push](ROLLOUT-IMPLEMENTATION.md#push) ลง migration ถึง 0035 แล้วตั้ง `NOTIFICATION_OUTBOX=sandbox`, `WEB_PUSH_DELIVERY=sandbox` ใช้ `WEB_PUSH_KEY_V1` สุ่ม 32 ไบต์แบบ base64 แยกจากกุญแจ Discord, auth, cron และ production เว้น `VAPID_*` ว่าง `beta:check` ปฏิเสธ private VAPID key แม้ปิดช่องทางอยู่ ให้รวมกุญแจเข้ารหัส Web Push และ Discord ของ production ใน baseline ถ้าตั้งค่าแล้ว

สำหรับ[รายชื่อรอ](ROLLOUT-IMPLEMENTATION.md#wtl) ลง migration ตามลำดับถึง 0036 ใช้ `NOTIFICATION_OUTBOX=sandbox` และ `CRON_SECRET` ของ staging เว้นช่องทางส่งจริงว่าง ให้ร้านทดลองเข้ากลุ่ม REL ก่อน WTL รหัสยืนยันในโหมดจำลองคือ `00000000` ตรวจการสละสิทธิ์ การส่งต่อหลังหมดเวลา และการพักทั้งสองกลุ่มก่อนเปิดจริง

สำหรับ [Adopts/YCH ราคาคงที่](ROLLOUT-IMPLEMENTATION.md#lst) ลง migration ถึง 0037 ใช้ถัง R2 สาธารณะของ staging สำหรับภาพตัวอย่าง ตั้ง `CRON_SECRET` แล้วทดลองกับร้านที่เปิดรับงานและมีช่องทางรับเงินทดสอบ ใช้ REL แบบ `sandbox` เพื่อตรวจใบรับการส่ง ตรวจการจองพร้อมกันอย่างน้อย 20 บัญชีผ่าน Neon และกรณีแจ้งโอนชนเวลาหมดสิทธิ์ แยกรหัสงานสำหรับ cron แบบ `dry` และรอบเขียนจริง สคริปต์ `check-outbox-concurrency.mts` ใช้เฉพาะ PostgreSQL ว่างที่สร้างทิ้งในเครื่องหรือ CI

สำหรับ[ประมูล](ROLLOUT-IMPLEMENTATION.md#auc) ลงต่อถึง 0038 เปิด LST และ REL `sandbox` ก่อน AUC ใช้ `GET /api/cron/auctions?dry=1` กับ `CRON_SECRET` ของ staging แล้วตั้งรอบเขียนทุกนาทีโดยเอา `?dry=1` ออก ตัวนี้ทำงานทั้งฐาน ต้องใช้ฐานแยก ตรวจ bid 20 คนพร้อมกัน ส่งซ้ำ ปิดแข่งกับต่อเวลา การตายของ worker การระงับร้าน และข้อเสนอส่วนตัวหลังคืนช่อง คงงาน `cleanup` ไว้เพื่อตรวจหมดเวลาแจ้งโอน

production baseline ต้องมี `APP_ENV=production` และค่าจริงของ DB, app/auth origins, auth/cron secrets, R2 account/buckets/credentials/public origin เพื่อพิสูจน์ว่าไม่ซ้ำ ถ้าทดลอง Google ให้เทียบ `GOOGLE_CLIENT_ID` และ `GOOGLE_CLIENT_SECRET` แยกด้วย ใส่กุญแจเสริมของ production ที่ใช้อยู่ใน baseline ไม่ต้องใส่ข้อมูลผู้ใช้หรือให้สคริปต์เชื่อม production

ใช้ URL PostgreSQL แบบมี user/password/database และ host เดียว แนะนำ Neon direct สำหรับ migration และซ้อมกู้ อนุญาตเฉพาะ query `sslmode` และ `channel_binding` สคริปต์ PostgreSQL ใช้ TLS ตรวจ certificate แยกค่าการเชื่อมต่อเอง ไม่ส่ง startup options จาก URL ต่อ ใช้ R2 account ID 32 ตัวฐานสิบหก ชื่อถัง 3–63 ตัว (อักษรอังกฤษเล็ก ตัวเลข และขีดกลางที่ไม่อยู่หัวหรือท้าย) และ HTTPS origin ไม่มี path แยกสำหรับ public assets ตรวจ project/branch, สิทธิ์ผู้ใช้, bucket policy, DNS และ OAuth callback ใน dashboard เพิ่มเติม เพราะคนละ hostname อาจชี้ไปข้อมูลชุดเดียวกันได้

<a id="mil-03"></a>

### MIL-03 · ทดสอบงานหลายงวดและซ้อมกู้คืน

หลังผ่าน preflight และซ้อมกู้ข้อมูลพื้นฐาน ให้ลงถึง [0039](../lib/db/migrations/0039_order_milestones.sql) ใช้ REL `sandbox` กับถัง R2 ส่วนตัวของ staging และ[เปิด MIL ให้ร้านทดสอบ](ROLLOUT-IMPLEMENTATION.md#mil) เท่านั้น บันทึกรหัสรอบ รหัสงาน รุ่นโค้ดและ migration เวลากับผลของแต่ละขั้น โดยไม่เก็บ URL ที่เซ็นแล้วหรือกุญแจ

1. ใช้ศิลปินและลูกค้าคนละ session สร้างใบสองงวด 250 + 750 มัดจำ 25% ทดสอบใบหมดอายุและใบถูกแทนที่ เมื่อรับใบปัจจุบันแล้วยืนยัน 250 ต้องเหลือ 750 แก้งวดสองเป็น 850 และตรวจว่ายอดรวมเป็น 1,100 **หลัง** ลูกค้าตอบรับเท่านั้น
2. ส่งภาพตัวอย่างและไฟล์ส่วนตัว ขอแก้จนหมดสิทธิ์ ส่งภาพใหม่ ทดสอบแท็บเก่าและการส่งซ้ำ ยืนยันและปล่อยงวดแรก ตรวจว่าโหลดได้เฉพาะไฟล์งวดแรก งานยัง `in_progress` ผู้ดูแลระงับบัญชีศิลปินที่ยังมีงานรับเงินค้างส่งไม่ได้ และ cron ไม่เริ่มปิดงานหรือเก็บไฟล์ ทดลองพักกลุ่มระหว่างงาน
3. ทดสอบยืนยันชนปฏิเสธ ตรวจรับพร้อมกัน และ void ชนปล่อยไฟล์/ออก URL ต้องไม่ปล่อยซ้ำ ตรวจ `milestone_balance` เทียบยอดยืนยันที่ไม่ถูก void และยอดบนออเดอร์ หลังแก้ยอดตรวจลิงก์ใหม่กับ `delivery_issuance` จ่ายครบและปล่อยงวดสุดท้ายจึงปิดได้ ทดสอบแยกอีกใบสำหรับยกเลิกและบันทึกเงินคืนภายนอก และอีกใบสำหรับมัดจำแบบเดิม
4. จำลองธุรกรรมขาดกลางคัน พัก MIL กู้สำเนาฐานและไฟล์เข้าปลายทางแยก เทียบรุ่นที่ตกลง ยอดจัดสรร ประวัติปล่อยและใบรับ ตรวจสิทธิ์ไฟล์ทั้งสองฝั่งและบุคคลที่สามก่อนเปิดสถานะเดิมอีกครั้ง เก็บผลและเวลาที่ใช้กู้จริง ห้ามใช้ฐานหรือถัง production เป็นเป้าหมาย

## ลำดับตรวจ staging

```sh
pnpm beta:check .env.staging.local .env.production.audit.local
pnpm db:check --target-env .env.staging.local --production-env .env.production.audit.local
pnpm db:migrate --target-env .env.staging.local --production-env .env.production.audit.local
```

คำสั่งแรกอ่านไฟล์อย่างเดียว คำสั่งสองใช้ Neon HTTP ส่วน `db:migrate` ตรวจจำนวนและ hash/เวลาของทุก migration ใน `drizzle.__drizzle_migrations` เทียบกับไฟล์ใน Git ถ้าเจอฐานที่มีตารางแต่ไม่มีประวัติ หรือประวัติไม่ตรง ให้หยุดหาสาเหตุก่อน ไม่แก้ journal ให้ผ่านเอง เมื่อยืนยันปลายทางและสำรองข้อมูลแล้วจึงเติม `--apply` เพื่อลงรายการที่เหลือ

```sh
pnpm db:migrate --apply --target-env .env.staging.local --production-env .env.production.audit.local
pnpm r2:check --target-env .env.staging.local --production-env .env.production.audit.local
pnpm db:fixtures create qa-run-01 --target-env .env.staging.local --production-env .env.production.audit.local
pnpm db:fixtures-check qa-run-01 --target-env .env.staging.local --production-env .env.production.audit.local
pnpm db:rollout-check qa-run-01 --target-env .env.staging.local --production-env .env.production.audit.local
pnpm db:fixtures clean qa-run-01 --target-env .env.staging.local --production-env .env.production.audit.local
```

`r2:check` เขียนไฟล์สุ่มใต้ `_healthcheck/` ตรวจเนื้อไฟล์จริง การเซ็น URL การแยกกุญแจ CORS ของ app origin และ ETag แล้วลบทั้งสองไฟล์และยกเลิก multipart ที่ค้าง ตรวจ r2.dev, custom domain และ lifecycle ใน [Cloudflare dashboard](01-architecture.md#ตั้งค่าถัง-ครั้งเดียว) ด้วย `db:check`, `db:migrate` และ `r2:check` รองรับ `development` เมื่อผ่านการเทียบ baseline ครบเช่นกัน

เฉพาะการซ้อมย้ายไฟล์จาก Vercel Blob ให้ใช้ [store ทดสอบแยก](01-architecture.md#legacy-blob) และตั้ง `BLOB_READ_WRITE_TOKEN`, `BLOB_PRIVATE_READ_WRITE_TOKEN` ใน target คำสั่งแรกตรวจเฉพาะรายการและที่อยู่ต้นทาง คำสั่งที่สองคัดลอกและเทียบ SHA-256 ก่อนเปลี่ยน URL เฉพาะช่องที่ตรวจแล้ว รันคำสั่งแรกซ้ำเพื่อตรวจจำนวนคงเหลือ:

```sh
pnpm storage:migrate --target-env .env.staging.local --production-env .env.production.audit.local
pnpm storage:migrate --apply --target-env .env.staging.local --production-env .env.production.audit.local
```

`fixtures-check` เรียก context query เดียวกับ capability guard ฝั่ง server เพื่อตรวจ
เจ้าของร้าน ผู้ใช้อีกสามบัญชี และ planned gate จากนั้นตรวจ ownership ของออเดอร์
สุดท้ายทดลอง insert ใน transaction แล้วทำให้ unique constraint ล้มเหลวโดยตั้งใจ
ต้องได้ PostgreSQL error 23505 และไม่มีแถว probe เหลือ จึงรายงาน rollback ผ่าน
network error ไม่ถือว่าผ่าน ไม่มี token หรือ connection string แสดงในรายงาน

ยังต้องทดสอบ session/browser, concurrent actions, media upload/release และ restore แยก
คำสั่งนี้ไม่ยืนยันว่า FND-01 ทั้งหมดหรือ production พร้อมเปิดฟีเจอร์แล้ว

<a id="local-drill"></a>

## ซ้อมกู้ในเครื่องและ CI

ใช้ Node.js 22 และ PostgreSQL 15+ ที่มี `initdb`, `pg_ctl`, `pg_dump`, `pg_restore` รุ่นเดียวกันใน `PATH` รันด้วยผู้ใช้ปกติ:

```sh
pnpm beta:drill
```

[สคริปต์](../scripts/drill-restore.mts) ไม่รับ URL, bucket หรือ path จากผู้รัน สร้างคลัสเตอร์ชั่วคราวผ่าน Unix socket ปิด TCP ลง migrations ในฐานใหม่ แล้วสร้าง [ข้อมูลจำลอง](../scripts/drill-fixture.mts) สองร้าน สองลูกค้า TH/EN เคสแรกจ่ายครบหลัง void และยืนยันยอดทดแทน ทดสอบตัดธุรกรรมปล่อยไฟล์ก่อน commit แล้วส่งใหม่จนปิดงาน เคสสองอนุมัติครบแต่ยังไม่จ่ายงวดสุดท้าย จึงต้องโหลดได้เฉพาะงวดแรก

หยุดการเขียน เก็บ hash รายงาน ใช้ `pg_dump -Fc` และสำเนาไฟล์ในเครื่องแยกกัน หลังสำรองเพิ่มข้อความและไฟล์อย่างละหนึ่งรายการเป็นตัวตรวจขอบเขตเวลา ปิดการเชื่อมต่อต้นทาง ย้ายไดเรกทอรีเดิมออก แล้วกู้ด้วย `pg_restore --single-transaction --no-owner --no-privileges` ไปยังฐานใหม่ที่มีเจ้าของคนละราย ซ้อมออกใบรับด้วย SQL จริงแล้ว rollback ตรวจการห้ามแก้ประวัติ สิทธิ์ทั้งสี่บัญชี ภาพอ้างอิงที่ยังไม่เริ่มหมดอายุและที่เริ่มนับ 30 วัน รวมถึง hash ของทุกไฟล์ จากนั้นหยุดคลัสเตอร์และลบชุดทดสอบ

| ผลในเครื่อง 17 ธ.ค. 2026 · PostgreSQL 18.3 | หลักฐาน |
|---|---|
| จุดหยุดเขียน | `2026-12-17T10:20:28.165Z` · สำรองพร้อมตรวจต้นทาง 801 ms · จุดข้อมูลมีอายุ 826 ms เมื่อจำลองเหตุ |
| กู้และตรวจ | 1,661 ms ตั้งแต่เริ่มสร้างฐานปลายทางจนตรวจสิทธิ์และ hash เสร็จ รวม 40 migrations, 4 รุ่นข้อตกลง, 4 การจัดสรร, 3 การปล่อย, 3 ใบออกลิงก์, 19 ใบรับ REL ในแอป |
| ไฟล์ | SHA-256 ตรง 10/10: REF 2, preview 4, ไฟล์งวดย่อย 2, ต้นฉบับ 2 รวมไฟล์ที่ยังล็อกอยู่ |
| ส่วนที่กู้ไม่ได้ | ข้อความ 1 และไฟล์ 1 ที่สร้าง **หลัง** สำรองตามตั้งใจ ข้อมูลในชุดตรวจ ณ จุดสำรองตรงทั้งหมด |
| ลองทำให้เสียหลังจับเวลา | ตรวจพบไฟล์หาย เปลี่ยนไบต์โดยขนาดเท่าเดิม ต้นฉบับที่ยังล็อกหลุดจากชุดที่อนุมัติ ข้อมูล REF หาย ใบออกลิงก์หาย ยอดบนงานไม่ตรงบัญชี และ hash migration ผิด |

เวลานี้ใช้ไฟล์ภาพสังเคราะห์ขนาดเล็กบนดิสก์เดียวกัน ยังไม่รวมการจัดหาโครงสร้างพื้นฐาน การโอนผ่านเครือข่าย เปิดเว็บ หรือตรวจโดยคน จึงใช้รับรอง RPO/RTO ของบริการจริงไม่ได้

**การทดสอบ CLI แยกจาก CI:** ใช้ PostgreSQL เฉพาะในเครื่องผ่าน TLS/SCRAM และจำลอง R2 ตรวจว่าแผน migration ไม่สร้างตาราง กู้แล้วตรวจสองรายงานได้ทั้งที่ปิดต้นทาง รายงานสร้างด้วยสิทธิ์ `0600` และไม่เขียนทับไฟล์เดิม ปฏิเสธรายงานผิดงาน สลับต้นทาง/ปลายทาง ไฟล์ถูกแก้ และการเปิดให้อ่านด้วยกุญแจผิดถังหรือไม่เซ็น ทดสอบ `r2:check` กับ `storage:migrate` แบบจำลองอีก 9 กรณี รวม CORS เปิดกว้าง multipart ขาดกลางทาง ล้างไฟล์ไม่สำเร็จ ย้ายซ้ำ และ store ผิด

<a id="provider-drill"></a>

## ซ้อมกู้ Neon และ R2 บน staging

1. ตรวจการแยกทั้งสามชุด **ก่อน** จัดวางข้อมูล ทวนช่วงเวลากู้ของแพ็กเกจ Neon และสิทธิ์ที่ใช้สำรอง/กู้ เก็บสำเนาแบบเข้ารหัสแยกจากสิทธิ์เขียนของแอป

   ```sh
   pnpm beta:check .env.staging.local .env.production.audit.local .env.restore.local
   ```

2. ทำ [MIL-03](#mil-03) ด้วยบัญชีจำลอง `@example.invalid` ทั้งสองฝ่ายและ session ทดสอบอายุสั้นใน staging ใช้ร้านทดสอบปกติที่มีสิทธิ์ MIL และ REF (ร้าน `is_demo` จาก `db:fixtures` ใช้ตรวจด่านสิทธิ์เท่านั้น) สร้างงานคนละร้านสองกรณี: งานที่จ่ายครบและจบแล้ว กับงานที่ส่งงวดย่อยครบ ลูกค้าอนุมัติงวดสุดท้ายแล้วแต่ยังค้างยอดและต้นฉบับยังล็อกอยู่ ทั้งสองงานต้องแนบ REF อย่างน้อยหนึ่งภาพ ใช้สื่อส่วนตัว `wip`/`milestone`/`final` และให้ลูกค้าโหลดไฟล์ที่ปล่อยแล้วอย่างน้อยหนึ่งครั้งต่องาน เก็บเคสยกเลิก/คืนเงินแยกต่างหาก
3. พักกลุ่ม หยุด writer, upload, cron/cleanup และ worker ทั้งหมดจนได้สำเนา DB กับไฟล์ ณ จุดเดียวกัน **การพัก MIL อย่างเดียวยังให้ทำงานเดิมต่อได้** ตั้ง `ORDER_CODE` เป็นรหัสงานทดสอบ ตั้ง `REPORT` เป็น path ไฟล์ใหม่ที่อยู่นอก Git เก็บรายงานแยกต่องาน:

   ```sh
   pnpm beta:restore-check capture "$ORDER_CODE" "$REPORT" --target-env .env.staging.local --production-env .env.production.audit.local
   ```

4. บันทึกจุดสำรอง DB และสำเนา object แยก เก็บ key เดิมในถังปลายทางที่ตรงชนิด เริ่มจับเวลาตั้งแต่ประกาศเหตุจำลอง กู้ด้วยเครื่องมือผู้ให้บริการเข้าปลายทางใหม่ ตรวจว่า DB role และกุญแจ R2 ของเว็บกู้คืนเข้าถึงเฉพาะปลายทาง ก่อนเปิดเว็บหรือแก้ไขข้อมูลใด ๆ ให้เทียบกับรายงานเดิม:

   ```sh
   pnpm beta:restore-check verify "$ORDER_CODE" "$REPORT" --target-env .env.staging.local --production-env .env.production.audit.local --restore-env .env.restore.local
   ```

   [ตัวตรวจ](../scripts/check-restore.mts) อ่าน DB แบบ `REPEATABLE READ READ ONLY` และอ่าน R2 เท่านั้น `verify` เชื่อมเฉพาะปลายทาง เทียบ fingerprint ต้นทาง ข้อตกลง เงิน การปล่อย ใบรับ ประวัติข้อความและไฟล์ด้วย [SHA-256](../scripts/recovery.mts) ตรวจด้วยว่ากุญแจ public อ่านถัง private ไม่ได้และคำขอไม่เซ็นที่ S3 ถูกปฏิเสธ รายงานเก็บเวลา จำนวนและ hash ไม่มีเนื้อบรีฟ กุญแจ object หรือ URL ที่เซ็นแล้ว `capture` ไม่เขียนทับไฟล์เดิม ตัวตรวจนี้ไม่ใช่เครื่องมือสำรอง/กู้ และไม่ตรวจไฟล์ทั้ง bucket
5. หลังเทียบครบจึงเปิดเว็บกู้คืนที่จำกัดการเข้าถึง ใช้ session ใหม่ ทดสอบโหลดผ่านแอปทั้งสองฝ่ายและบุคคลที่สาม รวมงานค้างยอด เทียบ hash หลังดาวน์โหลด ตรวจรายการที่พ้นจุดกู้ คำขอซ้ำและการส่งค้าง **ก่อน** เปิด worker บันทึกเวลาเหตุ − จุดข้อมูลล่าสุดที่กู้ได้ และเวลาตั้งแต่เกิดเหตุถึงเปิดใช้งานได้จริง เทียบเป้าหมายเสนอใน [Gate A](../PLAN.md) RPO ≤24 ชม./RTO ≤4 ชม. พร้อมขนาดชุดข้อมูล รุ่นโค้ด ผลต่าง ผู้ทดสอบและผู้รับรอง หากไม่ตรงให้เก็บหลักฐานและคงการพักไว้
