import { describe, expect, it } from "vitest";

import {
  detectLoginPage,
  exportedLoginPage,
  isRemoteAccess,
  knownLoginType,
  type LoginKind,
  type LoginPage,
  loginPageBetterThan,
  loginPageCode,
  loginPageCodes,
  loginPageLabels,
  remoteLabels,
  restoreLoginPage,
} from "../../src/index";

function page(kind: LoginKind, label: string, path: string): LoginPage {
  return { kind, label, path };
}

describe("login page detection", () => {
  let bodyReads = 0;

  function detect(
    path: string,
    status: number,
    auth: string | undefined,
    passwordField: boolean,
  ): LoginPage | undefined {
    return detectLoginPage(
      path,
      status,
      (name) => (name === "WWW-Authenticate" ? auth : undefined),
      () => {
        bodyReads++;
        return passwordField;
      },
    );
  }

  function withHeaders(
    path: string,
    status: number,
    headers: Record<string, string>,
  ): LoginPage | undefined {
    return detectLoginPage(
      path,
      status,
      (n) => headers[n],
      () => false,
    );
  }

  function redirect(
    path: string,
    status: number,
    location: string | undefined,
  ): LoginPage | undefined {
    return detectLoginPage(
      path,
      status,
      (n) => (n === "Location" ? location : undefined),
      () => false,
    );
  }

  function it2(name: string, fn: () => void): void {
    it(name, () => {
      bodyReads = 0;
      fn();
    });
  }

  it2("knownPathsNameTheProduct", () => {
    expect(detect("/remote/login", 200, undefined, true)).toEqual(
      page("KNOWN_PATH", "FortiGate SSL VPN", "/remote/login"),
    );
    expect(detect("/OWA/auth/logon.aspx", 302, undefined, false)?.label).toBe(
      "Outlook on the web",
    );
    expect(detect("/owa", 401, "NTLM", false)?.label).toBe(
      "Outlook on the web",
    );
    expect(detect("/+CSCOE+/logon.html", 200, undefined, false)?.label).toBe(
      "Cisco AnyConnect VPN",
    );
    expect(detect("/owasp/", 302, undefined, false)).toBeUndefined();
    expect(detect("/remote/login", 404, undefined, false)).toBeUndefined();
    // a known path needs no body
    expect(bodyReads).toBe(0);
  });

  it2("http401NamesTheScheme", () => {
    expect(detect("/", 401, "NTLM", false)).toEqual(
      page("HTTP_AUTH", "NTLM sign-in", "/"),
    );
    expect(detect("/x", 401, 'Basic realm="x"', false)?.label).toBe(
      "HTTP Basic sign-in",
    );
    expect(detect("/x", 401, "negotiate", false)?.label).toBe(
      "Windows sign-in (Negotiate)",
    );
    expect(detect("/x", 401, 'Digest realm="x", nonce="y"', false)?.label).toBe(
      "HTTP Digest sign-in",
    );
    expect(detect("/api", 401, "Bearer", false)).toBeUndefined();
    expect(detect("/x", 403, "Basic", false)).toBeUndefined();
    expect(bodyReads).toBe(0);
  });

  it2("aPasswordFieldIsTheWeakestSign", () => {
    expect(detect("/login", 200, undefined, true)).toEqual(
      page("PASSWORD_FORM", "Password form", "/login"),
    );
    expect(detect("/login", 200, undefined, false)).toBeUndefined();
    expect(detect("/login", 500, undefined, true)).toBeUndefined();
    expect(
      loginPageBetterThan(
        page("KNOWN_PATH", "FortiGate SSL VPN", "/"),
        page("HTTP_AUTH", "NTLM sign-in", "/"),
      ),
    ).toBe(true);
    expect(
      loginPageBetterThan(
        page("PASSWORD_FORM", "Password form", "/"),
        undefined,
      ),
    ).toBe(true);
    expect(
      loginPageBetterThan(
        page("PASSWORD_FORM", "Password form", "/"),
        page("PASSWORD_FORM", "Password form", "/x"),
      ),
    ).toBe(false);
  });

  it2("onlyTheStartOfThePathIsKeptSoTokensStayOut", () => {
    expect(detect("/OWA/auth/logon.aspx", 302, undefined, false)?.path).toBe(
      "/owa/",
    );
    expect(detect("/owa", 401, "NTLM", false)?.path).toBe("/owa/");
    expect(
      detect("/cas/login;jsessionid=ABC", 200, undefined, false)?.path,
    ).toBe("/cas/login");
    expect(detect("/reset/MQ/c3k9xq-8f1e/", 200, undefined, true)?.path).toBe(
      "/reset/",
    );
    expect(detect("/login;jsessionid=ABC", 200, undefined, true)?.path).toBe(
      "/login",
    );
    expect(detect("/admin/x", 401, "Basic", false)?.path).toBe("/admin/");
    expect(detect("/a\r\nSet-Cookie: x", 401, "Basic", false)?.path).toBe("/");
    expect(detect("no-slash", 401, "Basic", false)?.path).toBe("/");
  });

  it2("aSegmentWithOddCharactersBecomesTheRoot", () => {
    // The path goes into findings and reports: encoded tokens and bidi controls stay out.
    expect(detect("/%41dmin/x", 200, undefined, true)?.path).toBe("/");
    expect(detect("/reset\u202E/x", 200, undefined, true)?.path).toBe("/");
    expect(detect("/a b", 401, "Basic", false)?.path).toBe("/");
    expect(detect("/a\n", 401, "Basic", false)?.path).toBe("/");
    expect(detect("/My-App_2.0~x/login", 200, undefined, true)?.path).toBe(
      "/My-App_2.0~x/",
    );
    expect(detect(`/${"a".repeat(64)}`, 200, undefined, true)?.path).toBe(
      `/${"a".repeat(64)}`,
    );
    expect(detect(`/${"a".repeat(65)}`, 200, undefined, true)?.path).toBe("/");
  });

  it2("longPathsAreCut", () => {
    for (const path of [
      `/${"a".repeat(300)}`,
      `/${"a".repeat(300)}/x`,
      `/${"a".repeat(199)}/x`,
    ]) {
      const kept = detect(path, 200, undefined, true)?.path;
      expect(kept).toBe("/");
      expect(
        restoreLoginPage("PASSWORD_FORM", "Password form", kept),
      ).toBeDefined();
    }
  });

  it2("restoreAcceptsOnlyKnownLabelsAndPlainPaths", () => {
    expect(
      restoreLoginPage("KNOWN_PATH", "FortiGate SSL VPN", "/remote/login"),
    ).toEqual(page("KNOWN_PATH", "FortiGate SSL VPN", "/remote/login"));
    expect(restoreLoginPage("KNOWN_PATH", "<script>", "/")).toBeUndefined();
    expect(restoreLoginPage("WHATEVER", "Password form", "/")).toBeUndefined();
    expect(restoreLoginPage(undefined, "Password form", "/")).toBeUndefined();
    const form = (path: string) =>
      restoreLoginPage("PASSWORD_FORM", "Password form", path);
    expect(form("no-slash")).toBeUndefined();
    expect(form("/a\nb")).toBeUndefined();
    expect(form("/a\n")).toBeUndefined();
    expect(form("/%41dmin/")).toBeUndefined();
    expect(form(`/${"a".repeat(300)}`)).toBeUndefined();
    expect(form("/reset/")).toBeDefined();
    expect(form("/reset/MQ/c3k9xq-8f1e/")).toBeUndefined();
    expect(form("/login;jsessionid=ABC")).toBeUndefined();
    expect(
      restoreLoginPage(
        "KNOWN_PATH",
        "Outlook on the web",
        "/owa/auth/logon.aspx",
      ),
    ).toBeUndefined();
  });

  it2("everyLabelHasItsOwnStableCode", () => {
    expect(
      loginPageCode(page("KNOWN_PATH", "FortiGate SSL VPN", "/remote/login")),
    ).toBe("fortigate_vpn");
    expect(loginPageCode(page("PASSWORD_FORM", "Password form", "/"))).toBe(
      "password_form",
    );
    expect(loginPageCode(page("HTTP_AUTH", "NTLM sign-in", "/"))).toBe("ntlm");
    expect(
      loginPageCode(page("KNOWN_PATH", "Citrix Gateway", "/vpn/index.html")),
    ).toBe("citrix_gateway");
    const codes = loginPageCodes();
    expect(new Set(codes.values()).size).toBe(codes.size);
    for (const code of codes.values()) {
      expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it2("theRemoteAccessGroupHoldsOnlyRealKnownPathLabels", () => {
    const remote = new Set([
      "AD FS sign-in",
      "Outlook on the web",
      "Exchange admin center",
      "FortiGate SSL VPN",
      "Cisco AnyConnect VPN",
      "Ivanti Connect Secure VPN",
      "Palo Alto GlobalProtect VPN",
      "Citrix Gateway",
      "F5 BIG-IP APM",
      "Keycloak sign-in",
      "Remote Desktop Web Access",
      "CAS sign-in",
      "SonicWall SSL VPN",
      "Sophos",
      "Check Point",
      "VMware Horizon",
    ]);
    expect(remoteLabels()).toEqual(remote);
    for (const l of remoteLabels()) expect(loginPageLabels().has(l)).toBe(true);
    expect(
      isRemoteAccess(page("KNOWN_PATH", "Citrix Gateway", "/vpn/index.html")),
    ).toBe(true);
    expect(
      isRemoteAccess(page("KNOWN_PATH", "WordPress login", "/wp-login.php")),
    ).toBe(false);
    // only a known path is in the group
    expect(isRemoteAccess(page("HTTP_AUTH", "NTLM sign-in", "/"))).toBe(false);
  });

  it2("theCodeTableCoversEveryLabelThePluginCanProduce", () => {
    expect(new Set(loginPageCodes().keys())).toEqual(
      new Set(loginPageLabels()),
    );
    expect(knownLoginType("owa", false) && !knownLoginType("owa", true)).toBe(
      true,
    );
    expect(
      knownLoginType("Outlook on the web", true) &&
        !knownLoginType("Okta sign-in", false),
    ).toBe(true);
    expect(knownLoginType(undefined, false)).toBe(false);
  });

  it2("anExportedLoginPageIsReadByCodeOrByLabel", () => {
    const fortigate = page("KNOWN_PATH", "FortiGate SSL VPN", "/remote/login");
    expect(exportedLoginPage("fortigate_vpn", "/remote/login", false)).toEqual(
      fortigate,
    );
    expect(
      exportedLoginPage("FortiGate SSL VPN", "/remote/login", true),
    ).toEqual(fortigate);
    // a label is only a 0.2 alias
    expect(
      exportedLoginPage("FortiGate SSL VPN", "/remote/login", false),
    ).toBeUndefined();
    // a code is not a 0.2 value
    expect(
      exportedLoginPage("fortigate_vpn", "/remote/login", true),
    ).toBeUndefined();
    // the path must belong to the page
    expect(exportedLoginPage("owa", "/remote/login", false)).toBeUndefined();
    expect(exportedLoginPage("basic", "/admin/", false)).toEqual(
      page("HTTP_AUTH", "HTTP Basic sign-in", "/admin/"),
    );
    expect(exportedLoginPage("<img>", "/", false)).toBeUndefined();
  });

  /** The product pages of 0.3, with the path prefix a page of the product starts with. */
  const PRODUCTS: Record<string, [string, string, string]> = {
    gitlab: ["GitLab", "/users/sign_in", "/users/sign_in"],
    jira: ["Jira", "/login.jsp", "/login.jsp"],
    confluence: ["Confluence", "/login.action", "/login.action"],
    sonicwall_vpn: [
      "SonicWall SSL VPN",
      "/cgi-bin/welcome",
      "/cgi-bin/welcome/VirtualOffice",
    ],
    sophos: [
      "Sophos",
      "/userportal/",
      "/userPortal/webpages/myaccount/login.jsp",
    ],
    checkpoint_vpn: ["Check Point", "/sslvpn/login/", "/sslvpn/Login/Login"],
    vmware_horizon: [
      "VMware Horizon",
      "/portal/webclient/",
      "/portal/webclient/index.html",
    ],
    zimbra: ["Zimbra", "/zimbra/", "/zimbra/"],
  };

  it2("moreProductPagesAreKnownByPath", () => {
    for (const [code, [label, prefix, sample]] of Object.entries(PRODUCTS)) {
      const p = page("KNOWN_PATH", label, prefix);
      expect(detect(sample, 200, undefined, false), code).toEqual(p);
      expect(detect(sample.toUpperCase(), 302, undefined, false), code).toEqual(
        p,
      );
      expect(loginPageCode(p)).toBe(code);
      expect(
        restoreLoginPage("KNOWN_PATH", label, prefix),
        `restore ${code}`,
      ).toEqual(p);
      expect(
        exportedLoginPage(code, prefix, false),
        `exported ${code}`,
      ).toEqual(p);
      expect(
        exportedLoginPage(label, prefix, true),
        `0.2 label ${code}`,
      ).toEqual(p);
      expect(exportedLoginPage(code, "/other/", false)).toBeUndefined();
    }
    expect(detect("/userportalx/", 200, undefined, false)).toBeUndefined();
    expect(detect("/users/sign_in", 404, undefined, false)).toBeUndefined();
  });

  it2("jenkinsIsToldApartByItsHeaderNotByThePath", () => {
    const jenkins = page("KNOWN_PATH", "Jenkins", "/login");
    expect(withHeaders("/login", 200, { "X-Jenkins": "2.440.1" })).toEqual(
      jenkins,
    );
    expect(withHeaders("/LOGIN", 200, { "X-Jenkins": "2.440.1" })).toEqual(
      jenkins,
    );
    // a plain /login is not Jenkins
    expect(withHeaders("/login", 200, {})).toBeUndefined();
    expect(withHeaders("/login", 200, { Server: "Jenkins" })).toBeUndefined();
    expect(
      withHeaders("/loginError", 200, { "X-Jenkins": "2.440.1" }),
    ).toBeUndefined();
    expect(
      withHeaders("/login", 404, { "X-Jenkins": "2.440.1" }),
    ).toBeUndefined();
    expect(loginPageCode(jenkins)).toBe("jenkins");
    expect(restoreLoginPage("KNOWN_PATH", "Jenkins", "/login")).toEqual(
      jenkins,
    );
    expect(exportedLoginPage("jenkins", "/login", false)).toEqual(jenkins);
    expect(exportedLoginPage("jenkins", "/", false)).toBeUndefined();
    expect(exportedLoginPage("jenkins", "/login/x", false)).toBeUndefined();
  });

  it2("aPlainLoginPathStaysAPasswordFormWithoutTheJenkinsHeader", () => {
    expect(detect("/login", 200, undefined, true)).toEqual(
      page("PASSWORD_FORM", "Password form", "/login"),
    );
  });

  const FEDERATED: Record<string, [string, string]> = {
    entra_id: [
      "Microsoft Entra ID sign-in",
      "https://login.microsoftonline.com/common/oauth2/authorize?x=1",
    ],
    okta: ["Okta sign-in", "https://acme.okta.com/app/x/sso/saml"],
    google: [
      "Google sign-in",
      "https://accounts.google.com/o/saml2/idp?idpid=x",
    ],
  };

  it2("aRedirectToAKnownProviderIsAFederatedSignIn", () => {
    for (const [code, [label, location]] of Object.entries(FEDERATED)) {
      const p = page("FEDERATED", label, "/portal/");
      expect(redirect("/portal/home/x", 302, location), code).toEqual(p);
      expect(
        redirect("/portal/home/x", 307, location.toUpperCase()),
        code,
      ).toEqual(p);
      expect(loginPageCode(p)).toBe(code);
      expect(
        restoreLoginPage("FEDERATED", label, "/portal/"),
        `restore ${code}`,
      ).toEqual(p);
      expect(
        exportedLoginPage(code, "/portal/", false),
        `exported ${code}`,
      ).toEqual(p);
      expect(exportedLoginPage(label, "/portal/", true)).toEqual(p);
      // only a redirect
      expect(redirect("/portal/", 200, location)).toBeUndefined();
      expect(redirect("/portal/", 404, location)).toBeUndefined();
    }
    expect(redirect("/", 302, "//dev-1.okta.com/login")).toEqual(
      page("FEDERATED", "Okta sign-in", "/"),
    );
    expect(redirect("/", 301, "https://a.b.okta.com:443/x")?.label).toBe(
      "Okta sign-in",
    );
    expect(redirect("/", 302, "HTTPS://ACME.OKTA.COM/x")?.label).toBe(
      "Okta sign-in",
    );
    expect(redirect("/", 302, "https://accounts.google.com")?.label).toBe(
      "Google sign-in",
    );
    expect(redirect("/", 302, "https://accounts.google.com?x=1")?.label).toBe(
      "Google sign-in",
    );
  });

  it2("lookAlikeProviderHostsAreNotFederated", () => {
    for (const location of [
      "https://okta.com.evil.example.org/x",
      "https://acme.okta.com.evil.example.org/x",
      "https://evil-login.microsoftonline.com.attacker.example.org/x",
      "https://evil-login.microsoftonline.com/x",
      "https://login.microsoftonline.com.example.org/x",
      "https://notaccounts.google.com/x",
      "https://accounts.google.com.example.org/x",
      "https://okta.com/x",
      "https://evilokta.example.org/x",
      "https://x.evilokta.example.org/x",
      "https://login.microsoftonline.com@example.org/x",
      "https://example.org/login.microsoftonline.com",
      "https://example.org/?u=https://acme.okta.com/",
      "https://example.org#@acme.okta.com",
      "https://example.org\\@acme.okta.com/x",
      "ftp://acme.okta.com/x",
      "/relative/okta.com",
      "login.microsoftonline.com",
      "",
      "https:///acme.okta.com",
      "https://acme.okta.com\n.example.org/",
    ]) {
      expect(redirect("/", 302, location), location).toBeUndefined();
    }
    expect(redirect("/", 302, undefined)).toBeUndefined();
    // user info is not the host
    expect(redirect("/", 302, "https://user:pw@acme.okta.com/x")?.label).toBe(
      "Okta sign-in",
    );
  });

  it2("theFederatedPageKeepsOnlyOurOwnPathAndNeverTheProviderAddress", () => {
    const p = redirect(
      "/portal/reset/token-123",
      302,
      "https://acme.okta.com/app/x?SAMLRequest=abc",
    );
    expect(p?.path).toBe("/portal/");
    expect(p?.label).not.toContain("acme");
    expect(p?.path).not.toContain("okta");
    expect(redirect("/%41/x", 302, "https://acme.okta.com/")?.path).toBe("/");
  });

  it2(
    "aKnownProductPathBeatsAFederatedRedirectAndRanksAboveAPasswordForm",
    () => {
      expect(
        redirect("/owa/", 302, "https://login.microsoftonline.com/x")?.label,
      ).toBe("Outlook on the web");
      const federated = page("FEDERATED", "Okta sign-in", "/");
      expect(
        loginPageBetterThan(federated, page("HTTP_AUTH", "NTLM sign-in", "/")),
      ).toBe(true);
      expect(
        loginPageBetterThan(
          federated,
          page("PASSWORD_FORM", "Password form", "/"),
        ),
      ).toBe(true);
      expect(
        loginPageBetterThan(
          page("KNOWN_PATH", "FortiGate SSL VPN", "/"),
          federated,
        ),
      ).toBe(true);
    },
  );
});
