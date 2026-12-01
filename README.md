# Traffic Check

A one-page app for the evening commute. It shows live drive times from the office to home on 2 or 3 routes you choose, recommends one, and draws the traffic on each route.

- **At a glance:** the top card says which route to take, how long it'll take, and when you'll get home.
- **Your routes:** each route shows its drive time, how much traffic is adding, and a bar colored by traffic (green clear, amber slow, red jammed), running from office on the left to home on the right.
- **Map:** the selected route is drawn in traffic colors and the others in gray. Tap a route or its letter to switch. "Drive … in Google Maps" opens turn-by-turn directions for that route.
- **Drive time today:** a chart of every reading since the window opened, so you can see whether traffic is building or clearing before you leave.
- **Auto-checks:** while the page is open it checks every 5 minutes from 4:30 to 6:00 PM on weekdays (you can change this). Outside those hours it checks once when you open it. It can't check in the background or send notifications, because it's a plain web page with no server.

Try it without a key: open the page with `?demo` on the end of the address.

## Privacy

The site has no personal data in it. Your API key, addresses and routes are typed into **Settings** and saved only in that browser's local storage. They're sent only to Google, with each traffic check. That's why the GitHub repo can be public.

To use it on your phone too, use **Settings → Copy setup link** on the computer where it's set up, send the link to yourself, and open it on the phone. The link contains your key and addresses, so don't share it.

## One-time setup

### 1. Google Cloud project

1. Go to [console.cloud.google.com](https://console.cloud.google.com/) and create a project (for example "traffic-check").
2. Add a billing account to it. Google requires one for the Maps APIs even when you stay inside the free usage (see Cost below).

### 2. Turn on two APIs

In **APIs & Services → Library**, enable:

- **Routes API** (drive times and traffic)
- **Maps JavaScript API** (the map)

### 3. Create and lock down an API key

In **APIs & Services → Credentials → Create credentials → API key**, then edit the key:

- **Application restrictions → Websites:** add the page's address, e.g. `https://YOUR-GITHUB-USERNAME.github.io/*`. If you also run it on your own computer, add `http://localhost:8765/*`.
- **API restrictions → Restrict key:** select only **Routes API** and **Maps JavaScript API**.

These restrictions mean the key is useless on any other website or for any other Google API.

**Recommended:** in **Billing → Budgets & alerts**, create a budget of $1 with email alerts, so you'd hear about any charge.

### 4. Fill in Settings

Open the page and tap **Open settings**:

- **API key:** paste the key.
- **Office / Home:** full street addresses work best.
- **Routes (up to 3):** give each a name and, to force Google onto the roads you mean, one or more **via points**, one per line, in driving order. A via point can be an address, an intersection (`Main St & 5th Ave, Springfield`), or coordinates (`47.6101,-122.3421`). To get coordinates, right-click a spot on the road in Google Maps and click the numbers at the top of the menu to copy them.
  - Pick a spot in the middle of a stretch of road that only that route uses, away from interchanges. On a divided highway, Google may otherwise snap to the wrong direction.
  - After saving, check each route's "via …" line and the map to confirm Google followed the roads you meant.
  - List your usual route first. The app only recommends switching when another route saves at least 2 minutes (adjustable).

### 5. Put it on your phone's home screen

On iPhone, open the page in Safari, tap **Share → Add to Home Screen**. It opens full-screen like an app.

## Cost

Google bills each route check. With the default settings everything fits in Google's monthly free allowance:

| What | Google billing tier | Free per month | Most this app uses* |
|---|---|---|---|
| Drive time with live traffic | Compute Routes **Pro** | 5,000 | about 1,250 |
| Traffic colors along the route | Compute Routes **Enterprise** | 1,000 | about 660 |
| Map loads | Dynamic Maps | 10,000 | about 1 per page open |

\* 3 routes, the page left open for the whole 4:30–6:00 window every weekday (about 22 days a month).

Drive times refresh on every check (every 5 min). The traffic colors on the bars and map refresh at most every 10 minutes, because they bill at the pricier Enterprise tier with only 1,000 free calls a month. If the colors are older than the drive times, the page says so. Past the free tier, Google charges about $10 per 1,000 Pro calls and $15 per 1,000 Enterprise calls. Prices were checked in December 2026; see [Routes API billing](https://developers.google.com/maps/documentation/routes/usage-and-billing).

Settings shows how many requests this device has made this month.

## Hosting on GitHub Pages

It's plain HTML, CSS and JavaScript with no build step.

1. Push this folder to a GitHub repository.
2. In the repo, go to **Settings → Pages**, set **Source** to "Deploy from a branch", and pick `main` and `/ (root)`.
3. The site appears at `https://YOUR-GITHUB-USERNAME.github.io/REPO-NAME/` within a minute or two. Add that address to the API key's website restrictions (step 3).

To run it locally instead: `python3 -m http.server 8765` in this folder, then open `http://localhost:8765`.

## Files

- `index.html`: page structure and the Settings dialog
- `style.css`: layout, light and dark themes
- `app.js`: Routes API calls, scheduling, recommendation, map, and chart
- `manifest.webmanifest`, `icon*.png`, `icon.svg`, `apple-touch-icon.png`: home-screen app icon

## If something goes wrong

The page shows Google's error message with a hint. Common ones:

- **"API key not valid"**: re-paste the key in Settings.
- **"…referer … blocked"**: the key's website restriction doesn't match the page's address. Add the exact `https://…github.io/*` address.
- **"Routes API has not been used in project … or it is disabled"**: enable the Routes API (step 2), and make sure the key's API restrictions include it.
- **Map says Google rejected the key**: enable the Maps JavaScript API and allow it in the key's API restrictions.
- **"Google found no route"**: an address or via point couldn't be found. Try coordinates for that via point.
