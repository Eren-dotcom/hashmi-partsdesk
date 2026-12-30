# Regression gate — v1.3.1

Every flaw reported to date, the assertion that now guards it, and the result of the last full A–Z run.

| # | Reported flaw | Guarding assertion | Result |
|---|---|---|---|
| A | search crash with AI re-rank ON | mock-runner gate A | PASS |
| B | detail crash on open | mock-runner gate B | PASS |
| C | manual Make picker on part detail | mock-runner gate C | PASS |
| D | honest / demo-data / SHOP EMPTY filler | mock-runner gate D | PASS |
| E | Home instruction chips (2-tap / 3-tap / voice) | mock-runner gate E | PASS |
| F | search header text overlap | mock-runner gate F | PASS |
| G | junk rows offered as similar/related parts | mock-runner gate G | PASS |
| H | “Swift pad” query returned 0 results | mock-runner gate H | PASS |
| I | EcoSport fitment missing | mock-runner gate I | PASS |
| J | seed rows shown as catalogue | mock-runner gate J | PASS |
| K | Import link / seed list in the UI | mock-runner gate K | PASS |
| L | MRP leaking into the bill | mock-runner gate L | PASS |
| M | OCR auto-submits without review | mock-runner gate M | PASS |
| N | photo cropped / zoom not working | mock-runner gate N | PASS |
| O | stock/count badge overflow | mock-runner gate O | PASS |
| P | junk + unsearchable catalogue rows | mock-runner gate P | PASS |
| Q | Settings + cloud setup cut off at 360dp | mock-runner gate Q | PASS |
| R | photos blank on the phone | mock-runner gate R | PASS |
| S | retry storm on a dead photo | mock-runner gate S | PASS |
| T | viewer only worked with 2+ photos | mock-runner gate T | PASS |
| U | inferred compatibility presented as confirmed | mock-runner gate U | PASS |
| V | raw parser junk rendered | mock-runner gate V | PASS |
| W | slow/bounded behaviour on a 200k catalogue | mock-runner gate W | PASS |
| X | billing maths changed (GST / price vs MRP) | mock-runner gate X | PASS |
| Y | version drift across package/app/constants/db/UA | mock-runner gate Y | PASS |
| Z | binary or database shipped in the source ZIP | mock-runner gate Z | PASS |

Gate result: **26/26 passing**.
