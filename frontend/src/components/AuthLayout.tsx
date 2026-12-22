// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";
import { Logo, ProofRow } from "./ui";

export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="auth-split">
      <aside className="auth-side" aria-label="About CareerLine">
        <div className="brand">
          <Logo onDark /> <span>CareerLine</span>
        </div>
        <div>
          <p className="auth-claim">Every line on your resume, backed by a fact.</p>
          <ul>
            <ProofRow claim="Cut late deliveries 18%" proof="Morning risk report, Lumen Freight" />
            <ProofRow claim="Saved 12 hours a month" proof="Month-end automation, Orchard Credit Union" />
          </ul>
        </div>
        <p>Self-hosted. Your data stays on your server.</p>
      </aside>

      <main className="auth-form-pane">
        <div className="auth-form-box">
          <div className="auth-mobile-brand">
            <Logo /> <span>CareerLine</span>
          </div>
          <div>
            <h1>{title}</h1>
            {subtitle ? <p className="muted">{subtitle}</p> : null}
          </div>
          {children}
          {footer ? <div className="auth-foot">{footer}</div> : null}
        </div>
      </main>
    </div>
  );
}
