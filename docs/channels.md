# SMS, WhatsApp and browser notifications

<img src="screenshots/settings-twilio.png" alt="The Twilio dialog in Settings" width="820" />

Settings → **Text messages and notifications**.

**SMS and WhatsApp** go through your own [Twilio](https://www.twilio.com) account. Press **Connect Twilio**, enter the Account SID, the auth token and a sender number for each channel you use, and send yourself a test. In Twilio, set the address shown in that dialog (`https://your-address/api/webhooks/twilio`) for incoming messages and status callbacks: then a person who answers STOP is no longer texted, and failed messages are marked.

- **Consent is per channel.** Agreeing to email is not agreeing to texts. A contact's page has **Other channels** → **Change** for the phone number and one box each for SMS and WhatsApp. A CSV import can carry a phone column and "agreed to SMS/WhatsApp" columns (yes, true or 1). An import never removes consent. It gives consent only together with a number that is new here. For a number that is or was here, or a contact you deleted, tick the box on the contact's page, because the person may have replied STOP.
- **A STOP stays with the number.** Inboxmill remembers it per channel, as a code nobody can turn back into the number. It holds after you delete the contact, for a number that was never in your list, and when the number comes back with another email address. Unticking the box on a contact's page counts as a STOP too, for everyone with that number. Only two things end it: the person agrees again on a signup form, or you or an admin tick the box. An import, an agent, the API and editors cannot. A form filled in after a click in your email does not end it either, because emails get forwarded: then tick the box yourself.
- Phone numbers need the country code, for example `+353861234567`. A changed number clears both consents.
- WhatsApp delivers a message you start only if its text is a template approved in your Twilio account.
- You pay Twilio per message. One SMS holds 160 characters.

**Browser notifications.** Two additions to your shop's site, both shown under **Add to your site** in the same panel:

1. Save the one line shown there as the file `/inboxmill-sw.js` at the top level of your site.
2. Call `inboxmill.push(["push"])` when a visitor presses your own "Notify me" button. The browser then asks the visitor.

This needs an https site and the visitor's agreement to cookies (see below). A notification reaches a browser once Inboxmill knows whose it is: after the visitor signed up through a form or clicked a link in one of your emails.

**Campaigns.** Besides flow steps, you can send a whole SMS or WhatsApp campaign: Campaigns → **New campaign** → **SMS** or **WhatsApp**. See [Campaigns](campaigns.md#sms-and-whatsapp-campaigns).

**Quiet hours.** Text messages and notifications are held between 21:00 and 08:00 and go out at 08:00. Choose your customers' time zone under **Change time zone**. Email is not held.

---

[Back to the README](../README.md)
