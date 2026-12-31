import { createFileRoute } from "@tanstack/react-router";
import { ScanApp } from "@/components/xj/scan-app";

export const Route = createFileRoute("/")({ component: ScanApp });
