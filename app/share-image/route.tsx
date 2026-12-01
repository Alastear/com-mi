import { ImageResponse } from "next/og";
import { SITE_NAME } from "@/lib/site";

/** Public fallback when no shop/service image exists. Never reads private shop data. */
export function GET() {
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", padding: 90, background: "#f9f8f4", borderTop: "12px solid #344bc1", color: "#202321" }}>
      <div style={{ display: "flex", color: "#344bc1", fontSize: 110, fontWeight: 700 }}>{SITE_NAME}</div>
      <div style={{ display: "flex", fontSize: 42, marginTop: 24 }}>Artist portfolios and commissions</div>
    </div>,
    { width: 1200, height: 630, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
