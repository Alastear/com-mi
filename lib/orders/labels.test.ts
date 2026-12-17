import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acceptQuoteFailure, eventText, issueQuoteFailure } from "./labels";
import { getDictionary } from "@/lib/i18n/dictionaries";

const th = getDictionary("th");
const en = getDictionary("en");

describe("event เรื่องเงินบน timeline", () => {
  const types = [
    "payment_reported",
    "payment_recorded",
    "payment_confirmed",
    "payment_rejected",
    "payment_voided",
  ];

  it("ทุกชนิดมีข้อความทั้งสองภาษา และยอดถูกจัดรูปเป็นเงิน ไม่ใช่สตางค์ดิบ", () => {
    for (const type of types) {
      for (const [locale, t] of [["th", th], ["en", en]] as const) {
        const text = eventText(t, type, { actor: "creator", amount: 150_000 }, locale);
        assert.ok(text, `${type} (${locale}) ไม่มีข้อความ`);
        assert.match(text!, /1,500/, `${type} (${locale}) ต้องโชว์ ฿1,500`);
        assert.equal(text!.includes("150000"), false, "ห้ามโชว์สตางค์ดิบ");
        assert.equal(/\{\w+\}/.test(text!), false, "ห้ามเหลือ placeholder");
      }
    }
  });

  it("ยอดหายไม่ขึ้น NaN หรือ placeholder", () => {
    const text = eventText(th, "payment_voided", { actor: "creator" }, "th")!;
    assert.equal(text.includes("NaN"), false);
    assert.equal(/\{\w+\}/.test(text), false);
  });

  it("รายงานเงินใช้สกุลที่ตกลงในออเดอร์", () => {
    assert.equal(eventText(en, "payment_reported", { amount: 8500 }, "en", "USD"), "Reported paying $85");
  });

  it("event ที่ไม่รู้จักยังคืน null เหมือนเดิม", () => {
    assert.equal(eventText(th, "payment_unknown", {}, "th"), null);
  });
});

describe("กดยอมรับใบเสนอราคาไม่ผ่าน", () => {
  it("ใบถูกถอน/ออเดอร์ไปต่อแล้ว (wrong_status) ต้องรีเฟรชและบอกตรงเรื่อง ไม่ใช่ error กว้าง ๆ", () => {
    for (const t of [th, en]) {
      const r = acceptQuoteFailure(t, "wrong_status");
      assert.equal(r.refresh, true);
      assert.equal(r.message, t.quote.errorNotOpen);
      assert.notEqual(r.message, t.error.title);
    }
  });

  it("ใบเก่า/หมดอายุ/ไม่พบ รีเฟรชทั้งหมด — ข้อมูลผิดรูปกับหลุดล็อกอินเท่านั้นที่ไม่รีเฟรช", () => {
    assert.equal(acceptQuoteFailure(th, "superseded").refresh, true);
    assert.equal(acceptQuoteFailure(th, "expired").refresh, true);
    assert.equal(acceptQuoteFailure(th, "not_found").refresh, true);
    assert.equal(acceptQuoteFailure(th, "invalid").refresh, false);
    assert.equal(acceptQuoteFailure(th, "unauthenticated").refresh, false);
  });
});

describe("ออกใบเสนอราคาไม่ผ่าน", () => {
  it("ออเดอร์ย้ายไปแล้ว (wrong_status) บอกว่าเปลี่ยนจากที่อื่นแล้วรีเฟรช ทั้งสองภาษา", () => {
    for (const t of [th, en]) {
      const r = issueQuoteFailure(t, "wrong_status");
      assert.equal(r.refresh, true);
      assert.equal(r.message, t.order.moveStale);
    }
  });

  it("ฟอร์มกรอกผิดไม่รีเฟรช — รีเฟรชไม่ช่วย และข้อความเฉพาะเรื่องยังอยู่", () => {
    assert.deepEqual(issueQuoteFailure(th, "empty"), { message: th.quote.errorEmpty, refresh: false });
    assert.deepEqual(issueQuoteFailure(en, "too_large"), { message: en.quote.errorTooLarge, refresh: false });
    assert.equal(issueQuoteFailure(th, "rate_limited").refresh, false);
    assert.equal(issueQuoteFailure(th, "shop_suspended").message, th.quote.errorSuspended);
    assert.equal(issueQuoteFailure(th, "invalid").refresh, false);
    assert.equal(issueQuoteFailure(th, "unauthenticated").refresh, false);
    assert.equal(issueQuoteFailure(th, "conflict").refresh, true);
  });
});
