import type { ColumnId } from "./columns";

/**
 * What the header of each column says on hover; the Host column has none. Burp's "Burp issues" column is the Findings
 * column here.
 */
export const HEADER_TIPS: Readonly<Record<ColumnId, string | undefined>> = {
  Start:
    "Where to start, P1 first: a score from the login page seen in Caido (VPN, sign-on or remote access 3, other known" +
    " product or HTTP auth 2, password form 1), Infostealer 3, Work 2 and Host logins 1, a breach in the last 12" +
    " months 1 and the server's top importance 2. Worked out here, not saved or sent. Hover a cell for the" +
    " reasons. The table starts in this order, hosts in scope first.",
  Host: undefined,
  Type:
    "How important the server finds the subdomain. Remote access: mail, owa, vpn, sso, auth, login, adfs, citrix," +
    " rdp. Business systems: admin, git, jira, confluence, wiki, crm, erp, portal, jenkins, grafana, intranet." +
    " API/dev: api, dev, test, stage, uat, beta, demo. Other: the rest. The server reads every part of the" +
    " name and takes the highest, so wiki-dev is Business systems. Empty when the server did not say.",
  Risk: "Highest severity among the host's findings.",
  Scope: "In or out of Caido's target scope.",
  Infostealer: "Infostealer log records that mention the host.",
  Work: "Breach records with work email addresses.",
  "Host logins":
    "Breach records with credentials for a site on this host, whoever they belong to. For a public service these are" +
    " its users.",
  DB: "Records in breached databases that mention the host, with an email or a URL.",
  Change:
    "Counts up or down since the host's previous check; new: a first check that found leaks. Hover a cell for the" +
    " previous counts.",
  "Latest breach":
    "Newest known breach date among the 10 largest breach sources. Infostealer logs, database records and some" +
    " sources have no date, so newer leaks may exist. Hover a cell for the sources.",
  "Login page": "A login page seen in Caido traffic for this host.",
  Findings:
    "Findings of Medium severity or higher that Caido holds for the host, not counting this plugin's own. Read from Caido" +
    " when the domain is shown, then kept up to date from the scanner. Not saved.",
  Traffic:
    "Whether Caido has traffic for the host: yes after a request passed Caido or the Sitemap holds a response, no when" +
    " it holds none, blank until Caido was asked. Worked out here, not saved.",
  Triage:
    "Your own status for the host, as in Caido's Organizer: New, In progress, Done, Ignored or Reported. Press F2 on the" +
    " cell or use the right-click menu to change it and to add a note; hover a cell to read the note. Saved" +
    " in the project and in the JSON export, never sent to the server.",
  Status: "Hover a cell for the time of the last check.",
};
