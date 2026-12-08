# Exit Odds project handoff

[Product README](../README.md) · [Product and technical specification](SPEC.md) · [Idea review](COUNCIL.md)

## The idea

A Phoenix SOL perp trader plans to carry a long through a scheduled release and exit afterward at a fixed sell limit. Exit Odds lets the trader buy a funded claim that pays if their own exact reduce-only IOC order fills below 80%. The price of each exact-size claim helps decide how much SOL to carry into the release. The signed native position change determines settlement, and the claim pays cash while any unfilled SOL stays open.

Use the matching r8 README and spec committed here as the baseline. Earlier research on OddsBrake concerned event exposure rules. The separate Exit Odds r9 experiment paid in proportion to shortfall and targeted market makers. The baseline here is the personal-order binary contract with an 80% threshold. Later copy and mechanism experiments scored below the r8 pair.

## Demo and design priorities

1. Show the choice between keeping 100 SOL for a $35 claim premium and trimming 30 now to keep 70 for a $21 premium plus up to $8 in trim costs. Show the exact spending bound and both wallet signatures.
2. Keep the $59.88 sell floor, the 70-SOL size, and the window fixed while changing the available native book. Draw a single fill bar with a threshold at 56 SOL.
3. The thin tape fills 42, leaves 28 SOL open, and pays $70. The deep tape fills 64, leaves 6 open, and pays $0. The vault funds the two opposite claims and releases funds exactly once. Surface the source receipt and token transfer together.
4. Clearly show no funded quote, failed packet that can be retried during the window, a valid zero fill, and expiry with no authenticated attempt. A valid zero fill pays YES. An unsubmitted or rejected execution that expires pays NO.

## Constraints for a build

- Keep funds and the original position under trader custody. An independently funded counterparty locks one $1 set per whole scheduled SOL. The user signs the selected atomic trim plus purchase first and the precommitted native exit later.
- Verify the exact Phoenix program, market, trader subaccount, side, size, limit tick, expiry and nonce. The separate off-chain offer book may propose a quote. All accepted terms and balances must be enforced inside the transactions.
- Verify that the target test cluster can execute the needed native Phoenix flow and that the user position can be read before and after the one permitted IOC packet. Establish this feasibility before making testnet or implementation claims. No funded native integration has been demonstrated for this idea.
- Require reduce-only IOC, zero minimum fill, native self-trade abort, and an exact authenticated before/after position delta. Spend the attempt and settle the collateral atomically. Reject position mutations outside the allowed packet. Compare threshold using integer arithmetic and test the 56/70 boundary.
- The trader may choose when to submit within the scheduled window, or may influence the native book through other accounts. Quoters price this discretion. Keep the agreed terms, pilot cap and first-valid-attempt rule visible to users. The claim pays agreed cash and does not remove the unfilled position.

## Prior art and scope

Guaranteed stops address a user's execution outcome through a broker guarantee. Liquidity derivatives research typically describes claims on market-wide statistics. Exit Odds prices the authenticated fill of a specific trader's order and uses the resulting quote to size the position held into the event. The references are starting points for comparison. [IG guaranteed stops](https://www.ig.com/uk/help-and-support/articles/686687-what-is-a-guaranteed-stop) · [Derivatives on Market Liquidity](https://papers.ssrn.com/sol3/papers.cfm?abstract_id=4216669)

The project is at the documentation stage. Preserve r8 as the traceable baseline, and describe feasibility findings and proposed revisions separately when development is authorized. The main-track judging and the sponsor's pm-AMM bounty are separate. The r8 design uses funded exact-order quotes and makes no pm-AMM integration claim. [Solana Perps and Prediction Markets hackathon](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)
