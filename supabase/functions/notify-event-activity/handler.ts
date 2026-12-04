export type EventNotificationKind = 'member_joined' | 'event_updated' | 'event_created';

export type EventPushSubscription = {
  endpoint: string;
  user_id: string;
  p256dh: string;
  auth: string;
};

export interface EventNotification {
  kind: EventNotificationKind;
  seasonSlug: string;
  tourId: string;
  joiningUserId: string | null;
}

export interface DatabaseWebhookPayload {
  schema?: string;
  table?: string;
  type?: string;
  record?: Record<string, unknown> | null;
  old_record?: Record<string, unknown> | null;
}

const meaningfulEventFields = [
  'id',
  'title',
  'teaser',
  'end_date',
  'meeting_time',
  'meeting_place',
  'event_url',
  'chat_url',
  'stations',
  'duration_min',
  'gpx_key',
  'route_stats',
  'additional_routes',
  'required_personal_fields',
] as const;

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  return JSON.stringify(left) === JSON.stringify(right);
}

export function hasMeaningfulEventChanges(
  oldRecord: Record<string, unknown>,
  record: Record<string, unknown>,
): boolean {
  return meaningfulEventFields.some((field) => !sameValue(oldRecord[field], record[field]));
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function getEventNotification(
  payload: DatabaseWebhookPayload,
): EventNotification | null {
  if (payload.schema && payload.schema !== 'public') return null;
  const record = payload.record;
  if (!record || record.collection_slug !== 'events') return null;

  const seasonSlug = stringField(record, 'season_slug');
  const tourId = stringField(record, 'tour_id') ?? stringField(record, 'id');
  if (!seasonSlug || !tourId) return null;

  if (payload.table === 'community_rsvps' && payload.type === 'INSERT') {
    return {
      kind: 'member_joined',
      seasonSlug,
      tourId,
      joiningUserId: stringField(record, 'user_id'),
    };
  }

  if (payload.table === 'tours' && payload.type === 'INSERT') {
    return { kind: 'event_created', seasonSlug, tourId, joiningUserId: null };
  }

  if (
    payload.table === 'tours' &&
    payload.type === 'UPDATE' &&
    payload.old_record &&
    hasMeaningfulEventChanges(payload.old_record, record)
  ) {
    return { kind: 'event_updated', seasonSlug, tourId, joiningUserId: null };
  }

  return null;
}

async function readByCursor<T>(
  load: (cursor: string | null) => Promise<T[]>,
  key: (row: T) => string,
): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await load(cursor);
    if (page.length === 0) return rows;
    const next = key(page[page.length - 1]);
    if (!next || next === cursor) throw new Error('Could not paginate event push recipients');
    rows.push(...page);
    cursor = next;
  }
}

export async function getNewEventSubscriptions(
  organizerId: string | null,
  options: {
    loadSubscriptions: (cursor: string | null) => Promise<EventPushSubscription[]>;
    loadApprovedMembers: (userIds: string[], cursor: string | null) => Promise<{ user_id: string }[]>;
  },
): Promise<EventPushSubscription[]> {
  const subscriptions = await readByCursor(options.loadSubscriptions, (subscription) => subscription.endpoint);
  const userIds = [...new Set(subscriptions.map((subscription) => subscription.user_id))]
    .filter((userId) => userId !== organizerId);
  const approvedIds = new Set<string>();
  for (let offset = 0; offset < userIds.length; offset += 100) {
    const batch = userIds.slice(offset, offset + 100);
    const members = await readByCursor(
      (cursor) => options.loadApprovedMembers(batch, cursor),
      (member) => member.user_id,
    );
    for (const member of members) approvedIds.add(member.user_id);
  }
  return subscriptions.filter((subscription) => approvedIds.has(subscription.user_id));
}

export async function deliverEventPushes<T>(
  subscriptions: T[],
  send: (subscription: T) => Promise<void>,
): Promise<number> {
  let failures = 0;
  for (let offset = 0; offset < subscriptions.length; offset += 50) {
    const results = await Promise.allSettled(subscriptions.slice(offset, offset + 50).map(send));
    failures += results.filter((result) => result.status === 'rejected').length;
  }
  return failures;
}

export function getEventNotificationRecipients(
  notification: EventNotification,
  organizerId: string | null,
  attendeeIds: string[],
): string[] {
  if (notification.kind === 'member_joined') {
    return organizerId && organizerId !== notification.joiningUserId ? [organizerId] : [];
  }
  return [...new Set(attendeeIds.filter(Boolean))];
}
