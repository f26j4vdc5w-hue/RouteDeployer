import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getEventNotification,
  getEventNotificationRecipients,
  hasMeaningfulEventChanges,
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
