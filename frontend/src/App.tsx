import { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AuthStatusResponse, getAuthStatus, logoutAuth } from "./api";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout } from "./components/Layout";
import { PageStateProvider } from "./components/PageStateContext";
import { UiProvider } from "./components/ToastContext";
import { AboutPage } from "./pages/AboutPage";
import { AddFacePage } from "./pages/AddFacePage";
import { AdminSecurityPage } from "./pages/AdminSecurityPage";
import { CompareFacesPage } from "./pages/CompareFacesPage";
import { CreatePersonPage } from "./pages/CreatePersonPage";
import { DashboardPage } from "./pages/DashboardPage";
import { HistoryPage } from "./pages/HistoryPage";
import { InvestigationDetailPage } from "./pages/InvestigationDetailPage";
import { InvestigationsPage } from "./pages/InvestigationsPage";
import OsintPage from "./pages/OsintPage";
import { JobsPage } from "./pages/JobsPage";
import { LoginPage } from "./pages/LoginPage";
import { MatchPage } from "./pages/MatchPage";
import { MediaGalleryPage } from "./pages/MediaGalleryPage";
import { PersonDetailPage } from "./pages/PersonDetailPage";
import { PersonsPage } from "./pages/PersonsPage";
import { SearchPage } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SurveillancePage } from "./pages/SurveillancePage";

export function App() {
  const [userId, setUserId] = useState("user_1");
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authChecking, setAuthChecking] = useState(true);

  const refreshAuth = useCallback(async () => {
    try {
      const s = await getAuthStatus();
      setAuthStatus(s);
    } catch {
      setAuthStatus((prev) =>
        prev
          ? { ...prev, authenticated: false }
          : {
              authenticated: false,
              admin_name: "Admin",
              auth_mode: "password_only",
              has_face_enrolled: false,
              has_password: true,
              needs_initial_setup: false,
            }
      );
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
    const onUnauthorized = () => {
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    };
    window.addEventListener("mv:unauthorized", onUnauthorized);
    return () => window.removeEventListener("mv:unauthorized", onUnauthorized);
  }, [refreshAuth]);

  const handleLogout = async () => {
    await logoutAuth().catch(() => {});
    await refreshAuth();
  };

  return (
    <ErrorBoundary>
      <UiProvider>
        <PageStateProvider>
          {authChecking || !authStatus ? (
            <div
              style={{
                minHeight: "100vh",
                background: "#080B0F",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#00C8FF",
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: "13px",
              }}
            >
              INITIALIZING SECURITY SESSION...
            </div>
          ) : !authStatus.authenticated ? (
            <LoginPage
              status={authStatus}
              onAuthenticated={() => {
                void refreshAuth();
              }}
            />
          ) : (
            <BrowserRouter>
              <Routes>
                <Route
                  element={
                    <Layout
                      userId={userId}
                      onUserIdChange={setUserId}
                      adminName={authStatus.admin_name}
                      onLogout={() => void handleLogout()}
                    />
                  }
                >
                  <Route path="/" element={<DashboardPage userId={userId} />} />
                  <Route path="/add-face" element={<AddFacePage userId={userId} />} />
                  <Route path="/match" element={<MatchPage userId={userId} />} />
                  <Route path="/search" element={<SearchPage userId={userId} />} />
                  <Route path="/persons" element={<PersonsPage userId={userId} />} />
                  <Route path="/persons/new" element={<CreatePersonPage userId={userId} />} />
                  <Route path="/persons/:id" element={<PersonDetailPage userId={userId} />} />
                  <Route path="/media" element={<MediaGalleryPage userId={userId} />} />
                  <Route path="/compare" element={<CompareFacesPage userId={userId} />} />
                  <Route path="/history" element={<HistoryPage userId={userId} />} />
                  <Route path="/investigations" element={<InvestigationsPage userId={userId} />} />
                  <Route path="/investigations/:id" element={<InvestigationDetailPage userId={userId} />} />
                  <Route path="/osint" element={<OsintPage userId={userId} />} />
                  <Route path="/surveillance" element={<SurveillancePage userId={userId} />} />
                  <Route path="/jobs" element={<JobsPage userId={userId} />} />
                  <Route
                    path="/security"
                    element={
                      <AdminSecurityPage
                        userId={userId}
                        onConfigUpdated={() => void refreshAuth()}
                      />
                    }
                  />
                  <Route path="/settings" element={<SettingsPage userId={userId} />} />
                  <Route path="/about" element={<AboutPage userId={userId} />} />
                </Route>
              </Routes>
            </BrowserRouter>
          )}
        </PageStateProvider>
      </UiProvider>
    </ErrorBoundary>
  );
}

export default App;
