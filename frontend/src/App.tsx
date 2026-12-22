// SPDX-License-Identifier: Apache-2.0
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ServerDown } from "./components/ServerDown";
import { ToastProvider } from "./components/Toast";
import { FullPageLoader } from "./components/ui";
import { signedOutOnPurpose, useAuthStatus, useMe } from "./lib/auth";
import { withNext } from "./lib/next";
import { InterviewHomePage, MockPage, PrepPage } from "./pages/interview/InterviewPages";
import { JobsPage } from "./pages/jobs/JobsPage";
import { PostingPage } from "./pages/jobs/PostingPage";
import { LoginPage } from "./pages/Login";
import { MfaChallengePage } from "./pages/MfaChallenge";
import { NotFoundPage } from "./pages/NotFound";
import { OverviewPage } from "./pages/Overview";
import { RegisterPage } from "./pages/Register";
import { ApplicationPage } from "./pages/tracker/ApplicationPage";
import { TrackerPage } from "./pages/tracker/TrackerPage";
import { VaultPage } from "./pages/vault/VaultPage";

const AssistantPage = lazy(() => import("./pages/assistant/AssistantPage").then((m) => ({ default: m.AssistantPage })));
const GuidePage = lazy(() => import("./pages/GuidePage").then((m) => ({ default: m.GuidePage })));
const InsightsPage = lazy(() => import("./pages/insights/InsightsPage").then((m) => ({ default: m.InsightsPage })));
const MaterialsPage = lazy(() => import("./pages/materials/MaterialsPage").then((m) => ({ default: m.MaterialsPage })));
const DocumentPage = lazy(() => import("./pages/materials/DocumentPage").then((m) => ({ default: m.DocumentPage })));
const SecurityPage = lazy(() => import("./pages/Security").then((m) => ({ default: m.SecurityPage })));
const AiSettingsPage = lazy(() =>
  import("./pages/settings/AiSettingsPage").then((m) => ({ default: m.AiSettingsPage })),
);
const ApiAccessPage = lazy(() => import("./pages/settings/ApiAccessPage").then((m) => ({ default: m.ApiAccessPage })));
const DataPage = lazy(() => import("./pages/settings/DataPage").then((m) => ({ default: m.DataPage })));
const NotificationsPage = lazy(() =>
  import("./pages/settings/NotificationsPage").then((m) => ({ default: m.NotificationsPage })),
);

function SignedIn() {
  const { pathname, search, hash } = useLocation();
  const status = useAuthStatus();
  const session = status.data?.session;
  const me = useMe(session === "active");

  // Only a clear answer from the server moves the user to the sign-in page. A request that failed
  // says nothing about the session.
  if (session === "none" || session === "mfa_pending") {
    const here = signedOutOnPurpose() ? "/" : pathname + search + hash;
    const page = session === "mfa_pending" ? "/login/verify" : status.data?.has_users ? "/login" : "/setup";
    return <Navigate to={withNext(page, here)} replace />;
  }
  if (me.data) return <AppShell user={me.data} />;
  if (status.isError && !status.data) return <ServerDown query={status} />;
  if (me.isError) return <ServerDown query={me} />;
  return <FullPageLoader />;
}

export function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <Suspense fallback={<FullPageLoader />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/login/verify" element={<MfaChallengePage />} />
            <Route path="/setup" element={<RegisterPage firstRun />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route element={<SignedIn />}>
              <Route index element={<OverviewPage />} />
              <Route path="vault" element={<VaultPage />} />
              <Route path="vault/:tab" element={<VaultPage />} />
              <Route path="vault/:tab/:importId" element={<VaultPage />} />
              <Route path="jobs" element={<JobsPage />} />
              <Route path="jobs/postings/:id" element={<PostingPage />} />
              <Route path="jobs/:tab" element={<JobsPage />} />
              <Route path="materials" element={<MaterialsPage />} />
              <Route path="materials/:id" element={<DocumentPage />} />
              <Route path="tracker" element={<TrackerPage />} />
              <Route path="tracker/applications/:id" element={<ApplicationPage />} />
              <Route path="tracker/:tab" element={<TrackerPage />} />
              <Route path="interview" element={<InterviewHomePage />} />
              <Route path="interview/:prepId" element={<PrepPage />} />
              <Route path="interview/mock/:mockId" element={<MockPage />} />
              <Route path="assistant" element={<AssistantPage />} />
              <Route path="assistant/:id" element={<AssistantPage />} />
              <Route path="insights" element={<InsightsPage />} />
              <Route path="guide" element={<GuidePage />} />
              <Route path="settings" element={<Navigate to="/settings/security" replace />} />
              <Route path="settings/security" element={<SecurityPage />} />
              <Route path="settings/ai" element={<AiSettingsPage />} />
              <Route path="settings/notifications" element={<NotificationsPage />} />
              <Route path="settings/data" element={<DataPage />} />
              <Route path="settings/api" element={<ApiAccessPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </Suspense>
      </ToastProvider>
    </ErrorBoundary>
  );
}
