import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/500.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/noto-sans-tc/400.css";
import "@fontsource/noto-sans-tc/500.css";
import "@fontsource/lxgw-wenkai-tc/400.css";
import "@fontsource/ibm-plex-mono/400.css";
import App from "./App";
import "./style.css";
import "./desk.css";

createRoot(document.getElementById("root")!).render(<App />);
