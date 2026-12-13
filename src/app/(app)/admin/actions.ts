"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { isAdmin, setDispute } from "@/lib/tenet/analytics";

const Input = z.object({
  checkId: z.string().uuid(),
  disputed: z.enum(["1", "0"]),
  note: z.string().trim().max(500).optional(),
});

/** Records that a tester told us a verdict was wrong (or clears it). Admins only. */
export async function toggleDispute(form: FormData) {
  const supabase = await createClient();
  if (!(await isAdmin(supabase))) throw new Error("Not allowed.");
  const parsed = Input.safeParse({ checkId: form.get("checkId"), disputed: form.get("disputed"), note: form.get("note") ?? undefined });
  if (!parsed.success) throw new Error("Invalid input.");
  await setDispute(parsed.data.checkId, parsed.data.disputed === "1", parsed.data.note || null);
  revalidatePath("/admin");
}
