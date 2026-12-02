# FND-03 — CRM rollout

ปรับปรุง 7 ตุลาคม 2026

อัปเดต 2 ธันวาคม: หน้า `/admin/rollouts` เลือก **CRM**, **สถิติงาน**, **ส่งออก CSV**, **ธีมหน้าร้าน**, **ซ่อนเครดิต “สร้างด้วย com-mi”**, **ฟอร์มบรีฟ** หรือ **รูปอ้างอิงส่วนตัว** ได้ แต่ละฟีเจอร์มีสถานะ รายชื่อร้าน version และ audit ของตัวเอง การพัก ANL ปิดการสร้างรายงานครั้งถัดไป ส่วนการพัก EXP ปิดการดาวน์โหลดครั้งถัดไป รายละเอียดอยู่ใน[คิวฟีเจอร์](COMING-SOON-PLAN.md#feature-queue) ส่วนด้านล่างเป็นบันทึกการนำระบบนี้มาใช้กับ CRM ครั้งแรก

**THM:** การพักหรือถอนสิทธิ์ปิด editor และการบันทึกจากแท็บเดิม หน้าร้านและหน้ารายละเอียดเมนูที่โหลดใหม่จะใช้สีมาตรฐาน ข้อมูลใน `creator_page.theme` ยังคงอยู่ การกลับเข้า cohort จึงคืนสีเดิมได้โดยไม่ต้องกู้ DB ถ้าแพ็กเกจเหลือสิทธิ์เฉพาะพรีเซ็ต ให้ใช้สีเน้นประจำพรีเซ็ตแทนสีที่ปรับไว้ การ deploy ไม่เพิ่มสมาชิกร้านหรือเปลี่ยนสถานะสาธารณะ

**BDG:** ลง [0030_shop_credit_preference.sql](../lib/db/migrations/0030_shop_credit_preference.sql) ในฐานข้อมูลที่จะทดลองก่อนเปิด `hide_badge` migration สร้างตารางว่าง ไม่เปลี่ยนร้านเดิม ถ้าตารางยังไม่มี ผู้ดูแลเปิดทดลองไม่ได้ แต่ยังพักหรือถอนสิทธิ์ได้ การ deploy โค้ดอย่างเดียวไม่ซ่อนเครดิตให้ร้านใด

เมื่อพัก BDG ถอนร้าน หรือเสียสิทธิ์แพ็กเกจ หน้าร้านที่โหลดใหม่จะแสดงเครดิต และแท็บตั้งค่าเดิมบันทึกต่อไม่ได้ เมื่อต้องถอยรุ่นให้พักเฉพาะ BDG และเก็บตารางไว้ การให้สิทธิ์คืนจะนำค่าที่เจ้าของเลือกกลับมา โดยไม่ต้องเปลี่ยนธีม

**BRF:** ลง [0031_service_brief_versions.sql](../lib/db/migrations/0031_service_brief_versions.sql) ก่อนเปิด `custom_brief` การ deploy ก่อน migration ยังใช้ฟอร์มมาตรฐานได้ และการลง migration ไม่เปิดกลุ่มทดลอง การพักหรือถอนร้านหยุดการบันทึก/เผยแพร่และเปลี่ยนคำขอใหม่กลับเป็นฟอร์มมาตรฐาน ลูกค้าที่เปิดฉบับเก่าจะได้ทบทวนก่อนส่ง เมื่อให้สิทธิ์คืน ระบบใช้ฉบับที่เผยแพร่ล่าสุดของแต่ละเมนู

ถ้าถอยรุ่น ให้พัก BRF ก่อนและเก็บทั้งสามตารางไว้ ไม่ต้องย้ายคำตอบเก่ากลับ หน้าออเดอร์ของทั้งสองฝ่ายอ่านชื่อคำถามและค่าที่แช่ไว้ใน `order_answer` เท่านั้น การแก้ฟอร์มหรือปิดเมนูไม่มีผลกับงานเดิม

**REF:** ลง [0032_private_brief_references.sql](../lib/db/migrations/0032_private_brief_references.sql) ในฐานข้อมูลเป้าหมายก่อนเปิด `reference_uploads` ทดสอบการแนบ ดาวน์โหลด และลบรูปด้วยถัง R2 **ส่วนตัวของ staging** ก่อนเพิ่มร้านจริง การ deploy หรือลง migration ไม่เพิ่มสมาชิก โดยไม่ต้องเปิด `custom_brief` ร้านที่ไม่ได้รับสิทธิ์ยังรับบรีฟข้อความตามปกติ

พักหรือถอนร้านเพื่อหยุดการแนบและส่งรูปใหม่ งานที่ส่งไปแล้วเปิดรูปได้ตามสิทธิ์และอายุเดิม ให้คงตาราง ฟังก์ชันดาวน์โหลด และขั้น `media` ของ cron ไว้ระหว่างพัก โควตาคืนเมื่อ cron ลบไฟล์สำเร็จ ดูจำนวนที่ `referencesCleared` ในผล `/api/cron/cleanup` (รองรับ `dry=1`) ไม่มีการไล่ลบไฟล์จากรายการของถังส่วนตัว

## โค้ดที่พร้อมตรวจ

- `/admin/rollouts` ตรวจ admin ทั้งหน้าและ Server Action; หน้า admin หลักมีลิงก์และรหัสร้านให้ค้นหา
- สถานะ CRM ทั้งระบบ: internal / beta / paused; ไม่มีปุ่ม live หรือย้อนเป็น planned
- สมาชิกต่อร้าน: internal / beta / revoked เก็บในตารางส่วนตัว ไม่ส่งออกหน้าสาธารณะ
- ทุก mutation ต้องมีเหตุผลและ version ปัจจุบัน; role admin ถูกอ่านซ้ำใน SQL
- เปลี่ยนค่าและ append audit ใน SQL statement เดียว เก็บ actor, before, after, reason และเวลา
  conflict ไม่เปลี่ยนค่าและไม่เพิ่ม audit ไม่มี action แก้ไขหรือลบ audit
- อ่านสถานะและ membership ใหม่จาก DB ทุกครั้ง ไม่ใช้ session เป็นแหล่งสิทธิ์แพ็กเกจ/cohort
- internal ใช้แก้ไขได้เฉพาะ APP_ENV staging/development และสมาชิก internal
- beta เปิดการแก้ไขเฉพาะสมาชิกที่อนุญาต; production ไม่ใช้ internal membership เป็นทางลัด
- paused/revoked หยุดการแก้ไข ข้อมูลเดิมของร้านยังอ่านได้ตาม policy
  หากเปลี่ยน global เป็น internal บน production จะทำงานเป็น paused เพื่อไม่ซ่อนข้อมูลเก่า
- ไม่มีการเพิ่มสมาชิกหรือเปิดสถานะในฐานข้อมูลจริงในรอบนี้

## ความหมาย registry

CRM เป็น `implemented: true / planned` เพื่อให้ server ใช้โค้ดจริงเมื่อ rollout อนุญาต
ไม่มี rollout record = ไม่เปิดใช้งาน การตั้งค่า DB ไม่ปลดฟีเจอร์ที่ implemented=false
public registry ยัง planned จึงคงป้ายเร็ว ๆ นี้สำหรับคนทั่วไป การเปิด live ต้องเป็น code release
ที่ตรวจข้อความ pricing/nav/settings พร้อมกัน ไม่ใช่ปุ่ม admin

## Migration และการตรวจรับ

ต้อง apply 0028 (client_profile) และ 0029 (rollout/cohort/audit) ก่อน deploy โค้ดชุดนี้
apply ทั้งสอง migration แล้วเมื่อ 7 ตุลาคม 2026 กับ DB ใน `.env.local` ที่เจ้าของยืนยันว่าเป็นระบบทดสอบ ยังไม่ใช่ production; migration history รวม 30 รายการ
ห้าม push แล้วคาดว่าตารางจะถูกสร้างอัตโนมัติจาก build

Tests CRM/capability 20 ข้อผ่าน และ full unit/regression suite ผ่าน
ตรวจ SQL จริงแล้ว: non-admin ถูกปฏิเสธ, mutation + audit บันทึกร่วมกัน, version เก่าเขียนทับไม่ได้ และ rollback ไม่เหลือ cohort/audit หรือ role ชั่วคราว
UI บน local test DB ผ่าน role revocation ด้วย session เดิม, stale editor หลัง pause/revoke,
two-shop isolation, มือถือและคีย์บอร์ด ดู [CRM-BROWSER-QA.md](CRM-BROWSER-QA.md)
ยังต้องตรวจ pause ขณะมี request เริ่มเขียนแล้ว และ staging isolation ก่อนรับรอง beta เต็มรูปแบบ
การ pause ไม่ยกเลิก request ที่ตรวจสิทธิ์ผ่านไปแล้วและกำลังเขียนอยู่ ต้องตรวจเคสนี้ใน QA
ยังไม่ถือว่า FND-01/03 หรือ closed beta ผ่านการตรวจรับครบ

ขั้นตอนทดลอง: เตรียม staging → migrations → fixture → grant internal ให้ร้าน fixture
→ เปลี่ยน global เป็น internal → ทดสอบ CRM → ทดสอบ pause/revoke/downgrade
พร้อมเก็บหลักฐานตาม [STAGING-SETUP.md](STAGING-SETUP.md)

Rollback: ตั้ง paused ก่อนถอยโค้ด; เก็บตารางและ audit ไว้ ไม่ drop/ลบข้อมูล
