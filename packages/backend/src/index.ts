import { realClock } from "core";

import { startRadar } from "./services/radar-service";
import type { BackendSDK } from "./types";

export function init(sdk: BackendSDK): void {
  startRadar(sdk, { clock: realClock });
}
