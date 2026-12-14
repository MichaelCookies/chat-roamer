import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router";
import "./styles/app.css";
import { createMd3eTheme } from "./theme/plugin";

const theme = createMd3eTheme();
const app = createApp(App);

app.use(theme);
app.use(router);
app.mount("#app");
