import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { navigateFromPush } from './adminPushNavigation';

test('notification messages navigate only to scoped notification pages', () => {
  const visited: string[] = [];
  const location = { origin: 'https://example.test', assign: (url: string | URL) => { visited.push(String(url)); } };
  navigateFromPush({ type: 'ROADBOOK_OPEN_NOTIFICATION', url: 'https://example.test/roadbook/admin/' }, location, '/roadbook/');
  navigateFromPush({ type: 'ROADBOOK_OPEN_NOTIFICATION', url: 'https://other.test/roadbook/admin/' }, location, '/roadbook/');
  navigateFromPush({ type: 'ROADBOOK_OPEN_NOTIFICATION', url: 'https://example.test/roadbook/getraenke/' }, location, '/roadbook/');
  navigateFromPush({ type: 'ROADBOOK_OPEN_NOTIFICATION', url: 'https://other.test/roadbook/getraenke/' }, location, '/roadbook/');
  navigateFromPush({ type: 'ROADBOOK_OPEN_NOTIFICATION', url: 'https://example.test/roadbook/s27/events/?tour=2026-12-20' }, location, '/roadbook/');
  navigateFromPush({ type: 'ROADBOOK_OPEN_NOTIFICATION', url: 'https://other.test/roadbook/s27/events/?tour=2026-12-20' }, location, '/roadbook/');
  navigateFromPush({ type: 'ROADBOOK_OPEN_NOTIFICATION', url: 'https://example.test/roadbook/s27/events/?tour=2026-12-20&redirect=https://other.test' }, location, '/roadbook/');
  navigateFromPush({ type: 'unrelated', url: 'https://example.test/roadbook/admin/' }, location, '/roadbook/');
  assert.deepEqual(visited, [
    'https://example.test/roadbook/admin/',
    'https://example.test/roadbook/getraenke/',
    'https://example.test/roadbook/s27/events/?tour=2026-12-20',
  ]);
});
