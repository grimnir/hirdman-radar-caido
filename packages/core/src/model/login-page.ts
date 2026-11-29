/**
 * Weakest first: a known product path says more than a redirect to a shared sign-in, which says more than an HTTP 401,
 * which says more than a password field.
 */
export const LOGIN_KINDS = [
  "PASSWORD_FORM",
  "HTTP_AUTH",
  "FEDERATED",
  "KNOWN_PATH",
] as const;

export type LoginKind = (typeof LOGIN_KINDS)[number];

/** A login page seen in the traffic on a host. Labels come from a fixed list, so saved data cannot bring in its own text. */
export interface LoginPage {
  readonly kind: LoginKind;
  readonly label: string;
  readonly path: string;
}

/** A first path segment kept as it is; anything else, encoded tokens and bidi controls included, becomes "/". */
const SEGMENT = /^\/[A-Za-z0-9._~-]{1,64}(?:\/|(?=;)|$)/;
const PASSWORD_FORM = "Password form";
/** Jenkins shares /login with others, so the X-Jenkins response header decides, not the path. */
const JENKINS = "Jenkins";
const JENKINS_PATH = "/login";
const ENTRA = "Microsoft Entra ID sign-in";
const OKTA = "Okta sign-in";
const GOOGLE = "Google sign-in";
const FEDERATED = new Set([ENTRA, OKTA, GOOGLE]);

/** Lower-case path prefixes of common SSO, VPN and mail sign-in pages; a prefix ending in "/" also matches without it. */
const PATHS = new Map<string, string>();
/** Labels of VPN, single sign-on and remote access pages, which a pentest tries first. */
const REMOTE = new Set<string>();

const SCHEMES = new Map<string, string>([
  ["basic", "HTTP Basic sign-in"],
  ["ntlm", "NTLM sign-in"],
  ["negotiate", "Windows sign-in (Negotiate)"],
  ["digest", "HTTP Digest sign-in"],
]);

/** The stable name of each label in the JSON export, so a label can be reworded without breaking files. */
const CODES = new Map<string, string>([
  [PASSWORD_FORM, "password_form"],
  ["HTTP Basic sign-in", "basic"],
  ["NTLM sign-in", "ntlm"],
  ["Windows sign-in (Negotiate)", "negotiate"],
  ["HTTP Digest sign-in", "digest"],
  ["AD FS sign-in", "adfs"],
  ["Outlook on the web", "owa"],
  ["Exchange admin center", "ecp"],
  ["FortiGate SSL VPN", "fortigate_vpn"],
  ["Cisco AnyConnect VPN", "cisco_anyconnect"],
  ["Ivanti Connect Secure VPN", "ivanti_vpn"],
  ["Palo Alto GlobalProtect VPN", "globalprotect"],
  ["Citrix Gateway", "citrix_gateway"],
  ["F5 BIG-IP APM", "f5_apm"],
  ["Keycloak sign-in", "keycloak"],
  ["Remote Desktop Web Access", "rdweb"],
  ["WordPress login", "wordpress"],
  ["CAS sign-in", "cas"],
  ["GitLab", "gitlab"],
  ["Jira", "jira"],
  ["Confluence", "confluence"],
  ["SonicWall SSL VPN", "sonicwall_vpn"],
  ["Sophos", "sophos"],
  ["Check Point", "checkpoint_vpn"],
  ["VMware Horizon", "vmware_horizon"],
  ["Zimbra", "zimbra"],
  [JENKINS, "jenkins"],
  [ENTRA, "entra_id"],
  [OKTA, "okta"],
  [GOOGLE, "google"],
]);
const BY_CODE = new Map<string, string>();
const LABELS = new Set<string>();

/** A known path of a VPN, single sign-on or remote access page. */
function remote(prefix: string, label: string): void {
  PATHS.set(prefix, label);
  REMOTE.add(label);
}

/** A known path of another product. */
function other(prefix: string, label: string): void {
  PATHS.set(prefix, label);
}

remote("/adfs/ls/", "AD FS sign-in");
remote("/owa/", "Outlook on the web");
remote("/ecp/", "Exchange admin center");
remote("/remote/login", "FortiGate SSL VPN");
remote("/+cscoe+/", "Cisco AnyConnect VPN");
remote("/dana-na/", "Ivanti Connect Secure VPN");
remote("/global-protect/", "Palo Alto GlobalProtect VPN");
remote("/logon/logonpoint/", "Citrix Gateway");
remote("/vpn/index.html", "Citrix Gateway");
remote("/my.policy", "F5 BIG-IP APM");
remote("/auth/realms/", "Keycloak sign-in");
remote("/rdweb/", "Remote Desktop Web Access");
other("/wp-login.php", "WordPress login");
remote("/cas/login", "CAS sign-in");
other("/users/sign_in", "GitLab");
other("/login.jsp", "Jira");
other("/login.action", "Confluence");
remote("/cgi-bin/welcome", "SonicWall SSL VPN");
remote("/userportal/", "Sophos");
remote("/sslvpn/login/", "Check Point");
remote("/portal/webclient/", "VMware Horizon");
other("/zimbra/", "Zimbra");
for (const label of PATHS.values()) LABELS.add(label);
LABELS.add(JENKINS);
for (const label of FEDERATED) LABELS.add(label);
for (const label of SCHEMES.values()) LABELS.add(label);
LABELS.add(PASSWORD_FORM);
for (const [label, code] of CODES) BY_CODE.set(code, label);

/** The labels of remote access pages. */
export function remoteLabels(): ReadonlySet<string> {
  return new Set(REMOTE);
}

/** A known path of a VPN, single sign-on or remote access page. */
export function isRemoteAccess(p: LoginPage): boolean {
  return p.kind === "KNOWN_PATH" && REMOTE.has(p.label);
}

/** Label to code, for every label the plugin can write. */
export function loginPageCodes(): ReadonlyMap<string, string> {
  return CODES;
}

/** Every label the plugin can produce. */
export function loginPageLabels(): ReadonlySet<string> {
  return LABELS;
}

/** Whether `type` names a login page the plugin writes: a code, or a label when `legacy`. */
export function knownLoginType(
  type: string | undefined,
  legacy: boolean,
): boolean {
  if (type === undefined) return false;
  return legacy ? LABELS.has(type) : BY_CODE.has(type);
}

/** The stable name of this page's label in the JSON export. */
export function loginPageCode(p: LoginPage): string {
  const code = CODES.get(p.label);
  if (code === undefined) throw new Error(`No code for ${p.label}`);
  return code;
}

function rank(k: LoginKind): number {
  return LOGIN_KINDS.indexOf(k);
}

export function loginPageBetterThan(
  p: LoginPage,
  other: LoginPage | undefined,
): boolean {
  return other === undefined || rank(p.kind) > rank(other.kind);
}

/** "/admin/" for "/admin/reset/token", "/login" for "/login;jsessionid=x", "/" for anything else. */
function firstSegment(path: string): string {
  return SEGMENT.exec(path)?.[0] ?? "/";
}

/** The listed prefix the path starts with, ignoring case, or undefined. */
function knownPrefix(path: string): string | undefined {
  const lower = path.toLowerCase();
  for (const prefix of PATHS.keys()) {
    if (
      lower.startsWith(prefix) ||
      (prefix.endsWith("/") && lower === prefix.slice(0, -1))
    ) {
      return prefix;
    }
  }
  return undefined;
}

/** "/login" and what is under it, ignoring case; not "/loginError". */
function isJenkinsPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower === JENKINS_PATH || lower.startsWith(`${JENKINS_PATH}/`);
}

function isHostChar(c: string): boolean {
  return (
    (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c === "." || c === "-"
  );
}

/** The lower-case host of an absolute or scheme-relative http(s) URL, or undefined for anything else or any odd character. */
function redirectHost(url: string): string | undefined {
  const lower = url.toLowerCase();
  let start = -1;
  if (lower.startsWith("https://")) start = 8;
  else if (lower.startsWith("http://")) start = 7;
  else if (lower.startsWith("//")) start = 2;
  if (start < 0) return undefined;
  let end = start;
  while (end < lower.length && !"/\\?#".includes(lower.charAt(end))) end++;
  let authority = lower.slice(start, end);
  // What comes before the last "@" is user info, not the host.
  authority = authority.slice(authority.lastIndexOf("@") + 1);
  const colon = authority.indexOf(":");
  if (colon >= 0) {
    const port = authority.slice(colon + 1);
    if (port.length > 5 || !/^[0-9]*$/.test(port)) return undefined;
    authority = authority.slice(0, colon);
  }
  const host = authority.endsWith(".") ? authority.slice(0, -1) : authority;
  return host !== "" && [...host].every(isHostChar) ? host : undefined;
}

/** The sign-in a redirect target belongs to, by whole host labels, or undefined. Only http and https targets count. */
function federatedLabel(location: string): string | undefined {
  const host = redirectHost(location.trim());
  if (host === undefined) return undefined;
  if (host === "login.microsoftonline.com") return ENTRA;
  if (host === "accounts.google.com") return GOOGLE;
  return host.endsWith(".okta.com") ? OKTA : undefined;
}

/**
 * The strongest sign in one response, or undefined. `header` gives a response header by name, undefined when absent, and
 * is asked only for the headers a rule needs. `passwordField` reads the body, so it runs last and only for a
 * 200 that nothing cheaper matched. Only the start of our own path is kept: deeper segments often carry reset or
 * session tokens, and the path ends up in findings and exports. A redirect's target is never kept.
 */
export function detectLoginPage(
  path: string | undefined,
  status: number,
  header: (name: string) => string | undefined,
  passwordField: () => boolean,
): LoginPage | undefined {
  const p = path === undefined || path === "" ? "/" : path;
  if (status < 400 || status === 401) {
    const prefix = knownPrefix(p);
    if (prefix !== undefined) {
      return {
        kind: "KNOWN_PATH",
        label: PATHS.get(prefix) ?? "",
        path: prefix,
      };
    }
    if (isJenkinsPath(p) && header("X-Jenkins") !== undefined) {
      return { kind: "KNOWN_PATH", label: JENKINS, path: JENKINS_PATH };
    }
  }
  if (status === 401) {
    const www = header("WWW-Authenticate");
    const label =
      www === undefined
        ? undefined
        : SCHEMES.get((www.trim().split(/[\s,]/, 1)[0] ?? "").toLowerCase());
    if (label !== undefined) {
      return { kind: "HTTP_AUTH", label, path: firstSegment(p) };
    }
  }
  if (status >= 300 && status < 400) {
    const location = header("Location");
    const label = location === undefined ? undefined : federatedLabel(location);
    if (label !== undefined) {
      return { kind: "FEDERATED", label, path: firstSegment(p) };
    }
  }
  if (status === 200 && passwordField()) {
    return {
      kind: "PASSWORD_FORM",
      label: PASSWORD_FORM,
      path: firstSegment(p),
    };
  }
  return undefined;
}

/** A saved login page, or undefined when anything in it is not what the plugin itself writes. */
export function restoreLoginPage(
  kind: string | undefined,
  label: string | undefined,
  path: string | undefined,
): LoginPage | undefined {
  if (kind === undefined || label === undefined || path === undefined) {
    return undefined;
  }
  const k = LOGIN_KINDS.find((x) => x === kind);
  if (k === undefined || !LABELS.has(label)) return undefined;
  let kept: string | undefined;
  if (k !== "KNOWN_PATH") kept = firstSegment(path);
  else kept = label === JENKINS ? JENKINS_PATH : knownPrefix(path);
  return path === kept ? { kind: k, label, path } : undefined;
}

/**
 * A login page as the JSON export writes it, by code and path; `legacy` reads a label instead, as 0.2 wrote it.
 * Undefined when it is not one the plugin itself writes.
 */
export function exportedLoginPage(
  type: string | undefined,
  path: string | undefined,
  legacy: boolean,
): LoginPage | undefined {
  const label =
    type === undefined ? undefined : legacy ? type : BY_CODE.get(type);
  if (label === undefined) return undefined;
  if (label === PASSWORD_FORM)
    return restoreLoginPage("PASSWORD_FORM", label, path);
  if ([...SCHEMES.values()].includes(label)) {
    return restoreLoginPage("HTTP_AUTH", label, path);
  }
  if (FEDERATED.has(label)) return restoreLoginPage("FEDERATED", label, path);
  const known =
    (path !== undefined && PATHS.get(path) === label) ||
    (label === JENKINS && path === JENKINS_PATH);
  return known ? restoreLoginPage("KNOWN_PATH", label, path) : undefined;
}
