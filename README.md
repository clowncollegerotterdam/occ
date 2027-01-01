# Odido outage monitor

A page for L1 tech support that shows starting and ongoing problems with Odido internet, TV,
mobile, and apps, and power outages in the Netherlands. Open it at
<https://clowncollegerotterdam.github.io/occ/>.

This is not an official Odido product. It uses public sources only, so a quiet page doesn't prove
that there is no outage.

## Use the page

- **Check a caller's area**: press <kbd>/</kbd>, enter a postcode or town, and press
  <kbd>Enter</kbd>. Don't enter house numbers.
- **Copy note** puts the facts, the source, and the time on your clipboard for the ticket.
- **Alert me** shows a notification when a new incident needs attention. Keep the tab open.

| Level | Meaning |
| --- | --- |
| Large | Odido confirms a problem, a core measurement fails, or 1,000 or more customers have no power |
| Needs attention | A line has packet loss, several customers report the same fault, or a power cut is large or within 500 m of a telecom building |
| Local | A small power cut, or a weak signal |

## Sources

| Source | What it tells you |
| --- | --- |
| Odido status threads | Odido's own dated status for internet, TV, and mobile |
| Odido Community | Fault reports; questions, billing, moving, and travel topics are filtered out |
| Website checks, App Store | Whether odido.nl and Odido TV answer; sudden low app ratings |
| PingScope | Packet loss and delay on customer lines of Odido and other providers, every minute |
| RIPE Atlas | Volunteer devices on Odido home lines that drop off together |
| RIPEstat, IODA | Whether AS50266, AS31615, and AS13127 are visible on the internet |
| Freedom Internet | Faults on the KPN, Delta, and Open Dutch Fiber lines that Odido also uses |
| Liander, Stedin, Enexis, Coteq | Power and gas interruptions by postcode |
| MeteoAlarm, NL-Alert, Cloudflare | Possible causes |
| OpenStreetMap, PeeringDB | Locations of telecom buildings |

Allestoringen and RENDO block automated access, so they aren't read. The page links to
Allestoringen and to energieonderbrekingen.nl, which covers all grid operators. Westland Infra, Delta Fiber,
Open Dutch Fiber, and KPN have no public list of faults that can be read reliably. The map of
telecom buildings is incomplete, because OpenStreetMap volunteers maintain it.

## How updates work

`.github/workflows/refresh.yml` collects all sources in a few seconds and replaces the single
commit on the `data` branch. The page reads that branch every minute. GitHub can cache the file
for up to five minutes.

GitHub starts frequent schedules hours late. That's why each run starts the next one, and the
timer of a deployment environment does the waiting without using a runner:

| Environment | Wait timer | Used |
| --- | --- | --- |
| `paced` | 10 minutes | From 07:30 to 22:00 |
| `overnight` | 570 minutes | After 22:00 |

If you change `WORK_HOURS` in `scripts/lib/config.mjs`, change the `overnight` timer too. To
pause updates, disable the workflow. To resume, enable it and run it once.

## Develop

You need Node.js 22 or later. There are no packages to install.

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
- To refresh the telecom buildings, run `node scripts/update-pops.mjs`.
