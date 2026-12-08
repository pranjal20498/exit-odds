# Exit Odds

A funded claim on how much **your exact Phoenix SOL perpetual exit** will fill. If the first valid attempt fills less than 80%, the claim pays. Any unfilled SOL stays open.

[Open the exit ticket](https://exit-odds.onrender.com/app) · [Watch the walkthrough](https://exit-odds.onrender.com/#how-it-works) · [Reviewed r8 README](https://github.com/pranjal20498/exit-odds/blob/b58b3ff24f2bdfd3395bfab9e797f5658a74bf1b/README.md) · [Protocol specification](docs/SPEC.md)

## What the trader does

A Phoenix trader wants to stay long through a scheduled release. Their sell limit protects their exit price, while the book determines how much actually fills. Exit Odds lets the trader buy YES on their own exact order filling below 80%. A counterparty locks the payout in USDC and keeps the NO side.

The ticket accepts the trader’s minimum keep size, sell floor, and exit window. The isolated test desk uses confirmed Phoenix bids to price the requested size and the largest eligible alternative. The trader can compare each premium and maximum trim cost before signing.

### The reviewed trade

In the r8 example, the trader holds 100 SOL at a $60 reference, wants to keep at least 70 SOL, and sets a $59.88 sell floor.

| Keep through the release | Sell now | Claim premium | Maximum trim cost | Maximum spend |
| --- | ---: | ---: | ---: | ---: |
| 100 SOL | 0 SOL | $35 | $0 | $35 |
| **70 SOL** | **30 SOL** | **$21** | **$8** | **$29** |

The trader chooses Keep 70. The first signature trims 30 SOL, buys the funded claim, and locks the later order in one transaction. If any part fails, the transaction reverts. The price of covering the future fill changes how much SOL the trader carries into the event.

The second signature sends the same 70 SOL reduce-only IOC during the 30-second window. The payout threshold is 56 SOL.

| Same 70 SOL order at the same $59.88 floor | Filled | Still open | Claim payout |
| --- | ---: | ---: | ---: |
| Thinner book | 42 SOL | 28 SOL | **$70** |
| Deeper book | 64 SOL | 6 SOL | $0 |

A valid zero fill pays. A rejected transaction can be retried inside the window. If no valid attempt lands, the claim expires at $0. The first valid attempt settles the claim.

## Architecture

```mermaid
flowchart LR
    Trader["Trader wallet"] <-->|"Reviews and signs transactions"| Ticket["React exit ticket on Render"]
    Ticket -->|"Book, offers and signed transactions"| Gateway["AWS API Gateway"]
    Gateway --> Service["Node.js API on Lightsail"]
    Desk["Test quote desk or independent counterparty"] -->|"Funds exact terms"| Guard

    subgraph Network["Isolated Solana test network"]
        RPC["Validator RPC"]
        Phoenix["Phoenix SOL-PERP book and trader accounts"]
        Guard["Exit Odds program"]
        Vault["SPL USDC outcome vault"]
        RPC --> Phoenix
        RPC --> Guard
        Guard -->|"Native IOC CPI and position checks"| Phoenix
        Guard -->|"Locks and settles claim funding"| Vault
    end

    Service -->|"Allowlisted RPC requests"| RPC
```

The API reads confirmed book and offer state and relays signed transactions. The trader signs in their wallet, and the browser test wallet keeps its key in local browser storage. The test quote desk signs its own funded offers. A single intent lock binds the winning offer to the trader account and nonce. The program verifies the Phoenix market, exact subaccount, size, limit and window before it settles the vault.

## User flow

```mermaid
flowchart TD
    Start["Connect wallet and read Phoenix bids"] --> Request["Choose minimum keep size, sell floor and exit window"]
    Request --> Available{"Funded quote available?"}
    Available -->|"No"| Retry["Review the book or change the request"]
    Retry --> Request
    Available -->|"Yes"| Compare["Compare claim premium and maximum trim cost"]
    Compare --> Lock["Sign once to lock terms and execute any trim atomically"]
    Lock --> Submit["Sign again to send the exact IOC in the 30-second window"]
    Submit --> Valid{"Valid attempt reached Phoenix?"}
    Valid -->|"Rejected inside window"| Submit
    Valid -->|"Window expired"| Expire["Claim expires at zero"]
    Valid -->|"Confirmed"| Threshold{"Fill below 80%?"}
    Threshold -->|"Yes, including zero fill"| Pay["Vault pays trader the full size-based claim"]
    Threshold -->|"80% or more"| Retain["Vault pays counterparty"]
    Pay --> Receipt["Inspect confirmed fill, remainder and payout"]
    Retain --> Receipt
```

## Main-track judging rubric

[Solana Perps and Prediction Markets judging criteria](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)

**User and problem.** The initial user is a Phoenix SOL perp trader who wants exposure through a scheduled event and a controlled exit immediately afterward. A limit protects price. A funded claim addresses the risk that liquidity disappears at that price. Comparing the $35 keep-100 offer with the $29 maximum cost to keep 70 shows how the claim can change a real sizing decision.

**End-to-end flow.** The local browser walkthrough uses real Phoenix and Exit Odds programs on an isolated validator. A fresh wallet opened an 87 SOL long, chose a funded 53 SOL exit, filled 38 SOL, and received 53 test USDC while 15 SOL remained open. The native suite also verifies both r8 outcomes, zero fill, exactly 80% fill, and expiry. The hosted ticket currently serves the book and quote interface. Its validator has stalled, so public order confirmation and settlement are unavailable.

**Why Solana.** One Solana transaction executes the Phoenix IOC, reads the authenticated position change, and moves the SPL USDC payout. If the transaction fails, the order and settlement roll back together. The signed receipt lets either side verify both the fill and the transfer.

**Execution quality.** The quote shows the premium, maximum trim cost, exact order size and payout before either signature. The program enforces a whole-SOL claim size up to 100 SOL, native self-trade prevention, exact pre-trim and post-trim positions, and a once-only outcome. Traders choose when to exercise inside the signed window, and counterparties can factor that discretion into their price.

## Run the checks

```sh
npm --prefix frontend ci
npm --prefix backend/api ci
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix backend/api test
cargo test --locked --manifest-path backend/program/Cargo.toml
```

For the native integration suite, build the Exit Odds program with `cargo build-sbf --manifest-path backend/program/Cargo.toml` and set the Phoenix Rise SBF paths for Eternal, Ember, Hawkeye, Flight, and Flicker using the `RISE_SDK_LOCALNET_*_SO` variables. Then run `npm --prefix frontend run test:native`. To use the ticket on a local validator, run `EXIT_ODDS_ENABLE_PILOT=true npm --prefix backend/api run localnet`, source its printed `api.env` in the API shell and run `npm --prefix backend/api run dev`. Source its printed `frontend.env` in the frontend shell and run `npm --prefix frontend run dev`.
