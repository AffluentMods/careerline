// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from "react";
import { Logo } from "./ui";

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
      <aside className="auth-proof" aria-label="About CareerLine">
        <div className="brand brand-lg" style={{ color: "#ffffff" }}>
          <Logo onDark /> <span>CareerLine</span>
        </div>

        <div className="auth-proof-mid">
          <p className="auth-proof-headline">
            Every line on your
            <br />
            resume, backed by a fact.
          </p>
          <div className="auth-proof-list">
            <div className="auth-proof-item">
              <span>Cut late deliveries 18%</span>
              <span className="auth-proof-line" aria-hidden="true" />
              <span>Morning risk report, Lumen Freight</span>
            </div>
            <div className="auth-proof-item">
              <span>Saved 12 hours a month</span>
              <span className="auth-proof-line" aria-hidden="true" />
              <span>Month-end automation, Orchard Credit Union</span>
            </div>
          </div>
        </div>

        <p className="auth-proof-foot">Self-hosted. Your data stays on your server.</p>
      </aside>

      <main className="auth-form-pane">
        <div className="auth-form-box">
          <div className="auth-mobile-brand">
            <Logo /> <span>CareerLine</span>
          </div>
          <h1>{title}</h1>
          {subtitle ? <p className="muted" style={{ marginTop: 6 }}>{subtitle}</p> : null}
          <div style={{ marginTop: 22 }}>{children}</div>
          {footer ? <div className="auth-foot">{footer}</div> : null}
        </div>
      </main>
    </div>
  );
}
