import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MAX_BYTES = 20 * 1024 * 1024;
const ALLOWED = new Set(["image/png", "image/jpeg", "image/webp"]);
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-kxko-agent-key, x-kxko-file-name, x-kxko-title, x-kxko-description, x-kxko-activity-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function clean(value: string, max: number) {
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}

function safeFileName(value: string) {
  const base = value.split(/[\\/]/).pop() || "artifact";
  const normalized = base.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 100);
  return normalized || "artifact";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const expected = Deno.env.get("KXKO_AGENT_SECRET") ?? "";
  const provided = req.headers.get("x-kxko-agent-key") ?? "";
  if (!expected || !safeEqual(provided, expected)) return json({ error: "unauthorized" }, 401);

  const ownerId = Deno.env.get("KXKO_OWNER_ID") ?? "";
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(ownerId) || !url || !serviceKey) {
    return json({ error: "artifact service is not configured" }, 503);
  }

  const mime = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED.has(mime)) return json({ error: "unsupported image type" }, 415);

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) return json({ error: "image exceeds 20 MB limit" }, 413);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_BYTES) return json({ error: "empty image or image exceeds 20 MB limit" }, 413);

  const fileName = safeFileName(req.headers.get("x-kxko-file-name") ?? "kxko-artifact");
  const title = clean(req.headers.get("x-kxko-title") ?? fileName, 120);
  const description = clean(req.headers.get("x-kxko-description") ?? "", 1000);
  const activityId = req.headers.get("x-kxko-activity-id") ?? "";
  const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  if (activityId && !isUuid(activityId)) return json({ error: "invalid activity id" }, 400);

  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "webp";
  const objectPath = `${ownerId}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}_${fileName.replace(/\.[^.]*$/, "")}.${ext}`;

  const { error: uploadError } = await db.storage.from("kxko-artifacts").upload(objectPath, bytes, {
    contentType: mime,
    upsert: false,
    cacheControl: "3600",
  });
  if (uploadError) {
    console.error("Artifact upload failed", uploadError.message);
    return json({ error: "storage upload failed" }, 502);
  }

  const { data, error: insertError } = await db.from("kxko_artifacts").insert({
    owner_id: ownerId,
    activity_id: activityId || null,
    bucket_id: "kxko-artifacts",
    object_path: objectPath,
    file_name: fileName,
    mime_type: mime,
    size_bytes: bytes.byteLength,
    title,
    description,
    metadata: { source: "kxko-agent" },
  }).select("id,created_at,object_path,file_name,title,size_bytes").single();

  if (insertError) {
    await db.storage.from("kxko-artifacts").remove([objectPath]);
    console.error("Artifact metadata insert failed", insertError.message);
    return json({ error: "artifact metadata could not be saved" }, 502);
  }

  return json({ success: true, artifact: data });
});
