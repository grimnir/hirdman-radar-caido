# Changelog

All notable changes to this project are documented here. The format follows
Keep a Changelog, and the project uses Semantic Versioning.

## 0.3.0 - Unreleased

First release of Hirdman Radar for Caido. It is the Caido version of the Hirdman
Radar extension for Burp Suite and starts at the Burp extension's version, 0.3.0.
It needs Caido 0.59 or newer (tested on 0.59.0 and 0.60.0).

### Added

- The *Hirdman Radar* page in Caido's sidebar: find the subdomains of a domain,
  check them for leaked records (infostealer logs, work email addresses,
  credentials from breaches, records in breached databases) and see the counts,
  the risk and a *Start here* rank (P1 to P4) for each host.
- Jobs that run in the background, the limits and the saved scan of the server,
  a trend and the largest breach sources for each domain, an *All domains*
  overview, *Show* filters and a search field.
- Caido findings for hosts with leaks, with the login page finding showing the
  stored request of the page.
- Login pages are marked from the responses Caido has already received, and new
  names under the domains in the table are found in them. The plugin never
  contacts the hosts.
- Context menus on requests, commands in the command palette and the hotkeys
  Ctrl+Alt+Shift+R, T and Y.
- A *Hirdman Radar* tab in the request views of HTTP History, Replay, Sitemap,
  Automate and Findings, icons for risky hosts in Sitemap and, as an option,
  colours in HTTP History.
- F2 with the table focused opens the triage dialog for the selected rows.
- The row menu: check, check again, check the most important, *Send login page to
  Replay*, *Send hosts to Files*, copy as CSV, URLs or for a report, and triage
  status and note for each host.
- Export of JSON, CSV, JSON Lines, target lists and a Markdown summary, *Copy
  diagnostics*, and import of the JSON exports of Hirdman Radar for Burp Suite
  (0.1.0, 0.2.0 and 0.3.0) and of this plugin.
- The *Private project* switch for each project: nothing is sent for it on any
  path.
- Settings on their own page and in Caido's Settings, with *Direct connection
  with certificate check*, which sends through `fetch` with a TLS certificate
  check and without Caido's upstream proxy.
