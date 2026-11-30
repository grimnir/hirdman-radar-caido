import { registerApi } from "./services/api";
import type { BackendSDK } from "./types";

export function init(sdk: BackendSDK) {
  // No method is wired yet: each one rejects with "not wired".
  registerApi(sdk, {});
}
