import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deliverEventPushes,
  getEventNotification,
  getEventNotificationRecipients,
  getNewEventSubscriptions,
  hasMeaningfulEventChanges,
  type EventPushSubscription,
} from '../../../supabase/functions/notify-event-activity/handler';

const eventRecord = {
  id: '2026-12-20-abcd',
  season_slug: 's27',
  collection_slug: 'events',
  title: 'Wintertour',
  teaser: '',
  meeting_place: 'Bahnhof',
  meeting_time: '10:00',
  additional_routes: [],
};

test('only event collection inserts trigger new event notifications', () => {
  const notification = getEventNotification({
    schema: 'public',
    table: 'tours',
    type: 'INSERT',
    record: eventRecord,
  });
  assert.deepEqual(notification, {
    kind: 'event_created',
    seasonSlug: 's27',
    tourId: eventRecord.id,
    joiningUserId: null,
  });
  assert.equal(getEventNotification({
    schema: 'public',
    table: 'tours',
    type: 'INSERT',
    record: { ...eventRecord, collection_slug: 'after-work' },
  }), null);
});

test('new events reach all approved subscribed devices except the organizer across paginated results', async () => {
  const subscriptions: EventPushSubscription[] = Array.from({ length: 1203 }, (_, index) => ({
    endpoint: `https://push.example/${String(index).padStart(4, '0')}`,
    user_id: index < 2 ? 'organizer' : index < 4 ? 'member-with-two-devices' : `member-${String(index).padStart(4, '0')}`,
    p256dh: 'key',
    auth: 'auth',
  }));
  const ineligible = new Set(['member-0004', 'member-0005']);
  const result = await getNewEventSubscriptions('organizer', {
    loadSubscriptions: async (cursor) =>
      subscriptions.filter((subscription) => !cursor || subscription.endpoint > cursor).slice(0, 37),
    loadApprovedMembers: async (userIds, cursor) =>
      userIds.filter((userId) => !ineligible.has(userId))
        .sort()
        .filter((userId) => !cursor || userId > cursor)
        .slice(0, 11)
        .map((user_id) => ({ user_id })),
  });
  assert.equal(result.length, 1199);
  assert.equal(result.filter((subscription) => subscription.user_id === 'member-with-two-devices').length, 2);
  assert.ok(result.every((subscription) => subscription.user_id !== 'organizer' && !ineligible.has(subscription.user_id)));
  assert.equal(result.at(-1)?.endpoint, subscriptions.at(-1)?.endpoint);
});

test('new event recipient loading handles missing organizers and propagates failures', async () => {
  const subscription = { endpoint: 'endpoint', user_id: 'member', p256dh: 'key', auth: 'auth' };
  const options = {
    loadSubscriptions: async (cursor: string | null) => cursor ? [] : [subscription],
    loadApprovedMembers: async (_userIds: string[], cursor: string | null) =>
      cursor ? [] : [{ user_id: 'member' }],
  };
  assert.deepEqual(await getNewEventSubscriptions(null, options), [subscription]);
  await assert.rejects(() => getNewEventSubscriptions(null, {
    ...options,
    loadApprovedMembers: async () => { throw new Error('member lookup failed'); },
  }), /member lookup failed/);
  await assert.rejects(() => getNewEventSubscriptions(null, {
    ...options,
    loadSubscriptions: async () => [subscription],
  }), /paginate/);
});

test('push delivery continues after failures and limits simultaneous sends', async () => {
  let active = 0;
  let maxActive = 0;
  const attempted: number[] = [];
  const failures = await deliverEventPushes(
    Array.from({ length: 121 }, (_, index) => index),
    async (subscription) => {
      active++;
      maxActive = Math.max(maxActive, active);
      attempted.push(subscription);
      await Promise.resolve();
      active--;
      if (subscription === 1 || subscription === 60) throw new Error('delivery failed');
    },
  );
  assert.equal(failures, 2);
  assert.equal(attempted.length, 121);
  assert.equal(maxActive, 50);
});

test('new event RSVPs notify the organizer, but not the joining organizer', () => {
  const notification = getEventNotification({
    schema: 'public',
    table: 'community_rsvps',
    type: 'INSERT',
    record: { ...eventRecord, tour_id: eventRecord.id, user_id: 'member-1' },
  });
  assert.ok(notification);
  assert.equal(notification?.kind, 'member_joined');
  assert.deepEqual(
    getEventNotificationRecipients(notification, 'organizer-1', []),
    ['organizer-1'],
  );
  assert.deepEqual(
    getEventNotificationRecipients(notification, 'member-1', []),
    [],
  );
});

test('only meaningful event detail changes notify current attendees', () => {
  const updated = { ...eventRecord, meeting_time: '11:00' };
  assert.equal(hasMeaningfulEventChanges(eventRecord, updated), true);
  const notification = getEventNotification({
    schema: 'public',
    table: 'tours',
    type: 'UPDATE',
    old_record: eventRecord,
    record: updated,
  });
  assert.ok(notification);
  assert.equal(notification?.kind, 'event_updated');
  assert.deepEqual(
    getEventNotificationRecipients(notification, null, ['member-1', 'member-1', 'member-2']),
    ['member-1', 'member-2'],
  );
});

test('technical changes, RSVP updates, and other collections do not notify', () => {
  assert.equal(hasMeaningfulEventChanges(
    eventRecord,
    { ...eventRecord, updated_at: '2026-12-04T20:00:00Z' },
  ), false);
  assert.equal(getEventNotification({
    schema: 'public',
    table: 'community_rsvps',
    type: 'UPDATE',
    record: { ...eventRecord, tour_id: eventRecord.id, user_id: 'member-1' },
  }), null);
  assert.equal(getEventNotification({
    schema: 'public',
    table: 'tours',
    type: 'UPDATE',
    old_record: eventRecord,
    record: { ...eventRecord, collection_slug: 'after-work', title: 'Other' },
  }), null);
});
