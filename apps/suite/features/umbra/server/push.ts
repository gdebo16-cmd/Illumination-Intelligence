// features/umbra/server/push.ts — iPhone / browser push notifications ("Web Push") for Umbra approvals.
//
// When a Flicker asks for your OK (a command, a Cursor agent, a prod restart), prod-control.ts calls
// notifyApproval(). This sends a short push to every device you turned notifications on for
// (Umbra side panel -> Notifications). Tapping it opens that Flicker's chat, where the Approve / Deny
// card is. The service worker that shows it is public/sw.js.
//
// Setup: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT in apps/suite/.env (made once with
// `npx web-push generate-vapid-keys`). Without them, nothing is sent and nothing breaks.
// Subscriptions live in the UmbraPushSub table (one row per device). iPhones only get pushes from the
// Home Screen app (iOS 16.4+), opened over HTTPS (the Tailscale address).

import 'server-only';
import { sendNotification, setVapidDetails } from 'web-push';
import db from '@/core/db/db';

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

/** Only real browser push services; the server never posts to any other address. */
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

let tableReady = false;
function ready(): void {
  if (tableReady) return;
  db.exec(`CREATE TABLE IF NOT EXISTS UmbraPushSub (
    endpoint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    createdAt TEXT NOT NULL
  )`);
  tableReady = true;
}

let configured: boolean | null = null;
function configure(): boolean {
  if (configured !== null) return configured;
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!pub || !priv || !subject) return (configured = false);
  try {
    setVapidDetails(subject, pub, priv);
    configured = true;
  } catch {
    configured = false;
  }
  return configured;
}

/** The public key the browser needs to subscribe, or null when push isn't set up. */
export function pushPublicKey(): string | null {
  return configure() ? (process.env.VAPID_PUBLIC_KEY as string) : null;
}

export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
}

export function savePushSub(userId: string, sub: PushSubscriptionInput): void {
  ready();
  db.prepare(
    `INSERT INTO UmbraPushSub (endpoint, user_id, p256dh, auth, createdAt) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
  ).run(sub.endpoint, userId, sub.keys.p256dh, sub.keys.auth, new Date().toISOString());
}

export function removePushSub(userId: string, endpoint: string): void {
  ready();
  db.prepare('DELETE FROM UmbraPushSub WHERE endpoint = ? AND user_id = ?').run(endpoint, userId);
}

export function pushSubCount(userId: string): number {
  ready();
  const row = db.prepare('SELECT COUNT(*) AS n FROM UmbraPushSub WHERE user_id = ?').get(userId) as { n: number };
  return row.n;
}

/** Shorten a line for a notification and hide anything that looks like a password or key. */
export function scrubForPush(text: string, max = 110): string {
  let out = text
    .replace(/\s+/g, ' ')
    .replace(/:\/\/[^/\s:@]+:[^@\s]+@/g, '://[hidden]@')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [hidden]')
    .replace(/\b(ghp|gho|ghu|ghs|github_pat|sk|pk|xox[a-z]|AKIA|AIza)[-_A-Za-z0-9]{8,}/g, '[hidden]')
    .replace(/(--?[\w-]*(token|key|secret|password|passwd|pwd|auth)[\w-]*)(=|\s+)\S+/gi, '$1 [hidden]')
    .replace(/(\b[\w-]*(token|key|secret|password|passwd|pwd|auth)[\w-]*\s*[=:]\s*)\S+/gi, '$1[hidden]')
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, '[hidden]')
    .trim();
  if (out.length > max) out = `${out.slice(0, max - 1).trimEnd()}…`;
  return out;
}

async function sendToUser(userId: string, payload: PushPayload): Promise<number> {
  if (!configure()) return 0;
  ready();
  const subs = db.prepare('SELECT endpoint, p256dh, auth FROM UmbraPushSub WHERE user_id = ?').all(userId) as { endpoint: string; p256dh: string; auth: string }[];
  let sent = 0;
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
          TTL: 60 * 60,
          urgency: 'high',
          timeout: 10_000,
        });
        sent += 1;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        // The device unsubscribed or the Home Screen app was deleted.
        if (code === 404 || code === 410) db.prepare('DELETE FROM UmbraPushSub WHERE endpoint = ?').run(sub.endpoint);
      }
    }),
  );
  return sent;
}

/** The Umbra chat for a Flicker, optionally scrolled to Continue or a given approval. */
export function botChatUrl(botId: string, hash?: string): string {
  const path = `/umbra/${encodeURIComponent(botId)}`;
  return hash ? `${path}#${hash}` : path;
}

/** A test push to this user's devices. Returns how many were reached. */
export function sendTestPush(userId: string): Promise<number> {
  return sendToUser(userId, { title: 'Umbra notifications are on', body: 'You will be told here when a Flicker needs your OK.', url: '/umbra', tag: 'umbra-test' });
}

/** Tell the user a Flicker paused and wants them to say continue. Never throws. */
export function notifyContinue(userId: string, botId: string, reason: string): void {
  try {
    if (!configure()) return;
    ready();
    const bot = db.prepare('SELECT name FROM UmbraBot WHERE id = ?').get(botId) as { name?: string } | undefined;
    const name = scrubForPush(bot?.name || 'A Flicker', 40);
    void sendToUser(userId, {
      title: `${name} wants to keep going`,
      body: scrubForPush(reason),
      url: botChatUrl(botId, 'continue'),
      tag: `continue-${botId}`,
    }).catch(() => {});
  } catch {
    // A notification problem must never stop the reply itself.
  }
}

/** One push when a Coder run ends: `title` is the headline, `body` a one-line summary. Never throws. */
export function notifyRunEnd(userId: string, botId: string, title: string, body: string, hash?: string): void {
  try {
    if (!configure()) return;
    ready();
    void sendToUser(userId, { title: scrubForPush(title, 60), body: scrubForPush(body, 170), url: botChatUrl(botId, hash), tag: `run-${botId}` }).catch(() => {});
  } catch {
    // A notification problem must never stop the reply itself.
  }
}
/** Tell the user a Flicker is waiting for their OK. Never throws and never waits for the phone. */
export function notifyApproval(userId: string, botId: string, approvalId: string, title: string, detail: string[]): void {
  try {
    if (!configure()) return;
    ready();
    const bot = db.prepare('SELECT name FROM UmbraBot WHERE id = ?').get(botId) as { name?: string } | undefined;
    const name = scrubForPush(bot?.name || 'A Flicker', 40);
    const what = scrubForPush((detail[0] || title).replace(/^Command:\s*/i, ''));
    void sendToUser(userId, { title: `${name} needs your OK`, body: what, url: botChatUrl(botId, `approval-${approvalId}`), tag: approvalId }).catch(() => {});
  } catch {
    // A notification problem must never stop the approval itself.
  }
}