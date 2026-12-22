// SPDX-License-Identifier: Apache-2.0
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { App } from "./App";
import { LeaveDialog, LeaveGuard } from "./components/LeaveGuard";
import { RouteChange } from "./components/RouteChange";
import { createQueryClient } from "./lib/query";
import { applyTheme } from "./lib/theme";
import "./styles.css";

applyTheme();

const queryClient = createQueryClient();

// One route for everything: the pages themselves are listed in App. The router is of this kind
// because only it can hold back the Back button while a form has unsaved changes.
const router = createBrowserRouter([
  {
    path: "*",
    element: (
      <>
        <App />
        <RouteChange />
        <LeaveGuard />
        <LeaveDialog />
      </>
    ),
  },
]);

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
