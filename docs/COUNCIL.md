# Exit Odds idea review

The council reviewed the README and spec separately as descriptions of the idea. It assumed the described product worked and used the hackathon criteria for the user and problem, end-to-end demo, reason to use Solana, and quality of execution. The council used up to 25 points per criterion. These are council scores, independent of the organizer's judges. [Official hackathon rubric](https://hackathons.solana.com/hackathons/perps-and-prediction-markets)

| Reviewed document | Kimi K3 | DeepSeek V4.1 Flash | GLM-5.3 | Mean |
| --- | ---: | ---: | ---: | ---: |
| README r8 | 92 | 83 | 84 | 86.33 |
| Spec r8 | 95 | 89 | 88 | 90.67 |
| README r9, proportional market-maker variant | 90 | 85 | 80 | 85.00 |
| Spec r9, proportional market-maker variant | 82 | 88 | 83 | 84.33 |

R8 was the strongest matching personal-order pair. The spec exceeded 90, and the README remained below the requested threshold. Reviewers found the 100-to-70 SOL sizing decision, fill bar, opposite payouts and atomic position evidence compelling. They flagged a narrow initial audience, the cost and cognitive load of two actions, and the adverse selection created when the user can choose the timing of their own exercise. The binary payout can also differ materially from the residual position's actual loss.

The reviewed documents in this project are byte-identical to the r8 inputs.

| File | SHA-256 |
| --- | --- |
| `README.md` | `74d323680d0cddb988cb63cf6de2cdb810b886f179ce3f414ddcf33eba6aa452` |
| `docs/SPEC.md` | `eb3b20df14e5ea7b45214ccac823f8d650c974dd6a04a1e2bff4affd1400882b` |
