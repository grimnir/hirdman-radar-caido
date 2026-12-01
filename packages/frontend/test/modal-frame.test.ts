import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { nextTick } from "vue";

import ModalFrame from "../src/components/ModalFrame.vue";

describe("ModalFrame", () => {
  it("gives the keyboard back to the control that opened it when it closes", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const w = mount(ModalFrame, {
      props: { label: "A question" },
      slots: { default: '<button data-inside type="button">Ok</button>' },
      attachTo: document.body,
    });
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(w.find("[data-inside]").element);
    w.unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("does not fail when the opener is gone by then", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const w = mount(ModalFrame, {
      props: { label: "A question" },
      slots: { default: '<button type="button">Ok</button>' },
      attachTo: document.body,
    });
    await nextTick();
    opener.remove();
    expect(() => {
      w.unmount();
    }).not.toThrow();
  });
});
