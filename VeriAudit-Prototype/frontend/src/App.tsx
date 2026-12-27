import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppProvider } from "./context";
import { Shell } from "./components/Shell";
import { Workbench } from "./views/Workbench";
import { TasksView, NewRequestView } from "./views/Tasks";
import { ModelCenter } from "./views/Models";
import { EvidenceCenter } from "./views/Evidence";
import { VerificationCenter } from "./views/Verification";
import { DisputeCenter } from "./views/Dispute";
import { ExperimentsCenter } from "./views/Experiments";
import { RedteamCenter } from "./views/Redteam";
import { Explorer } from "./views/Explorer";
import { ReportCenter } from "./views/Report";

export function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<Workbench />} />
            <Route path="tasks" element={<TasksView />} />
            <Route path="tasks/new" element={<NewRequestView />} />
            <Route path="models" element={<ModelCenter />} />
            <Route path="evidence" element={<EvidenceCenter />} />
            <Route path="verification" element={<VerificationCenter />} />
            <Route path="dispute" element={<DisputeCenter />} />
            <Route path="experiments" element={<ExperimentsCenter />} />
            <Route path="redteam" element={<RedteamCenter />} />
            <Route path="explorer" element={<Explorer />} />
            <Route path="report" element={<ReportCenter />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AppProvider>
  );
}
