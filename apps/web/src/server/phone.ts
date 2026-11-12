import "server-only";

/**
 * Where phones reach the worker's phone server, ending in /phone: PHONE_URL, else
 * APP_URL/phone (nginx proxies it to PHONE_PORT on the home server), or the port itself
 * when the app runs on localhost.
 */
export function phoneUrl() {
  if (process.env.PHONE_URL) return process.env.PHONE_URL.replace(/\/$/, "");
  const app = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const local = app.match(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/);
  return local ? `http://${local[1]}:${process.env.PHONE_PORT ?? 3100}/phone` : `${app}/phone`;
}
