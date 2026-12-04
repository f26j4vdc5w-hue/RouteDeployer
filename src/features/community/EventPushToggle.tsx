import { useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { requireSupabase } from '../../lib/supabase';
import { keyToBytes } from '../admin/AdminPushToggle';
import { getPushDeviceType, getPushSetupExplanation } from './PushNotificationSettings';

const publicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;

function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function EventPushToggle({ userId }: { userId: string }) {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const deviceType = getPushDeviceType(navigator.userAgent);
  const standalone = isStandalone();
  const supported = window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    Boolean(publicKey);

  useEffect(() => {
    if (!supported) return;
    let active = true;
    setBusy(true);
    async function initialize() {
      try {
        const worker = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, {
          scope: import.meta.env.BASE_URL,
        });
        await navigator.serviceWorker.ready;
        const current = await worker.pushManager.getSubscription();
        let isEnabled = false;
        if (current) {
          const { data, error: queryError } = await requireSupabase()
            .from('event_push_subscriptions')
            .select('endpoint')
            .eq('endpoint', current.endpoint)
            .eq('user_id', userId)
            .maybeSingle();
          if (queryError) throw queryError;
          isEnabled = Boolean(data);
        }
        if (active) {
          setRegistration(worker);
          setSubscription(current);
          setEnabled(isEnabled);
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Event-Mitteilungen konnten nicht überprüft werden.');
      } finally {
        if (active) setBusy(false);
      }
    }
    void initialize();
    return () => { active = false; };
  }, [supported, userId]);

  async function toggle() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (!registration || !publicKey) throw new Error('Mitteilungen sind noch nicht bereit.');
      if (enabled && subscription) {
        const { error: deleteError } = await requireSupabase()
          .from('event_push_subscriptions')
          .delete()
          .eq('endpoint', subscription.endpoint)
          .eq('user_id', userId);
        if (deleteError) throw deleteError;
        setEnabled(false);
        setNotice('Event-Mitteilungen sind auf diesem Gerät ausgeschaltet.');
      } else {
        const permission = Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
        if (permission !== 'granted') {
          throw new Error('Mitteilungen sind nicht erlaubt. Aktiviere sie in den Browser- oder Geräte-Einstellungen.');
        }
        const current = subscription ?? await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyToBytes(publicKey),
        });
        setSubscription(current);
        const keys = current.toJSON().keys;
        if (!keys?.p256dh || !keys.auth) {
          throw new Error('Das Gerät hat keine gültigen Push-Schlüssel geliefert.');
        }
        const { error: enableError } = await requireSupabase().rpc('enable_event_push', {
          p_endpoint: current.endpoint,
          p_p256dh: keys.p256dh,
          p_auth: keys.auth,
        });
        if (enableError) throw enableError;
        setEnabled(true);
        setNotice('Event-Mitteilungen sind auf diesem Gerät aktiviert.');
      }
    } catch (cause) {
      setError(
        cause instanceof DOMException && cause.name === 'NotAllowedError'
          ? 'Mitteilungen wurden nicht erlaubt. Prüfe die Browser- oder Geräte-Einstellungen.'
          : cause instanceof Error
            ? cause.message
            : 'Event-Mitteilungen konnten nicht geändert werden.',
      );
    } finally {
      setBusy(false);
    }
  }

  const iosNeedsInstallation = deviceType === 'ios' && !standalone;

  return (
    <section className="admin-card" aria-labelledby="event-push-title">
      <h2 className="community__section-title" id="event-push-title">Event-Mitteilungen</h2>
      <p className="community__hint">Erhalte Mitteilungen über neue Events, Änderungen an Events, an denen du teilnimmst, und neue Zusagen für deine eigenen Events.</p>
      <p className="community__hint">{getPushSetupExplanation(deviceType, standalone)}</p>
      {!supported && (
        <p className="community__hint" role="status">
          {iosNeedsInstallation
            ? 'Füge Roadbook zuerst über „Zum Home-Bildschirm“ hinzu und öffne es von dort.'
            : 'Push-Mitteilungen sind auf diesem Gerät nicht verfügbar.'}
        </p>
      )}
      {busy && !registration && <p className="community__hint" role="status">Event-Mitteilungen werden vorbereitet …</p>}
      {error && <p className="community__message community__message--error" role="alert">{error}</p>}
      {notice && <p className="community__message" role="status">{notice}</p>}
      {supported && (
        <button
          className="community__submit"
          type="button"
          onClick={() => void toggle()}
          disabled={busy || !registration || (!enabled && iosNeedsInstallation)}
          aria-busy={busy}
        >
          {enabled ? <BellOff size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
          {busy
            ? 'Wird aktualisiert …'
            : enabled
              ? 'Event-Mitteilungen auf diesem Gerät ausschalten'
              : 'Event-Mitteilungen auf diesem Gerät aktivieren'}
        </button>
      )}
    </section>
  );
}
