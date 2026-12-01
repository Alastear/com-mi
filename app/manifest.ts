import type { MetadataRoute } from "next";
import { SITE_NAME } from "@/lib/site";

/**
 * ต้องมี manifest + service worker เพื่อให้ Web Push ทำงาน (ฟีเจอร์ Pro หลักของแผน)
 * และเพื่อให้ติดตั้งเป็น PWA ได้ — ทดแทนแอป native ที่ตั้งใจไม่ทำ (docs/00 §7)
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${SITE_NAME} — สารบัญศิลปิน`,
    short_name: SITE_NAME,
    description: "ดูผลงาน ค้นหาศิลปิน และจ้างงานคอมมิชชัน",
    start_url: "/",
    display: "standalone",
    background_color: "#f9f8f4",
    theme_color: "#f9f8f4",
    lang: "th",
    categories: ["art", "design", "business"],
  };
}
