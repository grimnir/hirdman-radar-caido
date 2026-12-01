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

To check a zip you downloaded, save the public key below as
`hirdman-radar-public.pem` next to the two files and run it with OpenSSL 3.0 or newer
(older versions and LibreSSL may not take `-rawin`):

```
openssl pkeyutl -verify -pubin -inkey hirdman-radar-public.pem -rawin -in plugin_package.zip -sigfile plugin_package.zip.sig
```

It prints `Signature Verified Successfully` when the zip is the one that was
signed. Anything else means the zip or the signature was changed: do not
install it.

Caido checks a package it installs from the plugin store against the public key
in the store entry. A zip you install by hand is not checked, so check it first.

The public key:

```
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAvnce1WkN5vm2BGm+LdciMhC+56pOuO/tjuDsIfAnftA=
-----END PUBLIC KEY-----
```
