// SPDX-License-Identifier: Apache-2.0
import { Component, type ReactNode } from "react";
import { Button } from "./ui";

const RELOADED = "careerline.reloaded-at";

/** After an update, an open tab asks for page files that no longer exist. A reload gets the new ones. */
export function isMissingFile(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /dynamically imported module|importing a module script|ChunkLoadError|error loading .*module|preload CSS/i.test(
    text,
  );
}

/** One automatic reload at most per minute, so a file that's really gone can't reload forever. */
function mayReload(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOADED) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOADED, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

interface Props {
  children: ReactNode;
  /** Changes with the page, so moving on clears the problem. */
  page?: string;
  reload?: () => void;
}

/** Shows a way out instead of an empty screen when a page breaks. */
export class ErrorBoundary extends Component<Props, { error: unknown; failed: boolean; page?: string }> {
  override state: { error: unknown; failed: boolean; page?: string } = { error: null, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: { failed: boolean; page?: string }) {
    if (props.page === state.page) return null;
    return { error: null, failed: false, page: props.page };
  }

  override componentDidCatch(error: unknown) {
    if (isMissingFile(error) && mayReload()) this.reload();
  }

  reload = () => {
    if (this.props.reload) this.props.reload();
    else window.location.reload();
  };

  override render() {
    if (!this.state.failed) return this.props.children;
    const missing = isMissingFile(this.state.error);
    return (
      <div className="load-error" role="alert">
        <h1>{missing ? "This page couldn't be loaded" : "Something went wrong on this page"}</h1>
        <p className="muted">
          {missing
            ? "CareerLine may have been updated, or the server can't be reached. Reload to try again."
            : "Your saved data is safe. Reload the page to keep going."}
        </p>
        <Button onClick={this.reload}>Reload</Button>
      </div>
    );
  }
}
