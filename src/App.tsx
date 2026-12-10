import {
  Routes,
  Route,
  Navigate,
  useNavigate,
  useLocation,
} from "react-router-dom";
import { Window } from "./components/ui/Window";
import { TabButton } from "./components/ui/Button";
import { Bank } from "./routes/Bank";
import { Exchange } from "./routes/Exchange";
import { History } from "./routes/History";
import { Settings } from "./routes/Settings";
import { useWalletSync } from "./hooks/useWalletSync";

const TABS = [
  { path: "/bank", label: "Bank" },
  { path: "/exchange", label: "Exchange" },
  { path: "/history", label: "History" },
  { path: "/settings", label: "Settings" },
];

function App() {
  const navigate = useNavigate();
  const location = useLocation();

  // The one place syncs are recorded; every screen reads the result.
  useWalletSync({ owner: true });

  return (
    <div className="app">
      <Window title="Grand Satoshi Exchange">
        <div style={{ display: "flex", gap: "4px", marginBottom: "16px" }}>
          {TABS.map((tab) => (
            <TabButton
              key={tab.path}
              active={location.pathname === tab.path}
              onClick={() => navigate(tab.path)}
            >
              {tab.label}
            </TabButton>
          ))}
        </div>

        <Routes>
          <Route path="/" element={<Navigate to="/bank" replace />} />
          <Route path="/bank" element={<Bank />} />
          <Route path="/exchange" element={<Exchange />} />
          <Route path="/history" element={<History />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/bank" replace />} />
        </Routes>
      </Window>
    </div>
  );
}

export default App;
