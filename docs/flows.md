# Flows

<img src="screenshots/flow-editor.png" alt="A welcome flow with an email step and an SMS step" width="820" />

Flows → **New flow**. Give it a name and choose what starts it:

- **Someone subscribes**: through a form, added by hand or by an agent. People you import from a file do not start it.
- **Someone gets a tag.**
- **Someone places an order**: a paid order your connected shop reports, placed in the last 7 days, from a subscribed contact.
- **Someone has not ordered for a while**: checked once a night.

Then add steps. They run from top to bottom:

- **Wait** minutes, hours or days.
- **Email**: written in the same editor as a campaign. It goes to each person when they reach the step.
- **SMS**, **WhatsApp**, **Notification**: see the next section. A person who did not agree to that channel skips the step and goes on.
- **Condition**: a filter, looked at when the person reaches it. People who match go on, the others leave the flow.

**Turn on** makes the flow live. A live flow cannot be changed: **Pause** it first. While paused, people wait where they are and go on when you turn it on again. What you should know:

- A person goes through a flow once.
- Someone who unsubscribes, bounces or reports spam gets no further email from it.
- Each step shows how many messages it sent. An email step opens its full report.
- The worker moves people along once a minute, so a step can be up to a minute late.
- Agents can read flows but not change them or their emails.

---

[Back to the README](../README.md)
