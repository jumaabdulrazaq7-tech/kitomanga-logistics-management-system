import nodemailer from "npm:nodemailer@6.9.16";
import { adminClient, bearerToken, json, withCors } from "../_shared/supabase.ts";

// Emails a shared document (PDF attached + its secure link) for a signed-in,
// active staff member. Uses any SMTP mailbox, e.g. the company's Hostinger
// mailbox or a Gmail account with an app password — no paid email service.
//
// Edge Function secrets:
//   SMTP_HOST      e.g. smtp.hostinger.com
//   SMTP_PORT      465 (implicit TLS; Supabase blocks ports 25 and 587)
//   SMTP_USER      the mailbox login
//   SMTP_PASS      the mailbox password / app password
//   SMTP_FROM      e.g. "KITOMANGA LOGISTICS <info@kitomangalogistics.com>"
//   SMTP_REPLY_TO  optional reply-to address
// Without them the function answers 503 / EMAIL_NOT_CONFIGURED and the app
// offers to open the staff member's own email app with the secure link.

const SHARED_BUCKET = "shared-documents";
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

function htmlBody(message: string, link: string): string {
  const safe = escapeHtml(message)
    .split(escapeHtml(link)).join(`<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>`)
    .replace(/\n/g, "<br>");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1f2937">${safe}</div>`;
}

Deno.serve(withCors(async (request) => {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const token = bearerToken(request);
  if (!token) return json({ error: "Authentication required." }, 401);

  const admin = adminClient();
  let shareId = "";
  let actorId: string | null = null;
  try {
    const { data: authData, error: authError } = await admin.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "Authentication required." }, 401);
    actorId = authData.user.id;
    const { data: profile } = await admin
      .from("staff_profiles")
      .select("id,active,must_change_password")
      .eq("id", actorId)
      .maybeSingle();
    if (!profile?.active || profile.must_change_password) return json({ error: "An active staff session is required." }, 403);

    const body = await request.json().catch(() => null);
    shareId = typeof body?.shareId === "string" ? body.shareId : "";
    const to = typeof body?.to === "string" ? body.to.trim() : "";
    const subject = typeof body?.subject === "string" ? body.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 200) : "";
    const message = typeof body?.message === "string" ? body.message.slice(0, 8000) : "";
    const link = typeof body?.link === "string" ? body.link.slice(0, 500) : "";
    if (!/^[0-9a-f-]{36}$/.test(shareId) || !EMAIL.test(to) || !subject || !message) {
      return json({ error: "Recipient, subject and message are required." }, 400);
    }

    const { data: share } = await admin
      .from("document_shares")
      .select("id, storage_path, file_name, channel, recipient, expires_at, revoked_at")
      .eq("id", shareId)
      .maybeSingle();
    if (!share || share.channel !== "EMAIL" || share.revoked_at || new Date(share.expires_at).getTime() <= Date.now()) {
      return json({ error: "This share is not valid any more. Share the document again." }, 400);
    }
    if ((share.recipient ?? "").toLowerCase() !== to.toLowerCase()) {
      return json({ error: "The email address does not match the shared document." }, 400);
    }

    const host = Deno.env.get("SMTP_HOST");
    const user = Deno.env.get("SMTP_USER");
    const pass = Deno.env.get("SMTP_PASS");
    const from = Deno.env.get("SMTP_FROM") || user;
    if (!host || !user || !pass || !from) {
      await admin.rpc("record_document_share_email", { p_share_id: shareId, p_sent: false, p_error: "Email sending is not configured.", p_actor: actorId });
      return json({ error: "Email sending is not set up yet.", code: "EMAIL_NOT_CONFIGURED" }, 503);
    }

    const { data: file, error: downloadError } = await admin.storage.from(SHARED_BUCKET).download(share.storage_path);
    if (downloadError || !file) throw new Error("The document file could not be read.");

    const port = Number(Deno.env.get("SMTP_PORT") || "465");
    const transport = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
    await transport.sendMail({
      from,
      to,
      replyTo: Deno.env.get("SMTP_REPLY_TO") || undefined,
      subject,
      text: message,
      html: htmlBody(message, link),
      attachments: [{ filename: share.file_name, content: new Uint8Array(await file.arrayBuffer()), contentType: "application/pdf" }],
    });

    await admin.rpc("record_document_share_email", { p_share_id: shareId, p_sent: true, p_error: null, p_actor: actorId });
    return json({ success: true });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Unknown error";
    if (shareId) {
      try {
        await admin.rpc("record_document_share_email", { p_share_id: shareId, p_sent: false, p_error: detail, p_actor: actorId });
      } catch {
        // The email failure is still reported to the user below.
      }
    }
    return json({ error: "The email could not be sent. Check the address and the email settings, then try again." }, 502);
  }
}));
