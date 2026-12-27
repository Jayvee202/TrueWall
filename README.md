# Awards Wall

One wall with every RetroAchievements award in a single grid. Each tile has a ring:

| Ring | Meaning |
| --- | --- |
| Gold | Mastered in hardcore |
| Silver | Beaten in hardcore |
| Bronze | Beaten or completed in softcore (treated as the same thing) |

Rules: a game's ring can only go up (bronze, then silver, then gold). A softcore completion on RA never replaces a hardcore beat on record here.

## How it works

- `fetch-ra.mjs` reads your awards from the RA API (the visible awards plus the full completion list, so hiding or showing badges on your profile changes nothing here) and merges them into `data/awards.json`. It never lowers a game's tier, and it never deletes a game, so an empty or failed API answer cannot erase anything.
- If RA shows only a softcore completion for a game, the script checks that game's achievements. If every progression achievement (plus a win condition, when the set has one) was unlocked in hardcore, it records silver. This is how games RA already overwrote get recovered on the first run.
- Hidden and visible awards are treated the same. You can hide or show awards on your RA profile freely; the wall is not affected.
- `.github/workflows/update.yml` runs the script every 6 hours and commits `data/awards.json` when something changed.
- `index.html` is the wall. It reads `data/awards.json` and `data/order.json`.
- `config.json` holds the profile to track (`user`) and the account that owns the API key (`apiUser`).

## Setup

1. Create a GitHub repository and upload all of these files (keep the folder structure, including `.github/workflows`).
2. Settings, Secrets and variables, Actions: add a secret named `RA_API_KEY` with your key.
3. Settings, Pages: publish from the `main` branch, root folder.
4. Actions tab, "Update awards", Run workflow. Open the log and check the lines starting with NEW, RECOVERED, UPGRADED and KEPT.
5. Open your Pages URL.

Run the workflow with "recheck" ticked if you want it to look again at every softcore completion.

## Reordering

Tap Reorder, drag the tiles, tap Done. The order is saved in that browser only. To publish it, tap Copy order and paste the text into `data/order.json` on GitHub. Awards that are not in the order file go at the end.

## Run locally

```
RA_API_KEY=your_key node fetch-ra.mjs
python3 -m http.server
```

Needs Node 18 or newer.
