import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./style.css";
import "./plugins/plugins.css";

createRoot(document.getElementById("app")).render(<App />);
