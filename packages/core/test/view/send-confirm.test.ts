import { describe, expect, it } from "vitest";

import {
  needsConfirm,
  QUIET_HOSTS,
  sendAllowed,
  sendDialog,
  sendQuestion,
} from "../../src/index";

describe("send confirm", () => {
  it("cancelIsTheDefaultAndSendIsFirstWithAMnemonic", () => {
    const d = sendDialog("Send 60 host names?");
    expect(d.message).toBe("Send 60 host names?");
    expect(d.buttons).toEqual(["Send", "Cancel"]);
    expect(d.initial).toBe("Cancel");
    expect(d.mnemonic).toBe("S");
  });

  it("fewHostsGoWithoutAQuestion", async () => {
    const asked: string[] = [];
    const ask = (q: string): boolean => {
      asked.push(q);
      return false;
    };
    expect(await sendAllowed(50, ask)).toBe(true);
    expect(await sendAllowed(51, ask)).toBe(false);
    expect(asked).toEqual([
      "Send 51 host names to the Hirdman Radar server for a leak check?",
    ]);
    expect(QUIET_HOSTS).toBe(50);
    expect(needsConfirm(50)).toBe(false);
    expect(needsConfirm(51)).toBe(true);
    expect(sendQuestion(60)).toBe(
      "Send 60 host names to the Hirdman Radar server for a leak check?",
    );
    expect(await sendAllowed(60, () => true)).toBe(true);
  });
});
