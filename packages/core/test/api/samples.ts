// The /meta answer of the oldest server, without the fields the document calls optional. The full example of the
// document is test/fixtures/api-v1/get-api-v1-meta.json, read by contract.test.ts. PAGE and SUBDOMAINS below are
// the document's examples, and contract.test.ts checks that they still are.
export const META = `{
  "api_version": 1,
  "min_plugin_version": "0.1.0",
  "key_name": "anonymous",
  "limits": {"max_hosts": 50, "hosts_per_sec": 1.5, "hosts_per_hour": 300},
  "notes": {
    "database": "Partial check against about a third of the HIRDMAN leak archive.",
    "coverage": "The automated check covers about a third of a full HIRDMAN review.",
    "counts_only": "Counts only: no accounts, passwords, raw records or dumps."
  }
}`;

export const PAGE = `{
  "events": [
    {"seq": 1, "event": "queued", "data": {"position": 1, "eta_sec": 40}},
    {"seq": 2, "event": "scan_started", "data": {"scan_id": "…", "domain": "example.com", "mode": "basic"}}
  ],
  "next": 2,
  "done": false
}`;

export const SUBDOMAINS = `{
  "domain": "example.com",
  "subdomains": [{"host": "vpn.example.com", "priority": 3}, {"host": "blog.example.com", "priority": 0}],
  "failed_sources": ["crtsh"],
  "duration_sec": 4.2
}`;
