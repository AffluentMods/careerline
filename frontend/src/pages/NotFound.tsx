// SPDX-License-Identifier: Apache-2.0
import { Link } from "react-router-dom";
import { PageHead } from "../components/PageHead";

export function NotFoundPage() {
  return (
    <div className="page">
      <PageHead title="Page not found" sub="That page doesn't exist, or it moved." />
      <Link className="btn btn-secondary" to="/">
        Go to Today
      </Link>
    </div>
  );
}
