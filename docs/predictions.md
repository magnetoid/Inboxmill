# Predictions

Predictions are plain arithmetic on each customer's paid orders in the shop's currency; no outside service is involved. Inboxmill looks at how many days usually pass between a customer's orders (pulled toward the shop's typical rhythm when they have few orders) and from that works out the next order date. Someone who is one and a half times later than usual is at medium risk, three times later is at high risk ("probably lost"). The numbers are worked out again every 15 minutes.

In a filter you can ask for people at a given risk, people expected to order within some days, and people expected to spend at least an amount in the next 12 months.

---

[Back to the README](../README.md)
