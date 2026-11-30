import type { RadarApi } from "shared";

import type { BackendSDK } from "../types";

/** What a method that the backend does not have yet rejects with. */
export const NOT_WIRED = "not wired";

/** Every RadarApi method; the type makes this list name each one exactly once. */
const METHODS: Readonly<Record<keyof RadarApi, true>> = {
  snapshot: true,
  findAndCheck: true,
  findSubdomains: true,
  showSavedScan: true,
  checkHosts: true,
  checkTop: true,
  checkInScope: true,
  cancelJob: true,
  retryJob: true,
  removeFinished: true,
  createFindings: true,
  triage: true,
  remove: true,
  setPrivate: true,
  setScope: true,
  getOptions: true,
  setOptions: true,
  exportFile: true,
  importJson: true,
  copyText: true,
  diagnostics: true,
  loginExchange: true,
  hostFacts: true,
  checkServer: true,
  dismissNotice: true,
};

type Method = (...args: unknown[]) => unknown;
type Register = (
  name: keyof RadarApi,
  callback: (sdk: BackendSDK, ...args: unknown[]) => Promise<unknown>,
) => void;

/**
 * Registers every RadarApi method with Caido's RPC. Each call goes to the method of `handlers` with that name, looked up
 * when the call comes, and called on `handlers`; a method `handlers` does not have rejects with NOT_WIRED. A handler
 * that throws rejects too.
 */
export function registerApi(
  sdk: BackendSDK,
  handlers: Partial<RadarApi>,
): void {
  const register = sdk.api.register.bind(sdk.api) as Register;
  for (const name of Object.keys(METHODS) as (keyof RadarApi)[]) {
    register(name, async (_sdk, ...args) => {
      const method = handlers[name] as Method | undefined;
      if (method === undefined) throw new Error(NOT_WIRED);
      return await method.apply(handlers, args);
    });
  }
}
