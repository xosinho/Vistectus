// Host a World: receives the public form, saves the pitch, emails a copy.
// Public on purpose (deployed with verify_jwt off), so everything is checked
// here. Two secrets, under Edge Functions -> Secrets: RESEND_API_KEY, and
// PITCH_TO, the address that receives the copies (kept out of this public
// file). Without them, pitches are still saved and no email goes out.
import { createClient } from "npm:@supabase/supabase-js@2";

const ORIGINS = ["https://vistectus.com", "https://www.vistectus.com"];
const FROM = "VisTectus <admin@vistectus.com>";  // sends only: it has no inbox
const MAX_BYTES = 64 * 1024;

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

async function readForm(req: Request): Promise<FormData | null> {
  if (!req.body) return new FormData();
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of req.body) {
    size += part.length;
    if (size > MAX_BYTES) return null;
    parts.push(part);
  }
  return await new Response(new Blob(parts), {
    headers: { "content-type": req.headers.get("content-type") ?? "" },
  }).formData();
}

async function hash(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  const headers = {
    "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "accept, content-type",
    "Vary": "Origin",
  };
  const reply = (status: number, error = "") =>
    Response.json(error ? { ok: false, error } : { ok: true }, { status, headers });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, "Use POST.");

  let form: FormData | null;
  try { form = await readForm(req); } catch { return reply(400, "The form could not be read."); }
  if (!form) return reply(413, "That is too long.");

  // One-line fields lose control characters, so none can reach a mail header.
  const line = (k: string) => {
    const v = form!.get(k);
    return typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
  };
  if (line("_gotcha")) return reply(200);

  const raw = form.get("pitch");
  const p = {
    name: line("name"), email: line("email"), world: line("world"),
    system: line("system") === "other" ? line("system_other") || "Another system" : line("system"),
    stage: line("stage"), links: line("links"),
    pitch: typeof raw === "string" ? raw.replace(/\u0000/g, "").trim() : "",
  };
  if (!p.name || !p.world || !p.system || !p.pitch || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email)) {
    return reply(400, "Something is missing.");
  }
  if (p.name.length > 120 || p.email.length > 200 || p.world.length > 160 || p.system.length > 120 ||
      p.stage.length > 60 || p.links.length > 500 || p.pitch.length > 5000) {
    return reply(413, "That is too long.");
  }

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
  const { data, error } = await db.rpc("save_host_pitch", {
    p_name: p.name, p_email: p.email, p_world: p.world, p_system: p.system, p_stage: p.stage,
    p_pitch: p.pitch, p_links: p.links,
    p_sender: await hash(ip + Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")),
  });
  if (error) {
    if (error.message === "limit") return reply(429, "Too many messages.");
    console.error("save failed", error.message);
    return reply(500, "It could not be saved.");
  }

  // Saved. The email is a copy, so a mail problem never fails the form.
  const saved = data[0];
  // The secret was first saved with spaces in its name; both names work.
  const key = (Deno.env.get("RESEND_API_KEY") ?? Deno.env.get("RESEND API KEY"))?.trim();
  const to = Deno.env.get("PITCH_TO")?.trim();
  let status = !key ? "no mail key set" : "no recipient set";
  if (key && to && !saved.may_email) status = "skipped: daily email limit";
  else if (key && to) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: FROM, to: [to], reply_to: p.email,
          subject: `Host a World: ${p.world}`,
          text: `${p.name} <${p.email}> sent a world.\n\nWorld: ${p.world}\nSystem: ${p.system}\n` +
            `Stage: ${p.stage || "-"}\nMaterial: ${p.links || "-"}\n\n${p.pitch}\n\n` +
            `All pitches: https://vistectus.com/admin/index.html`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      status = res.ok ? "sent" : `failed: ${res.status}`;
      if (!res.ok) console.error("mail failed", res.status, await res.text());
    } catch (e) { status = "failed: no answer"; console.error("mail failed", String(e)); }
  }
  await db.from("host_pitches").update({ email_status: status }).eq("id", saved.id);
  return reply(200);
});
