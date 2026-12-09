import { useState } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout } from "./components/Layout";
import { PageStateProvider } from "./components/PageStateContext";
import { UiProvider } from "./components/ToastContext";
import { AboutPage } from "./pages/AboutPage";
import { AddFacePage } from "./pages/AddFacePage";
import { CreatePersonPage } from "./pages/CreatePersonPage";
import { DashboardPage } from "./pages/DashboardPage";
import { CompareFacesPage } from "./pages/CompareFacesPage";
import { HistoryPage } from "./pages/HistoryPage";
import { JobsPage } from "./pages/JobsPage";
import { InvestigationsPage } from "./pages/InvestigationsPage";
import { InvestigationDetailPage } from "./pages/InvestigationDetailPage";
import { MatchPage } from "./pages/MatchPage";
import { MediaGalleryPage } from "./pages/MediaGalleryPage";
import { PersonDetailPage } from "./pages/PersonDetailPage";
import { PersonsPage } from "./pages/PersonsPage";
import { SearchPage } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";

export function App() {
  const [userId, setUserId] = useState("user_1");

  return (
    <ErrorBoundary>
      <UiProvider>
        <PageStateProvider>
          <BrowserRouter>
          <Routes>
            <Route element={<Layout userId={userId} onUserIdChange={setUserId} />}>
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
              <Route path="/jobs" element={<JobsPage userId={userId} />} />
              <Route path="/settings" element={<SettingsPage userId={userId} />} />
              <Route path="/about" element={<AboutPage userId={userId} />} />
            </Route>
          </Routes>
          </BrowserRouter>
        </PageStateProvider>
      </UiProvider>
    </ErrorBoundary>
  );
}

export default App;
