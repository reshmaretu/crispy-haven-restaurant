import CashierApp from "./features/cashier/CashierApp.jsx";
import WalletPhonePage from "./features/cashier/WalletPhonePage.jsx";

export default function App() {
  if (window.location.pathname.startsWith("/pay/")) return <WalletPhonePage />;
  return <CashierApp />;
}
