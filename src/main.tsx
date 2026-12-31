import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ScanApp } from "@/components/xj/scan-app";
import "./styles-entry.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ScanApp />
  </StrictMode>,
);
