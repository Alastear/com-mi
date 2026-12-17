# เตรียม staging สำหรับ FND

ใช้ประกอบ [FOUNDATION-IMPLEMENTATION.md](FOUNDATION-IMPLEMENTATION.md)
ไฟล์ `.env.local` ที่เชื่อมต่อได้ไม่ใช่หลักฐานว่าแยกจาก production
ห้ามเปลี่ยนเพียง APP_ENV เพื่อให้ preflight ผ่านโดยไม่ได้แยก resource จริง

## สิ่งที่เจ้าของระบบเตรียม

### กรณียังไม่มี production และใช้ local เป็นระบบทดสอบ

เมื่อเจ้าของยืนยันว่า DB ใน `.env.local` ใช้ทดสอบ สามารถรัน DB-only checks ด้วย explicit attestation ได้:

```sh
pnpm db:fixtures create qa-run-01 --target-env .env.local --confirmed-local-test
pnpm db:fixtures-check qa-run-01 --target-env .env.local --confirmed-local-test
pnpm db:rollout-check qa-run-01 --target-env .env.local --confirmed-local-test
pnpm db:fixtures clean qa-run-01 --target-env .env.local --confirmed-local-test
```

โหมดนี้ต้องมี app URL แบบ loopback และ APP_ENV ว่างหรือ development; อ่านเฉพาะไฟล์ที่ระบุ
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
NOTIFICATION_OUTBOX=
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

production baseline ต้องมี `APP_ENV=production` และค่าจริงของ DB, app origin,
auth/cron secrets, R2 account/buckets/credentials/public origin เพื่อพิสูจน์ว่าไม่ซ้ำ
preflight ตรวจ config เท่านั้น ไม่ยืนยัน network permissions, OAuth, restore หรือ browser flow

<a id="mil-03"></a>

### MIL-03 · ทดสอบงานหลายงวดและซ้อมกู้คืน

หลังผ่าน preflight และซ้อมกู้ข้อมูลพื้นฐาน ให้ลงถึง [0039](../lib/db/migrations/0039_order_milestones.sql) ใช้ REL `sandbox` กับถัง R2 ส่วนตัวของ staging และ[เปิด MIL ให้ร้านทดสอบ](ROLLOUT-IMPLEMENTATION.md#mil) เท่านั้น บันทึกรหัสรอบ รหัสงาน รุ่นโค้ดและ migration เวลากับผลของแต่ละขั้น โดยไม่เก็บ URL ที่เซ็นแล้วหรือกุญแจ

1. ใช้ศิลปินและลูกค้าคนละ session สร้างใบสองงวด 250 + 750 มัดจำ 25% ทดสอบใบหมดอายุและใบถูกแทนที่ เมื่อรับใบปัจจุบันแล้วยืนยัน 250 ต้องเหลือ 750 แก้งวดสองเป็น 850 และตรวจว่ายอดรวมเป็น 1,100 **หลัง** ลูกค้าตอบรับเท่านั้น
2. ส่งภาพตัวอย่างและไฟล์ส่วนตัว ขอแก้จนหมดสิทธิ์ ส่งภาพใหม่ ทดสอบแท็บเก่าและการส่งซ้ำ ยืนยันและปล่อยงวดแรก ตรวจว่าโหลดได้เฉพาะไฟล์งวดแรก งานยัง `in_progress` ผู้ดูแลระงับบัญชีศิลปินที่ยังมีงานรับเงินค้างส่งไม่ได้ และ cron ไม่เริ่มปิดงานหรือเก็บไฟล์ ทดลองพักกลุ่มระหว่างงาน
3. ทดสอบยืนยันชนปฏิเสธ ตรวจรับพร้อมกัน และ void ชนปล่อยไฟล์/ออก URL ต้องไม่ปล่อยซ้ำ ตรวจ `milestone_balance` เทียบยอดยืนยันที่ไม่ถูก void และยอดบนออเดอร์ หลังแก้ยอดตรวจลิงก์ใหม่กับ `delivery_issuance` จ่ายครบและปล่อยงวดสุดท้ายจึงปิดได้ ทดสอบแยกอีกใบสำหรับยกเลิกและบันทึกเงินคืนภายนอก และอีกใบสำหรับมัดจำแบบเดิม
4. จำลองธุรกรรมขาดกลางคัน พัก MIL กู้สำเนาฐานและไฟล์เข้าปลายทางแยก เทียบรุ่นที่ตกลง ยอดจัดสรร ประวัติปล่อยและใบรับ ตรวจสิทธิ์ไฟล์ทั้งสองฝั่งและบุคคลที่สามก่อนเปิดสถานะเดิมอีกครั้ง เก็บผลและเวลาที่ใช้กู้จริง ห้ามใช้ฐานหรือถัง production เป็นเป้าหมาย

## ลำดับตรวจ

```sh
pnpm beta:check .env.staging.local .env.production.audit.local
```

เมื่อผ่านแล้ว ตรวจ schema ของ staging และ apply migrations โดยระบุ target อย่างชัดเจน
อย่าใช้ `db:migrate` เดิมโดยไม่ตรวจ env เพราะคำสั่งนั้นยังโหลด `.env.local` ได้
จากนั้นใช้ run ID ใหม่สำหรับการตรวจครั้งแรก:

```sh
pnpm db:fixtures create qa-run-01 --target-env .env.staging.local --production-env .env.production.audit.local
pnpm db:fixtures-check qa-run-01 --target-env .env.staging.local --production-env .env.production.audit.local
pnpm db:fixtures clean qa-run-01 --target-env .env.staging.local --production-env .env.production.audit.local
```

`fixtures-check` เรียก context query เดียวกับ capability guard ฝั่ง server เพื่อตรวจ
เจ้าของร้าน ผู้ใช้อีกสามบัญชี และ planned gate จากนั้นตรวจ ownership ของออเดอร์
สุดท้ายทดลอง insert ใน transaction แล้วทำให้ unique constraint ล้มเหลวโดยตั้งใจ
ต้องได้ PostgreSQL error 23505 และไม่มีแถว probe เหลือ จึงรายงาน rollback ผ่าน
network error ไม่ถือว่าผ่าน ไม่มี token หรือ connection string แสดงในรายงาน

ยังต้องทดสอบ session/browser, concurrent actions, media upload/release และ restore แยก
คำสั่งนี้ไม่ยืนยันว่า FND-01 ทั้งหมดหรือ production พร้อมเปิดฟีเจอร์แล้ว
