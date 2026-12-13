# Predictions

Predictions are plain arithmetic on each customer's paid orders in the shop's currency; no outside service is involved. Inboxmill looks at how many days usually pass between a customer's orders (pulled toward the shop's typical rhythm when they have few orders) and from that works out the next order date. Someone who is one and a half times later than usual is at medium risk, three times later is at high risk ("probably lost"). The numbers are worked out again every 15 minutes.

In a filter you can ask for people at a given risk, people expected to order within some days, and people expected to spend at least an amount in the next 12 months.

**Moves between customer groups.** Each night Inboxmill notes who moved from one customer group to another. Audience → **Customer groups** shows how many came into and left each group in the last 30 days and the biggest moves. In a filter, "Moved to a customer group" finds, for example, loyal customers who became at risk this month.

**Engagement score.** A number from 0 to 100 for each contact, worked out each night from emails read, visits and orders of the last 90 days. It is on the contact's page and can be used in a filter.

---

[Back to the README](../README.md)
