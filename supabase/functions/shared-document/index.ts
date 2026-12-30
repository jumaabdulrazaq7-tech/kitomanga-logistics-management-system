import { adminClient, json, withCors } from "../_shared/supabase.ts";

// Public download for a shared document link (<app>/?document=<token>).
// Anyone with an unexpired, unrevoked token gets that one document; nothing else.
// open_document_share() checks the token (only its SHA-256 hash is stored),
// counts the download and logs it. The Storage path never leaves this
// function and no Storage URL is returned.

const SHARED_BUCKET = "shared-documents";

const MESSAGES: Record<string, string> = {
  NOT_FOUND: "This document link is not valid.",
  EXPIRED: "This document link has expired. Ask us for a new one.",
  REVOKED: "This document link has been withdrawn. Ask us for a new one.",
};

Deno.serve(withCors(async (request) => {
  if (request.method !== "POST" && request.method !== "GET") return json({ error: "Method not allowed." }, 405);

  let token = new URL(request.url).searchParams.get("token") ?? "";
  if (request.method === "POST") {
    try {
      const body = await request.json();
      token = typeof body?.token === "string" ? body.token : "";
    } catch {
      token = "";
    }
  }
  if (!/^[0-9a-f]{64}$/.test(token)) return json({ error: MESSAGES.NOT_FOUND, reason: "NOT_FOUND" }, 404);

  try {
    const admin = adminClient();
    const { data, error } = await admin.rpc("open_document_share", { p_token: token });
    if (error) throw error;
    const share = data as {
      ok: boolean;
      reason?: string;
      storage_path?: string | null;
      payload?: unknown;
      file_name?: string;
      document_number?: string;
      document_type?: string;
      expires_at?: string;
      company_name?: string;
    };
    if (!share?.ok || (!share.storage_path && !share.payload)) {
      const reason = share?.reason ?? "NOT_FOUND";
      return json({ error: MESSAGES[reason] ?? MESSAGES.NOT_FOUND, reason }, reason === "NOT_FOUND" ? 404 : 410);
    }

    // A link made from saved data has no file; the page draws the PDF from these facts.
    if (!share.storage_path) {
      const answer = json({
        payload: share.payload, fileName: share.file_name, number: share.document_number, type: share.document_type,
        expiresAt: share.expires_at, companyName: share.company_name,
      });
      answer.headers.set("Cache-Control", "private, no-store");
      return answer;
    }

    const { data: file, error: downloadError } = await admin.storage.from(SHARED_BUCKET).download(share.storage_path);
    if (downloadError || !file) return json({ error: "The document could not be loaded. Please try again later." }, 502);

    const fileName = (share.file_name ?? "document.pdf").replace(/[^0-9A-Za-z._-]/g, "-");
    return new Response(file, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Document-Number": encodeURIComponent(share.document_number ?? ""),
        "X-Document-Type": share.document_type ?? "",
        "X-Document-Expires": share.expires_at ?? "",
        "X-Company-Name": encodeURIComponent(share.company_name ?? ""),
        "Access-Control-Expose-Headers": "Content-Disposition, X-Document-Number, X-Document-Type, X-Document-Expires, X-Company-Name",
      },
    });
  } catch {
    return json({ error: "The document could not be loaded. Please try again later." }, 500);
  }
}));
