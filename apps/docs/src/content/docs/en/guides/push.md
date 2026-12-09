---
title: Push notifications for phones and computers
description: Get a browser Web Push notification when an action waits for approval or a task finishes.
---

> English version translated by a model; pending review.

Push notifications are off by default. Once on, the server notifies subscribed devices when an action waits for your approval or one of your tasks finishes; tapping the notification opens the matching chat or the tasks page.

## What a notification contains

- Only a generic sentence (for example "An action is waiting for your approval") and a link to this site. It **never** contains chat, mail, task names or approval details.
- Notifications go through the browser vendor's push service: Google (`fcm.googleapis.com`) for Chrome and most Android browsers, Mozilla for Firefox, Apple for Safari and Microsoft for Edge. The server encrypts the content, so the push service only sees ciphertext. These hosts appear under Settings → System → Network and egress; while push is off they are marked unused.
- The first time push is turned on, the server generates a VAPID key pair locally and writes the private key to `secrets.yaml` (`WEB_PUSH_VAPID_PRIVATE_KEY`, encrypted when secrets encryption is on). It is never logged.

## Turn push on

1. Open Settings → System → Account and devices → Push notifications and turn on "Allow push notifications".
2. On every device that should get notifications, select "Receive on this device" and allow notifications when the browser asks.
3. Select "Send a test notification" to check.

Phones must first be paired under "Paired devices" on the same page, or signed in. iPhone / iPad need iOS 16.4 or later, and the app must be added to the Home Screen from Safari and opened from there before push is offered.

## Stop notifications

- One device: select "Stop on this device" on it, or remove it from the list.
- Revoking a paired device also drops its push subscription.
- Turning off "Allow push notifications" stops all requests to push services.

## Troubleshooting

- **Nothing arrives**: check that the system and the browser allow notifications for this site; some Android battery savers block background notifications. Networks that cannot reach Google cannot deliver Chrome push messages.
- **"This browser does not support push notifications"**: the development server does not register the service worker, or the browser has no Web Push (for example an iPhone without the Home Screen app).
- **The server refuses a subscription**: only the push services listed above are accepted, so the server cannot be used to send requests to arbitrary addresses.
