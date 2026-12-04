export function navigateFromPush(
  data: unknown,
  location: Pick<Location, 'origin' | 'assign'>,
  baseUrl: string,
) {
  if (!data || typeof data !== 'object' || !('type' in data) || !('url' in data)) return;
  if (data.type !== 'ROADBOOK_OPEN_NOTIFICATION' || typeof data.url !== 'string') return;
  const adminUrl = new URL(`${baseUrl}admin/`, location.origin).href;
  const drinksUrl = new URL(`${baseUrl}getraenke/`, location.origin).href;
  if (data.url === adminUrl || data.url === drinksUrl) {
    location.assign(data.url);
    return;
  }

  let target: URL;
  try {
    target = new URL(data.url, location.origin);
  } catch {
    return;
  }
  const basePath = new URL(baseUrl, location.origin).pathname;
  const route = target.pathname.startsWith(basePath)
    ? target.pathname.slice(basePath.length).split('/').filter(Boolean)
    : [];
  const searchKeys = [...target.searchParams.keys()];
  const isEventUrl =
    target.origin === location.origin &&
    route.length === 2 &&
    route[0].length > 0 &&
    route[1] === 'events' &&
    searchKeys.length === 1 &&
    Boolean(target.searchParams.get('tour'));
  if (isEventUrl) location.assign(target.href);
}
