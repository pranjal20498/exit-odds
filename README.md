# Exit Odds

**`70 SOL requested · 42 SOL filled · 28 SOL still open · $70 paid`**

A Phoenix Perpetuals trader plans to stay long through a release and exit a minute later. A sell limit protects their price, but the order can come back mostly unfilled. Exit Odds lets them buy **YES on their own exact order filling less than 80%**. Other traders compete to fund the opposite side. The event is their signed order and the result is their fill receipt.

[Open the exit ticket](https://exit-odds.onrender.com/app) · [Watch the walkthrough](https://exit-odds.onrender.com/#how-it-works) · [Reviewed r8 README](https://github.com/pranjal20498/exit-odds/blob/b58b3ff24f2bdfd3395bfab9e797f5658a74bf1b/README.md) · [Protocol specification](docs/SPEC.md)

[Architecture](#architecture) · [User flow](#user-flow) · [Main-track rubric](#main-track-judging-rubric) · [Run locally](#run-locally)

## What the trader does

They hold 100 SOL with SOL at $60. They'll keep at least 70 through the release and use a $59.88 sell floor during the scheduled exit window. Funded offers price the exact 100- and 70-SOL exit attempts.

| Keep for the release | Reduce now | Claim premium | Cost of reducing now | Ticket total |
| --- | --- | ---: | ---: | ---: |
| 100 SOL | — | $35 at 35¢ per SOL | — | $35 |
| **70 SOL** | **30 SOL** | **$21 at 30¢ per SOL** | **Up to $8** | **Up to $29** |

The ticket chooses **Keep 70**. The trader signs once to reduce 30 SOL, buy the $70 maximum cash claim, and lock the terms of the later order. If either trade's terms move, both revert. The market price for **this trader’s future fill** has just changed how much SOL they carry into the event.

During the announced window, they sign **Send my 70-SOL exit**. The ticket stretches into a 70-unit fill bar. Filled units turn solid, the unfilled remainder stays outlined, and a notch at 56 shows the payout threshold. At the same $60 reference, the walkthrough shows two competing order books.

| Same 70-SOL order · Same $59.88 sell floor | Filled | Still open | Claim cash |
| --- | ---: | ---: | ---: |
| Deeper book | 64 SOL | 6 SOL | $0 |
| Thinner book | 42 SOL | 28 SOL | **$70** |

The wallet receives cash on the thin tape while the position is visibly still open. A valid attempt filling zero also pays. A rejected transaction can be retried within the window. If no valid attempt lands, the claim expires at $0. The first valid attempt is final. Its size, limit, account and window were fixed before purchase. Native self-trade prevention applies, and outside trading can still affect available bids.

## What changes on Solana

The trader's own confirmed Phoenix fill and transfer from the funded outcome vault happen together. A limit order ordinarily specifies the least acceptable sell price. A broker's guaranteed stop promises a fill. Here an independent counterparty puts cash at risk on how much the native order actually matches. Either party can inspect the signed receipt and the cash transfer. The trader keeps custody of their position and approves both wallet actions. [Phoenix Rise order types](https://www.phoenix.trade/learn/trade-perps-with-api) · [IG guaranteed stops](https://www.ig.com/uk/help-and-support/articles/686687-what-is-a-guaranteed-stop) · [Solana transactions](https://solana.com/docs/core/transactions)

## Architecture

```mermaid
flowchart LR
    Trader["Trader wallet"] <-->|"Signs acceptance and exit"| Ticket["React exit ticket on Render"]
    Maker["Counterparty wallet"] -->|"Signs funded offers"| Ticket
    Ticket -->|"Account reads and signed transactions"| Gateway["AWS API Gateway"]

    subgraph Backend["Lightsail"]
        Service["Node.js API"]
        Desk["Isolated test quote desk"]
        Desk -->|"Signs test offers"| Service
    end
    Gateway --> Service

    subgraph Network["Isolated Solana test network"]
        RPC["Validator RPC"]
        Phoenix["Phoenix SOL-PERP book and trader accounts"]
        Guard["Exit Odds program"]
        Vault["SPL USDC outcome vault"]
        RPC -->|"Confirmed book and position reads"| Phoenix
        RPC -->|"Fund, accept, exercise and reclaim"| Guard
        Guard -->|"Native IOC and before-and-after position checks"| Phoenix
        Guard -->|"Escrow and payout"| Vault
    end

    Service -->|"Allowlisted RPC requests"| RPC
```

The API reads confirmed book and offer state and relays signed transactions. The trader signs in their wallet, and the browser test wallet keeps its key in local browser storage. The test quote desk signs its own funded offers. A single intent lock binds the winning offer to the trader account and nonce. The program verifies the Phoenix market, exact subaccount, size, limit and window before it settles the vault.

## User flow

```mermaid
flowchart TD
    Start["Connect wallet and read Phoenix bids"] --> Request["Choose minimum keep size, sell floor and exit window"]
    Request --> Available{"Funded quote available?"}
    Maker["Counterparty locks the payout in a USDC vault"] --> Available
    Available -->|"No"| Retry["Review the book or change the request"]
    Retry --> Request
    Available -->|"Yes"| Compare["Compare claim premium and maximum trim cost"]
    Compare --> Lock["Sign once to lock terms and execute any trim atomically"]
    Lock -->|"Rejected or quote expired"| Request
    Lock -->|"Confirmed"| Submit["Sign again to send the exact IOC in the 30-second window"]
    Submit --> Valid{"Valid attempt reached Phoenix?"}
    Valid -->|"Rejected inside window"| Submit
    Valid -->|"Window expired"| Expire["Counterparty can reclaim the vault balance"]
    Valid -->|"Confirmed"| Threshold{"Fill below 80%?"}
    Threshold -->|"Yes, including zero fill"| Pay["Vault pays trader the full size-based claim"]
    Threshold -->|"80% or more"| Retain["Vault pays counterparty"]
    Pay --> Receipt["Inspect confirmed fill, remainder and payout"]
    Retain --> Receipt
```

The 70 SOL order is the reviewed example. The ticket takes a minimum keep size, and the test desk prices the requested size and the largest eligible alternative using confirmed bids. Traders can also share a quote request with another wallet. A counterparty can open that link, select **Fund a quote**, and set the premium and any trim terms before funding the vault.

## Main-track judging rubric

[Solana Perps and Prediction Markets judging criteria](https://hackathons.solana.com/hackathons/perps-and-prediction-markets#judging)

**User and problem.** The initial user is a Phoenix SOL perp trader who wants exposure through a scheduled event and a controlled exit immediately afterward. A limit protects price. A funded claim addresses the risk that liquidity disappears at that price. Comparing the $35 keep-100 offer with the $29 maximum cost to keep 70 shows how the claim can change a real sizing decision.

**End-to-end flow.** The local browser walkthrough uses real Phoenix and Exit Odds programs on an isolated validator. A fresh wallet opened an 87 SOL long, chose a funded 53 SOL exit, filled 38 SOL, and received 53 test USDC while 15 SOL remained open. The native suite verifies both r8 outcomes, zero fill, exactly 80% fill, and expiry. The latest hosted check timed out. Use the local validator to verify settlement.

**Why Solana.** One Solana transaction executes the Phoenix IOC, reads the authenticated position change, and moves the SPL USDC payout. If the transaction fails, the order and settlement roll back together. The signed receipt lets either side verify both the fill and the transfer.

**Execution quality.** The quote shows the premium, maximum trim cost, exact order size and payout before either signature. The program enforces a whole-SOL claim size up to 100 SOL, native self-trade prevention, exact pre-trim and post-trim positions, and a once-only outcome. Traders choose when to exercise inside the signed window, and counterparties can factor that discretion into their price.

## Run locally

Use Node.js 22.12 or newer and Rust 1.89 or newer. Run the checks from the repository root.

```sh
npm --prefix frontend ci
npm --prefix backend/api ci
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix backend/api test
cargo test --locked --manifest-path backend/program/Cargo.toml
```

### Native integration

Use an Agave toolchain with `cargo build-sbf` and `solana-test-validator` on your path. Supply the compatible Phoenix Rise program binaries through these environment variables. The native suite and local launcher use the same binaries. [Phoenix Rise SDK](https://github.com/Ellipsis-Labs/rise-public)

| Environment variable | Program |
| --- | --- |
| `RISE_SDK_LOCALNET_ETERNAL_SO` | Eternal |
| `RISE_SDK_LOCALNET_EMBER_SO` | Ember |
| `RISE_SDK_LOCALNET_HAWKEYE_SO` | Hawkeye |
| `RISE_SDK_LOCALNET_FLIGHT_SO` | Flight |
| `RISE_SDK_LOCALNET_FLICKER_SO` | Flicker |

```sh
cargo build-sbf --manifest-path backend/program/Cargo.toml
npm --prefix frontend run test:native
```

### Local browser walkthrough

1. In the shell with the Phoenix binary paths, run `EXIT_ODDS_ENABLE_PILOT=true npm --prefix backend/api run localnet`. Keep it running and wait for the launcher to confirm the Phoenix market is ready.
2. In a second shell, source the printed `api.env` and run `npm --prefix backend/api run dev`.
3. In a third shell, source the printed `frontend.env` and run `npm --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort`. Open [the local exit ticket](http://127.0.0.1:5173/app).
4. Open a browser test wallet, choose an opening position, set your sell floor and minimum keep size, and request funded quotes. Lock one quote before its expiry and send the exit during its 30-second window. Use **View settlement transaction** to inspect the test USDC transfer.
