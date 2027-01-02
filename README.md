# Odido Community Checker

A page for L1 tech support that shows starting and ongoing problems with Odido internet, TV,
mobile, and apps, and power outages in the Netherlands. Open it at
<https://clowncollegerotterdam.github.io/occ/>.

This isn't an official Odido product. It uses public sources only, so a quiet page doesn't prove
that there's no outage.

## Use the page

- **Search for a place or a problem**: press <kbd>/</kbd> and type a postcode, a town, or a
  problem such as `subtitles` or `samsung sound`, in English or Dutch. The page shows whether Odido
  lists it as a known issue, and whether other customers report it. Nothing that you type leaves
  your browser.
- **Open a product** under **Apps and TV software** to read its known issues, its changes, and
  recently solved problems without leaving the page.
- **Check firmware**: type a version such as `T56 b10` in the search bar, or open
  **Equipment firmware**. The page shows how many versions it's behind, and when customers first
  mentioned each version.
- **Open a service** at the top, such as **Mobile** or **Landline**, to see its known issues, its
  measurements, what customers report, and what happened in the past 30 days.
- **See an incident on the map**: open an incident in the list, and the map zooms in and shows a card
  with the place, the affected areas, and the reception there. It works the other way around too: a click
  on a marker opens the incident in the list. Close either one to go back.
- **Reception and speed**: search for a postcode, a town, or a province, or click a cell tower. The page
  shows the reception on 4G and 5G and the speed class from Odido's coverage map.
- **Speed of a tower**: the card of a cell tower says how fast each of its networks usually is within
  500 m. Every area also gets a plain verdict, such as **Fast: up to 300 Mbit/s. Fine for several people
  who stream and work at the same time.**
- **Frequencies and strength**: open this on the card of a cell tower for the details. It lists each frequency with its strength in dBW, and
  the height and directions of the antennas. A low frequency reaches further and gets indoors, and a
  high one is faster.
- **Customer problems** are sorted by category, such as **No internet** and
  **Sign-in and linking**. Topics about orders, bills, and replacements, such as a new remote control,
  are left out.
- **Search and map together**: a postcode or a town also zooms the map in on the caller's area, and
  replaces what was selected for the last caller. Clear the search bar to see the whole country again.
- **Filter**: click a kind of problem, or a province on the map. Click it again to show
  everything.
- **See where a network is measured**: click a network to list every line and home, its town, and its
  delay. Click a line or a town to see its drops, its postcodes, and the other outages there.
- **Near** in the history appears when you search for a caller or select something on the map. It lists
  what happened there, and separately what happened nearby, with the distance. If cell towers were in a
  past power outage, it says whether those towers serve the caller's area. Don't blame a tower
  with the label **but not for this area**.
- **History** is the tab next to the customer problems, and opens by itself if you select something on the
  map. It shows problems that came back at the same place in the past 30 days, recent changes,
  and all past outages. An incident that came back has a label such as **3 times in 30 days**.
- **The map** always shows Odido's cell towers, and networks only where they have trouble. Click a
  marker to select it and zoom in, and click it again to go back. A click next to the provinces
  zooms in too. Scroll on the map to zoom in and out, and drag it while it's zoomed in. The heading of
  the map names the province, and when you zoom in further, the town and its postcodes.
- **Cell towers and fiber POPs** respond when the map is zoomed in. Hold the pointer over a dot to see
  what it is, and click it to see when an outage possibly affected it in the past 30 days. A fiber POP is a
  building where the fiber of a whole area comes together.
- **Mobile and Klik&Klaar at risk** means that Odido has cell towers within 500 m of a power outage. It's
  a warning, not a measured outage. It counts for both services, because Klik&Klaar is internet
  over the mobile network (FWA).
- **How bad it is** for mobile is an estimate. It looks at the distance from each postcode area to the next
  working tower, and at the normal reception there: up to 1.5 km means slower, up to 4 km means weak
  reception, and further means that there might be none. Areas with poor reception indoors go one step
  up. The limits are in `reach.js`.
- **Trouble at the service itself** is a banner that only shows if a bank, DigiD, a streaming service
  such as Viaplay, or another service in `online.js` has an outage. To check one, type its name in
  the search bar.
- **Drops** on each network card count how often its measured lines lost their connection in a day,
  a week, and 30 days, also on lines over ODF, WBA, and DFN. **Line drops** in the history lists every
  time that a measured line lost its connection, with the number of drops, so that an unstable line
  stands out.
- **Old data** is labeled: after 45 minutes, for example at night, the page shows the time of the
  data and hides the banner. A source that stopped answering no longer counts as **Works**.
- **A caller about yesterday**: a postcode or town also lists what happened in the past 30 days, the
  closest first: this postcode, the same area, the same town, towns within 5 km, and the whole
  network. Each line has its day, its duration, and its postcodes.
- **Copy note** puts the facts, the source, and the time on your clipboard for the ticket.
- **Alert me** shows a notification when a new incident needs attention. Keep the tab open.

| Level | Meaning |
| --- | --- |
| Large | Odido confirms a problem, half of the lines of one kind fail, 1,000 or more customers have no power, or 10 or more postcode areas might lose mobile reception |
| Attention | The loss of cell towers might leave an area with weak or no reception, a line keeps losing packets, several customers report the same fault, or a power outage is large or within 500 m of a fiber POP |
| Local | A small power outage, or a signal that isn't confirmed yet |

A signal goes up one level if a different kind of evidence supports it, such as customer reports
along with packet loss. Most thresholds compare with what is usual, and are in
`scripts/lib/config.mjs`.

| Speed class | Mbit/s |
| --- | --- |
| Basis | 0-50 |
| Plus | 50-100 |
| Snel | 100-300 |
| Razendsnel | 300-500 |

## Sources

| Source | What it tells you |
| --- | --- |
| Odido status threads | Odido's own dated status for internet, TV, and mobile |
| Odido maintenance thread | The nights with planned maintenance, shown from 12 hours before to 12 hours after |
| Odido Community | Fault reports. Topics about questions, bills, moving, and travel are left out |
| Website checks, App Store | Whether odido.nl and Odido TV answer, app versions, release notes, and sudden low ratings |
| Odido's TV changelog and product threads | Versions, changes, known issues, and workarounds of the TV software |
| PingScope | Packet loss and delay every minute on Odido fiber, Klik&Klaar (5G internet, FWA), and calling (VoIP), and on lines over KPN (WBA), Open Dutch Fiber (ODF), and Delta Fiber (DFN) |
| RIPE Atlas | Ping replies every four minutes from about 300 homes of Odido, KPN, Delta Fiber, and VodafoneZiggo customers, by town, when those homes were offline, and how much of the past week they were online |
| Globalping | Pings every 20 minutes from about 50 more homes of Odido, KPN, and Delta Fiber customers, and whether Odido homes can look up websites (DNS) |
| RIPEstat, IODA | Whether these networks are visible on the internet, and how many address blocks answer pings |
| Posts about equipment on the community | Firmware versions per device, with the date of the first mention. This isn't an official list |
| Freedom Internet | Faults on the KPN, Delta, and Open Dutch Fiber lines that Odido also uses |
| Fiber NL, SNLLR, TriNed | Faults on Open Dutch Fiber and other fiber that these providers share with Odido, often with the postcode areas |
| KPN Community, forum for Delta customers | Internet fault reports of customers on those networks |
| Freedom Community | Fault reports of customers on KPN, Open Dutch Fiber, and Delta lines. Open Dutch Fiber has no community of its own |
| Simpel Community | Fault reports about mobile and internet. Simpel is a brand of Odido on the same mobile network |
| Storingen.nl | How many customers of Odido, KPN, Open Dutch Fiber, and Delta reported a problem in the last hour, and where |
| Logius, iDEAL | What DigiD and the banks themselves say about outages |
| Livestoringen.nl | Outages at Odido, KPN, Delta, and 49 other services, and whether the service confirmed them. It reads the open file behind the site, not the closed API |
| Downchecker.net | Outages at 39 services, and at Odido, KPN, and Delta. Its terms require written permission, which the owner of this repository has |
| Storingen.nl, StoringNu | Many reports about a bank, a streaming service, or another online service |
| Liander, Stedin, Enexis, Coteq, Westland Infra | Power and gas interruptions by postcode |
| MeteoAlarm, NL-Alert, Cloudflare, AMS-IX | Possible causes |
| OpenStreetMap, PeeringDB, municipal notices | Locations of fiber POPs. A municipality has to announce that a fiber company gets a piece of its land for a POP |
| Building permits in the official gazette | Exact locations of fiber POPs and KPN exchanges. Most permits don't name the company. The government has no list of POPs |
| Odido's coverage map | Reception on 4G and 5G, and the speed class, in every postcode area. Its outage layer isn't used, because Odido last updated it on December 18, 2026 |
| Antenneregister (RDI) | Cell towers that send on Odido's frequencies, and the frequency, strength, height, and direction of their antennas. The register doesn't name operators |

An incident with the label **Not Odido's network** is at KPN, Open Dutch Fiber, Delta Fiber, or
another provider. Odido rents lines on the first three, so its customers there can have the same
fault. Such an incident never turns the Odido status red by itself.

The collector doesn't read Allestoringen, Storingvandaag.nl, RENDO, and delta.nl, because they block
automated access, or Antennekaart.nl, because its terms forbid that
access without written permission. Antennekaart.nl shows the same public antenna register that this page
reads, and each place links to it. The page links to Allestoringen
and to gasenstroomstoringen.nl, which refers to every grid operator. Allestoringen offers its data
only through the paid Downdetector API. Open Dutch Fiber and Delta have no community or outage list
of their own that the collector can read, so other providers on their fiber stand in. The map of
fiber POPs is incomplete, because the companies don't publish their own lists. A POP from a municipal
notice has an approximate position, and the company might not have built it yet.

## Layout

On a wide screen, the status fits on one screen, in four columns with lists that scroll by
themselves. Only the sources are below it. On a laptop or a phone, the page scrolls. The layout follows Ben
Shneiderman's order for visual information seeking: overview first, then zoom and filter, then
details on demand. The service tiles and the status are the overview, the chips and the map filter,
and a click on an incident or a network shows the details. Each kind of incident has its own color
and icon, and red is only for network trouble, so that it stands out.

## How updates work

`.github/workflows/refresh.yml` collects all sources in a few seconds and replaces the single
commit on the `data` branch. The page reads that branch every minute without reloading, and
contacts no other server. GitHub can cache the file for up to five minutes. A hidden tab only
refreshes if alerts are on.

GitHub starts frequent schedules hours late. That's why each run starts the next one, and the
timer of a deployment environment does the waiting without using a runner:

| Environment | Wait timer | Used |
| --- | --- | --- |
| `paced` | 10 minutes | From 07:30 to 22:00 |
| `overnight` | 570 minutes | At 22:00 |
| `hourly` | 60 minutes | If a run ends at another time of the night |

The updates run every day, also on Saturday and Sunday.

If you change `WORK_HOURS` in `scripts/lib/config.mjs`, change the `overnight` timer too. To
pause updates, disable the workflow. To resume, enable it and run it once.

## Maintenance

The page needs no maintenance while the sources keep working. `.github/workflows/maintain.yml` runs every
day:

- It looks for new firmware in topics that changed, and in older ones from
  `data/firmware-backlog.json`. It waits three seconds between pages and stops at the first refusal,
  because the community blocks fast readers. Don't use proxies to get around that.
- It opens an issue if a source failed for three days, and closes it when the source works again.
  Until then, the page shows **Not fully checked** for the services that depend on it.
- It keeps GitHub from switching off the schedules after 60 days without activity.
- Once a month, it refreshes the towns, postcode areas, fiber POPs, and cell towers.

`.github/workflows/coverage.yml` reads Odido's coverage map every month. It reads slowly, so it takes about
15 minutes.

If a run fails, the next one still starts. If the chain ever breaks, the schedule restarts it. The
workflows use no third-party actions or packages, so there is nothing to upgrade.

If a site gets a new design, its collector needs a code change. The issue tells you which one.

## Develop

You need Node.js 22 or later. You don't have to install any packages.

```sh
node --test
node scripts/fetch.mjs out
python3 -m http.server
```

Then open <http://localhost:8000>, which reads `out/status.json`.

- To add a source, write a collector in `scripts/lib/`, add it to `SOURCES` in
  `scripts/fetch.mjs`, and allow its host in `scripts/lib/http.mjs`.
- A collector must throw an error if it doesn't recognize a page. Otherwise a redesign looks like
  "no outages".
