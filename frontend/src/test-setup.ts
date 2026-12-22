// SPDX-License-Identifier: Apache-2.0
import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// Whole pages with typing take a while on a busy machine. That isn't what these tests are about.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
  cleanup();
  // Drafts of one test must not turn up in the next one.
  localStorage.clear();
});
