# Exit Odds

**`70 SOL requested · 42 SOL filled · 28 SOL still open · $70 paid`**

A Phoenix Perpetuals trader plans to stay long through a release and exit a minute later. A sell limit protects their price, but the order can come back mostly unfilled. Exit Odds lets them buy **YES on their own exact order filling less than 80%**. Other traders compete to fund the opposite side. The event is their signed order and the result is their fill receipt.

## What the trader does

They hold 100 SOL with SOL at $60. They'll keep at least 70 through the release and use a $59.88 sell floor during the scheduled exit window. Funded offers price the exact 100- and 70-SOL exit attempts.

| Keep for the release | Reduce now | Claim premium | Cost of reducing now | Ticket total |
| --- | --- | ---: | ---: | ---: |
| 100 SOL | — | $35 at 35¢ per SOL | — | $35 |
| **70 SOL** | **30 SOL** | **$21 at 30¢ per SOL** | **Up to $8** | **Up to $29** |

The ticket chooses **Keep 70**. The trader signs once to reduce 30 SOL, buy the $70 maximum cash claim, and lock the terms of the later order. If either trade's terms move, both revert. The market price for **this trader’s future fill** has just changed how much SOL they carry into the event.

During the announced window, they sign **Send my 70-SOL exit**. The ticket stretches into a 70-unit fill bar. Filled units turn solid, the unfilled remainder stays outlined, and a notch at 56 shows the payout threshold. At the same $60 reference, the demo can replay two competing order books:

| Same 70-SOL order · Same $59.88 sell floor | Filled | Still open | Claim cash |
| --- | ---: | ---: | ---: |
| Deeper book | 64 SOL | 6 SOL | $0 |
| Thinner book | 42 SOL | 28 SOL | **$70** |

The wallet receives cash on the thin tape while the position is visibly still open. A valid attempt filling zero also pays. A rejected transaction can be retried within the window. If no valid attempt lands, the claim expires at $0. The first valid attempt is final. Its size, limit, account and window were fixed before purchase. Native self-trade prevention applies, and outside trading can still affect available bids.

## What changes on Solana

The trader's own confirmed Phoenix fill and transfer from the funded outcome vault happen together. A limit order ordinarily specifies the least acceptable sell price. A broker's guaranteed stop promises a fill. Here an independent counterparty puts cash at risk on how much the native order actually matches. Either party can inspect the signed receipt and the cash transfer. The trader keeps custody of their position and approves both wallet actions. [Phoenix Rise order types](https://www.phoenix.trade/learn/trade-perps-with-api) · [IG guaranteed stops](https://www.ig.com/uk/help-and-support/articles/686687-what-is-a-guaranteed-stop) · [Solana transactions](https://solana.com/docs/core/transactions)
