import { createRoot } from "react-dom/client";
import { createHashRouter, RouterProvider } from "react-router-dom";
import App from "./App";
import { ThemeProvider } from "./hooks/use-theme";
import "./styles.css";
import "./theme.css";
const router = createHashRouter([{ path: "*", element: <App /> }]);
createRoot(document.getElementById("root")!).render(
  <ThemeProvider><RouterProvider router={router} /></ThemeProvider>,
);
