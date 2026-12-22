// SPDX-License-Identifier: Apache-2.0
import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

const APP = "CareerLine";

function heading(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#main h1, .auth-form-box h1, .load-error h1");
}

/** Run once the condition holds, now or when the page gets there. Gives up after a few seconds. */
function whenReady(check: () => boolean): () => void {
  if (check()) return () => {};
  const watcher = new MutationObserver(() => {
    if (check()) stop();
  });
  const timer = window.setTimeout(() => stop(), 5000);
  function stop() {
    watcher.disconnect();
    window.clearTimeout(timer);
  }
  watcher.observe(document.body, { childList: true, subtree: true });
  return stop;
}

/**
 * A browser does this on every page load; an app that swaps pages has to do it itself: name the tab,
 * start at the top (or where the user was, after Back), and move the focus to the page's title, so a
 * screen reader says where the user is.
 */
export function RouteChange() {
  const location = useLocation();
  const type = useNavigationType();
  const places = useRef(new Map<string, number>());
  const last = useRef<{ key: string; pathname: string } | null>(null);

  useEffect(() => {
    window.history.scrollRestoration = "manual";
  }, []);

  useEffect(() => {
    const key = location.key;
    const map = places.current;
    const onScroll = () => map.set(key, window.scrollY);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [location.key]);

  useLayoutEffect(() => {
    const before = last.current;
    last.current = { key: location.key, pathname: location.pathname };
    if (before?.pathname === location.pathname) return;

    const y = type === "POP" ? (places.current.get(location.key) ?? 0) : 0;
    let stopScroll = () => {};
    if (before && !location.hash) {
      window.scrollTo(0, y);
      // The list the user was in may still be loading.
      if (y > 0) {
        stopScroll = whenReady(() => {
          if (document.documentElement.scrollHeight - window.innerHeight < y) return false;
          window.scrollTo(0, y);
          return true;
        });
      }
    }

    const stopTitle = whenReady(() => {
      const h1 = heading();
      if (!h1?.textContent) return false;
      document.title = `${location.pathname === "/" ? "Today" : h1.textContent} · ${APP}`;
      const at = document.activeElement;
      // Leave the focus where a page or an open panel has already put it, or where typing started.
      const free = !at || at === document.body || at.closest(".sidebar, .phone-nav, .phone-bar") || at.id === "main";
      if (before && free && !document.querySelector('[aria-modal="true"]')) {
        h1.tabIndex = -1;
        h1.focus({ preventScroll: true });
      }
      return true;
    });
    return () => {
      stopScroll();
      stopTitle();
    };
  }, [location, type]);

  return null;
}
