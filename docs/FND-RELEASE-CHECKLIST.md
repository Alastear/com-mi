# FND tooling — เตรียมส่งขึ้น main

เริ่ม 5 ตุลาคม 2026 · ตรวจซ้ำ 17 ธันวาคม 2026

## ขอบเขตชุดนี้

- Preflight ที่บังคับระบุไฟล์ target/baseline ก่อน seed/reset/cleanup ไม่มี env fallback
- Fixture สองร้าน/สองลูกค้า TH/EN ออเดอร์แปดรายการ พร้อม manifest ตาม run ID
- Transactional create/clean, ตรวจ ownership/ข้อมูลนอกชุด/ไฟล์ก่อน cleanup และกำหนด lock timeout
- คำสั่งตรวจ PostgreSQL rollback และ context query เดียวกับ capability guard
- คู่มือ staging และปรับ backlog ให้ตรงกับสิ่งที่ทำแล้ว

## ผลตรวจในเครื่อง

- [x] ชุด unit/regression tests ทั้งหมดผ่าน
- [x] TypeScript ผ่าน
- [x] Production build ผ่านหลังแยก context loader
- [x] CLI ที่ไม่ระบุ env หยุดก่อนสร้าง DB client
- [x] ไม่มี migration ใหม่และไม่มีคำสั่ง seed รันจาก build/deploy
- [x] ไม่เปลี่ยนสถานะ capability planned หรือเปิดฟีเจอร์ให้ผู้ใช้จริง
- [x] `db:check`, `db:migrate`, `r2:check`, `storage:migrate` และ `beta:restore-check` หยุดก่อนเชื่อมต่อเมื่อไม่มีไฟล์หรือใช้ production เป็น target
- [x] [ซ้อมกู้ในเครื่อง](STAGING-SETUP.md#local-drill) ต่างฐาน ต่างเจ้าของ เทียบ 10 ไฟล์และประวัติการส่ง ตรวจสิทธิ์ข้ามร้านหลัง restore และทดสอบกรณีข้อมูลเสีย
- [x] ทดลอง `capture`/`verify` บน PostgreSQL ผ่าน TLS ในเครื่องกับ R2 จำลอง รวมกรณีต้นทางปิดอยู่ รายงานผิดงาน และสิทธิ์เข้าถึงไฟล์รั่ว

## เงื่อนไขที่ยังไม่ผ่าน

- [ ] Staging target และ production baseline ที่ตรวจ isolation ผ่าน
- [ ] รัน create → check → clean บน staging รวม retry และ concurrency
- [ ] Session/browser QA สองบัญชี รวม permission ของไฟล์และ money flow
- [ ] [กู้ Neon และ R2 แยกจาก staging และ production](STAGING-SETUP.md#provider-drill) เทียบหลักฐานที่เก็บก่อนสำรอง ตรวจสิทธิ์จริงและลงนามรับผลเวลา/จุดข้อมูล

อัปเดต 7 ตุลาคม 2026: เจ้าของยืนยัน `.env.local` เป็น DB ทดสอบ จึงรัน migrations
0028–0029 และ create → check → rollout-check → clean ผ่านแล้ว ตรวจไม่เหลือ fixture
Browser CRM และ payment/file flows ผ่านตาม [CRM-BROWSER-QA.md](CRM-BROWSER-QA.md)
และ [PAYMENT-FILE-QA.md](PAYMENT-FILE-QA.md); R2 permissions/CORS healthcheck ผ่าน 16 ข้อ
ยังไม่ครอบคลุม retry/concurrency, restore drill หรือ staging isolation
ชุดโค้ดนี้เตรียมสำหรับ deploy เครื่องมือพื้นฐานได้ แต่ยังไม่ปิด FND-01,
FND-02 integration หรือเปิด rollout ของฟีเจอร์ใน COMING-SOON-PLAN

## การส่งขึ้นและถอยกลับ

main เชื่อมกับ Vercel และ push จะกระตุ้น deployment อัตโนมัติ
CI ซ้อมกู้ในคลัสเตอร์ชั่วคราวด้วย `pnpm beta:drill` การตรวจหรือเขียน staging ต้องเรียกเองพร้อมระบุไฟล์
หากต้องย้อนโค้ด ให้ revert commit ของชุดนี้โดยไม่ลบ fixture หรือแก้ schema
การย้อนสคริปต์จะถอด preflight ออก จึงห้ามใช้ seed/reset รุ่นเก่ากับ production
