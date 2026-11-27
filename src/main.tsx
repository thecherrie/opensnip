import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

// Every window loads this same bundle; `?view=` picks the view, and views are
// lazy-loaded so each window only parses the code it needs.
const views: Record<string, React.LazyExoticComponent<() => React.JSX.Element>> = {
  overlay: lazy(() => import("./views/Overlay")),
  editor: lazy(() => import("./views/Editor")),
  settings: lazy(() => import("./views/Settings")),
};

function View() {
  const name = new URLSearchParams(window.location.search).get("view") ?? "";
  const Component = views[name];
  return Component ? <Component /> : null;
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <Suspense fallback={null}>
      <View />
    </Suspense>
  </StrictMode>,
);
