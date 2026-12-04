import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';
import {
  deliverEventPushes,
  getEventNotification,
  getEventNotificationRecipients,
  getNewEventSubscriptions,
  type DatabaseWebhookPayload,
  type EventPushSubscription,
} from './handler.ts';

Deno.serve(async (request) => {
  const webhookSecret = Deno.env.get('WEBHOOK_SECRET');
  if (!webhookSecret || request.headers.get('x-webhook-secret') !== webhookSecret) {
    return new Response('Unauthorized', { status: 401 });
  }

  let payload: DatabaseWebhookPayload;
  try {
    payload = await request.json() as DatabaseWebhookPayload;
  } catch {
    return new Response('Invalid webhook payload', { status: 400 });
  }

  const notification = getEventNotification(payload);
  if (!notification) return new Response('Ignored');

  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY');
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY');
  const subject = Deno.env.get('VAPID_SUBJECT');
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!publicKey || !privateKey || !subject || !url || !serviceKey) {
    return new Response('Missing event push configuration', { status: 500 });
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    const supabase = createClient(url, serviceKey);
    const { data: event, error: eventError } = await supabase
      .from('tours')
      .select('id, title, organizer_id')
      .eq('season_slug', notification.seasonSlug)
      .eq('collection_slug', 'events')
      .eq('id', notification.tourId)
      .maybeSingle();
    if (eventError) throw eventError;
    if (!event) return new Response('Event no longer exists');

    let subscriptions: Pick<EventPushSubscription, 'endpoint' | 'p256dh' | 'auth'>[];
    if (notification.kind === 'event_created') {
      subscriptions = await getNewEventSubscriptions(event.organizer_id, {
        loadSubscriptions: async (cursor) => {
          let query = supabase
            .from('event_push_subscriptions')
            .select('endpoint, user_id, p256dh, auth')
            .order('endpoint')
            .limit(100);
          if (cursor) query = query.gt('endpoint', cursor);
          const { data, error } = await query;
          if (error || !data) throw new Error('Could not load event push subscriptions');
          return data;
        },
        loadApprovedMembers: async (userIds, cursor) => {
          let query = supabase
            .from('community_members')
            .select('user_id')
            .in('user_id', userIds)
            .eq('status', 'approved')
            .not('email_confirmed_at', 'is', null)
            .order('user_id')
            .limit(100);
          if (cursor) query = query.gt('user_id', cursor);
          const { data, error } = await query;
          if (error || !data) throw new Error('Could not load approved event push recipients');
          return data;
        },
      });
    } else if (notification.kind === 'member_joined') {
      // For new RSVPs, only notify the organizer (simple case)
      if (!event.organizer_id) {
        return new Response('No organizer to notify');
      }
      const { data: orgApproved, error: orgError } = await supabase
        .from('community_members')
        .select('user_id')
        .eq('user_id', event.organizer_id)
        .eq('status', 'approved')
        .not('email_confirmed_at', 'is', null)
        .maybeSingle();
      if (orgError) throw orgError;
      if (!orgApproved) {
        return new Response('Organizer not approved');
      }
      const { data: orgSubs, error: subError } = await supabase
        .from('event_push_subscriptions')
        .select('endpoint, p256dh, auth')
        .eq('user_id', event.organizer_id);
      if (subError) throw subError;
      subscriptions = orgSubs ?? [];
    } else {
      let attendeeIds: string[] = [];
      if (notification.kind === 'event_updated') {
        const { data, error } = await supabase
          .from('community_rsvps')
          .select('user_id')
          .eq('season_slug', notification.seasonSlug)
          .eq('collection_slug', 'events')
          .eq('tour_id', notification.tourId);
        if (error) throw error;
        attendeeIds = (data ?? []).map((attendee: { user_id: string }) => attendee.user_id);
      }

      const recipients = getEventNotificationRecipients(
        notification,
        event.organizer_id,
        attendeeIds,
      );
      if (!recipients.length) return new Response('No recipients');

      const { data: approvedMembers, error: memberError } = await supabase
        .from('community_members')
        .select('user_id')
        .in('user_id', recipients)
        .eq('status', 'approved')
        .not('email_confirmed_at', 'is', null);
      if (memberError) throw memberError;
      const approvedIds = (approvedMembers ?? []).map((member: { user_id: string }) => member.user_id);
      if (!approvedIds.length) return new Response('No approved recipients');

      const { data, error: subscriptionError } = await supabase
        .from('event_push_subscriptions')
        .select('endpoint, p256dh, auth')
        .in('user_id', approvedIds);
      if (subscriptionError) throw subscriptionError;
      subscriptions = data ?? [];
    }
    if (!subscriptions?.length) return new Response('No subscriptions');

    const title = notification.kind === 'member_joined'
      ? `Neue Zusage: ${event.title}`
      : notification.kind === 'event_created'
        ? `Neues Event: ${event.title}`
        : `Event aktualisiert: ${event.title}`;
    const body = notification.kind === 'member_joined'
      ? 'Eine Person nimmt an deinem Event teil.'
      : notification.kind === 'event_created'
        ? 'Ein neues Event wurde erstellt.'
        : 'Details zu einem Event, an dem du teilnimmst, wurden geändert.';
    const message = JSON.stringify({
      title,
      body,
      url: `${encodeURIComponent(notification.seasonSlug)}/events/?tour=${encodeURIComponent(notification.tourId)}`,
    });

    const failures = await deliverEventPushes(subscriptions, async (subscription) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          message,
          { TTL: 3600 },
        );
      } catch (cause) {
        const statusCode = cause && typeof cause === 'object' && 'statusCode' in cause
          ? cause.statusCode
          : undefined;
        const errorMessage = cause instanceof Error ? cause.message : String(cause);
        console.warn(`Push delivery failed: status=${statusCode}, error=${errorMessage}`);
        if (statusCode === 404 || statusCode === 410) {
          const { error } = await supabase
            .from('event_push_subscriptions')
            .delete()
            .eq('endpoint', subscription.endpoint);
          if (error) throw error;
          console.info(`Removed invalid subscription endpoint`);
          return;
        }
        throw cause;
      }
    });

    if (failures) {
      console.error(`Event push delivery failed for ${failures} subscription(s)`);
      return new Response('Event push delivery failed', { status: 500 });
    }

    console.info(`Successfully delivered push notifications to ${subscriptions.length} subscription(s)`);
    return new Response('OK');
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'Event push delivery failed';
    console.error(`Function error: ${message}`);
    return new Response('Event push delivery failed', { status: 500 });
  }
});
