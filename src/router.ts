import { createRouter, createWebHistory } from "vue-router";
import { scrollAppTo } from "./lib/scroll-viewport";
import ReaderPage from "./pages/ReaderPage.vue";
import SourceOverviewPage from "./pages/SourceOverviewPage.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: "/",
      name: "home",
      component: SourceOverviewPage,
    },
    {
      path: "/source/:sourceId",
      name: "source-overview",
      component: SourceOverviewPage,
    },
    {
      path: "/read/:sourceId/:id",
      name: "reader",
      component: ReaderPage,
    },
    {
      path: "/codex",
      redirect: "/source/codex",
    },
    {
      path: "/chat/:id",
      redirect: (to) => `/read/aistudio/${String(to.params.id || "")}`,
    },
    {
      path: "/codex/:id",
      redirect: (to) => `/read/codex/${String(to.params.id || "")}`,
    },
    {
      path: "/:pathMatch(.*)*",
      redirect: "/",
    },
  ],
  scrollBehavior(to, from) {
    if (to.query.turn || to.query.msg) return false;
    const returningToSameOverview =
      from.name === "reader" &&
      (to.name === "source-overview" || to.name === "home") &&
      (!to.params.sourceId || to.params.sourceId === from.params.sourceId);
    if (to.name !== "reader" && !returningToSameOverview) {
      scrollAppTo({ top: 0, behavior: "auto" });
    }
    return false;
  },
});
