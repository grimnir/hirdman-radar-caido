import { vi } from "vitest";

const SIZED = ["offsetHeight", "offsetWidth", "clientWidth", "offsetParent"];

/**
 * happy-dom does no layout, and PrimeVue's virtual scroller reads sizes from the DOM: an element is `height` px tall and
 * `width` px wide, and an unset padding or margin is 0px. Returns what puts the real thing back.
 */
export function fakeLayout(height = 400, width = 1200): () => void {
  const proto = HTMLElement.prototype;
  const had = SIZED.map(
    (k) => [k, Object.getOwnPropertyDescriptor(proto, k)] as const,
  );
  const define = (k: string, get: (this: HTMLElement) => unknown): void => {
    Object.defineProperty(proto, k, { configurable: true, get });
  };
  define("offsetHeight", () => height);
  define("offsetWidth", () => width);
  define("clientWidth", () => width);
  define("offsetParent", function (this: HTMLElement) {
    return this.parentElement;
  });
  const real = window.getComputedStyle.bind(window);
  const spy = vi
    .spyOn(window, "getComputedStyle")
    .mockImplementation((el, pseudo) => {
      const style = real(el, pseudo);
      return new Proxy(style, {
        get(target, prop) {
          const v: unknown = Reflect.get(target, prop);
          if (typeof v === "function") return v.bind(target);
          return v === "" && /^(padding|margin|border)/.test(String(prop))
            ? "0px"
            : v;
        },
      });
    });
  return () => {
    spy.mockRestore();
    for (const [k, d] of had) {
      if (d === undefined) Reflect.deleteProperty(proto, k);
      else Object.defineProperty(proto, k, d);
    }
  };
}
