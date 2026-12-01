import { revalidatePath } from "next/cache";
import { shopHref } from "@/lib/routes";

/** These three public views all contain artist-selected work, prices and availability. */
export function revalidatePublicShop(handle: string | null | undefined) {
  revalidatePath("/");
  revalidatePath("/explore");
  if (handle) revalidatePath(shopHref(handle));
}
