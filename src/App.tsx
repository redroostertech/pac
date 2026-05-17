import { Navigate, Route, Routes } from 'react-router-dom';
import AppShell from './shell/AppShell';
import RecordingsList from './recordings/RecordingsList';
import RecordingDetail from './recordings/RecordingDetail';
import LoginScreen from './auth/LoginScreen';
import RequireAuth from './auth/RequireAuth';
import SettingsPage from './settings/SettingsPage';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginScreen />} />
      <Route element={<AppShell />}>
        <Route path="/" element={<Navigate to="/recordings" replace />} />
        <Route
          path="/recordings"
          element={
            <RequireAuth>
              <RecordingsList />
            </RequireAuth>
          }
        />
        <Route
          path="/recordings/:id"
          element={
            <RequireAuth>
              <RecordingDetail />
            </RequireAuth>
          }
        />
        <Route
          path="/settings"
          element={
            <RequireAuth>
              <SettingsPage />
            </RequireAuth>
          }
        />
      </Route>
    </Routes>
  );
}
