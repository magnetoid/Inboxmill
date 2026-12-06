/**
 * Runs in the visitor's browser, on the shop's own address, when a notification arrives.
 * It shows the text as text and opens only an http(s) address.
 */
export const PUSH_WORKER = String.raw`
self.addEventListener("push", function (event) {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {}
  var title = typeof data.title === "string" && data.title ? data.title : "News";
  event.waitUntil(self.registration.showNotification(title, { body: typeof data.text === "string" ? data.text : "", data: { url: typeof data.url === "string" ? data.url : "" } }));
});
self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || "";
  if (!/^https?:\/\//i.test(url)) return;
  event.waitUntil(self.clients.openWindow(url));
});
`;

/** The one line the shop saves as /inboxmill-sw.js on its own site. */
export const pushWorkerLine = (appUrl: string) => `importScripts(${JSON.stringify(`${appUrl}/inboxmill-sw.js`)});`;
