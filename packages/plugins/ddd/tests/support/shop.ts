/** A made-up shop, the one in docs/ddd.md. */
export const SHOP = `# A made-up shop.
contexts:
  Orders:
    desc: What a customer asked for, from the basket to the delivery day.
    folders: [services/orders, web/checkout/]
    uses:
      Stock:
        for: the free amount of a thing
        through: services/stock/api
  Stock:
    desc: What lies in the warehouse and what of it is still free.
    folders: [./services/stock]
  Payments:
    desc: Money in and money back, one booking for each.
    folders: [services/payments]
    uses: { orders: the sum to pay }
`;
