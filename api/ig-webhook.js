// Selfless Sewa — volunteer AP tracker
// Receives Instagram story-mention webhooks for the tracker account and
// credits +1 AP per volunteer per day in a Google Sheet.

import crypto from "node:crypto";
import { google } from "googleapis";

const {
  VERIFY_TOKEN,                 // any random string you choose; must match Meta's webhook config
  APP_SECRET,                   // App settings → Basic → App secret (used to verify Meta's signature)
  SHEET_ID,                     // the long ID in your Google Sheet's URL
  GOOGLE_SERVICE_ACCOUNT_JSON,  // full JSON key of the Google service account (one line)
  IG_ACCESS_TOKEN,              // system-user token from Business settings
  IG_ACCOUNT_ID,                // numeric ID of @selflesssewa._volunteer
  GRAPH_VERSION = "v24.0",
  TIMEZONE = "Asia/Kolkata",
} = process.env;

// ---------- GET: Meta's one-time verification handshake ----------
export async function GET(request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (mode === "subscribe" && token && token === VERIFY_TOKEN) {
    return new Response(challenge, { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

// ---------- POST: incoming events ----------
export async function POST(request) {
  const raw = await request.text();

  if (!hasValidSignature(raw, request.headers.get("x-hub-signature-256"))) {
    console.warn("Rejected request with bad signature");
    return new Response("Bad signature", { status: 401 });
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  if (body.object !== "instagram") return new Response("Ignored", { status: 200 });

  for (const entry of body.entry ?? []) {
    // Live events arrive as entry.messaging[]; the dashboard "Test" button sends entry.changes[]
    const events = [
      ...(entry.messaging ?? []),
      ...(entry.changes ?? []).filter((c) => c.field === "messages").map((c) => c.value),
    ];
    for (const ev of events) {
      try {
        await handleEvent(ev);
      } catch (err) {
        console.error("Failed to handle event", err, JSON.stringify(ev));
      }
    }
  }

  // Always 200 so Meta doesn't retry and spam us; failures are in the Vercel logs.
  return new Response("EVENT_RECEIVED", { status: 200 });
}

function hasValidSignature(raw, header) {
  if (!APP_SECRET || !header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", APP_SECRET).update(raw, "utf8").digest("hex");
  const given = header.slice("sha256=".length);
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

// ---------- Event routing ----------
async function handleEvent(ev) {
  const msg = ev?.message;
  const senderId = ev?.sender?.id;
  if (!msg || !senderId) return;               // reactions, reads, etc.
  if (msg.is_echo) return;                     // messages the tracker itself sent
  if (senderId === IG_ACCOUNT_ID) return;

  const isStoryMention = (msg.attachments ?? []).some((a) => a.type === "story_mention");
  if (isStoryMention) {
    await creditStoryMention(senderId, msg.mid, ev.timestamp);
    return;
  }

  const text = (msg.text ?? "").trim();
  const linkMatch = text.match(/^LINK-[A-Z0-9_-]+$/i);
  if (linkMatch) {
    await linkVolunteer(senderId, text.toUpperCase());
  }
}

// ---------- Linking: volunteer DMs their code once ----------
async function linkVolunteer(senderId, code) {
  const rows = await getRows("Volunteers!A2:C");

  const alreadyLinked = rows.findIndex((r) => (r[2] ?? "") === senderId);
  const idx = rows.findIndex((r) => (r[1] ?? "").trim().toUpperCase() === code);

  if (idx === -1) {
    await reply(senderId, "Sorry, that code wasn't recognised. Please check it with your coordinator.");
    return;
  }
  const [name, , existingId] = rows[idx];

  if (existingId && existingId !== senderId) {
    await reply(senderId, "This code is already linked to another Instagram account. Please contact your coordinator.");
    return;
  }
  if (alreadyLinked !== -1 && alreadyLinked !== idx) {
    await reply(senderId, `This Instagram account is already linked to ${rows[alreadyLinked][0]}. Please contact your coordinator.`);
    return;
  }

  const sheetRow = idx + 2; // +1 for header, +1 for 1-based rows
  await setCell(`Volunteers!C${sheetRow}`, senderId);
  await reply(senderId, `You're linked as ${name}! Reshare our posts to your story and tag @selflesssewa._volunteer to earn AP.`);
}

// ---------- Crediting: one AP per volunteer per day ----------
async function creditStoryMention(senderId, messageId, timestampMs) {
  const volunteers = await getRows("Volunteers!A2:C");
  const vol = volunteers.find((r) => (r[2] ?? "") === senderId);
  const when = new Date(Number(timestampMs) || Date.now());

  if (!vol) {
    await appendRow("Unlinked!A:C", [when.toISOString(), senderId, "story_mention"]);
    return;
  }

  const day = localDate(when);
  const log = await getRows("Log!A2:E");

  if (log.some((r) => r[4] === messageId)) return;                 // Meta retried the same event
  if (log.some((r) => r[0] === day && r[3] === senderId)) return;  // already credited today

  await appendRow("Log!A:E", [day, when.toISOString(), vol[0], senderId, messageId ?? ""]);
}

function localDate(d) {
  // YYYY-MM-DD in the NGO's timezone, so 11:50pm reshares count for the right day
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}

// ---------- Instagram reply (best effort) ----------
async function reply(recipientId, text) {
  if (!IG_ACCESS_TOKEN || !IG_ACCOUNT_ID) return;
  try {
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${IG_ACCOUNT_ID}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${IG_ACCESS_TOKEN}` },
      body: JSON.stringify({ recipient: { id: recipientId }, message: { text } }),
    });
    if (!res.ok) console.warn("Reply failed", res.status, await res.text());
  } catch (err) {
    console.warn("Reply failed", err);
  }
}

// ---------- Google Sheets helpers ----------
let sheetsClient;
function sheets() {
  if (!sheetsClient) {
    const creds = JSON.parse(GOOGLE_SERVICE_ACCOUNT_JSON);
    const auth = new google.auth.JWT({
      email: creds.client_email,
      key: creds.private_key,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    sheetsClient = google.sheets({ version: "v4", auth });
  }
  return sheetsClient;
}

async function getRows(range) {
  const res = await sheets().spreadsheets.values.get({ spreadsheetId: SHEET_ID, range });
  return res.data.values ?? [];
}

// RAW keeps Instagram IDs as text (they're too long to survive as numbers)
async function appendRow(range, row) {
  await sheets().spreadsheets.values.append({
    spreadsheetId: SHEET_ID, range, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
    requestBody: { values: [row] },
  });
}

async function setCell(range, value) {
  await sheets().spreadsheets.values.update({
    spreadsheetId: SHEET_ID, range, valueInputOption: "RAW",
    requestBody: { values: [[value]] },
  });
}
