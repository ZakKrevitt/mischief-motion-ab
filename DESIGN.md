# Design

Two pages in `public/`, no build step.

## Direction

A shop's back room: cool blue-white stock, cobalt ink, one tomato red for the only thing you press. Intensity: restrained. The product image is the loud thing on the page; everything else stays out of its way. System UI sans in two weights, tabular figures for every count and rate, 3 px corners, no italic.

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--card` / `--card-2` | #eef0f5 / #dfe3ec | ground / media well and code |
| `--line` | #c9cfdc | rules between rows |
| `--ink` / `--ink-2` | #1a2340 / #4f5670 | text / secondary text |
| `--cobalt` | #2440a8 | links, focus, selection |
| `--tomato` | #c73a26 | the one filled button |
| `--better` / `--worse` | #22663a / #a12c1c | verdict words only |

## Screens

### Product page (`/`)

- Visitor mode: Persuade, as a stand-in for the store's own page. It shows how the snippet behaves, not a store design.
- Goal: see your arm and click.
- Primary action: "Add to basket", full width under the price.
- Decision order: the media, the name, the price, the button.
- States: loading (blank until the arm arrives, so no flash of the wrong arm), empty (no experiment: the command to make one), error (what failed, Try again), clicked ("Added. The click is counted for your arm.").
- Phones: media first, details below.

### Results (`/results.html`)

- Visitor mode: Operate.
- Goal: know whether any variant beats the still.
- Primary action: none; it reads only. The experiment picker shows only when there is more than one.
- Order: the one-line summary, the table (arm, visitors, clicked, rate, difference from the still, verdict, file size, why), then how the test works.
- States: loading ("Loading the counts"), empty (the command to make an experiment), error (the message), live (refreshes every 5 s).
- Phones: the table scrolls sideways inside its own box; the page does not.
