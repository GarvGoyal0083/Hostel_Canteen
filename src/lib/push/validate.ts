/** Shape checks for browser push subscriptions sent by clients. */
export interface ClientPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export function parsePushSubscription(value: unknown): ClientPushSubscription | null {
  const sub = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!sub || typeof sub.endpoint !== "string" || !sub.keys) return null;
  const { p256dh, auth } = sub.keys;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (!sub.endpoint.startsWith("https://") || sub.endpoint.length > 1000) return null;
  if (p256dh.length > 200 || auth.length > 100) return null;
  return { endpoint: sub.endpoint, keys: { p256dh, auth } };
}
