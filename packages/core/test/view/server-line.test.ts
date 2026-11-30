import { describe, expect, it } from "vitest";

import {
  ApiException,
  DEFAULT_HOST,
  reply,
  SERVER_LINE_NONE,
  serverFooter,
  serverLineBadUrl,
  serverLineFailed,
  serverLinePassed,
} from "../../src/index";
import { limits, metaOf } from "../support/meta-samples";

const meta = (min: string, perHour: number, countsOnly: string) =>
  metaOf({ min, limits: limits(50, 1.5, perHour), countsOnly });

describe("server line", () => {
  it("passedShowsTheLimits", () => {
    const l = serverLinePassed(meta("0.1.0", 300, "x"), DEFAULT_HOST);
    expect(l.text).toBe(
      "Free limits: up to 50 hosts per check and 300 per hour from your address.",
    );
    expect(l.tryAgain).toBe(false);
    expect(serverLinePassed(meta("", 0, "x"), DEFAULT_HOST).text).toBe("");
  });

  // not ported: olderPluginIsTold, aNewerReleaseIsOfferedQuietly, aBappInstallIsSentToTheBappStoreNotToTheJar,
  // aJarInstallKeepsTheReleaseLinkAndSaysHowToMoveToBapp, serverVersionTextIsOneShortLine:
  // Caido updates plugins from its store (design 2)
  it("theUpdateFieldsOfTheServerAreIgnored", () => {
    const m = metaOf({
      min: "99.0.0",
      latest: "99.0.0",
      releaseUrl: "https://example.org/r",
    });
    expect(serverLinePassed(m, DEFAULT_HOST).text).toBe("");
    expect(serverLinePassed(m, DEFAULT_HOST).links).toEqual([]);
  });

  it("theAnnouncementIsOneLineAfterTheLimits", () => {
    const l = serverLinePassed(
      metaOf({
        limits: limits(50, 1.5, 300),
        announcement: "Maintenance\non Sunday.",
      }),
      DEFAULT_HOST,
    );
    expect(l.text.endsWith(" Maintenance on Sunday.")).toBe(true);
    expect(
      serverLinePassed(metaOf({ announcement: " " }), DEFAULT_HOST).text,
    ).toBe("");
  });

  it("anotherServerIsNamed", () => {
    expect(serverLinePassed(metaOf(), "radar.example.org").text).toBe(
      "Server: radar.example.org.",
    );
    expect(serverLinePassed(metaOf(), "scan.hirdman.pro").text).toBe("");
    expect(serverLinePassed(metaOf(), undefined).text).toBe("");
  });

  it("unreachableOffersTryAgain", () => {
    const l = serverLineFailed(
      ApiException.unreachable("refused"),
      "scan.hirdman.pro",
    );
    expect(l.text).toBe(
      "Cannot reach scan.hirdman.pro. The plugin needs internet access, directly or through Caido's upstream proxy.",
    );
    expect(l.tryAgain).toBe(true);
    expect(l.links).toEqual([]);
  });

  it("unreachableNamesTheCertificateCheckOnlyWithDirectConnection", () => {
    const l = serverLineFailed(
      ApiException.unreachable("refused"),
      "scan.hirdman.pro",
      true,
    );
    expect(l.text).toBe(
      "Cannot reach scan.hirdman.pro. The plugin needs internet access, directly or through Caido's upstream proxy. Behind a proxy that re-signs HTTPS, turn off Direct connection with certificate check in Hirdman Radar > Settings.",
    );
    expect(l.links).toEqual([
      { label: "Open settings", action: "open-settings" },
    ]);
  });

  it("otherFailuresNameTheStatus", () => {
    const http = serverLineFailed(ApiException.http(reply(502, {}, "")), "h");
    expect(http.text).toBe("Cannot connect to the radar server: HTTP 502.");
    expect(http.tryAgain).toBe(true);
    expect(serverLineFailed(ApiException.malformed("bad"), "h").text).toBe(
      "The radar server sent an unexpected answer.",
    );
  });

  it("badUrlShowsTheProblem", () => {
    const l = serverLineBadUrl("Server URL must start with https://");
    expect(l.text).toBe("Server URL must start with https://");
    expect(l.tryAgain).toBe(false);
    expect(l.links).toEqual([
      { label: "Open settings", action: "open-settings" },
    ]);
    expect(SERVER_LINE_NONE.text).toBe("");
  });

  it("footerUsesTheServerNote", () => {
    expect(serverFooter(undefined)).toBe(
      "Counts only: no accounts, passwords, raw records or dumps. Partial check, about a third of a full HIRDMAN review.",
    );
    expect(serverFooter(meta("", 0, "Only counts\nhere."))).toBe(
      "Only counts here. Partial check, about a third of a full HIRDMAN review.",
    );
    expect(serverFooter(undefined)).toBe(serverFooter(meta("", 0, " ")));
  });
});
