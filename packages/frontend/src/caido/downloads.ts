import type { FrontendSDK } from "@/types";

/** Where a saved file went: the browser's download, or Caido's Files. */
type SaveRoute = "download" | "files";

/**
 * The ways to save a file, in the order they are tried. Task 29 decides this order after trying a Blob download from a
 * plugin page in Caido Desktop: if the download does nothing there, put "files" first. Nothing else changes.
 */
const ORDER: readonly SaveRoute[] = ["download", "files"];

const TYPES: Readonly<Record<string, string>> = {
  json: "application/json",
  jsonl: "application/x-ndjson",
  csv: "text/csv",
  md: "text/markdown",
  txt: "text/plain",
};

function typeOf(name: string): string {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return TYPES[ext] ?? "text/plain";
}

/** A Blob download, as a click on `<a download>`; throws when the page cannot do that. */
function download(name: string, text: string): void {
  if (
    typeof URL.createObjectURL !== "function" ||
    typeof document === "undefined"
  ) {
    throw new Error("downloads are not available here");
  }
  const a = document.createElement("a");
  if (!("download" in a)) throw new Error("downloads are not available here");
  // eslint-disable-next-line compat/compat -- the plugin runs in Caido's modern browser
  const url = URL.createObjectURL(new Blob([text], { type: typeOf(name) }));
  try {
    a.href = url;
    a.download = name;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.append(a);
    a.click();
    a.remove();
  } finally {
    // The browser has the data by now; a later revoke only frees the memory.
    setTimeout(() => {
      if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
    }, 10_000);
  }
}

/**
 * Saves `text` as the file `name`: by a download first, and in Caido's Files when the download is not available (it
 * throws, or the page has no object URLs or no `download` attribute). Answers which way worked; rejects with the last
 * error when none did. Nothing here is sent anywhere.
 */
export async function saveText(
  sdk: FrontendSDK,
  name: string,
  text: string,
): Promise<SaveRoute> {
  let failure: unknown;
  for (const route of ORDER) {
    try {
      if (route === "download") download(name, text);
      else
        await sdk.files.create(new File([text], name, { type: typeOf(name) }));
      return route;
    } catch (e) {
      failure = e;
    }
  }
  throw failure;
}
