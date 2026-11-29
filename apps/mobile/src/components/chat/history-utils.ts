import type { ChatSessionSummary } from '@meld/shared';

export type HistoryBucket = 'Today' | 'Yesterday' | 'Previous 7 days' | 'Previous 30 days' | 'Earlier';

export type HistoryGroup = {
  label: HistoryBucket;
  items: ChatSessionSummary[];
};

const BUCKETS: HistoryBucket[] = ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Earlier'];
const DAY_MS = 86_400_000;

/** Display title for a chat session, falling back when untitled. */
export function sessionTitle(session: ChatSessionSummary): string {
  return session.title?.trim() || 'New conversation';
}

/** Case-insensitive title filter for past conversations. */
export function filterSessions(sessions: ChatSessionSummary[], query: string): ChatSessionSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return sessions;
  return sessions.filter((s) => sessionTitle(s).toLowerCase().includes(q));
}

/** Groups sessions by local calendar recency while preserving incoming order within each bucket. */
export function groupSessionsByDate(sessions: ChatSessionSummary[], now = new Date()): HistoryGroup[] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const buckets = new Map<HistoryBucket, ChatSessionSummary[]>(BUCKETS.map((b) => [b, []]));

  for (const s of sessions) {
    const t = new Date(s.updatedAt).getTime();
    let bucket: HistoryBucket = 'Earlier';
    if (!Number.isNaN(t)) {
      if (t >= startOfToday) bucket = 'Today';
      else if (t >= startOfToday - DAY_MS) bucket = 'Yesterday';
      else if (t >= startOfToday - 7 * DAY_MS) bucket = 'Previous 7 days';
      else if (t >= startOfToday - 30 * DAY_MS) bucket = 'Previous 30 days';
    }
    buckets.get(bucket)!.push(s);
  }

  return BUCKETS.flatMap((label) => {
    const items = buckets.get(label)!;
    return items.length > 0 ? [{ label, items }] : [];
  });
}

/** Compact timestamp adapted to how recent the conversation is. */
export function formatSessionTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const time = date.getTime();
  if (Number.isNaN(time)) return '';

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (time >= startOfToday) {
    const minutes = Math.max(0, Math.round((now.getTime() - time) / 60_000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    return `${Math.round(minutes / 60)}h ago`;
  }
  if (time >= startOfToday - DAY_MS) {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  if (time >= startOfToday - 7 * DAY_MS) {
    return date.toLocaleDateString('en-US', { weekday: 'short' });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
