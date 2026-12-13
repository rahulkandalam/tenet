import "server-only";
import { createClient } from "@supabase/supabase-js";

/** Service-role client. Bypasses row-level security: server code only, never send its results unfiltered to a browser. */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
