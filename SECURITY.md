# Security policy

## Reporting a vulnerability

Email info@hirdman.pro. Please do not open a public issue for a vulnerability.

Include what you found, how to reproduce it, the plugin version and the Caido
version. Leave out real target domains and any data from your engagements.

We reply within 5 working days, then keep you posted until the issue is fixed.
There is no bug bounty.

## Scope

- The Hirdman Radar plugin in this repository and the packages on its releases page.
- The server the plugin talks to by default, `https://scan.hirdman.pro`. Test it
  without load: no scanning, no flooding, no attempts on other users' data.

## Supported versions

Fixes go into the latest release.

## Checking a release

A release carries `plugin_package.zip` and its Ed25519 signature,
`plugin_package.zip.sig`. The release is immutable: its files cannot be changed
after it is published.
