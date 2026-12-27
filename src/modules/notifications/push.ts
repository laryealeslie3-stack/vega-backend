import { env } from '../../config/env';
import { rows, scalar } from '../../db/pg';

interface Claimed {
  notificationId: string; userId: string; type: string; title: string; body: string | null;
  data: Record<string, unknown>; token: string; unread: number;
}
interface Answer {
  status: 'ok' | 'error'; id?: string; message?: string; details?: { error?: string };
}

/** Most messages Expo takes in one request */
const PER_REQUEST = 100;
const CLAIM = 50;

async function askExpo<T>(path: 'send' | 'getReceipts', body: unknown): Promise<T> {
  const res = await fetch(`${env.EXPO_PUSH_URL}/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const answer = (await res.json().catch(() => null)) as { data?: T; errors?: { code?: string; message?: string }[] } | null;
  if (!res.ok || !answer?.data) throw new Error(`Expo answered ${res.status}: ${answer?.errors?.[0]?.message ?? 'no data'}`);
  return answer.data;
}

const phoneGone = (a: Answer) => a.status === 'error' && a.details?.error === 'DeviceNotRegistered';

const toMessage = (n: Claimed) => ({
  to: n.token,
  title: n.title,
  body: n.body ?? undefined,
  // The ids open the right page; userId stops a phone that changed hands from opening someone else's
  data: { ...n.data, type: n.type, notificationId: n.notificationId, userId: n.userId },
  sound: 'default',
  priority: 'high',
  badge: n.unread,
  channelId: n.type === 'chat_message' ? 'messages' : 'updates', // the app makes these two on the phone
  ttl: 3600,
});

/** Sends what is waiting. A request that fails is tried again by a later run. */
export async function sendWaitingPushes() {
  for (;;) {
    const claimed = await rows<Claimed>('fn_push_claim', [CLAIM]);
    if (!claimed.length) return;
    for (let i = 0; i < claimed.length; i += PER_REQUEST) {
      const part = claimed.slice(i, i + PER_REQUEST);
      const answers = await askExpo<Answer[]>('send', part.map(toMessage));
      // First of all: from here on they must not be sent a second time
      await scalar('fn_push_done', [[...new Set(part.map((n) => n.notificationId))]]);
      const sent = part.map((n, at) => ({ token: n.token, answer: answers[at] })).filter((x) => x.answer);
      const accepted = sent.filter((x) => x.answer.status === 'ok' && x.answer.id);
      const gone = sent.filter((x) => phoneGone(x.answer));
      if (accepted.length) await scalar('fn_push_receipts_add', [accepted.map((x) => x.answer.id), accepted.map((x) => x.token)]);
      if (gone.length) await scalar('fn_device_tokens_gone', [gone.map((x) => x.token)]);
      for (const { answer } of sent) if (answer.status === 'error' && !phoneGone(answer)) console.error('[push] refused:', answer.message);
    }
  }
}

/** Asks what became of messages sent earlier, and forgets the phones that no longer have the app */
export async function checkPushReceipts() {
  const due = await rows<{ id: string; token: string }>('fn_push_receipts_due', [300]);
  if (!due.length) return;
  const receipts = await askExpo<Record<string, Answer>>('getReceipts', { ids: due.map((d) => d.id) });
  const known = due.filter((d) => receipts[d.id]);
  const gone = known.filter((d) => phoneGone(receipts[d.id]));
  if (gone.length) await scalar('fn_device_tokens_gone', [gone.map((d) => d.token)]);
  for (const { id } of known) {
    // e.g. InvalidCredentials: the Firebase or Apple key is missing in Expo
    if (receipts[id].status === 'error' && !phoneGone(receipts[id])) {
      console.error(`[push] not delivered (${receipts[id].details?.error ?? 'unknown'}):`, receipts[id].message);
    }
  }
  if (known.length) await scalar('fn_push_receipts_checked', [known.map((d) => d.id)]);
}

let started = false;
let running: Promise<void> | null = null;
let again = false;

/** Something may have happened: send now instead of at the next minute. Does nothing until startPushes(). */
export function pushSoon() {
  if (!started) return;
  if (running) {
    again = true;
    return;
  }
  running = sendWaitingPushes()
    .catch((err) => console.error('[push] not sent yet:', (err as Error).message))
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        pushSoon();
      }
    });
}

/** Sends right after each change, and every minute what failed or came from a timer */
export function startPushes() {
  started = true;
  const timer = setInterval(() => {
    pushSoon();
    checkPushReceipts().catch((err) => console.error('[push] receipts not checked:', (err as Error).message));
  }, 60_000);
  timer.unref();
  return async () => {
    started = false;
    clearInterval(timer);
    await running;
  };
}
