// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { safeNext, withNext } from "./next";

it("goes back to a page on this site only", () => {
  expect(safeNext("/jobs/saved?q=data#x")).toBe("/jobs/saved?q=data#x");
  for (const bad of [
    null,
    "",
    "jobs",
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example",
    "/\t/evil.example",
    "javascript:alert(1)",
    "/.//evil.example",
  ]) {
    expect(safeNext(bad), String(bad)).toBe("/");
  }
});

it("never sends someone back to a sign-in page or the API", () => {
  for (const page of ["/login", "/login/verify", "/setup", "/register?x=1", "/api/v1/auth/oidc/start"]) {
    expect(safeNext(page), page).toBe("/");
  }
  expect(safeNext("/loginish")).toBe("/loginish");
});

it("leaves the plain address alone when there is nothing to go back to", () => {
  expect(withNext("/login", "/")).toBe("/login");
  expect(withNext("/login", "/materials/d1?a=1&b=2")).toBe("/login?next=%2Fmaterials%2Fd1%3Fa%3D1%26b%3D2");
});
