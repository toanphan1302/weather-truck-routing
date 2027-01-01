# Weather-aware truck routing

Compare three truck routes by the weather the truck will meet on the way, and get a recommendation with the reason for it.

Enter an origin, destination, departure time and load weight. The app finds up to three truck routes, checks the forecast at each checkpoint for the time the truck gets there, rates the risk, and recommends a route. A slider moves the truck and a weather heatmap through the 48 hours after departure.

React, TypeScript and MapLibre in front, Django behind. There is no database and no login.

## Run it

You need Python 3.12+, Node 22.12+ and a free [TomTom key](https://developer.tomtom.com).

```bash
cp .env.example .env            # then add your TomTom key

python -m venv .venv
.venv/bin/pip install -r backend/requirements-dev.txt    # Windows: .venv\Scripts\pip
.venv/bin/python backend/manage.py runserver             # Windows: .venv\Scripts\python

cd frontend                     # in a second terminal
npm install
npm run dev                     # open http://localhost:5173
```

Run the tests from the main folder. They use fake outside services, so they need no key and no network.

```bash
(cd backend && ../.venv/bin/python -m pytest)            # Windows: ..\.venv\Scripts\python
(cd frontend && npm test && npm run lint)
```

## How a trip is planned

```
form ──> /api/plan ──> 1. truck routes        TomTom, or Valhalla if TomTom is down
                       2. checkpoints         every 10, 25 or 50 miles, each with an ETA
                       3. forecast            Open-Meteo, at each checkpoint's own ETA
                       4. risk level          risk.py
                       5. ranking and reason  ranking.py, explain.py
     ──> /api/heatmap ──> hourly frames for the 48 hours, loaded once
```

The rules from the brief live in two small files with no network code: [`risk.py`](backend/trips/risk.py) and [`ranking.py`](backend/trips/ranking.py). Every limit, load rule and ranking step has a unit test.

## Risk rules

| Level | Wind (mph) | Rain (in/hr) | Snow (in/hr) |
|---|---|---|---|
| Low | under 25 | under 0.10 | under 0.5 |
| Moderate | 25 to under 35 | 0.10 to under 0.25 | 0.5 to under 1.0 |
| High | 35 to under 45 | 0.25 to under 0.50 | 1.0 to under 2.0 |
| Severe | 45 to under 55 | 0.50 to 1.00 | 2.0 to 3.0 |
| No Travel | 55 or more | over 1.00 | over 3.0 |

Load weight raises the wind level: High wind (35 to under 45 mph) with more than 40,000 lb is Severe, and Severe wind (45 to under 55 mph) with more than 30,000 lb is No Travel.

The recommendation follows the brief's order: fewest Severe miles, then fewest High miles, then lowest average risk, then shortest time.

## Choices where the brief was open

- **There are no gaps between levels.** The brief lists whole numbers, such as 25-34 and 35-44 mph. A forecast of 34.6 mph is still Moderate, and High starts at 35.0. The app rounds each forecast once, before it sets the level, so the number on screen is the number that was judged.
- **Shared limits go to the higher level.** Rain of exactly 0.25 in/hr is High. The top limits are the exception, because the brief says "over": exactly 1.00 in/hr of rain is Severe.
- **The worst of wind, rain and snow sets the level.**
- **Steady wind sets the risk.** Gusts are shown for information.
- **A route with any No Travel checkpoint is never recommended**, but it is still shown. If every route has one, the app says not to travel at this time.
- **Average risk is weighted by miles**: Low 0, Moderate 1, High 2, Severe 3, No Travel 4. Each checkpoint stands for the road halfway to its neighbours.
- **Missing weather is never shown as Low.** The app uses the closest forecast within 25 miles and says so. Otherwise the checkpoint is Unknown.
- **A route with more than 10% Unknown miles ranks below the others and is never recommended**, because Unknown miles would count as zero Severe miles. With 10% or less, the brief's order decides and the app names the Unknown miles.
- **ETAs are driving time only**, without rest stops or fuel.
- **Load weight means cargo.** TomTom gets the total weight, using 35,000 lb for the empty truck.
- **A trip can start and end at any US place.** Type a town or an address, or click the map, which takes the nearest town. The dots and the first choices in the list are 54 major freight cities, chosen by hand.
- **Hourly rain and snow belong to a whole hour, wind to a moment.** Between two hours the app blends the wind and holds the rain and snow. Checkpoints and heatmap both do this. The heatmap's Risk layer covers a whole hour, so it uses the wind in the middle of that hour. Close to a limit it can differ from a checkpoint, which uses the wind at the exact ETA.
- **Every time is in one US time zone**, on the whole trip. It is Central, unless the driver chooses Eastern, Mountain or Pacific in the form. The departure starts as the next full hour, and an empty departure means the same.
- **Checkpoint colours do not change with the slider.** They show the risk when the truck arrives. The heatmap shows the weather at the slider's hour.
- **Trips stay within the 48 contiguous states** and start within 7 days.

## How three routes are found

TomTom often returns fewer than three routes that differ enough to matter. When it does, or when one is more than 40% slower than the fastest, the app also asks for routes through up to three cities on the way. It drops any that share over 80% of their road with another route.

If there are still fewer than three, TomTom's own leftovers fill the empty places: first the slower routes, then routes that share up to 95% of their road. The brief asks for three options, and the brief's order puts time last. So a route that is more than 40% slower can be recommended when its weather is safer, and the reason on screen names the extra time.

If fewer than three remain even then, the app shows those and says why: no other road was good enough, or a search failed.

## Keeping the slider smooth

- All hours load in one request, so moving the slider makes no network calls.
- The slow step, matching each heatmap pixel to its four closest forecasts, runs once per trip. A slider move only blends those numbers onto one canvas.
- Slider moves do not redraw the route lines or their colours.

## Limits to know about

- **Open-Meteo's free service counts every place** and allows 600 a minute, 5,000 an hour and 10,000 a day. Most trips use up to about 200 places for their checkpoints and 150 for their heatmap. The longest trips need more for their checkpoints. Forecasts are kept for an hour to save calls, in the memory of each server instance. Past the limit, weather shows as Unknown with a button to check again.
- **The API is public and has no rate limit of its own.** A script could use up the TomTom and Open-Meteo quotas. The app checks and limits the size of every request, but a real launch needs a rate limit in front of it, such as a Vercel Firewall rule.
- **Checkpoints share forecast points**, which are 7 miles apart on most trips and up to 28 miles apart on long ones. So neighbours at a 10-mile interval can show the same weather. The page says how far apart the points are.
- **Very long trips use a wider forecast grid** to stay within that budget, so their heatmaps have less detail.
- **The backup routing service** is a public Valhalla server. It does not cover trips over about 930 miles, and its times do not include traffic.
- **The backup place search** starts when Photon has not answered for 3 seconds, and stays on until the page is loaded again. The browser asks `/api/places` or `/api/town`, and the server asks TomTom. The free TomTom key covers [20,000 address searches a month](https://docs.tomtom.com/pricing). It finds towns and addresses, but not businesses, and needs a whole word.
- **Forecasts can be wrong.** Check road conditions before driving.

## Deploy to Vercel

`vercel.json` serves both parts from one domain. Import the repository in Vercel and set two environment variables:

| Name | Value |
|---|---|
| `TOMTOM_API_KEY` | your TomTom key |
| `DJANGO_SECRET_KEY` | a long random string |

A custom domain also needs `DJANGO_ALLOWED_HOSTS`, for example `routes.example.com`. It adds to the Vercel and local addresses, which always work.

## Data sources

Routes by [TomTom](https://www.tomtom.com/) and [Valhalla](https://valhalla.github.io/valhalla/). Weather by [Open-Meteo](https://open-meteo.com/) (CC BY 4.0). Map by [OpenFreeMap](https://openfreemap.org/) and [OpenMapTiles](https://www.openmaptiles.org/), with data from [OpenStreetMap](https://www.openstreetmap.org/copyright). Address search by [Photon](https://photon.komoot.io/), with TomTom as the backup. City names by [GeoNames](https://www.geonames.org/) (CC BY 4.0).
