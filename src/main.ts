import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router";
import "./styles/app.css";
import { createThemeRuntime } from "./theme/plugin";

const theme = createThemeRuntime();
const app = createApp(App);

app.use(theme);
app.use(router);
app.mount("#app");
