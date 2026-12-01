<p align="center">
  <img src="docs/banner.png" alt="HIRDMAN, dark web breach intelligence" width="720">
</p>

<h1 align="center">Hirdman Radar for Caido</h1>

<p align="center">Version 0.3.0 · Requires Caido 0.59+ · No API key needed · <a href="LICENSE">PolyForm Shield 1.0.0</a></p>

<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a></p>

Hirdman Radar finds the subdomains of a target and shows, for each host, how
many leaked records mention it: infostealer logs, work email addresses and
credentials from breaches, and records in breached databases. The counts and a
risk level appear in Caido, next to the traffic you are already testing.

The plugin is made by the [HIRDMAN](https://hirdman.pro) team. The numbers come
from the leak database behind hirdman.pro. The plugin is free and needs no
account or API key. In Caido it is called *Hirdman Radar*. It is the Caido
version of the Hirdman Radar extension for Burp Suite and has the same version
number, 0.3.0.

**Requires Caido 0.59 or newer (tested on 0.59.0 and 0.60.0).**

## How it works

1. Type a domain on the *Hirdman Radar* page (in Caido's sidebar) and click
   *Find and check*, or right-click a request in HTTP History or Sitemap and
   choose *Plugins > Hirdman Radar > Find and check domain of this host*.
2. The server finds the subdomains, drops the infrastructure ones and checks
   the most important ones against the leak database.
3. The table fills in as the check runs. Hosts with findings get Caido
   findings, and login pages are marked from the traffic Caido has already
   seen.
4. The line under a finished check offers up to three next steps as links, with
   no pop-ups. "Show" turns on the *Login page + leaks* filter. "Check the N most
   important" queues the check, with the usual question when there are more
   than 50 hosts. "Find again with Rescan" only shows the domain and ticks
   *Rescan*; it sends nothing, and you start the search with the usual button. A
   Private project still blocks sending.

If the domain was scanned in the last 7 days, *Show saved scan* next to
*Find and check* shows the server's last saved scan in seconds. Nothing is
checked and no hosts of the hourly limit are used. The line above the Jobs strip
says "Saved scan from <date>, nothing was checked now" and offers *Fresh
check*. The plugin never presses that button for you, and a Private project
blocks it.

![The Hirdman Radar page after a domain check: risk, scope and the leak counts for each subdomain](docs/screenshot-results.png)

![A Hirdman Radar finding in Caido's Findings: the number of infostealer log records and a link to the full scan](docs/screenshot-findings.png)

The screenshots use example.com and made-up counts.

## Subdomain discovery

The search runs on the HIRDMAN server, and Caido gets the finished list.

1. The server queries four different sources in parallel, Certificate
   Transparency logs among them, then merges the lists and removes duplicates.
2. It drops infrastructure names such as mx, smtp, pop, imap, numbered mail
   hosts (mail2), ns, dns, www, proxy, sip and voip, and monitoring hosts
   (grafana, zabbix, nagios, prometheus).
3. It sorts the remaining subdomains by importance. Mail, remote access and
   sign-in come first (mail, owa, vpn, sso, adfs, citrix), then internal
   systems (admin, gitlab, jira, confluence, crm, jenkins), then APIs
   and test environments (api, dev, test, staging, uat). Trailing digits and
   hyphenated parts of a name do not change the order: vpn2 counts as vpn, and
   sso-msk as sso.
4. A domain scan checks up to 400 of the most important subdomains. The rest go
   into the table as *Not checked yet*. A line under the table counts them, and
   the *Check them* button sends them as a separate host check.

## What you see for each host

| Column | What it shows |
|---|---|
| *Start here* | Where to start, P1 first, then P2 to P4. The score comes from what the row already holds: a login page seen in Caido (a VPN, sign-on or remote access page or a single sign-on redirect 3 points, another known product such as WordPress, GitLab, Jira, Confluence, Jenkins or Zimbra 2, HTTP auth 2, a password form 1), Infostealer 3, Work 2, Host logins 1, a breach in the last 12 months 1 and the server's top importance (remote access) 2. P1 is 7 points or more, P2 4 to 6, P3 1 to 3. The table opens in this order, hosts in scope first, then by risk and name. The reasons are in the tooltip. The score is worked out in the table and the CSV export only, never saved or sent |
| *Type* | How important the server finds the subdomain: Remote access, Business systems, API/dev or Other. Empty when the server does not say |
| *Risk* | The highest level among the host's findings |
| *Scope* | Whether the host is in the scope selected at the top of Caido. Blank while no scope is selected. A change to the scope's lists shows after the page is opened again; *Check in-scope hosts* always asks Caido at that moment |
| *Infostealer* | Infostealer log records that mention the host: malware took saved logins, cookies or an email address at the host from an infected device |
| *Work* | Breach records with work email addresses |
| *Host logins* | Breach records with credentials for a site on this host, whoever they belong to. For a public service these are its users |
| *DB records* | Records in breached databases that mention the host together with an email or URL. For a domain's root row read from a domain scan, the number covers the whole domain with all its subdomains, while a check of a host counts the host alone. Such a row is marked |
| *Change* | How the counts moved since the host's previous check, for example `Infostealer +12`; *new* for a first check that found leaks. The tooltip shows the previous counts |
| *Latest breach* | The newest known breach date among the 10 largest sources. Infostealer logs, database records and some sources have no date, so newer breaches are possible. The cell gets a soft background when the date is within the chosen period (12 months by default) |
| *Login page* | A login page seen in Caido's traffic |
| *Findings* | Findings that other reporters have made in Caido for the host, not counting this plugin's own. Worked out in memory, never saved or exported |
| *Traffic* | *yes* when Caido has traffic for the host, *no* when it holds none, blank until Caido was asked. Worked out in memory, never saved or exported |
| *Triage* | Your own status for the host: *New*, *In progress*, *Done*, *Ignored* or *Reported*, with a note of up to 500 characters (the tooltip). Use *Triage and note...* in the row menu. Saved in the plugin's data and in the JSON export, never sent anywhere |
| *Status* | The state of the check; the tooltip shows when it last ran. Names found in responses are marked "seen in responses" |

A domain card above the table sums up the last scan of the domain in one line:
emails and URLs in breached databases with the risk, and how many subdomains
were found and checked. The text above the table also shows a trend such as
"Infostealer 4 → 9 → 12" and the 10 largest breach sources of the domain with
their dates, how many hosts name each and the sum of their records. One record
may count for several hosts, so the sums do not add up. The plugin keeps the
totals of the last 20 finished checks of a domain, numbers and dates only.

A panel under the table has a *Details* tab with the selected host as plain text
you can copy: the counts, the breach sources with their dates, the previous
check, the server's detail and remediation of each finding and your triage note.
The server's texts are shown as text, never as HTML. A *Login page* tab shows
the request and response that Caido already stores for the host's login page, as
read-only text, with *password* marked in the response. It sends nothing to any
host and looks the page up in the background 300 ms after you stop on a row and
only while that tab is open. Answers, including "not found", are kept for 200
hosts, and *Look again* asks Caido once more.

*All domains*, the first entry of the domain list, opens a table with one row per
domain: hosts, hosts with leaks, hosts at High risk, Infostealer records, hosts
not checked, the date of the last check and the domain risk. Domains with the
most High hosts come first, and a double click opens the domain. It is not a
domain of the project and is never saved.

## What the plugin adds to Caido

| Where | What it does |
|---|---|
| *Hirdman Radar* page | In Caido's sidebar. A field for the domain (a URL works too) and the *Find subdomains*, *Find and check* and *Show saved scan* buttons. Jobs run in the background; checks you start yourself go ahead of checks of new hosts seen in traffic, and finding subdomains does not wait behind a long check. A waiting job says which job it waits for. Text columns sort by plain character order, so upper case sorts before lower case |
| *Show* filters | *With leaks*, *Login page + leaks*, *New since last check*, *Not checked yet*, *Check failed*, *In scope*, *Leaks, no traffic yet*, *Leaks + Caido findings*, *Not triaged*, *Breach in last 6 / 12 / 24 months* and *Checked more than 7 days ago*. *Check again* beside the last one sends those hosts for a fresh check, with the same question as the other large checks |
| Search | The *Search* field above the table (Ctrl+F, Cmd+F on macOS, on this page only) narrows the rows together with *Show*. Plain text matches part of the host name; words separated by spaces must all match: `host:vpn`, `stealer>0`, `work>=10` (also `>`, `<`, `<=`, `=`), `scope:in`, `scope:out`, `login:any`, `status:failed`, `type:remote`, `breach>=2025`. Case does not matter. A text that does not parse turns the field red, the tooltip says why, and no rows are narrowed |
| Checks | *Check the N most important* next to *Check them* (and in the row menu) sends the subdomains not checked yet in the server's order, VPN, single sign-on and mail before blog and CDN hosts, as many as your address can check this hour. *Check in-scope hosts* sends the in-scope hosts found in HTTP History, after you confirm |
| Context menus | On request rows (HTTP History, Sitemap) and in the request and response panes, under *Plugins > Hirdman Radar*: *Check hosts for leaks*, *Find and check domain of this host* and *Show in Hirdman Radar*. They ask the same question before more than 50 hosts |
| Command palette | The same three commands, plus *Check in-scope hosts*, *Import JSON*, *Hirdman Radar settings* and *Private project* (a toggle, the same switch as the box at the bottom of the page) |
| Hotkeys | *Check hosts for leaks* (Ctrl+Alt+Shift+R), *Show in Hirdman Radar* (Ctrl+Alt+Shift+T) and *Find and check domain of this host* (Ctrl+Alt+Shift+Y). Caido gives a hotkey no selection, so on the plugin's page they act on the rows selected in its table, and on any other page they only open the page. They send nothing in a Private project. A combination Caido refuses is skipped; the command stays in the menus and the palette |
| Findings | Hosts with leaks get Caido findings, one per kind of finding and host, reported by *Hirdman Radar* and named "Hirdman Radar: ...". A finding shows the last request Caido stored for the host, or a `GET /` record that the plugin made (see below). The "Login page on a host with leaked records" finding shows the stored request of that page. A finding you delete is not made again unless you ask for it with *Create findings for selected hosts*. Findings for a project that is not open wait until it is open again. The server's text is escaped in a finding and never loads anything |
| Request view tab | Requests to a host from the plugin's table get a read-only *Hirdman Radar* tab in HTTP History, Replay, Sitemap, Automate and Findings, with that host's counts and a *Check this host* button |
| Sitemap | Entries of hosts with High or Medium risk get a warning icon with a short note. Only entries that already exist are marked: Caido does not let a plugin add entries, so discovered subdomains do not appear in Sitemap |
| HTTP History | With *Highlight hosts with leaks in HTTP History* on (off by default), items of a host already checked get a red (High) or orange (Medium) colour. A colour you set yourself stays. Only the colour is set, with no note |
| Login pages | A form with a password field, HTTP authentication and known paths (FortiGate, Cisco, Ivanti and GlobalProtect VPN gateways, Citrix Gateway, SonicWall, Check Point, plus Outlook on the web, AD FS, Keycloak, GitLab, Jira, Confluence, Jenkins, Sophos, VMware Horizon and Zimbra) and redirects to Microsoft Entra ID, Okta or Google sign-in are marked from responses Caido has already received. The plugin itself never contacts the hosts |
| *Send login page to Replay* | In the row menu. Opens the stored request of a login page in a Replay session named "Radar: <host>" in the collection *Hirdman Radar* (up to 10 sessions at a time). When Caido has none, Replay gets a new GET request for the host and the login path. Nothing is sent until you click Send in Replay, and it also works in a Private project |
| *Send hosts to Files* | In the row menu. Saves the selected host names, one per line, as a text file in Caido's Files, where Automate can use it as a payload list. Nothing is sent, also in a Private project |
| Export, tables | *Export*: JSON, CSV and JSON Lines. Four columns, `type`, `triage`, `start_here` and `login_kind`, are added at the end of the CSV. *Copy as CSV* in the row menu keeps its own columns. The Markdown summary for your report names the dates of the checks and how many hosts were last checked more than 7 days ago |
| Export, target lists | *Targets* saves `hosts.txt`, `urls.txt` and `login-pages.txt` from the rows shown, for your own tools such as nuclei or httpx. *Copy as URLs* in the row menu copies the same URLs. *JSON Lines* writes one flat object per host for a log store, counts only. The plugin contacts none of these hosts |
| Export, reports | *Copy for report* in the row menu copies one Markdown block per host: the counts, risk, findings, breach sources with dates, the login page seen, the check date in UTC and the line "Counts only, records not verified". Text from the server is escaped there, and the triage note and status are never part of the block. *Copy diagnostics* is described below |
| Export, *All domains* | Targets, JSON Lines, the row exports and the filter are off while *All domains* is shown |
| Saving files | A file is saved by the browser's download; if that is not available the file goes to Caido's Files. The line after an export says which |
| Triage | The status and the note are saved with the host's row, are in the JSON export and survive a new check; *Remove from results* removes them with the row. They are never sent to the server or put in findings, Replay or the highlight. *Set triage status* sets one status on every selected row, and a note is edited for one row at a time. An import does not take the triage of a file in |
| Diagnostics | *Open settings* in the footer opens the settings. *Copy diagnostics* (Export menu, or right-click the version in the footer) copies a block for problem reports: versions, the on/off state of the settings and the numbers of rows and jobs. It holds no domains, hosts, Server URL, file paths or keys, and nothing is sent |
| Saved data | Results (numbers only, and your own triage status and note) are saved in the plugin's data and stay visible after a restart, offline too. A change is written within about a second. When Caido does not accept a save (a full disk, for example), the page says "Results are not being saved to the project" next to the server line until saving works again |

## What leaves Caido

- Only the domain and host names you choose, and only to one server: the
  *Server URL* in *Hirdman Radar > Settings* (default
  `https://scan.hirdman.pro`). Every request goes to that address and no other;
  a request for another address is refused inside the plugin. The full data
  handling policy is at [hirdman.pro/data-handling](https://hirdman.pro/data-handling).
- Requests, responses, cookies and paths from your project stay in Caido. The
  plugin sends no requests to target hosts and never changes Caido's scope.
- What comes back is numbers only, with no accounts, passwords, raw records or
  dumps.
- Two ways of sending, so you know what the request looks like:
  - By default requests go through Caido's own HTTP stack, so Caido's upstream
    proxy settings apply. Each is sent without saving it to the project (it is
    not in HTTP History) and without handing it to other plugins. This path
    does not check the server's TLS certificate. The one request that can take
    long, the subdomain lookup (`GET /api/v1/subdomains`), goes through `fetch`
    instead, because Caido gives up waiting on its own stack after 30 seconds;
    if `fetch` gets no answer at all, the lookup is tried once on the default
    path.
  - With *Direct connection with certificate check* ticked in the settings (off
    by default), every request goes through `fetch`. It checks the server's TLS
    certificate and does not use Caido's upstream proxy.
- Headers: the plugin sets `User-Agent` (`HirdmanRadarCaido/0.3.0`), `Accept`,
  `Accept-Encoding` and, for a request with a body, `Content-Type`. The
  transport adds `Host`, `Content-Length` and `Connection`, and `fetch` also adds
  `accept-language: *`. There is no `X-API-Key`, no cookie and no authorization
  header, because the plugin needs no account. On the default path, if a rule
  or plugin in Caido adds cookies, tokens or other credentials to a request, the
  plugin stops the job, drops the answer and asks you to exclude the server from
  those rules; other added headers are noted in the plugin's log. Requests sent
  through `fetch` (the subdomain lookup, and everything with *Direct connection*
  on) go around Caido's rules and plugins, so nothing is added to them.
- Triage, notes, login pages seen in traffic, *Start here* scores and the
  *Findings* and *Traffic* columns never go to the server. Exports and *Copy
  diagnostics* send nothing either, and *Send login page to Replay* sends nothing
  until you click Send.
- New in-scope hosts from your traffic are checked only if you turn that on in
  the settings. It is off by default.
- If the project's host names must not leave Caido, tick *Private project* at the
  bottom of the Hirdman Radar page. The plugin then sends nothing for that
  project on any path, the limits request included, and a running job stops
  before its next request. The switch belongs to the project and is saved with
  the plugin's data; if it cannot be read, the project counts as Private. Outside
  a Private project a finding carries a link to the domain's page on the radar
  server. The domain name in that link goes to the server only when you click
  it; in a Private project findings carry no link.
- When the plugin loads, and after each finished job (never in a Private
  project), it asks the server for the limits, and then once an hour while
  Caido runs. After a domain scan it asks once for the subdomain list, so the
  *Type* column is filled. On load it also cancels the server jobs that an
  earlier session left running, so they stop using the hourly limit. None of
  this spends the hourly limit.
- The server's answer to the limits request may name a newer plugin version and
  a release address. The plugin does not use them: there is no update check, and
  Caido updates plugins itself.
- The `GET /` records: when a finding needs a request to show for a host that
  Caido has none for, the plugin makes a `GET /` record in the project. It is
  made by the plugin with no response, it is never sent, and HTTP History does not
  show it by default. If you open one in Replay and click Send, that request goes
  to the host, and that is your action.

If the server answers about hosts the job did not ask about, the plugin ignores
those answers.

## Offline and air-gapped use

1. On a machine with internet access, check the domain and save the results
   with *Export > JSON*.
2. Copy the file to the closed machine and open it there with
   *Export > Import JSON* in the Hirdman Radar page.
3. Tick *Private project* on that machine.

The import sends nothing. It opens the JSON exports of the Burp extension
(0.1.0, 0.2.0 and 0.3.0) and of this plugin, which use the same format. A file
from a newer version opens too: fields and rows this version does not know are
skipped and listed in the import message. A file that lists a host twice, or has
a check time more than 5 minutes ahead of the clock, is refused. The triage of a
file is not taken in. Imported rows join the project's own: for each host
the newer check wins. After that the plugin sends nothing until you start a
check, and with *Private project* ticked it sends nothing at all. The same file
lets a team share results without checking the hosts again.

## Plugin data and Caido backups

The plugin keeps its results, triage notes, settings and each project's *Private
project* switch in its own database, which Caido keeps for the plugin, and not
inside the Caido project. A project backup therefore does not carry them, and a
project restored from a backup, or opened under a new project id, starts with an
empty results table. To keep results with a backup, or to move them to another
machine or project, save them with *Export > JSON* and open the file again with
*Import JSON*.

## What the server keeps

- A domain scan is saved on the server for 90 days, together with the time and
  the address it came from.
- Anyone who scans the same domain within 30 minutes gets that saved scan
  instead of a new one. The site shows the counts and dates of a domain's past
  scans to anyone who looks the domain up, without saying who ran them.
- A host check result is kept for 24 hours and shared: a check of the same
  host from anyone in that time gets the saved result and does not count
  against the hourly limit.
- The server log records each request with the client address.
- Questions about stored data: info@hirdman.pro.

## Acceptable use

Use the plugin only for testing you are authorised to do. Report misuse to
info@hirdman.pro.

## Limits

Free use allows up to 50 hosts per check and 300 hosts per hour from your
address. Every host a check or a domain scan sends for checking counts against
the hourly limit; results the server already has from a recent scan or check
are free. A domain can be rescanned once an hour. When the limit runs out in
the middle of a domain scan, the remaining hosts are listed as *Not checked
yet*. The page shows the server's current limits, and before a large check it
says how long the check will take. The line under the table shows what is left of the
hourly limit, for example "Free limits: 50 per check, 300 per hour; 240 left now,
+5 a minute", when the server sends it. A check that hits the hourly limit says
when it continues ("Hourly limit reached. Continues at 14:05.") and goes on by
itself while Caido is open.

## Install

1. Install *Hirdman Radar* from Caido's plugin store, or download
   `plugin_package.zip` and its signature `plugin_package.zip.sig` from the
   [releases page](https://github.com/grimnir/hirdman-radar-caido/releases/latest)
   or build it yourself (below). Check a downloaded zip against its signature
   first, as described in [Checking a release](SECURITY.md#checking-a-release).
2. In Caido, open the Plugins page and install the package from the zip file.
3. Open *Hirdman Radar* in the sidebar.

Requires Caido 0.59 or newer (tested on 0.59.0 and 0.60.0).

## Build

Needs Node.js 22 and pnpm.

```
pnpm install
pnpm build
```

The package appears as `dist/plugin_package.zip`. `pnpm test` runs the tests,
which work against local fakes and never reach the internet. `pnpm lint`,
`pnpm typecheck` and `pnpm knip` are the other checks.

## Settings

*Hirdman Radar > Settings* (also in Caido's Settings under Plugins): Server URL
and *Direct connection with certificate check*; findings (create automatically,
out-of-scope hosts, lowest severity); checking hosts from traffic; highlighting
hosts with leaks in HTTP History (off by default); one re-check of hosts that
could not be checked; the number of attempts when the server is unavailable;
*Always rescan*; *Find subdomains in responses*. Every setting has a
description on the page.

- Tick *Direct connection with certificate check* when you want the server's
  certificate checked, or when the plugin must bypass Caido's upstream proxy.
- Hosts from traffic are in scope only, sent in batches every 60 s, and a host
  checked in the last 24 h is skipped.
- *Always rescan* still gets a domain scanned at most once an hour.
- *Find subdomains in responses* (on by default) looks in the headers and the
  start of the text responses Caido already has for new names under the domains
  in the results table, such as sso.example.com in a redirect or a
  Content-Security-Policy. They are added as *Not checked yet* and marked "seen in
  responses" until you check them with the usual button. Nothing is sent and no
  host is contacted. The mark lasts for the session.

## Compared with the Burp extension

The Caido version has no Organizer, passive scan check, HTML report, task pause
handling, second-copy check or update notice, because Caido has nothing to match
them or does not allow them. It adds no entries to Sitemap, sets only a colour
in HTTP History, and uses Replay and Files where Burp uses Repeater and
Intruder. Exports are in the same format, so results move between the two.

## About the data

This is a partial check, about a third of a full HIRDMAN review. The plugin shows
how many records were found, and a full check names the specific accounts,
devices and sessions. More about it at [hirdman.pro](https://hirdman.pro).

## License

[PolyForm Shield 1.0.0](LICENSE). You can install, read, build and change the
plugin, including on paid engagements. You can pass copies on together with the
license text and the `Required Notice` line. You cannot use the plugin's code to
make a product that competes with it or with HIRDMAN products built on it. This
is a short summary; the full text in [LICENSE](LICENSE) is what applies.
LICENSE also gives Caido Labs permission to build the plugin and distribute it
through the Caido plugin store.

The package bundles PrimeVue and Caido's PrimeVue theme under the MIT licence,
see [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
