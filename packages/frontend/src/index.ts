import { Classic } from "@caido/primevue";
import PrimeVue from "primevue/config";
import {
  type App,
  type Component,
  createApp,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
} from "vue";

import { registerCommands } from "./caido/commands";
import { registerMenus } from "./caido/menus";
import { followScope } from "./caido/scope";
import { markSitemap } from "./caido/sitemap";
import { registerViewMode } from "./caido/view-mode";
import { PAGE_PATH, type Radar, useRadarState } from "./state/radar-state";
import "./styles/index.css";
import type { FrontendSDK } from "./types";
import RadarPage from "./views/RadarPage.vue";
import SettingsPage from "./views/SettingsPage.vue";

/** Must match the prefixwrap id in caido.config.ts: the plugin's styles apply only under it. */
const ROOT_ID = "plugin--hirdman-radar";

/** Caido's slot for plugin pages in its Settings, under Plugins (SettingsSlot.PluginsSection). */
const PLUGINS_SECTION = "plugins-section";

/** Mounts one of the plugin's views as its own Vue app, with PrimeVue in Caido's style, into `el`. */
function mountView(el: HTMLElement, view: Component, radar: Radar): App {
  const app = createApp(view, { radar });
  app.use(PrimeVue, { unstyled: true, pt: Classic });
  el.id = ROOT_ID;
  app.mount(el);
  return app;
}

/**
 * The settings in Caido's Settings > Plugins. Caido draws the slot inside its own app, so the slot holds an element
 * with the plugin's own app in it, which has the plugin's styles and PrimeVue setup.
 */
function settingsSlot(radar: Radar): Component {
  return defineComponent({
    name: "HirdmanRadarSettings",
    setup() {
      const el = ref<HTMLElement>();
      let app: App | undefined;
      onMounted(() => {
        if (el.value !== undefined) {
          app = mountView(el.value, SettingsPage, radar);
        }
      });
      onBeforeUnmount(() => {
        app?.unmount();
      });
      return () => h("div", { ref: el, class: "h-full w-full overflow-auto" });
    },
  });
}

/**
 * The frontend: the "Hirdman Radar" page in the sidebar, which holds the results and, as "Hirdman Radar > Settings",
 * the settings; the same settings in Caido's Settings > Plugins.
 */
export const init = (sdk: FrontendSDK) => {
  const radar = useRadarState(sdk);

  const root = document.createElement("div");
  Object.assign(root.style, { height: "100%", width: "100%" });
  mountView(root, RadarPage, radar);
  sdk.navigation.addPage(PAGE_PATH, { body: root });
  sdk.sidebar.registerItem("Hirdman Radar", PAGE_PATH, {
    icon: "fas fa-satellite-dish",
  });

  // Caido-wide entry points: the context menus, the commands with the palette and shortcuts, the scope Caido has
  // selected, the marks in the site map and the request view tab.
  registerMenus(sdk);
  registerCommands(radar);
  followScope(radar);
  markSitemap(radar);
  registerViewMode(radar);

  sdk.settings.addToSlot(PLUGINS_SECTION, {
    type: "Custom",
    name: "Hirdman Radar",
    definition: { component: settingsSlot(radar) },
  });
};
